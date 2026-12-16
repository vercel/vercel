//go:build linux && optimized

package main

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"sync"
	"testing"
	"time"
)

func TestConcurrentConnectionChurnAndBackendFailures(t *testing.T) {
	const workers, iterations = 8, 20
	var mu sync.Mutex
	calls := map[int]int{}
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id, _ := strconv.Atoi(r.URL.Query().Get("id"))
		mu.Lock()
		calls[id]++
		mu.Unlock()
		body, err := io.ReadAll(r.Body)
		if err != nil {
			t.Error(err)
			return
		}
		if id%5 == 0 {
			c, b, err := w.(http.Hijacker).Hijack()
			if err != nil {
				t.Error(err)
				return
			}
			defer c.Close()
			// An explicit early flush makes the public response start before EOF.
			io.WriteString(b, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: 65536\r\n\r\npartial")
			b.Flush()
			return
		}
		w.Write(body)
	})
	address, _, stop := startOptimizedProxyWithState(t, h, "")
	defer stop()
	inv := t.Name()
	var wg sync.WaitGroup
	for worker := 0; worker < workers; worker++ {
		wg.Add(1)
		go func(worker int) {
			defer wg.Done()
			tr := &http.Transport{MaxIdleConnsPerHost: 1}
			defer tr.CloseIdleConnections()
			client := &http.Client{Transport: tr, Timeout: 5 * time.Second}
			for i := 0; i < iterations; i++ {
				id := worker*iterations + i + 1
				payload := bytes.Repeat([]byte(fmt.Sprintf("worker=%d request=%d;", worker, id)), 97)
				req, err := http.NewRequest("POST", fmt.Sprintf("%s/echo?id=%d", address, id), bytes.NewReader(payload))
				if err != nil {
					t.Error(err)
					return
				}
				req.Header.Set("X-Vercel-Internal-Invocation-Id", inv)
				req.Header.Set("X-Vercel-Internal-Request-Id", strconv.Itoa(id))
				// Mix public socket reuse, raw responses and compatibility handoffs.
				req.Close = i%3 == 0
				if i%4 == 0 {
					req.Header.Set("Te", "trailers")
				}
				response, err := client.Do(req)
				if err != nil {
					t.Errorf("request %d: %v", id, err)
					return
				}
				body, err := io.ReadAll(response.Body)
				response.Body.Close()
				if id%5 == 0 {
					if err == nil {
						t.Errorf("truncated response %d reported success", id)
					}
				} else if err != nil || !bytes.Equal(body, payload) {
					t.Errorf("request %d corrupted: bytes=%d error=%v", id, len(body), err)
				}
			}
		}(worker)
	}
	wg.Wait()
	ids := make([]uint64, workers*iterations)
	for i := range ids {
		ids[i] = uint64(i + 1)
	}
	assertCompletionIDs(t, inv, ids...)
	mu.Lock()
	defer mu.Unlock()
	if len(calls) != workers*iterations {
		t.Fatalf("application saw %d distinct requests", len(calls))
	}
	for id, count := range calls {
		if count != 1 {
			t.Errorf("request %d executed %d times", id, count)
		}
	}
}
