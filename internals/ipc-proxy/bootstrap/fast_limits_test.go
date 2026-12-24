//go:build linux && optimized

package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestSocketAdmissionRollsBackAndRecovers(t *testing.T) {
	if socketCount.Load() != 0 || bufferBytes.Load() != 0 {
		t.Fatal("previous exchange leaked a reservation")
	}
	f := newFrontend(1)
	defer f.transport.CloseIdleConnections()
	var held []bool
	defer func() {
		for _, client := range held {
			f.releaseKind(client)
		}
	}()
	for _, client := range []bool{true, false} {
		for i := 0; i < 512; i++ {
			if !f.reserveKind(client) {
				t.Fatalf("reservation %d client=%v failed", i, client)
			}
			held = append(held, client)
		}
		if f.reserveKind(client) {
			t.Fatalf("exceeded per-kind socket limit: client=%v", client)
		}
	}
	if f.reserve() {
		t.Fatal("exceeded total socket limit")
	}
	if socketCount.Load() != maxSockets || bufferBytes.Load() != maxSockets*socketReservation {
		t.Fatal("failed admission leaked accounting")
	}
	for _, client := range held {
		f.releaseKind(client)
	}
	held = nil
	if !f.reserveKind(true) {
		t.Fatal("capacity did not recover")
	}
	f.releaseKind(true)
	if socketCount.Load() != 0 || bufferBytes.Load() != 0 || f.clients.Load() != 0 || f.upstreams.Load() != 0 {
		t.Fatal("accounting did not return to zero")
	}
	heldBytes := int64(bufferBudget)
	bufferBytes.Add(heldBytes)
	defer bufferBytes.Add(-heldBytes)
	if f.reserveKind(true) {
		t.Fatal("admitted socket without buffer budget")
	}
	if f.clients.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != heldBytes {
		t.Fatal("buffer denial leaked a socket reservation")
	}
}

func TestLiveAdmissionLimitsReleaseAndRecover(t *testing.T) {
	for _, limit := range []string{"client-sockets", "fallback-slots", "fallback-buffer"} {
		t.Run(limit, func(t *testing.T) {
			var calls atomic.Int32
			address, f, stop := startOptimizedProxyWithState(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); io.WriteString(w, "ok") }), "")
			defer stop()
			heldClients := 0
			heldSlow := int64(0)
			heldBytes := int64(0)
			release := func() {
				for heldClients > 0 {
					f.releaseKind(true)
					heldClients--
				}
				if heldSlow != 0 {
					f.slowCount.Add(-heldSlow)
					heldSlow = 0
				}
				if heldBytes != 0 {
					bufferBytes.Add(-heldBytes)
					heldBytes = 0
				}
			}
			defer release()
			if limit == "client-sockets" {
				// Occupy permits through the real admission API, without requiring twice
				// the production FD limit for client and server ends in one test process.
				for i := 0; i < 512; i++ {
					if !f.reserveKind(true) {
						t.Fatal("could not occupy client permits")
					}
					heldClients++
				}
			}
			c, err := net.Dial("tcp", strings.TrimPrefix(address, "http://"))
			if err != nil {
				t.Fatal(err)
			}
			defer c.Close()
			c.SetDeadline(time.Now().Add(3 * time.Second))
			inv := t.Name()
			if limit == "client-sockets" {
				io.WriteString(c, "GET / HTTP/1.1\r\nHost: test\r\n\r\n")
				if _, err = c.Read(make([]byte, 1)); err == nil {
					t.Fatal("socket limit did not close excess connection")
				}
				if timeout, ok := err.(net.Error); ok && timeout.Timeout() {
					t.Fatalf("excess connection was left open: %v", err)
				}
				if f.clients.Load() != 512 {
					t.Fatal("denied connection changed permit count")
				}
			} else {
				waitFor(t, func() bool { return f.clients.Load() == 1 })
				if limit == "fallback-slots" {
					heldSlow = maxSlow
					f.slowCount.Add(heldSlow)
				} else {
					heldBytes = int64(bufferBudget) - bufferBytes.Load() - streamReservation/2
					bufferBytes.Add(heldBytes)
				}
				fmt.Fprintf(c, "GET /fallback HTTP/1.1\r\nHost: test\r\nTe: trailers\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", inv)
				response, err := http.ReadResponse(bufio.NewReader(c), nil)
				if err != nil {
					t.Fatal(err)
				}
				io.Copy(io.Discard, response.Body)
				response.Body.Close()
				if response.StatusCode != 503 {
					t.Fatalf("limit returned %d", response.StatusCode)
				}
				assertCompletionIDs(t, inv, 1)
				waitFor(t, func() bool { return f.clients.Load() == 0 })
				if f.slowCount.Load() != heldSlow || bufferBytes.Load() != heldBytes || f.upstreams.Load() != 0 {
					t.Fatalf("denial leaked: slow=%d buffer=%d upstream=%d", f.slowCount.Load(), bufferBytes.Load(), f.upstreams.Load())
				}
			}
			if calls.Load() != 0 {
				t.Fatal("denied request reached application")
			}
			release()
			client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 3 * time.Second}
			defer client.CloseIdleConnections()
			response := request(t, client, address+"/recover", "GET", inv, 2, nil)
			body, err := io.ReadAll(response.Body)
			response.Body.Close()
			if err != nil || string(body) != "ok" || calls.Load() != 1 {
				t.Fatalf("capacity did not recover: %q %v calls=%d", body, err, calls.Load())
			}
			if limit == "client-sockets" {
				assertCompletionIDs(t, inv, 2)
			} else {
				assertCompletionIDs(t, inv, 1, 2)
			}
		})
	}
}

func TestDialFailureAndConcurrentCloseReleaseReservations(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	f := newFrontend(port)
	defer f.transport.CloseIdleConnections()
	if c, err := f.dial(context.Background(), "tcp", ""); err == nil {
		c.Close()
		t.Fatal("closed backend unexpectedly accepted connection")
	}
	if f.upstreams.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != 0 {
		t.Fatal("dial failure leaked reservations")
	}
	a, b := net.Pipe()
	defer b.Close()
	if !f.reserveKind(false) {
		t.Fatal("reservation did not recover after failed dial")
	}
	c := &reservedConn{Conn: a, release: func() { f.releaseKind(false) }}
	var wg sync.WaitGroup
	for i := 0; i < 16; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); c.Close() }()
	}
	wg.Wait()
	if f.upstreams.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != 0 {
		t.Fatal("concurrent close did not release exactly once")
	}
}

func TestSocketTransferFailuresReleaseAllReservations(t *testing.T) {
	for _, failed := range []string{"upstream", "client"} {
		t.Run(failed, func(t *testing.T) {
			resetIPC(t)
			// A deliberately invalid descriptor tests dup/transfer failures without
			// changing the process-wide FD limit or racing other tests' descriptors.
			const invalidFD = 1 << 29
			pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer syscall.Close(pair[1])
			poll, err := newPoller(pair[1])
			if err != nil {
				t.Fatal(err)
			}
			defer poll.close()
			f := newFrontend(1)
			defer f.transport.CloseIdleConnections()
			if !f.reserveKind(true) || !f.reserveKind(false) {
				t.Fatal("could not reserve transfer sockets")
			}
			client := &eventClient{ipc: RequestContext{InvocationID: t.Name(), RequestID: 1}, request: []byte("GET / HTTP/1.1\r\nHost: test\r\n\r\n")}
			upstream := &eventUpstream{client: client}
			client.up = upstream
			clientFD, upstreamFD := pair[0], invalidFD
			if failed == "client" {
				clientFD, upstreamFD = invalidFD, pair[0]
			}
			client.ec = &eventConn{fd: clientFD, client: client, reserved: true}
			upstream.ec = &eventConn{fd: upstreamFD, upstream: upstream, reserved: true}
			loop := &eventLoop{poll: poll, server: f, conns: map[int]*eventConn{clientFD: client.ec, upstreamFD: upstream.ec}, idle: make([][]*eventUpstream, 1)}
			loop.slow(client, upstream)
			if len(loop.conns) != 0 || f.clients.Load() != 0 || f.upstreams.Load() != 0 || f.slowCount.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != 0 {
				t.Fatalf("failed %s transfer leaked: conns=%d clients=%d upstreams=%d slow=%d sockets=%d bytes=%d", failed, len(loop.conns), f.clients.Load(), f.upstreams.Load(), f.slowCount.Load(), socketCount.Load(), bufferBytes.Load())
			}
			assertCompletionIDs(t, t.Name(), 1)
			if !f.reserveKind(true) {
				t.Fatal("capacity did not recover after transfer failure")
			}
			f.releaseKind(true)
		})
	}
}
