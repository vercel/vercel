//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"net"
	"net/http"
	"net/textproto"
	"os"
	"strconv"
	"strings"
	"sync"

	"ipc-proxy/ipc"
)

func takeConn(c *eventConn) (net.Conn, error) {
	f := os.NewFile(uintptr(c.fd), "frontend socket")
	conn, e := net.FileConn(f)
	f.Close()
	return conn, e
}
func (l *eventLoop) detach(c *eventConn) (net.Conn, error) {
	l.poll.remove(c.fd)
	delete(l.conns, c.fd)
	c.closed = true
	conn, e := takeConn(c)
	if e != nil {
		if c.reserved {
			l.server.releaseKind(c.client != nil)
			c.reserved = false
		}
		return nil, e
	}
	if c.reserved {
		c.reserved = false
		return &reservedConn{Conn: conn, release: func() { l.server.releaseKind(c.client != nil) }}, nil
	}
	return conn, nil
}
func (l *eventLoop) slow(c *eventClient, u *eventUpstream) {
	f := l.server
	// Keep lifecycle ownership until the public socket transfers successfully.
	if f.slowCount.Add(1) > maxSlow {
		f.slowCount.Add(-1)
		l.rejectHandoff(c)
		return
	}
	if bufferBytes.Add(streamReservation) > bufferBudget {
		bufferBytes.Add(-streamReservation)
		f.slowCount.Add(-1)
		l.rejectHandoff(c)
		return
	}
	var prefix []byte
	if u != nil {
		if c.upload {
			// The backend already has the headers and the forwarded body prefix.
			// Let the streaming transport own only the remaining upload bytes.
			h, e := parseHeader(c.request)
			if e != nil {
				l.fail(c, 502)
				f.slowCount.Add(-1)
				bufferBytes.Add(-streamReservation)
				return
			}
			prefix = append(prefix, h.line...)
			prefix = append(prefix, '\r', '\n')
			for _, field := range h.fields[:h.n] {
				if !eq(field.name, "Content-Length") && !eq(field.name, "Connection") {
					prefix = append(prefix, field.raw...)
				}
			}
			prefix = append(prefix, "Content-Length: "...)
			prefix = strconv.AppendInt(prefix, c.bodyRemaining, 10)
			prefix = append(prefix, '\r', '\n')
			if c.close {
				prefix = append(prefix, "Connection: close\r\n"...)
			}
			prefix = append(prefix, '\r', '\n')
		} else {
			prefix = append(prefix, c.request...)
		}
	}
	if u != nil || !c.upload || c.bodyRemaining == 0 {
		prefix = append(prefix, c.input[:c.used]...)
	}
	var upstream net.Conn
	var initial []byte
	var err error
	if u != nil {
		initial = append([]byte(nil), u.buffer[:u.used]...)
		u.client = nil
		c.up = nil
		upstream, err = l.detach(u.ec)
		if err != nil {
			f.slowCount.Add(-1)
			bufferBytes.Add(-streamReservation)
			l.fail(c, 502)
			return
		}
	}
	client, err := l.detach(c.ec)
	if err != nil {
		finishIPC(c)
		if upstream != nil {
			upstream.Close()
		}
		f.slowCount.Add(-1)
		bufferBytes.Add(-streamReservation)
		return
	}
	pendingIPC := c.ipc
	c.ipc = RequestContext{} // The direct-socket handler now owns the lifecycle.
	f.wg.Add(1)
	go func() {
		defer f.wg.Done()
		defer f.slowCount.Add(-1)
		defer bufferBytes.Add(-streamReservation)
		defer client.Close()
		if upstream != nil {
			defer upstream.Close()
		}
		if !f.serveStream(client, prefix, upstream, initial) {
			if upstream != nil {
				endIPC(pendingIPC) // The application already received this request.
			} else if f.draining.Load() {
				// Ordinary net/http rejections retain the legacy no-handler
				// lifecycle. On drain, trust only complete, validated headers.
				endIPC(rejectedRequestContext(prefix))
			}
		}
	}()
}

func (l *eventLoop) rejectHandoff(c *eventClient) {
	// Compatibility requests can reach admission before the fast parser has
	// captured their context. Recover it only from complete, valid headers on
	// rejection. A busy exchange already owns its context; its input is body
	// data and must never be interpreted as another request.
	if !c.busy {
		c.ipc = rejectedRequestContext(c.input[:c.used])
	}
	if c.ipc.InvocationID == "" {
		// A completed HTTP error would still make the runtime await End.
		// Without validated metadata, fail the exchange before completing a
		// final response rather than inventing End from partial headers.
		l.closeConn(c.ec)
		return
	}
	l.fail(c, http.StatusServiceUnavailable)
}

func rejectedRequestContext(raw []byte) RequestContext {
	// This reader cannot touch the socket or wait for additional upload bytes.
	r, err := http.ReadRequest(bufio.NewReader(bytes.NewReader(raw)))
	if err != nil || r.ProtoMajor != 1 || r.URL.Path == "/_vercel/ping" || r.Method == "OPTIONS" && r.RequestURI == "*" {
		return RequestContext{}
	}
	if expect := r.Header.Get("Expect"); expect != "" {
		continueAllowed := false
		for _, value := range strings.FieldsFunc(expect, func(b rune) bool { return b == ',' || b == ' ' || b == '\t' }) {
			if strings.EqualFold(value, "100-continue") {
				continueAllowed = true
				break
			}
		}
		if !continueAllowed {
			return RequestContext{}
		}
	}
	// ReadRequest deletes Host and omits Server's final header validation.
	// Keep the original Host even for absolute-form targets, where r.Host
	// comes from the URL instead, and apply those checks before trusting IDs.
	reader := textproto.NewReader(bufio.NewReader(bytes.NewReader(raw)))
	if _, err := reader.ReadLine(); err != nil {
		return RequestContext{}
	}
	headers, err := reader.ReadMIMEHeader()
	if err != nil {
		return RequestContext{}
	}
	hosts, haveHost := headers["Host"]
	if r.ProtoAtLeast(1, 1) && !haveHost && r.Method != "CONNECT" {
		return RequestContext{}
	}
	for _, host := range hosts {
		for i := 0; i < len(host); i++ {
			b := host[i]
			if b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z' || b >= '0' && b <= '9' || strings.IndexByte("!$%&'()*+,-.:;=[]_~", b) >= 0 {
				continue
			}
			return RequestContext{}
		}
	}
	for name, values := range headers {
		for i := 0; i < len(name); i++ {
			if !token(name[i]) {
				return RequestContext{}
			}
		}
		for _, value := range values {
			for i := 0; i < len(value); i++ {
				if value[i] < 32 && value[i] != '\t' || value[i] == 127 {
					return RequestContext{}
				}
			}
		}
	}
	return ipc.ContextFromRequest(r)
}

type streamConn struct {
	net.Conn
	reader  io.Reader
	readMu  sync.Mutex
	once    sync.Once
	onClose func()
}

func (c *streamConn) Read(p []byte) (int, error) {
	c.readMu.Lock()
	defer c.readMu.Unlock()
	return c.reader.Read(p)
}
func (c *streamConn) Close() error {
	var err error
	c.once.Do(func() {
		err = c.Conn.Close()
		if c.onClose != nil {
			c.onClose()
		}
	})
	return err
}

type oneListener struct {
	conn      net.Conn
	once      sync.Once
	done      chan struct{}
	closeOnce sync.Once
}

func (l *oneListener) Accept() (net.Conn, error) {
	var c net.Conn
	l.once.Do(func() { c = l.conn })
	if c != nil {
		return c, nil
	}
	<-l.done
	return nil, net.ErrClosed
}
func (l *oneListener) Close() error   { l.closeOnce.Do(func() { close(l.done) }); return nil }
func (l *oneListener) Addr() net.Addr { return l.conn.LocalAddr() }
func checkedRequest(raw []byte) error {
	_, err := checkedRequestHeader(raw)
	return err
}
func checkedRequestHeader(raw []byte) (h messageHeader, err error) {
	err = checkedRequestHeaderInto(raw, &h)
	return
}
func checkedRequestHeaderInto(raw []byte, h *messageHeader) error {
	h.reset()
	if len(raw) > requestLimit || !bytes.HasSuffix(raw, []byte("\r\n\r\n")) || bytes.Index(raw, []byte("\r\n\r\n")) != len(raw)-4 {
		return errors.New("incomplete header")
	}
	e := parseHeaderInto(raw, h)
	if e != nil {
		return e
	}
	method, tail, first := bytes.Cut(h.line, []byte(" "))
	target, version, second := bytes.Cut(tail, []byte(" "))
	if !first || !second || len(method) == 0 || string(method) == "CONNECT" || string(version) != "HTTP/1.1" {
		return errors.New("HTTP/1.1 origin form required")
	}
	for _, c := range method {
		if !token(c) {
			return errors.New("invalid method")
		}
	}
	if _, e = validTarget(string(target)); e != nil {
		return e
	}
	hosts := 0
	for _, v := range h.fields[:h.n] {
		if eq(v.name, "Host") {
			hosts++
			h.host = v.value
			if !validHost(string(v.value)) {
				return errors.New("invalid Host")
			}
		}
	}
	if hosts != 1 {
		return errors.New("one Host required")
	}
	return nil
}
