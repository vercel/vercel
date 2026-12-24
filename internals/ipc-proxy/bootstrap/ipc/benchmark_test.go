package ipc

import (
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

// Isolate serialization, locking and allocations from socket scheduling. The
// HTTP harness separately measures real Unix-socket completion messages.
type benchmarkDiscardConn struct{}

func (benchmarkDiscardConn) Write(p []byte) (int, error)      { return len(p), nil }
func (benchmarkDiscardConn) Read([]byte) (int, error)         { return 0, io.EOF }
func (benchmarkDiscardConn) Close() error                     { return nil }
func (benchmarkDiscardConn) LocalAddr() net.Addr              { return &net.UnixAddr{Name: "discard", Net: "unix"} }
func (benchmarkDiscardConn) RemoteAddr() net.Addr             { return &net.UnixAddr{Name: "discard", Net: "unix"} }
func (benchmarkDiscardConn) SetDeadline(time.Time) error      { return nil }
func (benchmarkDiscardConn) SetReadDeadline(time.Time) error  { return nil }
func (benchmarkDiscardConn) SetWriteDeadline(time.Time) error { return nil }

func BenchmarkIPCCompletion(b *testing.B) {
	for _, id := range []struct{ name, value string }{
		{"short", "benchmark-invocation"},
		{"escaped", "quotes\"backslash\\newline\n<>&\u2028"},
		{"large", strings.Repeat("invocation-", 100)},
	} {
		for _, reused := range []bool{false, true} {
			name := "marshal"
			if reused {
				name = "reused"
			}
			for _, parallel := range []bool{false, true} {
				execution := "serial"
				if parallel {
					execution = "contended"
				}
				b.Run(id.name+"/"+name+"/"+execution, func(b *testing.B) {
					client := NewClient(benchmarkDiscardConn{})
					context := RequestContext{InvocationID: id.value, RequestID: 123456789}
					send := func() {
						var err error
						if reused {
							err = client.SendEnd(context)
						} else {
							err = client.Send(EndMessage{Type: "end", Payload: EndPayload{Context: context}})
						}
						if err != nil {
							b.Error(err)
						}
					}
					send() // Allocate reusable encoding storage outside the timed section.
					b.ReportAllocs()
					b.ResetTimer()
					if parallel {
						b.RunParallel(func(pb *testing.PB) {
							for pb.Next() {
								send()
							}
						})
					} else {
						for i := 0; i < b.N; i++ {
							send()
						}
					}
				})
			}
		}
	}
}
