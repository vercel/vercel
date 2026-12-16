//go:build linux && optimized && go1.25

package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Go 1.25 added half-close propagation for upgraded ReverseProxy connections.
// Exercise both copy directions: the client may finish before its reply, and
// the backend may finish sending while it still needs the client's upload.
func TestUpgradeHalfClosePreservesBothDirections(t *testing.T) {
	for _, direction := range []string{"client-fin", "backend-fin"} {
		t.Run(direction, func(t *testing.T) {
			const early = "buffered upgraded bytes\x00\xff"
			const late = "bytes after backend FIN"
			const greeting = "backend greeting"
			reply := strings.Repeat("backend reply\x00", 1024)
			type observation struct {
				body string
				err  error
			}
			received := map[string]chan observation{
				"/original":              make(chan observation, 1),
				"/experimental":          make(chan observation, 1),
				"/experimental-buffered": make(chan observation, 1),
			}
			handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				result := received[r.URL.Path]
				conn, buffer, err := w.(http.Hijacker).Hijack()
				if err != nil {
					result <- observation{err: err}
					return
				}
				defer conn.Close()
				conn.SetDeadline(time.Now().Add(5 * time.Second))
				io.WriteString(buffer, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: half-close\r\n\r\n")
				if direction == "backend-fin" {
					io.WriteString(buffer, greeting)
				}
				if err := buffer.Flush(); err != nil {
					result <- observation{err: err}
					return
				}
				if direction == "backend-fin" {
					if err := conn.(*net.TCPConn).CloseWrite(); err != nil {
						result <- observation{err: err}
						return
					}
				}
				body, err := io.ReadAll(buffer)
				if err == nil && direction == "client-fin" {
					_, err = io.WriteString(conn, reply)
					if err == nil {
						err = conn.(*net.TCPConn).CloseWrite()
					}
				}
				result <- observation{string(body), err}
			})
			backend := httptest.NewServer(handler)
			defer backend.Close()
			_, portText, err := net.SplitHostPort(backend.Listener.Addr().String())
			if err != nil {
				t.Fatal(err)
			}
			port, err := strconv.Atoi(portText)
			if err != nil {
				t.Fatal(err)
			}
			original := httptest.NewServer(newProxyHandler(port, "", nil))
			defer original.Close()
			optimized, stop := startOptimizedProxy(t, handler)
			defer stop()
			// Compare ordinary tunnel data after 101, then exercise bytes sent
			// with the handshake separately: the original handler's raw reader
			// does not preserve those HTTP-server-buffered bytes.
			for _, arm := range []struct {
				name, address string
				buffered      bool
			}{{"original", original.URL, false}, {"experimental", optimized, false}, {"experimental-buffered", optimized, true}} {
				t.Run(arm.name, func(t *testing.T) {
					conn, reader := scenarioConn(t, arm.address)
					defer conn.Close()
					inv := t.Name()
					initial := ""
					if arm.buffered {
						initial = early
					}
					scenarioWrite(t, conn, fmt.Sprintf("GET /%s HTTP/1.1\r\nHost: test\r\nConnection: Upgrade\r\nUpgrade: half-close\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n%s", arm.name, inv, initial))
					response, err := http.ReadResponse(reader, nil)
					if err != nil {
						t.Fatal(err)
					}
					if response.StatusCode != http.StatusSwitchingProtocols {
						t.Fatalf("upgrade status=%d", response.StatusCode)
					}
					if !arm.buffered {
						scenarioWrite(t, conn, early)
					}
					assertCompletionIDs(t, inv, 1)
					if direction == "client-fin" {
						if err := conn.(*net.TCPConn).CloseWrite(); err != nil {
							t.Fatal(err)
						}
					}
					body, err := io.ReadAll(reader)
					wantReply := reply
					wantBody := early
					if direction == "backend-fin" {
						wantReply = greeting
						wantBody += late
					}
					if err != nil || string(body) != wantReply {
						t.Fatalf("reply after half-close: bytes=%d want=%d error=%v", len(body), len(wantReply), err)
					}
					if direction == "backend-fin" {
						scenarioWrite(t, conn, late)
						if err := conn.(*net.TCPConn).CloseWrite(); err != nil {
							t.Fatal(err)
						}
					}
					select {
					case got := <-received["/"+arm.name]:
						if got.err != nil || got.body != wantBody {
							t.Fatalf("backend upload=%q want=%q error=%v", got.body, wantBody, got.err)
						}
					case <-time.After(5 * time.Second):
						t.Fatal("backend did not receive the client's FIN")
					}
					assertCompletionIDs(t, inv, 1)
				})
			}
		})
	}
}
