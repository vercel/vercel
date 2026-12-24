//go:build linux && optimized

package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// Compare the complete public exchange against the production handler, including
// valid forms deliberately outside the fast parser's narrower grammar.
func TestOptimizedCompatibilityWithProductionHandler(t *testing.T) {
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		fmt.Fprintf(w, "%s|%s|%s|%s|%s|%s|%s|%s", r.Method, r.RequestURI, r.Host, r.Header.Get("X-Pad"), body, r.Header.Get("X-Vercel-Internal-Secret"), r.Header.Get("X-Forwarded-For"), r.Header.Get("Te"))
	})
	up := httptest.NewServer(handler)
	defer up.Close()
	_, portText, _ := net.SplitHostPort(up.Listener.Addr().String())
	port, _ := strconv.Atoi(portText)
	baseline := httptest.NewServer(newProxyHandler(port, "/svc", nil))
	defer baseline.Close()
	optimized, stop := startOptimizedProxyWithPrefix(t, handler, "/svc")
	defer stop()
	cases := []struct{ name, request string }{
		{"ordinary", "GET /svc/path?a=1&b=2 HTTP/1.1\r\n"},
		{"forwarded empty fields", "GET /svc/path HTTP/1.1\r\nX-Forwarded-For: \r\nX-Forwarded-For: 1.2.3.4\r\n"},
		{"TE trailers", "GET /svc/path HTTP/1.1\r\nTe: trailers\r\n"},
		{"query cleanup", "GET /svc/path?a=1;b=2&c=3 HTTP/1.1\r\n"},
		{"exact prefix", "GET /svc HTTP/1.1\r\n"},
		{"other prefix", "GET /svc2/path HTTP/1.1\r\n"},
		{"encoded path", "GET /svc/a%2Fb%20c?q=%2F HTTP/1.1\r\n"},
		{"encoded health", "GET /%5fvercel/ping HTTP/1.1\r\n"},
		{"dot segments", "GET /svc/a/../b HTTP/1.1\r\n"},
		{"double separators", "GET /svc//b HTTP/1.1\r\n"},
		{"HTTP 1.0", "GET /svc/path HTTP/1.0\r\n"},
		{"absolute form", "GET http://origin.example/svc/path?x=1 HTTP/1.1\r\n"},
		{"asterisk", "OPTIONS * HTTP/1.1\r\n"},
		{"large headers", "GET /svc/path HTTP/1.1\r\nX-Pad: " + strings.Repeat("x", 40<<10) + "\r\n"},
		{"many fields", "GET /svc/path HTTP/1.1\r\n" + strings.Repeat("X-Pad: x\r\n", 150)},
		{"equal lengths", "POST /svc/path HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 1\r\n"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := tc.request + "Host: incoming.example\r\nX-Forwarded-Host: app.example\r\nX-Vercel-Internal-Secret: secret\r\nConnection: close\r\n\r\nx"
			statusA, bodyA := rawReply(t, baseline.URL, raw)
			statusB, bodyB := rawReply(t, optimized, raw)
			if statusA != statusB || bodyA != bodyB {
				t.Fatalf("compatibility mismatch status=%d/%d body=%q/%q", statusA, statusB, bodyA, bodyB)
			}
		})
	}
	t.Run("LF delimiters", func(t *testing.T) {
		raw := "GET /svc/path HTTP/1.1\nHost: app.example\nConnection: close\n\n"
		a, b := rawReply(t, baseline.URL, raw)
		c, d := rawReply(t, optimized, raw)
		if a != c || b != d {
			t.Fatalf("LF mismatch %d/%d %q/%q", a, c, b, d)
		}
	})
}

func rawReply(t *testing.T, address, raw string) (int, string) {
	t.Helper()
	c, reader := scenarioConn(t, address)
	defer c.Close()
	scenarioWrite(t, c, raw)
	response, body := scenarioResponse(t, reader, strings.Fields(raw)[0])
	return response.StatusCode, string(body)
}

func TestLargeAndLegacyResponsesResumeWithoutReplay(t *testing.T) {
	for _, tc := range []struct{ name, response string }{
		{"large field", "HTTP/1.1 200 OK\r\nX-Pad: " + strings.Repeat("x", 40<<10) + "\r\nContent-Length: 2\r\n\r\nok"},
		{"many fields", "HTTP/1.1 200 OK\r\n" + strings.Repeat("X-Pad: x\r\n", 150) + "Content-Length: 2\r\n\r\nok"},
		{"HTTP 1.0", "HTTP/1.0 200 OK\r\nContent-Length: 2\r\n\r\nok"},
		{"LF delimiters", "HTTP/1.1 200 OK\nContent-Length: 2\n\nok"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var count atomic.Int32
			url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				count.Add(1)
				c, b, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				defer c.Close()
				io.WriteString(b, tc.response)
				b.Flush()
			}))
			defer stop()
			status, body := rawReply(t, url, "GET / HTTP/1.1\r\nHost: app.example\r\nConnection: close\r\n\r\n")
			if status != 200 || body != "ok" || count.Load() != 1 {
				t.Fatalf("status=%d body=%q requests=%d", status, body, count.Load())
			}
		})
	}
}

func TestCompatibilityPreservesPublicTrailers(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil || string(body) != "payload" || r.Trailer.Get("X-Result") != "done" || r.Trailer.Get("X-Vercel-Internal-Secret") != "" {
			t.Errorf("request body/trailers: %q %v %v", body, r.Trailer, err)
		}
		w.Header().Set("Trailer", "X-Result, X-Vercel-Internal-Secret")
		io.WriteString(w, "ok")
		w.(http.Flusher).Flush()
		w.Header().Set("X-Result", "done")
		w.Header().Set("X-Vercel-Internal-Secret", "secret")
	}))
	defer stop()
	r, err := http.NewRequest("POST", url, io.NopCloser(strings.NewReader("payload")))
	if err != nil {
		t.Fatal(err)
	}
	r.Trailer = http.Header{"X-Result": {"done"}, "X-Vercel-Internal-Secret": {"secret"}}
	client := &http.Client{Timeout: 3 * time.Second}
	defer client.CloseIdleConnections()
	res, err := client.Do(r)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil || string(body) != "ok" || res.Trailer.Get("X-Result") != "done" || res.Trailer.Get("X-Vercel-Internal-Secret") != "" {
		t.Fatalf("response body/trailers: %q %v %v", body, res.Trailer, err)
	}
}
