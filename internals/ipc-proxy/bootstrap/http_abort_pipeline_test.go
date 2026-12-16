package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

func TestHTTPAbortedResponseDiscardsPipelinedRequest(t *testing.T) {
	for _, kind := range []string{"content-length", "chunked", "malformed-trailer"} {
		t.Run(kind, func(t *testing.T) {
			release := make(chan struct{})
			var once sync.Once
			unblock := func() { once.Do(func() { close(release) }) }
			var firstCalls, pipelinedCalls, recoveryCalls atomic.Int32
			prefix := bytes.Repeat([]byte("response-prefix-"), 512)
			address, stop := startOriginalProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/recover":
					recoveryCalls.Add(1)
					io.WriteString(w, "recovered")
					return
				case "/pipelined":
					pipelinedCalls.Add(1)
					io.WriteString(w, "must not execute")
					return
				case "/abort":
					firstCalls.Add(1)
				default:
					t.Errorf("unexpected application path %q", r.URL.Path)
					return
				}
				conn, buffer, err := w.(http.Hijacker).Hijack()
				if err != nil {
					t.Error(err)
					return
				}
				defer conn.Close()
				if kind == "content-length" {
					fmt.Fprintf(buffer, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: %d\r\n\r\n", len(prefix)+32)
				} else {
					fmt.Fprintf(buffer, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\nTrailer: X-Final\r\n\r\n%x\r\n", len(prefix))
				}
				buffer.Write(prefix)
				if kind != "content-length" {
					io.WriteString(buffer, "\r\n")
				}
				if err := buffer.Flush(); err != nil {
					t.Error(err)
					return
				}
				<-release
				switch kind {
				case "chunked":
					io.WriteString(buffer, "20\r\npartial")
				case "malformed-trailer":
					io.WriteString(buffer, "0\r\ninvalid trailer without colon\r\n\r\n")
				}
				if err := buffer.Flush(); err != nil {
					t.Error(err)
				}
			}))
			defer stop()
			defer unblock()
			conn, reader := scenarioConn(t, address)
			defer conn.Close()
			firstInvocation := t.Name() + "-first"
			pipelinedInvocation := t.Name() + "-pipelined"
			// Both requests are written before the backend is allowed to abort the
			// first response. The first request deliberately keeps the socket alive.
			wire := fmt.Sprintf("GET /abort HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", firstInvocation) +
				fmt.Sprintf("GET /pipelined HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 2\r\n\r\n", pipelinedInvocation)
			scenarioWrite(t, conn, wire)
			response, err := http.ReadResponse(reader, nil)
			if err != nil {
				t.Fatal(err)
			}
			if response.StatusCode != 200 || response.Close {
				t.Fatalf("first response: status=%d close=%t", response.StatusCode, response.Close)
			}
			first := make([]byte, len(prefix))
			if _, err := io.ReadFull(response.Body, first); err != nil || !bytes.Equal(first, prefix) {
				t.Fatalf("response did not stream before abort: bytes=%d error=%v", len(first), err)
			}
			unblock()
			rest, bodyErr := io.ReadAll(response.Body)
			response.Body.Close()
			var networkErr net.Error
			if bodyErr == nil || errors.As(bodyErr, &networkErr) && networkErr.Timeout() {
				t.Fatalf("response did not abort: bytes=%d error=%v", len(rest), bodyErr)
			}
			if bytes.Contains(rest, []byte("HTTP/1.1")) || strings.Contains(string(rest), "must not execute") {
				t.Fatalf("another response was appended after abort: %q", rest)
			}
			if b, err := reader.ReadByte(); !errors.Is(err, io.EOF) && !proxyTestConnectionReset(err) {
				t.Fatalf("pipelined connection did not close: byte=%q error=%v", b, err)
			}
			assertCompletionIDs(t, firstInvocation, 1)
			assertCompletionIDs(t, pipelinedInvocation)
			resilienceRecovery(t, address, t.Name()+"-recovery")
			stop()
			if firstCalls.Load() != 1 || pipelinedCalls.Load() != 0 || recoveryCalls.Load() != 1 {
				t.Fatalf("application calls: first=%d pipelined=%d recovery=%d", firstCalls.Load(), pipelinedCalls.Load(), recoveryCalls.Load())
			}
		})
	}
}
