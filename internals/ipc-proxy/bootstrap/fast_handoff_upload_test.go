//go:build linux && optimized

package main

import (
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
)

// Each response is valid for net/http but requires a reactor response handoff.
func handoffUploadResponse(kind string) string {
	switch kind {
	case "LF":
		return "HTTP/1.1 413 Rejected\nContent-Length: 2\n\nok"
	case "HTTP10":
		return "HTTP/1.0 413 Rejected\r\nContent-Length: 2\r\n\r\nok"
	default:
		return "HTTP/1.1 413 Rejected\r\nX-Pad: " + strings.Repeat("x", 40<<10) + "\r\nContent-Length: 2\r\n\r\nok"
	}
}

func TestEarlyResponseHandoffClosesUnfinishedUpload(t *testing.T) {
	for _, kind := range []string{"LF", "HTTP10", "oversized"} {
		t.Run(kind, func(t *testing.T) {
			var calls atomic.Int32
			address, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls.Add(1)
				var first [1]byte
				if _, err := io.ReadFull(r.Body, first[:]); err != nil || first[0] != 'u' {
					t.Errorf("first upload byte %q: %v", first, err)
					return
				}
				conn, buffer, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.Close()
				if _, err = io.WriteString(buffer, handoffUploadResponse(kind)); err == nil {
					err = buffer.Flush()
				}
				if err != nil {
					t.Error(err)
				}
			}))
			defer stop()
			c, reader := scenarioConn(t, address)
			defer c.Close()
			invocation := t.Name()
			// This request-shaped string is part of the declared upload, never a second
			// HTTP request. Send it after the early response makes handoff deterministic.
			injected := fmt.Sprintf("GET /injected HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 2\r\n\r\n", invocation)
			scenarioWrite(t, c, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: %d\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu", 1+len(injected), invocation))
			response, body := scenarioResponse(t, reader, "POST")
			if response.StatusCode != 413 || string(body) != "ok" {
				t.Fatalf("early response: status=%d body=%q", response.StatusCode, body)
			}
			// A closed socket may reject this write immediately; either outcome is valid.
			_, _ = io.WriteString(c, injected)
			_, err := reader.ReadByte()
			var networkError net.Error
			if errors.As(err, &networkError) && networkError.Timeout() {
				t.Fatalf("public connection remained open: %v", err)
			}
			if !errors.Is(err, io.EOF) && !proxyTestConnectionReset(err) {
				t.Fatalf("expected closed public connection, got %v", err)
			}
			if !response.Close {
				t.Error("early handoff did not advertise Connection: close")
			}
			assertCompletionIDs(t, invocation, 1)
			stop()
			if calls.Load() != 1 {
				t.Fatalf("unfinished upload caused %d application requests", calls.Load())
			}
		})
	}
}

func TestCompleteUploadResponseHandoffPreservesKeepAlive(t *testing.T) {
	for _, kind := range []string{"LF", "HTTP10", "oversized"} {
		t.Run(kind, func(t *testing.T) {
			var calls atomic.Int32
			address, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				call := calls.Add(1)
				body, err := io.ReadAll(r.Body)
				if err != nil || call == 1 && string(body) != "complete upload" || call == 2 && (r.Method != "GET" || r.URL.Path != "/next" || len(body) != 0) {
					t.Errorf("application request %d: %s %s body=%q error=%v", call, r.Method, r.URL.Path, body, err)
				}
				conn, buffer, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.Close()
				if _, err = io.WriteString(buffer, handoffUploadResponse(kind)); err == nil {
					err = buffer.Flush()
				}
				if err != nil {
					t.Error(err)
				}
			}))
			defer stop()
			c, reader := scenarioConn(t, address)
			defer c.Close()
			invocation := t.Name()
			scenarioWrite(t, c, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 15\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\ncomplete upload", invocation))
			first, body := scenarioResponse(t, reader, "POST")
			if first.StatusCode != 413 || string(body) != "ok" || first.Close {
				t.Fatalf("completed upload response: status=%d body=%q close=%t", first.StatusCode, body, first.Close)
			}
			scenarioWrite(t, c, fmt.Sprintf("GET /next HTTP/1.1\r\nHost: test\r\nConnection: close\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 2\r\n\r\n", invocation))
			second, body := scenarioResponse(t, reader, "GET")
			if second.StatusCode != 413 || string(body) != "ok" {
				t.Fatalf("next response: status=%d body=%q", second.StatusCode, body)
			}
			assertCompletionIDs(t, invocation, 1, 2)
			stop()
			if calls.Load() != 2 {
				t.Fatalf("complete upload was replayed or next request lost: calls=%d", calls.Load())
			}
		})
	}
}
