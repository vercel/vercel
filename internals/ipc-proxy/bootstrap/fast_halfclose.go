//go:build linux && optimized

package main

import (
	"net"
	"net/http"
)

// Preserve TCP half-closes through the compatibility wrappers. An upgrade can
// finish sending while its peer still owes a reply; full Close and reservation
// release must wait until both directions finish.
func closeWrite(conn net.Conn) error {
	if writer, ok := conn.(interface{ CloseWrite() error }); ok {
		return writer.CloseWrite()
	}
	return http.ErrNotSupported
}

func (c *reservedConn) CloseWrite() error { return closeWrite(c.Conn) }
func (c *streamConn) CloseWrite() error   { return closeWrite(c.Conn) }
func (c *upgradeConn) CloseWrite() error  { return closeWrite(c.Conn) }
