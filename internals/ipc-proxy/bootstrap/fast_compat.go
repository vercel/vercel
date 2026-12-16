//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/textproto"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// The reactor is an optimization, not a second HTTP compatibility contract.
// Requests outside its grammar transfer their original bytes to net/http.
// An exchange already sent upstream transfers the live response instead of
// sending the request again (which could repeat an application side effect).
func serveProxy(server *http.Server, port int, prefix string) error {
	if !experimentalIPCProxyEnabled() {
		return server.ListenAndServe()
	}
	address, err := net.ResolveTCPAddr("tcp4", server.Addr)
	if err != nil {
		return err
	}
	listener, err := net.ListenTCP("tcp4", address)
	if err != nil {
		return err
	}
	f := newFrontend(port)
	f.servicePrefix = prefix
	f.handler = newProxyHandler(port, prefix, &filteredTransport{base: f.transport})
	defer f.beginDrain()
	return serveEvents(listener, f)
}

func (f *frontend) serveStream(conn net.Conn, prefix []byte, upstream net.Conn, initial []byte) bool {
	c := &streamConn{Conn: conn, reader: io.MultiReader(bytes.NewReader(prefix), conn)}
	listener := &oneListener{conn: c, done: make(chan struct{})}
	c.onClose = func() { listener.Close() }
	defer listener.Close()
	defer c.Close()
	f.activeMu.Lock()
	if f.draining.Load() {
		f.activeMu.Unlock()
		return false
	}
	if f.active == nil {
		f.active = make(map[*streamConn]bool)
	}
	f.active[c] = true
	f.activeMu.Unlock()
	defer func() { f.activeMu.Lock(); delete(f.active, c); f.activeMu.Unlock() }()
	handler := f.handler
	if upstream != nil {
		transport := &resumeTransport{
			conn:   upstream,
			reader: bufio.NewReader(io.MultiReader(bytes.NewReader(initial), upstream)),
			base:   f.transport,
		}
		handler = newProxyHandler(f.backends[0].Port, f.servicePrefix, &filteredTransport{base: transport})
	}
	resume := upstream != nil
	var handlerMu sync.Mutex
	var handlers sync.WaitGroup
	var claimed, stopped bool
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handlerMu.Lock()
		if stopped {
			handlerMu.Unlock()
			return
		}
		claimed = true
		handlers.Add(1)
		handlerMu.Unlock()
		defer handlers.Done()
		connection := []byte(strings.Join(r.Header.Values("Connection"), ","))
		stripTrailers(r.Trailer, connection)
		if r.Body != nil && r.Body != http.NoBody {
			r.Body = &trailerBody{ReadCloser: r.Body, trailer: r.Trailer, connection: connection}
		}
		r = r.WithContext(context.WithValue(r.Context(), requestTrailersKey{}, r.Trailer))
		if resume {
			resume = false
			// The retained response can finish before the upload. Do not let
			// net/http drain that body before writing the final response.
			http.NewResponseController(w).EnableFullDuplex()
			r = r.WithContext(context.WithValue(r.Context(), resumeUploadKey{}, resumeUploadControl{
				closeRequest: func() {
					r.Close = true
					w.Header().Set("Connection", "close")
				},
				interruptRead: func() { c.SetReadDeadline(time.Now()) },
			}))
		}
		handler.ServeHTTP(&bufferedUpgradeWriter{ResponseWriter: w}, r)
	})}
	server.ConnState = func(_ net.Conn, state http.ConnState) {
		if state == http.StateClosed {
			listener.Close()
		}
		if state == http.StateIdle && f.draining.Load() {
			c.Close()
		}
	}
	server.Serve(listener)
	handlerMu.Lock()
	stopped = true
	handlerMu.Unlock()
	c.Close()
	if upstream != nil {
		upstream.Close()
	}
	handlers.Wait()
	return claimed
}

// Go 1.23's ReverseProxy copies upgraded bytes from the hijacked connection,
// rather than its buffered reader. Keep already-read client bytes in that path
// too, so data sent alongside the HTTP handshake is not lost.
type bufferedUpgradeWriter struct{ http.ResponseWriter }

func (w *bufferedUpgradeWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *bufferedUpgradeWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, buffer, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err != nil {
		return conn, buffer, err
	}
	// Retain only bytes already buffered by net/http, then read the socket
	// directly. Its HTTP connReader cancels the request context on EOF, even
	// after hijacking, which would abort an upgrade's pending backend reply.
	prefix := make([]byte, buffer.Reader.Buffered())
	if _, err := io.ReadFull(buffer.Reader, prefix); err != nil {
		conn.Close()
		return nil, nil, err
	}
	upgraded := &upgradeConn{Conn: conn, reader: io.MultiReader(bytes.NewReader(prefix), conn)}
	buffer.Reader.Reset(upgraded)
	return upgraded, buffer, nil
}

type upgradeConn struct {
	net.Conn
	reader io.Reader
}

func (c *upgradeConn) Read(p []byte) (int, error) { return c.reader.Read(p) }

type resumeUploadKey struct{}

type resumeUploadControl struct {
	closeRequest  func()
	interruptRead func()
}

type resumeTransport struct {
	mu     sync.Mutex
	conn   net.Conn
	reader *bufio.Reader
	base   http.RoundTripper
}

func (t *resumeTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	t.mu.Lock()
	reader, conn := t.reader, t.conn
	t.reader = nil
	t.mu.Unlock()
	if reader == nil {
		return t.base.RoundTrip(r)
	}
	stop := context.AfterFunc(r.Context(), func() { conn.Close() })
	var uploadDone chan struct{}
	var remaining atomic.Int64
	remaining.Store(r.ContentLength)
	control, _ := r.Context().Value(resumeUploadKey{}).(resumeUploadControl)
	if r.ContentLength > 0 {
		uploadDone = make(chan struct{})
		go func() {
			body := &resumeUploadReader{Reader: r.Body, remaining: &remaining}
			if _, err := io.Copy(conn, body); err != nil && !body.failed {
				// A backend rejecting more writes may still send a final response.
				// Keep observing the public body for a real client disconnect.
				io.Copy(io.Discard, body)
			}
			if body.failed {
				conn.Close()
			}
			close(uploadDone)
		}()
	}
	stopUpload := func() {
		if uploadDone == nil {
			return
		}
		if remaining.Load() > 0 && control.interruptRead != nil {
			control.interruptRead()
		}
		conn.SetWriteDeadline(time.Now())
		<-uploadDone // No request-body reads may outlive the HTTP handler.
	}
	complete := false
	defer func() {
		if !complete {
			stop()
			conn.Close()
			if remaining.Load() > 0 && control.closeRequest != nil {
				control.closeRequest()
			}
			stopUpload()
		}
	}()
	for {
		// Match Transport's default response-header limit while allowing larger
		// headers and field counts than fit the reactor's reusable scratch space.
		var header []byte
		lineStart := 0
		for {
			line, err := reader.ReadSlice('\n')
			header = append(header, line...)
			if len(header) > 10<<20 {
				return nil, errors.New("response headers exceeded 10 MiB")
			}
			if err == bufio.ErrBufferFull {
				continue
			}
			if err != nil {
				return nil, err
			}
			if bytes.Equal(header[lineStart:], []byte("\r\n")) || bytes.Equal(header[lineStart:], []byte("\n")) {
				break
			}
			lineStart = len(header)
		}
		reader = bufio.NewReader(io.MultiReader(bytes.NewReader(header), reader))
		response, err := http.ReadResponse(reader, r)
		if err != nil {
			return nil, err
		}
		if response.StatusCode < 200 && response.StatusCode != http.StatusSwitchingProtocols {
			if trace := httptrace.ContextClientTrace(r.Context()); trace != nil && trace.Got1xxResponse != nil {
				if err := trace.Got1xxResponse(response.StatusCode, textproto.MIMEHeader(response.Header)); err != nil {
					return nil, err
				}
			}
			continue
		}
		if remaining.Load() > 0 && control.closeRequest != nil {
			control.closeRequest()
		}
		if uploadDone != nil {
			// The backend has finished its response decision. Stop blocked
			// upload writes while keeping both response reads and client EOF
			// observation alive until the final body has been copied.
			conn.SetWriteDeadline(time.Now())
		}
		complete = true
		response.Body = &resumedBody{ReadCloser: response.Body, conn: conn, stop: stop, finishUpload: stopUpload}
		return response, nil
	}
}

// Distinguish client-body failures from a backend rejecting further writes.
// The latter may still have a final response waiting on its readable half.
type resumeUploadReader struct {
	io.Reader
	remaining *atomic.Int64
	failed    bool
}

func (r *resumeUploadReader) Read(p []byte) (int, error) {
	n, err := r.Reader.Read(p)
	r.remaining.Add(-int64(n))
	r.failed = err != nil && err != io.EOF
	return n, err
}

type resumedBody struct {
	io.ReadCloser
	conn         net.Conn
	stop         func() bool
	finishUpload func()
	once         sync.Once
	err          error
}

func (b *resumedBody) Close() error {
	b.once.Do(func() {
		// Preserve real request cancellation while the final body is copied.
		// Only then interrupt upload reads, which also cancel net/http's context.
		b.stop()
		if b.finishUpload != nil {
			b.finishUpload()
		}
		b.conn.Close()
		b.err = b.ReadCloser.Close()
	})
	return b.err
}

type filteredTransport struct{ base http.RoundTripper }

type requestTrailersKey struct{}

func stripPrivate(h http.Header) {
	for key := range h {
		if privateHeader(key) {
			delete(h, key)
		}
	}
}

func stripTrailers(h http.Header, connection []byte) {
	for key := range h {
		if privateHeader(key) || hopHeader([]byte(key), connection) || strings.EqualFold(key, "Host") || strings.EqualFold(key, "Content-Length") || strings.EqualFold(key, "Forwarded") || strings.HasPrefix(strings.ToLower(key), "x-forwarded-") {
			delete(h, key)
		}
	}
}

func (t *filteredTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	// ReverseProxy clones the incoming request before its body is read. Keep
	// the live trailer map, whose values are populated when that body ends.
	if trailer, ok := r.Context().Value(requestTrailersKey{}).(http.Header); ok {
		r.Trailer = trailer
	}
	r = r.WithContext(httptrace.WithClientTrace(r.Context(), &httptrace.ClientTrace{
		Got1xxResponse: func(_ int, headers textproto.MIMEHeader) error {
			stripPrivate(http.Header(headers))
			return nil
		},
	}))
	response, err := t.base.RoundTrip(r)
	if err != nil {
		return response, err
	}
	stripPrivate(response.Header)
	connection := []byte(strings.Join(response.Header.Values("Connection"), ","))
	stripTrailers(response.Trailer, connection)
	// A 101 body must retain its io.ReadWriteCloser capability for ReverseProxy.
	if response.StatusCode != http.StatusSwitchingProtocols {
		response.Body = &trailerBody{ReadCloser: response.Body, trailer: response.Trailer, connection: connection}
	}
	return response, nil
}

type trailerBody struct {
	io.ReadCloser
	trailer    http.Header
	connection []byte
}

func (b *trailerBody) Read(p []byte) (int, error) {
	n, err := b.ReadCloser.Read(p)
	if err != nil {
		stripTrailers(b.trailer, b.connection)
	}
	return n, err
}
