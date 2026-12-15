//go:build linux && optimized

package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	"unicode/utf8"

	"ipc-proxy/ipc"
)

type RequestContext = ipc.RequestContext

const maxSockets = 1024
const maxSlow = 128
const bufferBudget = 256 << 20
const socketReservation = 192 << 10
const streamReservation = 2 << 20

var socketCount atomic.Int64
var bufferBytes atomic.Int64

type backendInfo struct {
	Unix string
	Port int
}
type frontend struct {
	servicePrefix                            string
	handler                                  http.Handler
	backends                                 []backendInfo
	draining, force                          atomic.Bool
	drainOnce                                sync.Once
	activeMu                                 sync.Mutex
	active                                   map[*streamConn]bool
	slowCount, clients, upstreams, idleCount atomic.Int64
	wg                                       sync.WaitGroup
	transport                                *http.Transport
}

func endIPC(c RequestContext) {
	if c.InvocationID != "" {
		writeEndIPC(c)
	}
}
func rawContext(h *messageHeader) RequestContext {
	var c RequestContext
	var haveInvocation, haveRequest bool
	for _, v := range h.fields[:h.n] {
		if !haveInvocation && eq(v.name, "X-Vercel-Internal-Invocation-Id") {
			c.InvocationID = string(v.value)
			haveInvocation = true
		}
		if !haveRequest && eq(v.name, "X-Vercel-Internal-Request-Id") {
			c.RequestID, _ = strconv.ParseUint(string(v.value), 10, 64)
			haveRequest = true
		}
	}
	return c
}
func finishIPC(c *eventClient) { ctx := c.ipc; c.ipc = RequestContext{}; endIPC(ctx) }
func (f *frontend) reserve() bool {
	if socketCount.Add(1) > maxSockets {
		socketCount.Add(-1)
		return false
	}
	if bufferBytes.Add(socketReservation) > bufferBudget {
		bufferBytes.Add(-socketReservation)
		socketCount.Add(-1)
		return false
	}
	return true
}
func (f *frontend) reserveKind(client bool) bool {
	counter := &f.upstreams
	if client {
		counter = &f.clients
	}
	if counter.Add(1) > 512 {
		counter.Add(-1)
		return false
	}
	if !f.reserve() {
		counter.Add(-1)
		return false
	}
	return true
}
func (f *frontend) releaseKind(client bool) {
	if client {
		f.clients.Add(-1)
	} else {
		f.upstreams.Add(-1)
	}
	socketCount.Add(-1)
	bufferBytes.Add(-socketReservation)
}
func privateHeader(name string) bool {
	const prefix = "X-Vercel-Internal-"
	return len(name) >= len(prefix) && strings.EqualFold(name[:len(prefix)], prefix)
}

type reservedConn struct {
	net.Conn
	once    sync.Once
	release func()
}

func (c *reservedConn) Close() error { e := c.Conn.Close(); c.once.Do(c.release); return e }

func (f *frontend) dial(ctx context.Context, network, addr string) (net.Conn, error) {
	if !f.reserveKind(false) {
		return nil, errors.New("socket budget")
	}
	d := net.Dialer{Timeout: 5 * time.Second}
	c, e := d.DialContext(ctx, "tcp", fmt.Sprintf("127.0.0.1:%d", f.backends[0].Port))
	if e != nil {
		f.releaseKind(false)
		return nil, e
	}
	return &reservedConn{Conn: c, release: func() { f.releaseKind(false) }}, nil
}
func (f *frontend) beginDrain() {
	f.drainOnce.Do(func() {
		f.draining.Store(true)
		f.force.Store(true)
		f.transport.CloseIdleConnections()
		f.activeMu.Lock()
		for c := range f.active {
			c.Close()
		}
		f.activeMu.Unlock()
	})
}
func newFrontend(port int) *frontend {
	f := &frontend{backends: []backendInfo{{Port: port}}}
	f.transport = http.DefaultTransport.(*http.Transport).Clone()
	f.transport.MaxIdleConns = 128
	f.transport.MaxIdleConnsPerHost = 128
	f.transport.DialContext = f.dial
	f.handler = newProxyHandler(port, "", &filteredTransport{base: f.transport})
	return f
}
func validHost(s string) bool {
	if s == "" || strings.ContainsAny(s, "/\\@,# \t\r\n") {
		return false
	}
	ok, e := neturlHost(s)
	return e == nil && ok
}
func (f *frontend) requestHeader(out []byte, h *messageHeader, host []byte, remote string) ([]byte, error) {
	for _, v := range h.fields[:h.n] {
		if eq(v.name, "X-Forwarded-Host") {
			if len(v.value) > 0 {
				host = v.value
				if !validHost(string(host)) {
					return nil, errors.New("invalid Host")
				}
			}
			break
		}
	}
	// checkedRequestHeader already validated the original Host.
	var chain []byte
	haveForwardedFor := false
	for _, v := range h.fields[:h.n] {
		if hopHeader(v.name, h.connection) {
			if eq(v.name, "Te") {
				return nil, errors.New("Te header needs compatibility handling")
			}
			continue
		}
		if privateHeader(string(v.name)) || eq(v.name, "Host") {
			continue
		}
		if eq(v.name, "X-Forwarded-For") {
			if haveForwardedFor {
				chain = append(chain, ',', ' ')
			}
			chain = append(chain, v.value...)
			haveForwardedFor = true
			continue
		}
		out = append(out, v.raw...)
	}
	if haveForwardedFor {
		chain = append(chain, ',', ' ')
	}
	chain = append(chain, remote...)
	out = append(out, "Host: "...)
	out = append(out, host...)
	out = append(out, "\r\nX-Forwarded-For: "...)
	out = append(out, chain...)
	return append(out, "\r\n\r\n"...), nil
}
func validateFraming(h *messageHeader) error {
	te := 0
	for _, f := range h.fields[:h.n] {
		if eq(f.name, "Transfer-Encoding") {
			te++
			if !eq(f.value, "chunked") {
				return errors.New("unsupported transfer coding")
			}
		}
	}
	if te > 1 || te > 0 && h.hasLength {
		return errors.New("ambiguous framing")
	}
	if len(h.connection) == 0 {
		return nil
	}
	for _, s := range bytes.Split(h.connection, []byte(",")) {
		s = bytes.TrimSpace(s)
		if len(h.connection) > 0 && len(s) == 0 {
			return errors.New("empty Connection option")
		}
		for _, c := range s {
			if !token(c) {
				return errors.New("invalid Connection option")
			}
		}
		if eq(s, "Content-Length") || eq(s, "Transfer-Encoding") || eq(s, "Host") {
			return errors.New("framing Connection option")
		}
	}
	return nil
}
func validTarget(target string) (*url.URL, error) {
	for _, b := range []byte(target) {
		if b < 33 || b > 126 {
			return nil, errors.New("request target must be ASCII escaped")
		}
	}
	if !strings.HasPrefix(target, "/") || strings.HasPrefix(target, "//") || strings.ContainsAny(target, "\\#\r\n\t ") {
		return nil, errors.New("invalid request target")
	}
	u, e := url.ParseRequestURI(target)
	if e != nil || u.Host != "" || u.IsAbs() {
		return nil, errors.New("invalid origin form")
	}
	if strings.Contains(u.EscapedPath(), "//") {
		return nil, errors.New("ambiguous separators")
	}
	if strings.Count(u.EscapedPath(), "/") > 128 {
		return nil, errors.New("path depth limit")
	}
	for path := u.EscapedPath(); ; {
		raw, rest, more := strings.Cut(path, "/")
		s, e := url.PathUnescape(raw)
		for components := s; ; {
			component, tail, next := strings.Cut(components, "/")
			if component == "." || component == ".." {
				return nil, errors.New("ambiguous encoded dot segment")
			}
			if !next {
				break
			}
			components = tail
		}
		if !utf8.ValidString(s) {
			return nil, errors.New("invalid UTF-8 path")
		}
		for _, b := range []byte(s) {
			if b < 32 || b == 127 {
				return nil, errors.New("invalid escaped path")
			}
		}
		if e != nil || s == "." || s == ".." || strings.ContainsAny(s, "\\\x00\r\n") {
			return nil, errors.New("ambiguous path")
		}
		if !more {
			break
		}
		path = rest
	}
	return u, nil
}
func sockaddrIP(a syscall.Sockaddr) string {
	switch a := a.(type) {
	case *syscall.SockaddrInet4:
		return net.IP(a.Addr[:]).String()
	case *syscall.SockaddrInet6:
		return net.IP(a.Addr[:]).String()
	}
	return ""
}

func neturlHost(host string) (bool, error) {
	for _, c := range []byte(host) {
		if c < 33 || c > 126 {
			return false, errors.New("invalid authority")
		}
	}
	u, err := url.Parse("http://" + host)
	return err == nil && u.Host == host && u.Hostname() != "", err
}
