package main

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ipc-proxy/ipc"
)

// Observe the actual IPC client's socket write without replacing serialization
// or error handling. Closing the real pipe peer makes failure deterministic.
type lifecycleIPCFailureConn struct {
	net.Conn
	attempts int
	written  int
	writeErr error
}

func (c *lifecycleIPCFailureConn) Write(data []byte) (int, error) {
	c.attempts++
	n, err := c.Conn.Write(data)
	c.written += n
	c.writeErr = err
	return n, err
}

func TestServeWithUpgradeLifecycleAttemptsIPCCompletionAfterPeerDisconnect(t *testing.T) {
	for _, tc := range []struct {
		name       string
		panicValue any
	}{
		{"abort", http.ErrAbortHandler},
		{"unexpected-panic", errors.New("original handler panic")},
	} {
		for _, upgraded := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgraded=%t", tc.name, upgraded), func(t *testing.T) {
				writer, peer := net.Pipe()
				observed := &lifecycleIPCFailureConn{Conn: writer}
				client := ipc.NewClient(observed)
				defer client.Close()
				if err := peer.Close(); err != nil {
					t.Fatal(err)
				}
				var callbackCount int
				var sendErr error
				complete := func() {
					callbackCount++
					sendErr = client.Send(ipc.EndMessage{
						Type:    "end",
						Payload: ipc.EndPayload{Context: ipc.RequestContext{InvocationID: t.Name(), RequestID: 1}},
					})
				}
				var output bytes.Buffer
				responseWriter := &pipeHijackResponseWriter{
					header:     make(http.Header),
					readWriter: bufio.NewReadWriter(bufio.NewReader(strings.NewReader("")), bufio.NewWriter(&output)),
				}
				handler := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					if upgraded {
						_, buffer, err := http.NewResponseController(w).Hijack()
						if err != nil {
							t.Fatal(err)
						}
						if _, err := io.WriteString(buffer, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n"); err != nil {
							t.Fatal(err)
						}
						if err := buffer.Flush(); err != nil {
							t.Fatal(err)
						}
						if callbackCount != 1 || sendErr == nil {
							t.Error("upgrade handshake did not attempt completion before the handler panic")
						}
					}
					panic(tc.panicValue)
				})
				var recovered any
				func() {
					defer func() { recovered = recover() }()
					serveWithUpgradeLifecycle(handler, responseWriter, httptest.NewRequest(http.MethodGet, "http://example.test/", nil), complete)
				}()
				if recovered != tc.panicValue {
					t.Fatalf("panic identity changed: got %v, want original %v", recovered, tc.panicValue)
				}
				if callbackCount != 1 || observed.attempts != 1 {
					t.Fatalf("completion attempts: callbacks=%d writes=%d, want one each", callbackCount, observed.attempts)
				}
				if !errors.Is(sendErr, io.ErrClosedPipe) || !errors.Is(observed.writeErr, io.ErrClosedPipe) || observed.written != 0 {
					t.Fatalf("disconnected completion: send error=%v write error=%v bytes=%d; want actual closed-pipe failure and zero delivered bytes", sendErr, observed.writeErr, observed.written)
				}
			})
		}
	}
}
