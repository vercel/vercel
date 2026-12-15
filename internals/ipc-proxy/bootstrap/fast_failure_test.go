//go:build linux && optimized

package main

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestBackendFailuresDoNotReplayOrAppendAnErrorResponse(t *testing.T) {
	for _, kind := range []string{"reset-headers", "reset-body", "truncated-body", "truncated-chunk"} {
		for _, arm := range experimentalScenarioFactories {
			t.Run(kind+"/"+arm.name, func(t *testing.T) {
				var calls atomic.Int32
				release := make(chan struct{})
				var once sync.Once
				unblock := func() { once.Do(func() { close(release) }) }
				prefix := bytes.Repeat([]byte("response-prefix-"), 512)
				h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					calls.Add(1)
					body, err := io.ReadAll(r.Body)
					if err != nil || string(body) != "a mutation that must not be retried" {
						t.Errorf("upload %q: %v", body, err)
					}
					c, b, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					defer c.Close()
					if kind == "reset-headers" {
						io.WriteString(b, "HTTP/1.1 200")
						b.Flush()
					} else {
						if kind == "truncated-chunk" {
							fmt.Fprintf(b, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n%x\r\n", len(prefix))
						} else {
							fmt.Fprintf(b, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: %d\r\n\r\n", len(prefix)+4096)
						}
						b.Write(prefix)
						if kind == "truncated-chunk" {
							io.WriteString(b, "\r\n")
						}
						b.Flush()
						<-release
						if kind == "truncated-chunk" {
							// Deliver one complete chunk before truncating the next.
							// A partial first chunk may be buffered by net/http and
							// would deadlock the fixture's first-byte barrier.
							io.WriteString(b, "1000\r\n")
							b.Flush()
						}
					}
					if kind == "reset-headers" || kind == "reset-body" {
						c.(*net.TCPConn).SetLinger(0)
					}
				})
				address, stop := arm.start(t, h)
				defer stop()
				defer unblock()
				c, reader := scenarioConn(t, address)
				defer c.Close()
				inv := t.Name()
				payload := "a mutation that must not be retried"
				scenarioWrite(t, c, fmt.Sprintf("POST /mutation HTTP/1.1\r\nHost: test\r\nContent-Length: %d\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n%s", len(payload), inv, payload))
				response, err := http.ReadResponse(reader, nil)
				if kind == "reset-headers" {
					if err != nil || response.StatusCode != 502 {
						t.Fatalf("header reset: response=%v error=%v", response, err)
					}
					io.Copy(io.Discard, response.Body)
					response.Body.Close()
				} else {
					if err != nil || response.StatusCode != 200 {
						t.Fatalf("body response: %v %v", response, err)
					}
					first := make([]byte, 1)
					if _, err = io.ReadFull(response.Body, first); err != nil {
						t.Fatal(err)
					}
					unblock()
					rest, bodyErr := io.ReadAll(response.Body)
					response.Body.Close()
					got := append(first, rest...)
					if bodyErr == nil || !bytes.HasPrefix(prefix, got) || bytes.Contains(got, []byte("HTTP/1.1 502")) {
						t.Fatalf("truncation not preserved: bytes=%d error=%v", len(got), bodyErr)
					}
				}
				assertCompletionIDs(t, inv, 1)
				if calls.Load() != 1 {
					t.Fatalf("mutation was replayed %d times", calls.Load())
				}
			})
		}
	}
}

func TestClientDisconnectDuringUploadReleasesExchange(t *testing.T) {
	for _, chunked := range []bool{false, true} {
		t.Run(fmt.Sprint(chunked), func(t *testing.T) {
			started := make(chan struct{})
			aborted := make(chan error, 1)
			var calls atomic.Int32
			h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/ok" {
					io.WriteString(w, "ok")
					return
				}
				calls.Add(1)
				close(started)
				_, err := io.Copy(io.Discard, r.Body)
				aborted <- err
			})
			address, f, stop := startOptimizedProxyWithState(t, h, "")
			defer stop()
			c, err := net.Dial("tcp", strings.TrimPrefix(address, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			inv := t.Name()
			framing := "Content-Length: 1048576\r\n"
			body := strings.Repeat("x", 1024)
			if chunked {
				framing = "Transfer-Encoding: chunked\r\n"
				body = "400\r\n" + body + "\r\n"
			}
			fmt.Fprintf(c, "POST /upload HTTP/1.1\r\nHost: test\r\n%sX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n%s", framing, inv, body)
			select {
			case <-started:
			case <-time.After(5 * time.Second):
				t.Fatal("upstream did not start upload")
			}
			c.Close()
			select {
			case err := <-aborted:
				if err == nil {
					t.Fatal("truncated upload reported success")
				}
			case <-time.After(5 * time.Second):
				t.Fatal("upload did not cancel")
			}
			assertCompletionIDs(t, inv, 1)
			waitFor(t, func() bool { return f.clients.Load() == 0 && f.upstreams.Load() == 0 && f.slowCount.Load() == 0 })
			client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 3 * time.Second}
			defer client.CloseIdleConnections()
			response := request(t, client, address+"/ok", "GET", inv, 2, nil)
			bodyOut, err := io.ReadAll(response.Body)
			response.Body.Close()
			if err != nil || string(bodyOut) != "ok" || calls.Load() != 1 {
				t.Fatalf("recovery/replay: %q %v calls=%d", bodyOut, err, calls.Load())
			}
			assertCompletionIDs(t, inv, 1, 2)
		})
	}
}

func TestIdleBackendCleanupRecoversWithoutReplayingPost(t *testing.T) {
	var calls atomic.Int32
	closed := make(chan net.Conn, 1)
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path == "/prime" {
			c, b, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			io.WriteString(b, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
			b.Flush()
			closed <- c
			return
		}
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
		}
		w.Write(body)
	})
	address, f, stop := startOptimizedProxyWithState(t, h, "")
	defer stop()
	client := &http.Client{Timeout: 3 * time.Second}
	defer client.CloseIdleConnections()
	inv := t.Name()
	response := request(t, client, address+"/prime", "GET", inv, 1, nil)
	io.Copy(io.Discard, response.Body)
	response.Body.Close()
	backend := <-closed
	defer backend.Close()
	waitFor(t, func() bool { return f.idleCount.Load() == 1 })
	backend.(*net.TCPConn).SetLinger(0)
	backend.Close()
	waitFor(t, func() bool { return f.idleCount.Load() == 0 && f.upstreams.Load() == 0 })
	payload := []byte("post exactly once")
	response = request(t, client, address+"/post", "POST", inv, 2, bytes.NewReader(payload))
	got, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil || !bytes.Equal(got, payload) || calls.Load() != 2 {
		t.Fatalf("stale recovery: %q %v calls=%d", got, err, calls.Load())
	}
	assertCompletionIDs(t, inv, 1, 2)
}

func TestAcquireRejectsStalePooledBackendBeforeReuse(t *testing.T) {
	for _, state := range []string{"eof", "unread-data"} {
		t.Run(state, func(t *testing.T) {
			up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
			defer up.Close()
			_, portText, err := net.SplitHostPort(up.Listener.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			port, err := strconv.Atoi(portText)
			if err != nil {
				t.Fatal(err)
			}
			pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer syscall.Close(pair[1])
			poll, err := newPoller(pair[1])
			if err != nil {
				syscall.Close(pair[0])
				t.Fatal(err)
			}
			defer poll.close()
			f := newFrontend(port)
			defer f.transport.CloseIdleConnections()
			if !f.reserveKind(false) {
				syscall.Close(pair[0])
				t.Fatal("could not reserve pooled socket")
			}
			stale := &eventUpstream{pooled: true}
			stale.ec = &eventConn{fd: pair[0], upstream: stale, reserved: true}
			f.idleCount.Add(1)
			loop := &eventLoop{poll: poll, server: f, backends: f.backends, conns: map[int]*eventConn{pair[0]: stale.ec}, idle: [][]*eventUpstream{{stale}}, now: time.Now()}
			defer func() {
				for _, ec := range loop.conns {
					ec.upstream.client = nil
					loop.closeConn(ec)
				}
				if f.idleCount.Load() != 0 || f.upstreams.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != 0 {
					t.Error("acquire/close leaked reservations")
				}
			}()
			// No event loop is running: the entry must still be pooled when
			// acquire probes it. TCP timing cannot remove it ahead of the test.
			if state == "eof" {
				err = syscall.Shutdown(pair[1], syscall.SHUT_WR)
			} else {
				_, err = syscall.Write(pair[1], []byte("unexpected response bytes"))
			}
			if err != nil {
				t.Fatal(err)
			}
			client := &eventClient{}
			fresh, err := loop.acquire(0, client)
			if err != nil {
				t.Fatal(err)
			}
			if fresh == stale || !stale.ec.closed || stale.ec.reserved || client.up != fresh || fresh.client != client || fresh.ec.closed {
				t.Fatal("stale pooled socket was reused or fresh exchange was not attached")
			}
			if len(loop.idle[0]) != 0 || f.idleCount.Load() != 0 || f.upstreams.Load() != 1 || len(loop.conns) != 1 {
				t.Fatalf("stale acquisition accounting: idle=%d upstreams=%d conns=%d", f.idleCount.Load(), f.upstreams.Load(), len(loop.conns))
			}
		})
	}
}
