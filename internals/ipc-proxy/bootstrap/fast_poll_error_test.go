//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// Peek without consuming response bytes or SO_ERROR: the reactor must see both
// the queued wire response and the reset when it dispatches its first event.
func waitPollErrorBytes(t *testing.T, fd int, wire string) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	buffer := make([]byte, len(wire))
	for time.Now().Before(deadline) {
		n, _, err := syscall.Recvfrom(fd, buffer, syscall.MSG_PEEK|syscall.MSG_DONTWAIT)
		if n == len(wire) && bytes.Equal(buffer[:n], []byte(wire)) {
			return
		}
		if err != nil && !wouldBlock(err) && err != syscall.EINTR {
			t.Fatal(err)
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("response bytes did not reach backend socket before reset")
}

func waitCombinedPollError(t *testing.T, x *reuseRetryFixture, upstream *eventUpstream) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		events, err := x.loop.poll.wait()
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		for _, event := range events {
			if event.fd == upstream.ec.fd && event.tag == &upstream.ec.tag && event.read && event.failed {
				return
			}
		}
	}
	t.Fatal("backend did not report readable data together with EPOLLERR")
}

func TestBackendPollErrorPreservesQueuedResponse(t *testing.T) {
	for _, reused := range []bool{false, true} {
		for _, kind := range []string{"fixed", "chunked", "partial-header", "partial-body", "backpressure"} {
			t.Run(fmt.Sprintf("reused=%t/%s", reused, kind), func(t *testing.T) {
				accepted := make(chan net.Conn, 4)
				var calls atomic.Int32
				x := newReuseRetryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if calls.Add(1) != 1 {
						// Answer an erroneous retry so the regression fails on
						// its response/call assertions instead of a read timeout.
						http.Error(w, "unexpected request replay", http.StatusBadGateway)
						return
					}
					conn, _, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					select {
					case accepted <- conn:
					default:
						conn.Close()
					}
				}))
				// The fixture's Unix socket is only a pool seed. Use a real production
				// TCP dial here so Linux can deliver an actual reset plus queued data.
				x.loop.closeConn(x.pooled.ec)
				x.peer.Close()
				t.Cleanup(func() {
					for {
						select {
						case conn := <-accepted:
							conn.Close()
						default:
							return
						}
					}
				})
				scenarioWrite(t, x.public, reuseRetryRequest("GET", "/first", t.Name(), 1, "", !reused))
				x.loop.readClient(x.client)
				upstream := x.client.up
				if upstream == nil {
					t.Fatal("fresh request did not dial backend")
				}
				deadline := time.Now().Add(5 * time.Second)
				for upstream.connecting && time.Now().Before(deadline) {
					events, err := x.loop.poll.wait()
					if err != nil {
						t.Fatal(err)
					}
					for _, event := range events {
						if event.fd == upstream.ec.fd && event.write {
							x.loop.flushUpstream(upstream)
						}
					}
				}
				if upstream.connecting {
					t.Fatal("fresh backend did not connect")
				}
				var peer net.Conn
				select {
				case peer = <-accepted:
				case <-time.After(5 * time.Second):
					t.Fatal("backend did not receive initial request")
				}
				x.peer = peer
				peer.SetDeadline(time.Now().Add(8 * time.Second))
				reader := bufio.NewReader(x.public)
				id := uint64(1)
				if reused {
					const prime = "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"
					scenarioWrite(t, peer, prime)
					waitPollErrorBytes(t, upstream.ec.fd, prime)
					x.loop.readUpstream(upstream)
					response, body := scenarioResponse(t, reader, "GET")
					if response.StatusCode != 200 || string(body) != "ok" || !upstream.pooled {
						t.Fatal("priming exchange did not pool TCP socket")
					}
					x.pooled = upstream
					x.begin(t, reuseRetryRequest("GET", "/first", t.Name(), 2, "", true))
					x.observeRequest(t, "GET", "")
					id = 2
				}
				payload := "queued response"
				if kind == "backpressure" {
					payload = string(bytes.Repeat([]byte("x"), 64<<10))
					if err := syscall.SetsockoptInt(x.client.ec.fd, syscall.SOL_SOCKET, syscall.SO_SNDBUF, 4096); err != nil {
						t.Fatal(err)
					}
				}
				wire := fmt.Sprintf("HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s", len(payload), payload)
				switch kind {
				case "chunked":
					wire = fmt.Sprintf("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n%x\r\n%s\r\n0\r\n\r\n", len(payload), payload)
				case "partial-header":
					wire = "HTTP/1.1 200"
				case "partial-body":
					wire = "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\npartial"
				}
				scenarioWrite(t, peer, wire)
				waitPollErrorBytes(t, upstream.ec.fd, wire)
				if err := peer.(*net.TCPConn).SetLinger(0); err != nil {
					t.Fatal(err)
				}
				if err := peer.Close(); err != nil {
					t.Fatal(err)
				}
				waitCombinedPollError(t, x, upstream)
				if kind == "backpressure" {
					// Establish blocked public output before dispatching the terminal event.
					// The remaining response must survive until the public reader resumes.
					x.loop.readUpstream(upstream)
					if len(x.client.pending) == 0 || x.client.ec.closed {
						t.Fatal("response did not encounter public backpressure")
					}
				}
				x.run()
				response, err := http.ReadResponse(reader, nil)
				if err != nil {
					t.Fatal(err)
				}
				body, bodyErr := io.ReadAll(response.Body)
				response.Body.Close()
				switch kind {
				case "partial-header":
					if response.StatusCode != 502 || bodyErr != nil {
						t.Fatalf("partial headers: status=%d error=%v", response.StatusCode, bodyErr)
					}
				case "partial-body":
					if response.StatusCode != 200 || string(body) != "partial" || bodyErr != io.ErrUnexpectedEOF {
						t.Fatalf("partial body: status=%d body=%q error=%v", response.StatusCode, body, bodyErr)
					}
				default:
					if response.StatusCode != 200 || string(body) != payload || bodyErr != nil {
						t.Fatalf("queued response: status=%d bytes=%d error=%v", response.StatusCode, len(body), bodyErr)
					}
				}
				if reused {
					assertCompletionIDs(t, t.Name(), 1, id)
				} else {
					assertCompletionIDs(t, t.Name(), id)
				}
				if calls.Load() != 1 {
					t.Fatalf("response reset replayed request: fresh backend calls=%d", calls.Load())
				}
			})
		}
	}
}
