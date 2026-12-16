//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

// The independent oracle is net/http, rather than another copy of our parser.
// The fast parser accepts a subset; every accepted request must have the same
// method, authority, target and framing interpretation as net/http.
func FuzzAcceptedRequestMatchesNetHTTP(f *testing.F) {
	for _, seed := range []string{
		"GET / HTTP/1.1\r\nHost: example.test\r\n\r\n",
		"POST /upload HTTP/1.1\r\nHost: example.test\r\nContent-Length: 123\r\n\r\n",
		"POST /upload HTTP/1.1\r\nHost: example.test\r\nTransfer-Encoding: chunked\r\n\r\n",
		"GET /a?b=c HTTP/1.1\r\nHost: [::1]:80\r\nConnection: close\r\n\r\n",
	} {
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, raw []byte) {
		if len(raw) > requestLimit {
			return
		}
		h, err := checkedRequestHeader(raw)
		if err != nil {
			return
		}
		r, err := http.ReadRequest(bufio.NewReader(bytes.NewReader(raw)))
		if err != nil {
			t.Fatalf("fast parser accepted request rejected by net/http: %q: %v", raw, err)
		}
		method, tail, _ := bytes.Cut(h.line, []byte(" "))
		target, _, _ := bytes.Cut(tail, []byte(" "))
		length := max(h.length, 0)
		for _, field := range h.fields[:h.n] {
			if eq(field.name, "Transfer-Encoding") {
				length = -1
			}
		}
		if r.Method != string(method) || r.RequestURI != string(target) || r.Host != string(h.host) || r.ContentLength != length || r.Close != h.close {
			t.Fatalf("interpretation differs: fast=%q host=%q length=%d close=%v, net/http=%+v", h.line, h.host, length, h.close, r)
		}
	})
}

func FuzzChunkFramingAndFragmentation(f *testing.F) {
	f.Add([]byte("a varied payload"), uint8(3), true)
	f.Add([]byte{}, uint8(1), false)
	f.Add(bytes.Repeat([]byte{0, 1, 255, '\r', '\n'}, 61), uint8(17), true)
	f.Fuzz(func(t *testing.T, payload []byte, split uint8, trailer bool) {
		if len(payload) > 32<<10 {
			return
		}
		var wire bytes.Buffer
		step := int(split) + 1
		for i := 0; i < len(payload); i += step {
			part := payload[i:min(i+step, len(payload))]
			fmt.Fprintf(&wire, "%x;test=yes\r\n", len(part))
			wire.Write(part)
			wire.WriteString("\r\n")
		}
		wire.WriteString("0\r\n")
		if trailer {
			wire.WriteString("X-Result: done\r\n")
		}
		wire.WriteString("\r\n")
		raw := wire.Bytes()
		var framer chunkFramer
		for i := 0; i < len(raw); i += step {
			done, err := framer.consume(raw[i:min(i+step, len(raw))])
			if err != nil || done != (i+step >= len(raw)) {
				t.Fatalf("fragment %d: done=%v error=%v", i, done, err)
			}
		}
		reader := bufio.NewReader(io.MultiReader(strings.NewReader("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n"), bytes.NewReader(raw)))
		response, err := http.ReadResponse(reader, nil)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(response.Body)
		if err != nil || !bytes.Equal(got, payload) {
			t.Fatalf("net/http body mismatch: %v", err)
		}
		if trailer && response.Trailer.Get("X-Result") != "done" {
			t.Fatal("net/http trailer mismatch")
		}
	})
}

func FuzzFragmentedPersistentExchanges(f *testing.F) {
	f.Add([]byte("one payload"), uint8(1))
	f.Add(bytes.Repeat([]byte{0, 255, '\r', '\n', 'x'}, 53), uint8(31))
	address, stop := startOptimizedProxy(f, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			return
		}
		if r.URL.Path == "/fallback" {
			w.Header().Set("X-Observed-Te", r.Header.Get("Te"))
		}
		w.Write(body)
	}))
	f.Cleanup(stop)
	var sequence atomic.Uint64
	f.Fuzz(func(t *testing.T, payload []byte, split uint8) {
		if len(payload) > 8<<10 {
			return
		}
		c, err := net.DialTimeout("tcp", strings.TrimPrefix(address, "http://"), 3*time.Second)
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		c.SetDeadline(time.Now().Add(5 * time.Second))
		inv := "fragment-fuzz-" + strconv.FormatUint(sequence.Add(1), 10)
		var wire bytes.Buffer
		for i, target := range []string{"/raw", "/fallback", "/after"} {
			fmt.Fprintf(&wire, "POST %s HTTP/1.1\r\nHost: test\r\nX-Forwarded-Host: example.test\r\nContent-Length: %d\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: %d\r\n", target, len(payload), inv, i+1)
			if i == 1 {
				wire.WriteString("Te: trailers\r\n")
			}
			wire.WriteString("\r\n")
			wire.Write(payload)
		}
		raw := wire.Bytes()
		step := int(split) + 1
		for i := 0; i < len(raw); i += step {
			if _, err = c.Write(raw[i:min(i+step, len(raw))]); err != nil {
				t.Fatal(err)
			}
		}
		reader := bufio.NewReader(c)
		for i := 0; i < 3; i++ {
			response, err := http.ReadResponse(reader, nil)
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(response.Body)
			response.Body.Close()
			if err != nil || response.StatusCode != 200 || !bytes.Equal(body, payload) {
				t.Fatalf("exchange %d: status=%d body=%d error=%v", i, response.StatusCode, len(body), err)
			}
			if i == 1 && response.Header.Get("X-Observed-Te") != "trailers" {
				t.Fatal("fallback lost TE")
			}
		}
		assertCompletionIDs(t, inv, 1, 2, 3)
	})
}
