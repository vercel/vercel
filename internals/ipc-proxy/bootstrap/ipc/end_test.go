package ipc

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

func captureEndFrames(t *testing.T, send func(*Client)) [][]byte {
	t.Helper()
	writer, reader := net.Pipe()
	defer writer.Close()
	defer reader.Close()
	if err := writer.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := reader.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	type result struct {
		frames [][]byte
		err    error
	}
	done := make(chan result, 1)
	go func() {
		var frames [][]byte
		r := bufio.NewReader(reader)
		for {
			frame, err := r.ReadBytes(0)
			if err == io.EOF && len(frame) == 0 {
				done <- result{frames: frames}
				return
			}
			if err != nil {
				done <- result{frames: frames, err: err}
				return
			}
			frames = append(frames, frame)
		}
	}()
	client := NewClient(writer)
	send(client)
	if err := client.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case result := <-done:
		if result.err != nil {
			t.Fatal(result.err)
		}
		return result.frames
	case <-time.After(5 * time.Second):
		t.Fatal("IPC reader did not finish")
		return nil
	}
}

func TestSendEndMatchesLifecycleWireFormat(t *testing.T) {
	contexts := []RequestContext{
		{InvocationID: strings.Repeat("large\n<&>\x00", 1024), RequestID: 1},
		{InvocationID: "short", RequestID: 2},
		{InvocationID: "quotes\"\\\n\r\t\x00é雪\u2028\u2029", RequestID: math.MaxUint64},
		{},
	}
	frames := captureEndFrames(t, func(client *Client) {
		for _, context := range contexts {
			if err := client.SendEnd(context); err != nil {
				t.Fatal(err)
			}
			if err := client.Send(EndMessage{Type: "end", Payload: EndPayload{Context: context}}); err != nil {
				t.Fatal(err)
			}
		}
	})
	if len(frames) != 2*len(contexts) {
		t.Fatalf("frames=%d, want %d", len(frames), 2*len(contexts))
	}
	for i, context := range contexts {
		want, err := json.Marshal(EndMessage{Type: "end", Payload: EndPayload{Context: context}})
		if err != nil {
			t.Fatal(err)
		}
		want = append(want, 0)
		if !bytes.Equal(frames[2*i], want) || !bytes.Equal(frames[2*i+1], want) {
			t.Fatalf("context %d: SendEnd=%q Send=%q want=%q", i, frames[2*i], frames[2*i+1], want)
		}
	}
}

func TestSendEndAndSendSerializeConcurrentFrames(t *testing.T) {
	const writers, count = 8, 32
	frames := captureEndFrames(t, func(client *Client) {
		var wg sync.WaitGroup
		for worker := 0; worker < writers; worker++ {
			wg.Add(1)
			go func(worker int) {
				defer wg.Done()
				for i := 0; i < count; i++ {
					context := RequestContext{InvocationID: fmt.Sprintf("worker-%d\n\x00<&>", worker), RequestID: uint64(worker*count + i + 1)}
					var err error
					if i%2 == 0 {
						err = client.SendEnd(context)
					} else {
						err = client.Send(EndMessage{Type: "end", Payload: EndPayload{Context: context}})
					}
					if err != nil {
						t.Error(err)
						return
					}
				}
			}(worker)
		}
		wg.Wait()
	})
	if len(frames) != writers*count {
		t.Fatalf("frames=%d, want %d", len(frames), writers*count)
	}
	seen := make(map[RequestContext]bool)
	for _, frame := range frames {
		var message EndMessage
		if err := json.Unmarshal(frame[:len(frame)-1], &message); err != nil {
			t.Fatal(err)
		}
		context := message.Payload.Context
		if message.Type != "end" || context.RequestID == 0 || context.RequestID > writers*count || seen[context] {
			t.Fatalf("invalid or duplicate end frame: %q", frame)
		}
		worker := (context.RequestID - 1) / count
		if context.InvocationID != fmt.Sprintf("worker-%d\n\x00<&>", worker) {
			t.Fatalf("mixed context in frame: %q", frame)
		}
		seen[context] = true
	}
}

func TestSendEndNilClient(t *testing.T) {
	var client *Client
	if err := client.SendEnd(RequestContext{InvocationID: "local", RequestID: 1}); err != nil {
		t.Fatal(err)
	}
}

func TestSendEndPreservesWriteDeadline(t *testing.T) {
	writer, reader := net.Pipe()
	defer writer.Close()
	defer reader.Close()
	client := &Client{conn: writer, timeout: 100 * time.Millisecond}
	var networkError net.Error
	if err := client.SendEnd(RequestContext{InvocationID: "blocked", RequestID: 1}); !errors.As(err, &networkError) || !networkError.Timeout() {
		t.Fatalf("stalled SendEnd: got %v, want write timeout", err)
	}

	// A second write must refresh the expired deadline and reset the reusable
	// frame, rather than inheriting the failed write's context or bytes.
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		close(ready)
		frame, err := bufio.NewReader(reader).ReadBytes(0)
		if err == nil {
			var message EndMessage
			err = json.Unmarshal(frame[:len(frame)-1], &message)
			if err == nil && (message.Type != "end" || message.Payload.Context != (RequestContext{InvocationID: "recovered", RequestID: 2})) {
				err = fmt.Errorf("incorrect frame after timeout: %q", frame)
			}
		}
		done <- err
	}()
	<-ready
	if err := client.SendEnd(RequestContext{InvocationID: "recovered", RequestID: 2}); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("IPC reader did not receive refreshed-deadline frame")
	}
}
