//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func informationalHandoffHeader(kind string) string {
	switch kind {
	case "oversized":
		return "HTTP/1.1 103 Early Hints\r\nX-Pad: " + strings.Repeat("x", 40<<10) + "\r\nX-Vercel-Internal-Hint: private\r\n\r\n"
	case "many-fields":
		var header strings.Builder
		header.WriteString("HTTP/1.1 103 Early Hints\r\n")
		for i := 0; i < 129; i++ {
			fmt.Fprintf(&header, "X-Hint-%d: value\r\n", i)
		}
		header.WriteString("X-Vercel-Internal-Hint: private\r\n\r\n")
		return header.String()
	default:
		return "HTTP/1.1 103 Early Hints\nLink: </upload.js>; rel=preload\nX-Vercel-Internal-Hint: private\n\n"
	}
}

func TestInformationalResponseHandoffPreservesUpload(t *testing.T) {
	for _, kind := range []string{"oversized", "many-fields", "LF"} {
		for _, mode := range []string{"original", "experimental"} {
			t.Run(kind+"/"+mode, func(t *testing.T) {
				payload := uploadPayload()
				var calls atomic.Int32
				handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					call := calls.Add(1)
					if call != 1 {
						if r.Method != "GET" || r.URL.Path != "/next" {
							t.Errorf("next request: %s %s", r.Method, r.URL.Path)
						}
						io.WriteString(w, "next")
						return
					}
					if r.ContentLength != int64(len(payload)) {
						t.Errorf("backend Content-Length=%d, want %d", r.ContentLength, len(payload))
					}
					body := make([]byte, len(payload))
					if _, err := io.ReadFull(r.Body, body[:1]); err != nil {
						t.Error(err)
						return
					}
					conn, buffer, err := w.(http.Hijacker).Hijack()
					if err != nil {
						t.Error(err)
						return
					}
					defer conn.Close()
					conn.SetDeadline(time.Now().Add(5 * time.Second))
					if _, err = io.WriteString(buffer, informationalHandoffHeader(kind)+"HTTP/1.1 102 Processing\r\n\r\n"); err == nil {
						err = buffer.Flush()
					}
					if err != nil {
						t.Error(err)
						return
					}
					// The first byte is already forwarded. The remaining bytes must cross
					// the existing request, without a second request line or a body replay.
					if _, err = io.ReadFull(buffer.Reader, body[1:]); err != nil {
						t.Errorf("upload after informational handoff: %v", err)
						return
					}
					if !bytes.Equal(body, payload) {
						t.Errorf("body after handoff differs: bytes=%d", len(body))
					}
					if _, err = io.WriteString(buffer, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"); err == nil {
						err = buffer.Flush()
					}
					if err != nil {
						t.Error(err)
					}
				})
				var address string
				var stop func()
				if mode == "original" {
					t.Setenv(experimentalIPCProxyEnv, "")
					address, stop = startOriginalProxy(t, handler)
				} else {
					address, stop = startOptimizedProxy(t, handler)
				}
				defer stop()
				conn, reader := scenarioConn(t, address)
				defer conn.Close()
				invocation := t.Name()
				scenarioWrite(t, conn, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: %d\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", len(payload), invocation))
				scenarioWrite(t, conn, string(payload[:1]))
				for _, status := range []int{103, 102} {
					response, body := scenarioResponse(t, reader, "POST")
					if response.StatusCode != status || len(body) != 0 || mode == "experimental" && response.Header.Get("X-Vercel-Internal-Hint") != "" {
						t.Fatalf("informational response: status=%d bodyBytes=%d privateHint=%q", response.StatusCode, len(body), response.Header.Get("X-Vercel-Internal-Hint"))
					}
				}
				assertUploadInFlight(t, invocation)
				next := fmt.Sprintf("GET /next HTTP/1.1\r\nHost: test\r\nConnection: close\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 2\r\n\r\n", invocation)
				scenarioWrite(t, conn, string(payload[1:])+next)
				first, body := scenarioResponse(t, reader, "POST")
				if first.StatusCode != 200 || string(body) != "ok" || first.Close {
					t.Fatalf("upload response: status=%d body=%q close=%v", first.StatusCode, body, first.Close)
				}
				second, body := scenarioResponse(t, reader, "GET")
				if second.StatusCode != 200 || string(body) != "next" {
					t.Fatalf("next response: status=%d body=%q", second.StatusCode, body)
				}
				assertCompletionIDs(t, invocation, 1, 2)
				stop()
				if calls.Load() != 2 {
					t.Fatalf("upload replayed or next request lost: calls=%d", calls.Load())
				}
			})
		}
	}
}

func TestInformationalResponseHandoffEarlyFinalClosesUpload(t *testing.T) {
	finalBody := strings.Repeat("final response body\n", 4096)
	hintRead := make(chan struct{})
	finalHeaderRead := make(chan struct{})
	var calls atomic.Int32
	address, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var first [1]byte
		if _, err := io.ReadFull(r.Body, first[:]); err != nil {
			t.Error(err)
			return
		}
		conn, buffer, err := w.(http.Hijacker).Hijack()
		if err != nil {
			t.Error(err)
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(5 * time.Second))
		if _, err = io.WriteString(buffer, informationalHandoffHeader("oversized")); err == nil {
			err = buffer.Flush()
		}
		if err != nil {
			t.Error(err)
			return
		}
		select {
		case <-hintRead:
		case <-time.After(5 * time.Second):
			t.Error("client did not receive informational response")
			return
		}
		if _, err = fmt.Fprintf(buffer, "HTTP/1.1 413 Rejected\r\nContent-Length: %d\r\n\r\n", len(finalBody)); err == nil {
			err = buffer.Flush()
		}
		if err == nil {
			_, err = io.WriteString(conn, finalBody[:8192])
		}
		if err == nil {
			select {
			case <-finalHeaderRead:
			case <-time.After(5 * time.Second):
				t.Error("client did not receive final response headers")
				return
			}
			_, err = io.WriteString(conn, finalBody[8192:])
		}
		if err != nil {
			t.Error(err)
		}
	}))
	defer stop()
	conn, reader := scenarioConn(t, address)
	defer conn.Close()
	invocation := t.Name()
	injected := fmt.Sprintf("GET /injected HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 2\r\n\r\n", invocation)
	scenarioWrite(t, conn, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: %d\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu", 1+len(injected), invocation))
	hint, _ := scenarioResponse(t, reader, "POST")
	if hint.StatusCode != 103 {
		t.Fatalf("hint status=%d", hint.StatusCode)
	}
	assertUploadInFlight(t, invocation)
	close(hintRead)
	response, err := http.ReadResponse(reader, &http.Request{Method: "POST"})
	if err != nil {
		t.Fatal(err)
	}
	close(finalHeaderRead)
	body, err := io.ReadAll(response.Body)
	response.Body.Close()
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 413 || string(body) != finalBody || !response.Close {
		t.Fatalf("early final response: status=%d bodyBytes=%d close=%v", response.StatusCode, len(body), response.Close)
	}
	_, _ = io.WriteString(conn, injected)
	_, err = reader.ReadByte()
	var networkError net.Error
	if errors.As(err, &networkError) && networkError.Timeout() {
		t.Fatalf("upload reader was not cancelled: %v", err)
	}
	if !errors.Is(err, io.EOF) && !proxyTestConnectionReset(err) {
		t.Fatalf("expected closed connection, got %v", err)
	}
	assertCompletionIDs(t, invocation, 1)
	stop()
	if calls.Load() != 1 {
		t.Fatalf("unfinished upload caused %d requests", calls.Load())
	}
}

func TestInformationalResponseHandoffClientAbort(t *testing.T) {
	backendRead := make(chan error, 1)
	address, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var first [1]byte
		if _, err := io.ReadFull(r.Body, first[:]); err != nil {
			backendRead <- err
			return
		}
		conn, buffer, err := w.(http.Hijacker).Hijack()
		if err != nil {
			backendRead <- err
			return
		}
		defer conn.Close()
		conn.SetDeadline(time.Now().Add(5 * time.Second))
		if _, err = io.WriteString(buffer, informationalHandoffHeader("oversized")); err == nil {
			err = buffer.Flush()
		}
		if err == nil {
			_, err = io.CopyN(io.Discard, buffer.Reader, r.ContentLength-1)
		}
		backendRead <- err
	}))
	defer stop()
	conn, reader := scenarioConn(t, address)
	invocation := t.Name()
	scenarioWrite(t, conn, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 65536\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu", invocation))
	hint, _ := scenarioResponse(t, reader, "POST")
	if hint.StatusCode != 103 {
		t.Fatalf("hint status=%d", hint.StatusCode)
	}
	assertUploadInFlight(t, invocation)
	conn.Close()
	select {
	case err := <-backendRead:
		if err == nil {
			t.Fatal("aborted upload unexpectedly completed")
		}
		var networkError net.Error
		if errors.As(err, &networkError) && networkError.Timeout() {
			t.Fatalf("backend upload was not cancelled: %v", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("backend upload was not cancelled")
	}
	assertCompletionIDs(t, invocation, 1)
	stop()
}

func TestInformationalResponseHandoffPartialHeaderCancellation(t *testing.T) {
	for _, kind := range []string{"client-abort", "drain"} {
		t.Run(kind, func(t *testing.T) {
			backendRead := make(chan error, 1)
			address, frontend, stop := startOptimizedProxyWithState(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var first [1]byte
				if _, err := io.ReadFull(r.Body, first[:]); err != nil {
					backendRead <- err
					return
				}
				conn, buffer, err := w.(http.Hijacker).Hijack()
				if err != nil {
					backendRead <- err
					return
				}
				defer conn.Close()
				conn.SetDeadline(time.Now().Add(5 * time.Second))
				// No terminating blank line: response parsing must not prevent observing
				// public EOF or shutdown while the remaining upload is still unread.
				if _, err = io.WriteString(buffer, "HTTP/1.1 103 Early Hints\r\nX-Pad: "+strings.Repeat("x", 40<<10)); err == nil {
					err = buffer.Flush()
				}
				if err == nil {
					_, err = io.CopyN(io.Discard, buffer.Reader, r.ContentLength-1)
				}
				backendRead <- err
			}), "")
			defer stop()
			conn, _ := scenarioConn(t, address)
			defer conn.Close()
			invocation := t.Name()
			scenarioWrite(t, conn, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 65536\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu", invocation))
			waitFor(t, func() bool { return frontend.slowCount.Load() == 1 })
			if kind == "client-abort" {
				conn.Close()
			} else {
				frontend.beginDrain()
			}
			select {
			case err := <-backendRead:
				if err == nil {
					t.Fatal("cancelled upload unexpectedly completed")
				}
				var networkError net.Error
				if errors.As(err, &networkError) && networkError.Timeout() {
					t.Fatalf("backend remained blocked on incomplete headers: %v", err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("backend remained blocked on incomplete headers")
			}
			assertCompletionIDs(t, invocation, 1)
			stop()
		})
	}
}

// Hold the final upload Write return after its bytes have reached the backend.
// A final response can therefore beat the upload goroutine's done notification.
type heldUploadWriteConn struct {
	net.Conn
	written chan struct{}
	release chan struct{}
	once    sync.Once
}

func (c *heldUploadWriteConn) Write(p []byte) (int, error) {
	n, err := c.Conn.Write(p)
	if err == nil {
		close(c.written)
		<-c.release
	}
	return n, err
}
func (c *heldUploadWriteConn) SetWriteDeadline(deadline time.Time) error {
	c.once.Do(func() { close(c.release) })
	return c.Conn.SetWriteDeadline(deadline)
}
func (c *heldUploadWriteConn) Close() error {
	c.once.Do(func() { close(c.release) })
	return c.Conn.Close()
}

func TestResumedUploadCompletionPreservesKeepAlive(t *testing.T) {
	upstream, backend := net.Pipe()
	conn := &heldUploadWriteConn{Conn: upstream, written: make(chan struct{}), release: make(chan struct{})}
	defer conn.Close()
	defer backend.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	payload := "remaining upload"
	backendDone := make(chan error, 1)
	go func() {
		body := make([]byte, len(payload))
		_, err := io.ReadFull(backend, body)
		if err == nil && string(body) != payload {
			err = fmt.Errorf("body=%q", body)
		}
		if err == nil {
			<-conn.written
			_, err = io.WriteString(backend, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
		}
		backendDone <- err
	}()
	var forcedClose atomic.Bool
	request, err := http.NewRequestWithContext(ctx, "POST", "http://test/upload", strings.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	request = request.WithContext(context.WithValue(request.Context(), resumeUploadKey{}, resumeUploadControl{closeRequest: func() { forcedClose.Store(true) }, interruptRead: func() { t.Error("completed body read was interrupted") }}))
	transport := &resumeTransport{conn: conn, reader: bufio.NewReader(io.MultiReader(strings.NewReader("HTTP/1.1 103 Early Hints\r\n\r\n"), conn))}
	response, err := transport.RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}
	if err = response.Body.Close(); err != nil {
		t.Fatal(err)
	}
	if string(body) != "ok" || forcedClose.Load() {
		t.Fatalf("completed upload response: body=%q forcedClose=%v", body, forcedClose.Load())
	}
	select {
	case err := <-backendDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
}

// Model a backend that stops accepting body writes while its response remains
// readable. A final response must release this write so client EOF is observed.
type blockedUploadWriteConn struct {
	net.Conn
	started     chan struct{}
	release     chan struct{}
	startOnce   sync.Once
	releaseOnce sync.Once
}

func (c *blockedUploadWriteConn) Write([]byte) (int, error) {
	c.startOnce.Do(func() { close(c.started) })
	<-c.release
	return 0, os.ErrDeadlineExceeded
}
func (c *blockedUploadWriteConn) SetWriteDeadline(deadline time.Time) error {
	c.releaseOnce.Do(func() { close(c.release) })
	return c.Conn.SetWriteDeadline(deadline)
}
func (c *blockedUploadWriteConn) Close() error {
	c.releaseOnce.Do(func() { close(c.release) })
	return c.Conn.Close()
}

func TestResumedUploadBlockedWriteObservesClientAbort(t *testing.T) {
	upstream, backend := net.Pipe()
	conn := &blockedUploadWriteConn{Conn: upstream, started: make(chan struct{}), release: make(chan struct{})}
	defer conn.Close()
	defer backend.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	bodyReader, bodyWriter := io.Pipe()
	defer bodyReader.Close()
	defer bodyWriter.Close()
	go func() { _, _ = bodyWriter.Write(bytes.Repeat([]byte("u"), 32<<10)) }()
	backendDone := make(chan error, 1)
	go func() {
		<-conn.started
		_, err := io.WriteString(backend, "HTTP/1.1 413 Rejected\r\nContent-Length: 65536\r\n\r\n")
		if err == nil {
			_, err = io.Copy(io.Discard, backend)
		}
		backendDone <- err
	}()
	request, err := http.NewRequestWithContext(ctx, "POST", "http://test/upload", bodyReader)
	if err != nil {
		t.Fatal(err)
	}
	request.ContentLength = 65536
	var forcedClose atomic.Bool
	request = request.WithContext(context.WithValue(request.Context(), resumeUploadKey{}, resumeUploadControl{closeRequest: func() { forcedClose.Store(true) }, interruptRead: func() { bodyReader.CloseWithError(net.ErrClosed) }}))
	transport := &resumeTransport{conn: conn, reader: bufio.NewReader(io.MultiReader(strings.NewReader("HTTP/1.1 103 Early Hints\r\n\r\n"), conn))}
	response, err := transport.RoundTrip(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	if !forcedClose.Load() {
		t.Fatal("early final response did not close unfinished upload")
	}
	bodyWriter.CloseWithError(io.ErrUnexpectedEOF)
	responseRead := make(chan error, 1)
	go func() { _, err := io.Copy(io.Discard, response.Body); responseRead <- err }()
	select {
	case err := <-responseRead:
		if err == nil {
			t.Fatal("stalled final response unexpectedly completed")
		}
		if ctx.Err() != nil {
			t.Fatal("client abort did not interrupt the backend response before timeout")
		}
	case <-ctx.Done():
		t.Fatal("client abort did not interrupt the backend response")
	}
	select {
	case err := <-backendDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-ctx.Done():
		t.Fatal("backend did not close after client abort")
	}
}

func TestStreamHandoffDrainPreservesCompletionOwnership(t *testing.T) {
	for _, expectation := range []string{"100-continue", "other"} {
		t.Run(expectation, func(t *testing.T) {
			resetIPC(t)
			frontend := newFrontend(0)
			defer frontend.transport.CloseIdleConnections()
			invocation := t.Name()
			// Drain after fast parsing but before streaming admission. Unsupported
			// expectations still must not invent a completion before handler entry.
			raw := fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 2\r\nExpect: %s\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu", expectation, invocation)
			loop, client, public, reader := admissionIPCClient(t, frontend, raw)
			defer public.Close()
			frontend.beginDrain()
			loop.beginRequest(client)
			_, err := reader.ReadByte()
			var networkError net.Error
			if errors.As(err, &networkError) && networkError.Timeout() {
				t.Fatalf("stream admitted after drain: %v", err)
			}
			if !errors.Is(err, io.EOF) && !proxyTestConnectionReset(err) {
				t.Fatalf("rejected stream connection: %v", err)
			}
			frontend.wg.Wait()
			if expectation == "100-continue" {
				assertCompletionIDs(t, invocation, 1)
			} else {
				assertCompletionIDs(t, invocation)
			}
			frontend.activeMu.Lock()
			active := len(frontend.active)
			frontend.activeMu.Unlock()
			if active != 0 || frontend.slowCount.Load() != 0 || frontend.clients.Load() != 0 || socketCount.Load() != 0 || bufferBytes.Load() != 0 {
				t.Fatalf("rejected stream leaked resources: active=%d slow=%d clients=%d sockets=%d bytes=%d", active, frontend.slowCount.Load(), frontend.clients.Load(), socketCount.Load(), bufferBytes.Load())
			}

		})
	}
}

func TestStreamHandoffPreHandlerRejectionMatchesOriginal(t *testing.T) {
	for _, mode := range []string{"original", "experimental"} {
		t.Run(mode, func(t *testing.T) {
			handler := http.HandlerFunc(func(http.ResponseWriter, *http.Request) { t.Error("unsupported expectation reached backend") })
			var address string
			var stop func()
			if mode == "original" {
				t.Setenv(experimentalIPCProxyEnv, "")
				address, stop = startOriginalProxy(t, handler)
			} else {
				address, stop = startOptimizedProxy(t, handler)
			}
			defer stop()
			conn, reader := scenarioConn(t, address)
			defer conn.Close()
			invocation := t.Name()
			scenarioWrite(t, conn, fmt.Sprintf("POST /upload HTTP/1.1\r\nHost: test\r\nExpect: other\r\nContent-Length: 1\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nx", invocation))
			response, _ := scenarioResponse(t, reader, "POST")
			if response.StatusCode != http.StatusExpectationFailed {
				t.Fatalf("rejection status=%d", response.StatusCode)
			}
			assertCompletionIDs(t, invocation)
			stop()
		})
	}
}
