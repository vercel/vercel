package main

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestHTTPAbortedResponsesKeepConcurrentInvocationsIsolated(t *testing.T) {
	const invocations, perInvocation = 16, 2
	const total = invocations * perInvocation
	release := make(chan struct{})
	var releaseOnce sync.Once
	unblock := func() { releaseOnce.Do(func() { close(release) }) }
	var callsMu sync.Mutex
	calls := make(map[string]int)
	address, stop := startOriginalProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		callsMu.Lock()
		calls[r.URL.Path]++
		callsMu.Unlock()
		prefix := "partial:" + r.URL.Path
		w.Header().Set("Content-Length", fmt.Sprint(len(prefix)+1024))
		w.Header().Set("Content-Type", "text/event-stream")
		if _, err := io.WriteString(w, prefix); err != nil {
			t.Error(err)
			return
		}
		w.(http.Flusher).Flush()
		// No response may end until every public client has received its prefix.
		<-release
		// Returning with a short Content-Length makes net/http close the response.
	}))
	defer stop()
	defer unblock()

	transport := &http.Transport{DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 15 * time.Second}
	ready := make(chan struct{}, total)
	results := make(chan error, total)
	var workers sync.WaitGroup
	names := make([]string, invocations)
	for invocation := 0; invocation < invocations; invocation++ {
		names[invocation] = fmt.Sprintf("%s/invocation-%d", t.Name(), invocation)
		for id := 1; id <= perInvocation; id++ {
			workers.Add(1)
			go func(invocation, id int) {
				defer workers.Done()
				results <- func() error {
					path := fmt.Sprintf("/invocation-%d/request-%d", invocation, id)
					req, err := http.NewRequest("POST", address+path, nil)
					if err != nil {
						return err
					}
					req.Header.Set("X-Vercel-Internal-Invocation-Id", names[invocation])
					req.Header.Set("X-Vercel-Internal-Request-Id", fmt.Sprint(id))
					response, err := client.Do(req)
					if err != nil {
						return fmt.Errorf("%s: request: %w", path, err)
					}
					defer response.Body.Close()
					prefix := "partial:" + path
					first := make([]byte, len(prefix))
					if _, err := io.ReadFull(response.Body, first); err != nil {
						return fmt.Errorf("%s: prefix: %w", path, err)
					}
					if response.StatusCode != 200 || string(first) != prefix {
						return fmt.Errorf("%s: status=%d prefix=%q", path, response.StatusCode, first)
					}
					ready <- struct{}{}
					rest, err := io.ReadAll(response.Body)
					// Require the precise truncation result, not just any error (in
					// particular a client deadline cannot satisfy this assertion).
					if !errors.Is(err, io.ErrUnexpectedEOF) || len(rest) != 0 {
						return fmt.Errorf("%s: abort tail=%q error=%v", path, rest, err)
					}
					return nil
				}()
			}(invocation, id)
		}
	}
	// Even on an assertion failure, release handlers and join clients before
	// stopping the process fixture or allowing test-owned state to disappear.
	defer func() { unblock(); workers.Wait() }()
	timer := time.NewTimer(10 * time.Second)
	defer timer.Stop()
	for n := 0; n < total; n++ {
		select {
		case <-ready:
		case err := <-results:
			t.Fatalf("request ended before all %d responses overlapped: %v", total, err)
		case <-timer.C:
			t.Fatalf("only %d/%d response prefixes arrived before overlap deadline", n, total)
		}
	}
	ipcBarrier(t)
	for _, invocation := range names {
		if got := completions(invocation); len(got) != 0 {
			t.Fatalf("unfinished invocation %s completed: %v", invocation, got)
		}
	}
	unblock()
	workers.Wait()
	for n := 0; n < total; n++ {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	for _, invocation := range names {
		assertCompletionIDs(t, invocation, 1, 2)
	}

	callsMu.Lock()
	if len(calls) != total {
		t.Errorf("backend saw %d distinct requests, want %d", len(calls), total)
	}
	for invocation := 0; invocation < invocations; invocation++ {
		for id := 1; id <= perInvocation; id++ {
			path := fmt.Sprintf("/invocation-%d/request-%d", invocation, id)
			if calls[path] != 1 {
				t.Errorf("%s executed %d times, want 1", path, calls[path])
			}
		}
	}
	callsMu.Unlock()

	// Teardown drains the collector and audits late duplicates. Also reject
	// completions assigned to an unexpected invocation rather than only checking
	// the expected buckets.
	collector := activeProxyTest
	stop()
	collector.mu.Lock()
	defer collector.mu.Unlock()
	if len(collector.ends) != invocations {
		t.Errorf("completion invocation count=%d, want %d", len(collector.ends), invocations)
	}
	for invocation := range collector.ends {
		if !strings.HasPrefix(invocation, t.Name()+"/invocation-") {
			t.Errorf("unexpected completion invocation %q", invocation)
		}
	}
}
