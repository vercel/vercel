//go:build linux && optimized

package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"sync"
	"testing"
)

func TestBodylessResponsesAndFallbackOnOneConnection(t *testing.T) {
	type observation struct {
		status     int
		length     int64
		close      bool
		body, etag string
	}
	for _, arm := range experimentalScenarioFactories {
		t.Run(arm.name, func(t *testing.T) {
			var mu sync.Mutex
			counts := map[string]int{}
			h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				counts[r.URL.Path]++
				mu.Unlock()
				switch r.URL.Path {
				case "/head":
					w.Header().Set("Content-Length", "7")
					io.WriteString(w, "ignored")
				case "/204":
					w.WriteHeader(http.StatusNoContent)
				case "/304":
					w.Header().Set("ETag", `"unchanged"`)
					w.Header().Set("Content-Length", "7")
					w.WriteHeader(http.StatusNotModified)
				case "/te":
					io.WriteString(w, r.Header.Get("Te"))
				case "/close":
					c, b, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					defer c.Close()
					io.WriteString(b, "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nclose-delimited")
					b.Flush()
				default:
					io.WriteString(w, r.URL.Path)
				}
			})
			address, stop := arm.start(t, h)
			defer stop()
			c, reader := scenarioConn(t, address)
			defer c.Close()
			steps := []struct {
				method, path, extra string
				want                observation
			}{
				{"HEAD", "/head", "", observation{status: 200, length: 7}},
				{"GET", "/before", "", observation{status: 200, length: 7, body: "/before"}},
				{"GET", "/204", "", observation{status: 204, length: 0}},
				{"GET", "/304", "", observation{status: 304, length: 0, etag: `"unchanged"`}},
				// TE follows X-Forwarded-Host, rather than preceding it as in older tests.
				{"GET", "/te", "Te: trailers\r\n", observation{status: 200, length: 8, body: "trailers"}},
				{"GET", "/after-fallback", "", observation{status: 200, length: 15, body: "/after-fallback"}},
				// The proxy reframes the close-delimited backend response as a
				// chunked response and keeps the public connection usable.
				{"GET", "/close", "", observation{status: 200, length: -1, body: "close-delimited"}},
				{"GET", "/final", "", observation{status: 200, length: 6, body: "/final"}},
			}
			inv := t.Name()
			var ids []uint64
			for i, step := range steps {
				id := uint64(i + 1)
				ids = append(ids, id)
				scenarioWrite(t, c, fmt.Sprintf("%s %s HTTP/1.1\r\nHost: test\r\nX-Forwarded-Host: app.example\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: %d\r\n%s\r\n", step.method, step.path, inv, id, step.extra))
				response, body := scenarioResponse(t, reader, step.method)
				got := observation{response.StatusCode, response.ContentLength, response.Close, string(body), response.Header.Get("ETag")}
				if got != step.want {
					t.Fatalf("%s: got %+v want %+v", step.path, got, step.want)
				}
			}
			assertCompletionIDs(t, inv, ids...)
			mu.Lock()
			defer mu.Unlock()
			for _, step := range steps {
				if counts[step.path] != 1 {
					t.Errorf("%s reached app %d times", step.path, counts[step.path])
				}
			}
		})
	}
}

func TestExpectContinueMatchesProductionHandler(t *testing.T) {
	for _, arm := range experimentalScenarioFactories {
		t.Run(arm.name, func(t *testing.T) {
			received := make(chan []byte, 1)
			h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, err := io.ReadAll(r.Body)
				if err != nil {
					t.Error(err)
				}
				received <- body
				w.Write(body)
			})
			address, stop := arm.start(t, h)
			defer stop()
			c, reader := scenarioConn(t, address)
			defer c.Close()
			inv := t.Name()
			payload := []byte("continue only after the interim response")
			scenarioWrite(t, c, fmt.Sprintf("POST /expect HTTP/1.1\r\nHost: test\r\nExpect: 100-continue\r\nContent-Length: %d\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", len(payload), inv))
			interim, err := http.ReadResponse(reader, nil)
			if err != nil || interim.StatusCode != 100 {
				t.Fatalf("continue response: %v %v", interim, err)
			}
			interim.Body.Close()
			scenarioWrite(t, c, string(payload))
			response, err := http.ReadResponse(reader, nil)
			if err != nil {
				t.Fatal(err)
			}
			// The frontend and upstream can both issue Continue as the body
			// starts moving. HTTP clients must read through interim responses.
			for n := 0; response.StatusCode == 100; n++ {
				response.Body.Close()
				if n >= 4 {
					t.Fatal("too many Continue responses")
				}
				response, err = http.ReadResponse(reader, nil)
				if err != nil {
					t.Fatal(err)
				}
			}
			defer response.Body.Close()
			body, err := io.ReadAll(response.Body)
			if err != nil || response.StatusCode != 200 || !bytes.Equal(body, payload) {
				t.Fatalf("final response: status=%d body=%q error=%v", response.StatusCode, body, err)
			}
			if !bytes.Equal(<-received, payload) {
				t.Fatal("upstream received a different upload")
			}
			assertCompletionIDs(t, inv, 1)
		})
	}
}
