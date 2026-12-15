//go:build linux && optimized

package main

import (
	"bufio"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

type admissionIPCRequest struct {
	name, line, newline, extra, host                string
	incomplete, noEnd, health, omitHost, denialOnly bool
	omitInvocation                                  bool
}

func (r admissionIPCRequest) wire(invocation string) string {
	newline := r.newline
	if newline == "" {
		newline = "\r\n"
	}
	raw := r.line + newline
	if !r.omitHost {
		host := r.host
		if host == "" {
			host = "test"
		}
		raw += "Host: " + host + newline
	}
	if !r.omitInvocation {
		raw += "X-Vercel-Internal-Invocation-Id: " + invocation + newline
	}
	raw += "X-Vercel-Internal-Request-Id: 1" + newline + r.extra
	if !r.incomplete {
		raw += newline
	}
	return raw
}

// Stage one complete public header before invoking the real parser. TCP packet
// boundaries must not decide whether a large/LF request is complete at denial.
// The response, socket closure, compatibility transfer and IPC remain real.
func admissionIPCClient(t *testing.T, f *frontend, raw string) (*eventLoop, *eventClient, net.Conn, *bufio.Reader) {
	t.Helper()
	pair, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	configureEventSocket(pair[0], false)
	file := os.NewFile(uintptr(pair[1]), "admission-ipc-public")
	public, err := net.FileConn(file)
	file.Close()
	if err != nil {
		syscall.Close(pair[0])
		t.Fatal(err)
	}
	if err := public.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		public.Close()
		syscall.Close(pair[0])
		t.Fatal(err)
	}
	poll, err := newPoller(pair[0])
	if err != nil {
		public.Close()
		syscall.Close(pair[0])
		t.Fatal(err)
	}
	if !f.reserveKind(true) {
		poll.close()
		public.Close()
		syscall.Close(pair[0])
		t.Fatal("could not reserve staged public client")
	}
	c := &eventClient{remote: "127.0.0.1"}
	if len(raw) > len(c.input) {
		t.Fatal("fixture exceeds public input capacity")
	}
	c.used = copy(c.input[:], raw)
	c.ec = &eventConn{fd: pair[0], client: c, reserved: true, last: time.Now()}
	loop := &eventLoop{poll: poll, server: f, backends: f.backends, conns: map[int]*eventConn{pair[0]: c.ec}, idle: make([][]*eventUpstream, 1), now: time.Now()}
	// Caller closes before stopping the frontend, including on assertion failure.
	t.Cleanup(func() { public.Close(); loop.closeConn(c.ec); poll.close() })
	return loop, c, public, bufio.NewReader(public)
}

func TestCompatibilityAdmissionCompletionOwnership(t *testing.T) {
	requests := []admissionIPCRequest{
		{name: "encoded-path", line: "GET /a%2Fb HTTP/1.1"},
		{name: "encoded-query", line: "GET /plain?q=%2F HTTP/1.1"},
		{name: "missing-invocation-id", line: "GET /a%2Fb HTTP/1.1", omitInvocation: true, noEnd: true},
		{name: "semicolon", line: "GET /a;b HTTP/1.1"},
		{name: "HTTP10", line: "GET /plain HTTP/1.0"},
		{name: "LF", line: "GET /plain HTTP/1.1", newline: "\n"},
		{name: "many-headers", line: "GET /plain HTTP/1.1", extra: strings.Repeat("X-Pad: x\r\n", 150)},
		{name: "absolute-form", line: "GET http://test/plain HTTP/1.1"},
		{name: "oversized-header", line: "GET /plain HTTP/1.1", extra: "X-Pad: " + strings.Repeat("x", 40<<10) + "\r\n"},
		{name: "unsupported-header", line: "GET /plain HTTP/1.1", extra: "Te: trailers\r\n"},
		{name: "health", line: "GET /_vercel/ping HTTP/1.1", noEnd: true, health: true},
		{name: "encoded-health", line: "GET /_vercel/p%69ng HTTP/1.1", noEnd: true, health: true},
		{name: "malformed-escape", line: "GET /bad%zz HTTP/1.1", noEnd: true},
		{name: "duplicate-host", line: "GET /plain HTTP/1.1", extra: "Host: another\r\n", noEnd: true},
		{name: "conflicting-length", line: "POST /plain HTTP/1.1", extra: "Content-Length: 1\r\nContent-Length: 2\r\n", noEnd: true},
		{name: "missing-host", line: "GET /plain HTTP/1.1", omitHost: true, noEnd: true},
		{name: "invalid-host", line: "GET /plain HTTP/1.1", host: "bad host", noEnd: true},
		{name: "absolute-missing-host", line: "GET http://test/plain HTTP/1.1", omitHost: true, noEnd: true},
		{name: "absolute-invalid-host", line: "GET http://test/plain HTTP/1.1", host: "bad host", noEnd: true},
		{name: "invalid-field-name", line: "GET /plain HTTP/1.1", extra: "Bad Name: x\r\n", noEnd: true},
		{name: "invalid-field-value", line: "GET /plain HTTP/1.1", extra: "X-Bad: x\x01y\r\n", noEnd: true},
		{name: "OPTIONS-star", line: "OPTIONS * HTTP/1.1", noEnd: true},
		{name: "HTTP10-missing-host", line: "GET /plain HTTP/1.0", omitHost: true},
		{name: "unsupported-expect", line: "POST /plain HTTP/1.1", extra: "Expect: other\r\nContent-Length: 10\r\n", noEnd: true},
		{name: "expect-continue", line: "POST /plain HTTP/1.1", extra: "Expect: 100-continue\r\nContent-Length: 10\r\n", denialOnly: true},
		{name: "incomplete-LF", line: "GET /plain HTTP/1.1", newline: "\n", incomplete: true, noEnd: true},
		{name: "incomplete-oversized", line: "GET /plain HTTP/1.1", extra: "X-Pad: " + strings.Repeat("x", 40<<10), incomplete: true, noEnd: true},
	}
	for _, mode := range []string{"slots", "buffer", "handoff"} {
		for _, requestCase := range requests {
			if mode == "handoff" && (requestCase.denialOnly || requestCase.noEnd && !requestCase.health) {
				continue
			}
			t.Run(mode+"/"+requestCase.name, func(t *testing.T) {
				var calls atomic.Int32
				address, f, stop := startOptimizedProxyWithState(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					calls.Add(1)
					io.WriteString(w, "application")
				}), "")
				defer stop()
				invocation := t.Name()
				loop, c, public, reader := admissionIPCClient(t, f, requestCase.wire(invocation))
				defer public.Close()
				defer loop.closeConn(c.ec)
				// Occupy counters, rather than creating a load of unrelated live uploads.
				var heldSlow, heldBytes int64
				release := func() {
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
				if mode == "slots" {
					heldSlow = maxSlow
					f.slowCount.Add(heldSlow)
				}
				if mode == "buffer" {
					heldBytes = int64(bufferBudget) - bufferBytes.Load() - streamReservation/2
					bufferBytes.Add(heldBytes)
				}
				loop.beginRequest(c)
				wantCalls := int32(0)
				if mode != "handoff" && requestCase.noEnd {
					assertAdmissionTransportClosed(t, reader)
				} else {
					response, body := scenarioResponse(t, reader, "GET")
					wantStatus, wantBody := 503, ""
					if mode == "handoff" {
						wantStatus, wantBody, wantCalls = 200, "application", 1
						if requestCase.health {
							wantBody, wantCalls = "OK", 0
						}
					}
					if response.StatusCode != wantStatus || string(body) != wantBody || calls.Load() != wantCalls {
						t.Fatalf("response status=%d body=%q app calls=%d; want %d %q %d", response.StatusCode, body, calls.Load(), wantStatus, wantBody, wantCalls)
					}
					if mode != "handoff" {
						if !response.Close {
							t.Error("admission rejection did not advertise closure")
						}
						assertAdmissionTransportClosed(t, reader)
					}
				}
				if calls.Load() != wantCalls {
					t.Fatalf("admission application calls=%d want=%d", calls.Load(), wantCalls)
				}

				public.Close()
				// Successful compatibility exchanges may leave a backend idle in
				// the shared transport. Release it before checking all permits.
				f.transport.CloseIdleConnections()
				waitFor(t, func() bool {
					return f.clients.Load() == 0 && f.slowCount.Load() == heldSlow && bufferBytes.Load() == heldBytes && f.upstreams.Load() == 0
				})
				if requestCase.noEnd {
					assertCompletionIDs(t, invocation)
				} else {
					assertCompletionIDs(t, invocation, 1)
				}
				if f.slowCount.Load() != heldSlow || bufferBytes.Load() != heldBytes || f.upstreams.Load() != 0 {
					t.Fatalf("compatibility attempt leaked: slow=%d bytes=%d upstreams=%d", f.slowCount.Load(), bufferBytes.Load(), f.upstreams.Load())
				}
				release()
				// Verify released permits and lifecycle ownership with another real request.
				client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 3 * time.Second}
				defer client.CloseIdleConnections()
				recovered := request(t, client, address+"/recover", "GET", invocation, 2, nil)
				recoveredBody, err := io.ReadAll(recovered.Body)
				recovered.Body.Close()
				if err != nil || recovered.StatusCode != 200 || string(recoveredBody) != "application" || calls.Load() != wantCalls+1 {
					t.Fatalf("recovery: status=%d body=%q calls=%d err=%v", recovered.StatusCode, recoveredBody, calls.Load(), err)
				}
				if requestCase.noEnd {
					assertCompletionIDs(t, invocation, 2)
				} else {
					assertCompletionIDs(t, invocation, 1, 2)
				}
				stop()
			})
		}
	}
}

// Once a request is active, c.input contains upload/pipeline bytes rather than
// the original request headers. Admission failure must never parse their IDs.
func TestBusyUploadAdmissionDoesNotCaptureBodyContext(t *testing.T) {
	for _, withContext := range []bool{false, true} {
		name := "without-context"
		if withContext {
			name = "original-context"
		}
		t.Run(name, func(t *testing.T) {
			var calls atomic.Int32
			_, f, stop := startOptimizedProxyWithState(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				calls.Add(1)
				io.WriteString(w, "unexpected")
			}), "")
			defer stop()
			originalInvocation, bodyInvocation := t.Name(), t.Name()+"-body"
			raw := (admissionIPCRequest{line: "GET /body-shaped-request HTTP/1.1"}).wire(bodyInvocation)
			raw = strings.Replace(raw, "X-Vercel-Internal-Request-Id: 1", "X-Vercel-Internal-Request-Id: 99", 1)
			loop, c, public, reader := admissionIPCClient(t, f, raw)
			defer public.Close()
			defer loop.closeConn(c.ec)
			c.busy, c.upload, c.bodyRemaining = true, true, int64(len(raw))
			if withContext {
				c.ipc = RequestContext{InvocationID: originalInvocation, RequestID: 1}
			}
			f.slowCount.Add(maxSlow)
			defer f.slowCount.Add(-maxSlow)
			loop.slow(c, nil)
			if withContext {
				response, body := scenarioResponse(t, reader, "POST")
				if response.StatusCode != 503 || len(body) != 0 || !response.Close {
					t.Fatalf("busy rejection: status=%d body=%q close=%t", response.StatusCode, body, response.Close)
				}
			}
			assertAdmissionTransportClosed(t, reader)

			assertCompletionIDs(t, bodyInvocation)
			if withContext {
				assertCompletionIDs(t, originalInvocation, 1)
			} else {
				assertCompletionIDs(t, originalInvocation)
			}
			if calls.Load() != 0 || f.clients.Load() != 0 || bufferBytes.Load() != 0 || f.slowCount.Load() != maxSlow {
				t.Fatalf("busy rejection changed ownership: calls=%d clients=%d bytes=%d slow=%d", calls.Load(), f.clients.Load(), bufferBytes.Load(), f.slowCount.Load())
			}
		})
	}
}

func assertAdmissionTransportClosed(t *testing.T, reader *bufio.Reader) {
	t.Helper()
	b, err := reader.ReadByte()
	var networkError net.Error
	if errors.As(err, &networkError) && networkError.Timeout() {
		t.Fatalf("admission socket stayed open: %v", err)
	}
	if !errors.Is(err, io.EOF) && !proxyTestConnectionReset(err) {
		t.Fatalf("expected transport closure without further HTTP bytes, got byte=%q error=%v", b, err)
	}
}
