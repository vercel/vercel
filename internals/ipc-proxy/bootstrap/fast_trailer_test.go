//go:build linux && optimized

package main

import (
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestFragmentedUnannouncedTrailers(t *testing.T) {
	for _, kind := range []string{"public", "private", "hop"} {
		private := kind != "public"
		t.Run(kind, func(t *testing.T) {
			url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				c, b, e := w.(http.Hijacker).Hijack()
				if e != nil {
					return
				}
				defer c.Close()
				connection := "close"
				if kind == "hop" {
					connection = "close, X-Hop"
				}
				fmt.Fprintf(b, "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: %s\r\n\r\n2\r\nok\r\n0\r\n", connection)
				b.Flush()
				name := "X-Result"
				if private {
					name = "X-Vercel-Internal-Secret"
				}
				if kind == "hop" {
					name = "X-Hop"
				}
				fmt.Fprintf(b, "%s: sensitive-prefix", name)
				b.Flush()
				time.Sleep(30 * time.Millisecond)
				fmt.Fprint(b, "-suffix\r\n\r\n")
				b.Flush()
			}))
			defer stop()
			c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
			if e != nil {
				t.Fatal(e)
			}
			defer c.Close()
			c.SetDeadline(time.Now().Add(3 * time.Second))
			inv := fmt.Sprint("fragmented-trailer-", kind)
			fmt.Fprintf(c, "GET /trailers HTTP/1.1\r\nHost: test\r\nConnection: close\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", inv)
			wire, e := io.ReadAll(c)
			if e != nil {
				t.Fatal(e)
			}
			if !bytes.Contains(wire, []byte("2\r\nok\r\n0\r\n")) {
				t.Fatalf("lost body: %q", wire)
			}
			if private {
				if bytes.Contains(bytes.ToLower(wire), []byte("x-vercel-internal")) || bytes.Contains(wire, []byte("sensitive")) {
					t.Fatalf("private trailer bytes leaked before validation: %q", wire)
				}
			} else if !bytes.Contains(wire, []byte("X-Result: sensitive-prefix-suffix\r\n\r\n")) {
				t.Fatalf("valid fragmented trailer lost: %q", wire)
			}
			waitFor(t, func() bool { return len(completions(inv)) == 1 })
		})
	}
}
