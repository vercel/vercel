//go:build linux && optimized

package main

import (
	"bytes"
	"errors"
	"io"
	"net"
	"net/http"
	"testing"
)

type halfCloseTestConn struct {
	net.Conn
	writeErr            error
	closeWrites, closes int
}

func (c *halfCloseTestConn) CloseWrite() error { c.closeWrites++; return c.writeErr }
func (c *halfCloseTestConn) Close() error      { c.closes++; return nil }

type closeOnlyTestConn struct {
	net.Conn
	closes int
}

func (c *closeOnlyTestConn) Close() error { c.closes++; return nil }

func halfCloseWrappers(conn net.Conn, release, onClose func()) net.Conn {
	reserved := &reservedConn{Conn: conn, release: release}
	stream := &streamConn{Conn: reserved, reader: reserved, onClose: onClose}
	return &upgradeConn{Conn: stream, reader: stream}
}

func TestCompatibilityWrappersForwardCloseWrite(t *testing.T) {
	for _, test := range []struct {
		name string
		err  error
	}{{"success", nil}, {"error", errors.New("half-close failed")}} {
		t.Run(test.name, func(t *testing.T) {
			underlying := &halfCloseTestConn{writeErr: test.err}
			var releases, closes int
			conn := halfCloseWrappers(underlying, func() { releases++ }, func() { closes++ })
			writer, ok := conn.(interface{ CloseWrite() error })
			if !ok {
				t.Fatal("upgrade wrapper hides CloseWrite")
			}
			if err := writer.CloseWrite(); err != test.err {
				t.Fatalf("CloseWrite error=%v, want %v", err, test.err)
			}
			if underlying.closeWrites != 1 || underlying.closes != 0 || releases != 0 || closes != 0 {
				t.Fatalf("half-close affected lifecycle: underlying=%+v releases=%d closes=%d", underlying, releases, closes)
			}
			conn.Close()
			conn.Close()
			if underlying.closes != 1 || releases != 1 || closes != 1 {
				t.Fatalf("full close did not release once: underlying=%+v releases=%d closes=%d", underlying, releases, closes)
			}
		})
	}
}

func TestCompatibilityWrappersRejectUnsupportedCloseWrite(t *testing.T) {
	underlying := &closeOnlyTestConn{}
	var releases, closes int
	conn := halfCloseWrappers(underlying, func() { releases++ }, func() { closes++ })
	writer, ok := conn.(interface{ CloseWrite() error })
	if !ok {
		t.Fatal("upgrade wrapper hides CloseWrite")
	}
	if err := writer.CloseWrite(); !errors.Is(err, http.ErrNotSupported) {
		t.Fatalf("CloseWrite error=%v, want ErrNotSupported", err)
	}
	if underlying.closes != 0 || releases != 0 || closes != 0 {
		t.Fatal("unsupported half-close closed the connection")
	}
	conn.Close()
	if underlying.closes != 1 || releases != 1 || closes != 1 {
		t.Fatal("full close did not release the connection")
	}
}

func TestCompatibilityHalfClosePreservesBufferedReply(t *testing.T) {
	peer, socket := relayTCPPair(t)
	var releases, closes int
	reserved := &reservedConn{Conn: socket, release: func() { releases++ }}
	stream := &streamConn{Conn: reserved, reader: io.MultiReader(bytes.NewBufferString("stream-buffer|"), reserved), onClose: func() { closes++ }}
	conn := &upgradeConn{Conn: stream, reader: io.MultiReader(bytes.NewBufferString("upgrade-buffer|"), stream)}
	writer, ok := any(conn).(interface{ CloseWrite() error })
	if !ok {
		t.Fatal("upgrade wrapper hides CloseWrite")
	}
	if err := writer.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	if body, err := io.ReadAll(peer); err != nil || len(body) != 0 {
		t.Fatalf("peer did not receive FIN: body=%q error=%v", body, err)
	}
	const reply = "reply after receiving FIN"
	if _, err := io.WriteString(peer, reply); err != nil {
		t.Fatal(err)
	}
	if err := peer.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	body, err := io.ReadAll(conn)
	if err != nil || string(body) != "upgrade-buffer|stream-buffer|"+reply {
		t.Fatalf("buffered reply=%q error=%v", body, err)
	}
	if releases != 0 || closes != 0 {
		t.Fatal("half-close released the connection before full Close")
	}
	conn.Close()
	if releases != 1 || closes != 1 {
		t.Fatal("full Close did not release the connection")
	}
}
