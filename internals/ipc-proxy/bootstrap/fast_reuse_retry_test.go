//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

// Seed one healthy pooled socket, without running the poller until after the
// controlled fault. Requests still enter through the public socket and the real
// parser: tests never assign retry eligibility or replace production functions.
type reuseRetryFixture struct {
	loop     *eventLoop
	client   *eventClient
	pooled   *eventUpstream
	public   net.Conn
	peer     net.Conn
	listener int
	done     chan error
}

func reuseRetryPair(t *testing.T) (int, net.Conn) {
	t.Helper()
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	configureEventSocket(pair[0], false)
	file := os.NewFile(uintptr(pair[1]), "reuse-retry-peer")
	peer, err := net.FileConn(file)
	file.Close()
	if err != nil {
		syscall.Close(pair[0])
		t.Fatal(err)
	}
	if err := peer.SetDeadline(time.Now().Add(8 * time.Second)); err != nil {
		peer.Close()
		syscall.Close(pair[0])
		t.Fatal(err)
	}
	return pair[0], peer
}

func newReuseRetryFixture(t *testing.T, handler http.Handler) *reuseRetryFixture {
	t.Helper()
	resetIPC(t)
	backend := httptest.NewServer(handler)
	t.Cleanup(backend.Close)
	_, portText, err := net.SplitHostPort(backend.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	f := newFrontend(port)
	x := &reuseRetryFixture{listener: -1}
	x.loop = &eventLoop{server: f, backends: f.backends, conns: make(map[int]*eventConn), idle: make([][]*eventUpstream, 1), now: time.Now()}
	t.Cleanup(func() {
		if x.public != nil {
			x.public.Close()
		}
		if x.peer != nil {
			x.peer.Close()
		}
		f.beginDrain()
		if x.done != nil {
			select {
			case err := <-x.done:
				if err != nil {
					t.Error(err)
				}
			case <-time.After(5 * time.Second):
				t.Error("retry reactor did not drain")
			}
		} else {
			for _, conn := range x.loop.conns {
				x.loop.closeConn(conn)
			}
			if x.loop.poll != nil {
				x.loop.poll.close()
			}
		}
		if x.listener >= 0 {
			syscall.Close(x.listener)
		}
		f.transport.CloseIdleConnections()
		if f.clients.Load() != 0 || f.upstreams.Load() != 0 || f.idleCount.Load() != 0 || f.slowCount.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != 0 {
			t.Errorf("retry fixture leaked reservations: clients=%d upstreams=%d idle=%d slow=%d sockets=%d bytes=%d", f.clients.Load(), f.upstreams.Load(), f.idleCount.Load(), f.slowCount.Load(), socketCount.Load(), bufferBytes.Load())
		}
	})
	x.listener, err = syscall.Socket(syscall.AF_INET, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	configureEventSocket(x.listener, true)
	if err := syscall.Bind(x.listener, &syscall.SockaddrInet4{Addr: [4]byte{127, 0, 0, 1}}); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Listen(x.listener, 8); err != nil {
		t.Fatal(err)
	}
	x.loop.listener = x.listener
	x.loop.poll, err = newPoller(x.listener)
	if err != nil {
		t.Fatal(err)
	}
	publicFD, public := reuseRetryPair(t)
	x.public = public
	if !f.reserveKind(true) {
		syscall.Close(publicFD)
		t.Fatal("could not reserve public socket")
	}
	x.client = &eventClient{remote: "127.0.0.1"}
	x.client.ec = &eventConn{fd: publicFD, client: x.client, reserved: true, last: x.loop.now}
	x.loop.conns[publicFD] = x.client.ec
	x.loop.watch(x.client.ec, readEvent, true)
	pooledFD, peer := reuseRetryPair(t)
	x.peer = peer
	if !f.reserveKind(false) {
		syscall.Close(pooledFD)
		t.Fatal("could not reserve pooled socket")
	}
	x.pooled = &eventUpstream{pooled: true}
	x.pooled.ec = &eventConn{fd: pooledFD, upstream: x.pooled, reserved: true, last: x.loop.now}
	x.loop.conns[pooledFD] = x.pooled.ec
	x.loop.idle[0] = []*eventUpstream{x.pooled}
	f.idleCount.Add(1)
	x.loop.watch(x.pooled.ec, readEvent, true)
	return x
}

func reuseRetryRequest(method, path, invocation string, id int, body string, close bool) string {
	connection := ""
	if close {
		connection = "Connection: close\r\n"
	}
	return fmt.Sprintf("%s %s HTTP/1.1\r\nHost: incoming.example\r\nX-Forwarded-Host: app.example\r\nX-Public: retained\r\nX-Vercel-Internal-Secret: removed\r\nContent-Length: %d\r\n%sX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: %d\r\n\r\n%s", method, path, len(body), connection, invocation, id, body)
}

func (x *reuseRetryFixture) begin(t *testing.T, wire string) {
	t.Helper()
	scenarioWrite(t, x.public, wire)
	x.loop.readClient(x.client)
	if x.client.up != x.pooled || x.pooled.client != x.client || x.pooled.pooled || x.pooled.ec.closed || x.loop.server.idleCount.Load() != 0 {
		t.Fatal("request did not acquire the exact healthy pooled socket before the fault")
	}
}

func (x *reuseRetryFixture) observeRequest(t *testing.T, method, body string) {
	t.Helper()
	r, err := http.ReadRequest(bufio.NewReader(x.peer))
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(r.Body)
	r.Body.Close()
	if err != nil || r.Method != method || r.URL.Path != "/first" || r.Host != "app.example" || string(got) != body || r.Header.Get("X-Public") != "retained" || r.Header.Get("X-Vercel-Internal-Secret") != "" {
		t.Fatalf("pooled request: method=%s target=%s host=%q body=%q headers=%v error=%v", r.Method, r.URL, r.Host, got, r.Header, err)
	}
}

func (x *reuseRetryFixture) eof(t *testing.T) {
	t.Helper()
	if err := x.peer.(*net.UnixConn).CloseWrite(); err != nil {
		t.Fatal(err)
	}
	x.loop.readUpstream(x.pooled)
	if !x.pooled.ec.closed || x.pooled.ec.reserved {
		t.Fatal("failed pooled socket was not closed and released")
	}
}

func (x *reuseRetryFixture) run() {
	x.done = make(chan error, 1)
	go func() { x.done <- x.loop.run() }()
}

func fillReuseRetrySocket(t *testing.T, fd int) {
	t.Helper()
	if err := syscall.SetsockoptInt(fd, syscall.SOL_SOCKET, syscall.SO_SNDBUF, 4096); err != nil {
		t.Fatal(err)
	}
	filler := bytes.Repeat([]byte("p"), 4096)
	for i := 0; i < 1024; i++ {
		_, err := syscall.Write(fd, filler)
		if wouldBlock(err) {
			return
		}
		if err != nil && err != syscall.EINTR {
			t.Fatal(err)
		}
	}
	t.Fatal("could not fill pooled send buffer to EAGAIN")
}

func TestReusedConnectionRetriesSafeRequestsAfterProbe(t *testing.T) {
	for _, fault := range []string{"read-eof", "write-error"} {
		for _, method := range []string{"GET", "HEAD", "OPTIONS", "TRACE"} {
			t.Run(fault+"/"+method, func(t *testing.T) {
				var calls atomic.Int32
				x := newReuseRetryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					calls.Add(1)
					if r.Method != method || r.URL.Path != "/first" || r.Host != "app.example" || r.Header.Get("X-Public") != "retained" || r.Header.Get("X-Vercel-Internal-Secret") != "" {
						t.Errorf("retried request metadata: %s %s %q %v", r.Method, r.URL, r.Host, r.Header)
					}
					w.Header().Set("Content-Length", "2")
					w.Header().Set("X-Retried", "yes")
					io.WriteString(w, "ok")
				}))
				if fault == "write-error" {
					fillReuseRetrySocket(t, x.pooled.ec.fd)
				}
				x.begin(t, reuseRetryRequest(method, "/first", t.Name(), 1, "", true))
				if fault == "read-eof" {
					x.observeRequest(t, method, "")
					x.eof(t)
				} else {
					if len(x.pooled.tx) == 0 {
						t.Fatal("request headers were not held by pooled-socket backpressure")
					}
					x.peer.Close()
					x.loop.flushUpstream(x.pooled)
					if !x.pooled.ec.closed || x.pooled.ec.reserved {
						t.Fatal("write-failed pooled socket was not released")
					}
				}
				x.run()
				response, body := scenarioResponse(t, bufio.NewReader(x.public), method)
				want := "ok"
				if method == "HEAD" {
					want = ""
				}
				if response.StatusCode != 200 || string(body) != want || response.ContentLength != 2 || response.Header.Get("X-Retried") != "yes" || !response.Close || calls.Load() != 1 {
					t.Fatalf("safe retry: status=%d body=%q length=%d headers=%v calls=%d", response.StatusCode, body, response.ContentLength, response.Header, calls.Load())
				}
				assertCompletionIDs(t, t.Name(), 1)
			})
		}
	}
}

func TestReusedConnectionRetryPreservesPipelinedRequest(t *testing.T) {
	var mu sync.Mutex
	paths := make(map[string]int)
	x := newReuseRetryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		paths[r.URL.Path]++
		mu.Unlock()
		io.WriteString(w, r.URL.Path)
	}))
	wire := reuseRetryRequest("GET", "/first", t.Name(), 1, "", false) + reuseRetryRequest("GET", "/second", t.Name(), 2, "", true)
	x.begin(t, wire)
	// Gather any remaining public bytes before the fault, so this specifically
	// checks preservation of a request already buffered behind the active one.
	x.loop.readClient(x.client)
	if !bytes.Contains(x.client.input[:x.client.used], []byte("GET /second HTTP/1.1")) {
		t.Fatal("pipelined request was not buffered before retry")
	}
	x.observeRequest(t, "GET", "")
	x.eof(t)
	x.run()
	reader := bufio.NewReader(x.public)
	for i, want := range []string{"/first", "/second"} {
		response, body := scenarioResponse(t, reader, "GET")
		if response.StatusCode != 200 || string(body) != want || response.Close != (i == 1) {
			t.Fatalf("pipeline %d: status=%d body=%q close=%v", i, response.StatusCode, body, response.Close)
		}
	}
	assertCompletionIDs(t, t.Name(), 1, 2)
	mu.Lock()
	defer mu.Unlock()
	if len(paths) != 2 || paths["/first"] != 1 || paths["/second"] != 1 {
		t.Fatalf("retried pipeline replayed or lost a request: %v", paths)
	}
}

func TestReusedConnectionDoesNotRetryMutationsOrBodies(t *testing.T) {
	for _, tc := range []struct{ method, body string }{{"POST", ""}, {"POST", "mutation\x00\xff"}, {"GET", "body"}} {
		t.Run(tc.method+"/"+strconv.Itoa(len(tc.body)), func(t *testing.T) {
			var calls atomic.Int32
			x := newReuseRetryFixture(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
			x.begin(t, reuseRetryRequest(tc.method, "/first", t.Name(), 1, tc.body, true))
			x.observeRequest(t, tc.method, tc.body)
			x.eof(t)
			x.run()
			response, _ := scenarioResponse(t, bufio.NewReader(x.public), tc.method)
			if response.StatusCode != 502 || calls.Load() != 0 {
				t.Fatalf("unsafe replay: status=%d fresh backend calls=%d", response.StatusCode, calls.Load())
			}
			assertCompletionIDs(t, t.Name(), 1)
		})
	}
}

func TestReusedConnectionFreshReplacementFailureIsNotRetried(t *testing.T) {
	var calls atomic.Int32
	x := newReuseRetryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		c, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		c.Close()
	}))
	x.begin(t, reuseRetryRequest("GET", "/first", t.Name(), 1, "", true))
	x.observeRequest(t, "GET", "")
	x.eof(t)
	x.run()
	response, _ := scenarioResponse(t, bufio.NewReader(x.public), "GET")
	if response.StatusCode != 502 || calls.Load() != 1 {
		t.Fatalf("fresh replacement retried: status=%d backend calls=%d", response.StatusCode, calls.Load())
	}
	assertCompletionIDs(t, t.Name(), 1)
}

func TestReusedConnectionDoesNotRetryAfterResponseOrDuringDrain(t *testing.T) {
	for _, stage := range []string{"partial-header", "informational", "final-prefix", "draining"} {
		t.Run(stage, func(t *testing.T) {
			var calls atomic.Int32
			x := newReuseRetryFixture(t, http.HandlerFunc(func(http.ResponseWriter, *http.Request) { calls.Add(1) }))
			x.begin(t, reuseRetryRequest("GET", "/first", t.Name(), 1, "", true))
			x.observeRequest(t, "GET", "")
			switch stage {
			case "partial-header":
				scenarioWrite(t, x.peer, "HTTP/1.1 200")
				x.loop.readUpstream(x.pooled)
				if x.pooled.used == 0 {
					t.Fatal("partial response header was not consumed before EOF")
				}
			case "informational":
				scenarioWrite(t, x.peer, "HTTP/1.1 103 Early Hints\r\nLink: </asset>; rel=preload\r\n\r\n")
				x.loop.readUpstream(x.pooled)
			case "final-prefix":
				scenarioWrite(t, x.peer, "HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nx")
				x.loop.readUpstream(x.pooled)
			case "draining":
				x.loop.server.draining.Store(true)
			}
			x.eof(t)
			x.run()
			reader := bufio.NewReader(x.public)
			if stage == "informational" {
				response, body := scenarioResponse(t, reader, "GET")
				if response.StatusCode != 103 || len(body) != 0 || response.Header.Get("Link") != "</asset>; rel=preload" {
					t.Fatalf("informational response changed: %d %q %v", response.StatusCode, body, response.Header)
				}
			}
			if stage == "final-prefix" {
				response, err := http.ReadResponse(reader, nil)
				if err != nil {
					t.Fatal(err)
				}
				body, err := io.ReadAll(response.Body)
				response.Body.Close()
				if response.StatusCode != 200 || string(body) != "x" || err != io.ErrUnexpectedEOF {
					t.Fatalf("committed response not aborted: status=%d body=%q error=%v", response.StatusCode, body, err)
				}
			} else {
				response, _ := scenarioResponse(t, reader, "GET")
				if response.StatusCode != 502 {
					t.Fatalf("response before EOF was replayed: status=%d", response.StatusCode)
				}
			}
			assertCompletionIDs(t, t.Name(), 1)
			if calls.Load() != 0 {
				t.Fatalf("request reached fresh backend after %s: calls=%d", stage, calls.Load())
			}
		})
	}
}

func TestFreshConnectionFailureIsNotRetried(t *testing.T) {
	var calls atomic.Int32
	x := newReuseRetryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		c, _, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		c.Close()
	}))
	// Remove the seeded idle connection before parsing: the request is eligible
	// by method/body, but this first dial must not acquire a reuse retry budget.
	x.loop.closeConn(x.pooled.ec)
	scenarioWrite(t, x.public, reuseRetryRequest("GET", "/first", t.Name(), 1, "", true))
	x.loop.readClient(x.client)
	if x.client.up == nil || x.client.up == x.pooled {
		t.Fatal("request did not start on a fresh connection")
	}
	x.run()
	response, _ := scenarioResponse(t, bufio.NewReader(x.public), "GET")
	if response.StatusCode != 502 || calls.Load() != 1 {
		t.Fatalf("initial fresh connection retried: status=%d backend calls=%d", response.StatusCode, calls.Load())
	}
	assertCompletionIDs(t, t.Name(), 1)
}
