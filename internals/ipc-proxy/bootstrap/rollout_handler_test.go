package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/iotest"
	"time"

	"ipc-proxy/ipc"
)

type rolloutRoundTripper func(*http.Request) (*http.Response, error)

func (f rolloutRoundTripper) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

// Exercise the handler's actual rollout branch, not only the lifecycle helpers.
// Both IPC encoders must preserve completion after an aborted response.
func TestProxyHandlerCompletesAbortsInBothModes(t *testing.T) {
	for _, flag := range []string{"", "0", "true", "1"} {
		t.Run("flag="+flag, func(t *testing.T) {
			t.Setenv(experimentalIPCProxyEnv, flag)
			writer, reader := net.Pipe()
			defer reader.Close()
			defer writer.Close()
			writer.SetDeadline(time.Now().Add(5 * time.Second))
			reader.SetDeadline(time.Now().Add(5 * time.Second))
			previous := ipcClient
			ipcClient = ipc.NewClient(writer)
			defer func() { ipcClient = previous }()
			type collectedFrame struct {
				data []byte
				err  error
			}
			collected := make(chan collectedFrame, 1)
			go func() {
				data, err := io.ReadAll(reader)
				collected <- collectedFrame{data, err}
			}()
			handler := newProxyHandler(1, "", rolloutRoundTripper(func(r *http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode:    http.StatusOK,
					Header:        make(http.Header),
					ContentLength: 1,
					Body:          io.NopCloser(iotest.ErrReader(io.ErrUnexpectedEOF)),
					Request:       r,
				}, nil
			}))
			request := httptest.NewRequest("GET", "http://example.test/", nil)
			request.Header.Set("X-Vercel-Internal-Invocation-Id", "rollout")
			request.Header.Set("X-Vercel-Internal-Request-Id", "7")
			request = request.WithContext(context.WithValue(request.Context(), http.ServerContextKey, &http.Server{}))
			func() {
				defer func() {
					if value := recover(); value != http.ErrAbortHandler {
						t.Fatalf("expected response abort, got %v", value)
					}
				}()
				handler.ServeHTTP(httptest.NewRecorder(), request)
			}()
			writer.Close()
			select {
			case frame := <-collected:
				if frame.err != nil {
					t.Fatalf("collect completion: %v", frame.err)
				}
				data := frame.data
				if bytes.Count(data, []byte{0}) != 1 || len(data) == 0 || data[len(data)-1] != 0 {
					t.Fatalf("expected exactly one completion frame: %q", data)
				}
				var message ipc.EndMessage
				if err := json.Unmarshal(data[:len(data)-1], &message); err != nil || message.Type != "end" || message.Payload.Context != (ipc.RequestContext{InvocationID: "rollout", RequestID: 7}) {
					t.Fatalf("completion=%+v error=%v", message, err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("IPC collector did not finish")
			}
		})
	}
}
