//go:build linux && optimized

package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestFragmentedHeaderAdmissionClosesWithoutFabricatedCompletion(t *testing.T) {
	for _, limit := range []string{"slots", "buffer"} {
		for _, metadataFirst := range []bool{false, true} {
			placement := "metadata-after-padding"
			if metadataFirst {
				placement = "metadata-before-padding"
			}
			t.Run(limit+"/"+placement, func(t *testing.T) {
				var calls atomic.Int32
				address, f, stop := startOptimizedProxyWithState(t, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
					calls.Add(1)
					io.WriteString(w, "application")
				}), "")
				defer stop()
				c, reader := scenarioConn(t, address)
				defer c.Close()
				waitFor(t, func() bool { return f.clients.Load() == 1 })
				var heldSlow, heldBytes int64
				release := func() {
					if heldSlow != 0 {
						f.slowCount.Add(-heldSlow)
						heldSlow = 0
					}
					if heldBytes != 0 {
						bufferBytes.Add(-heldBytes)
						heldBytes = 0
					}
				}
				defer release()
				if limit == "slots" {
					heldSlow = maxSlow
					f.slowCount.Add(heldSlow)
				} else {
					heldBytes = int64(bufferBudget) - bufferBytes.Load() - streamReservation/2
					bufferBytes.Add(heldBytes)
				}
				invocation, sentinelInvocation := t.Name(), t.Name()+"-sentinel"
				metadata := fmt.Sprintf("X-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n", invocation)
				prefix := "GET /large HTTP/1.1\r\nHost: test\r\n"
				if metadataFirst {
					prefix += metadata
				}
				prefix += "X-Pad: " + strings.Repeat("x", requestLimit+4096)
				// No header terminator exists until after rejection is observed. This makes
				// the fragmented request deterministic regardless of TCP packet boundaries.
				if _, err := io.WriteString(c, prefix); err != nil && !proxyTestConnectionReset(err) && !errors.Is(err, syscall.EPIPE) {
					t.Fatal(err)
				}
				assertAdmissionTransportClosed(t, reader)
				remaining := "\r\n"
				if !metadataFirst {
					remaining += metadata
				}
				remaining += fmt.Sprintf("\r\nGET /sentinel HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 99\r\n\r\n", sentinelInvocation)
				// The peer may already reject writes. Buffered future bytes must never
				// become another request or invent completion metadata after denial.
				_, _ = io.WriteString(c, remaining)
				assertAdmissionTransportClosed(t, reader)
				waitFor(t, func() bool {
					return f.clients.Load() == 0 && f.slowCount.Load() == heldSlow && bufferBytes.Load() == heldBytes && f.upstreams.Load() == 0
				})
				assertCompletionIDs(t, invocation)
				assertCompletionIDs(t, sentinelInvocation)
				if calls.Load() != 0 {
					t.Fatalf("fragmented header reached application %d times", calls.Load())
				}
				release()
				client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 3 * time.Second}
				defer client.CloseIdleConnections()
				response := request(t, client, address+"/recover", "GET", invocation, 2, nil)
				body, err := io.ReadAll(response.Body)
				response.Body.Close()
				if err != nil || response.StatusCode != 200 || string(body) != "application" || calls.Load() != 1 {
					t.Fatalf("recovery response=%d body=%q calls=%d err=%v", response.StatusCode, body, calls.Load(), err)
				}
				assertCompletionIDs(t, invocation, 2)
				assertCompletionIDs(t, sentinelInvocation)
				stop()
			})
		}
	}
}

func TestLargeHeaderBeyondInputBufferCompletesThroughCompatibility(t *testing.T) {
	var calls atomic.Int32
	address, f, stop := startOptimizedProxyWithState(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if len(r.Header.Get("X-Pad")) != 96<<10 {
			t.Errorf("large header length=%d", len(r.Header.Get("X-Pad")))
		}
		io.WriteString(w, "application")
	}), "")
	defer stop()
	c, reader := scenarioConn(t, address)
	defer c.Close()
	invocation := t.Name()
	// IPC metadata occurs beyond the reactor's entire 64KiB input buffer. The
	// available compatibility bridge must continue reading it from the socket.
	raw := "GET /large HTTP/1.1\r\nHost: test\r\nX-Pad: " + strings.Repeat("x", 96<<10) +
		fmt.Sprintf("\r\nConnection: close\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", invocation)
	scenarioWrite(t, c, raw)
	response, body := scenarioResponse(t, reader, "GET")
	if response.StatusCode != 200 || string(body) != "application" || calls.Load() != 1 {
		t.Fatalf("large header response=%d body=%q calls=%d", response.StatusCode, body, calls.Load())
	}
	assertAdmissionTransportClosed(t, reader)
	c.Close()
	f.transport.CloseIdleConnections()
	waitFor(t, func() bool {
		return f.clients.Load() == 0 && f.upstreams.Load() == 0 && f.slowCount.Load() == 0 && bufferBytes.Load() == 0
	})
	assertCompletionIDs(t, invocation, 1)
	stop()
}
