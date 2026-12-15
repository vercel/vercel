//go:build linux && optimized

package main

import (
	"sync"
	"testing"
)

func TestOptimizedIPCJSONEscapesAndConcurrentFrames(t *testing.T) {
	resetIPC(t)
	names := []string{"ipc-wire-plain", "ipc-wire-quote\"slash\\", "ipc-wire-control\x00\n\t", "ipc-wire-<>&", "ipc-wire-こんにちは\u2028\u2029"}
	var wg sync.WaitGroup
	for _, name := range names {
		wg.Add(1)
		go func(inv string) {
			defer wg.Done()
			for id := uint64(1); id <= 64; id++ {
				endIPC(RequestContext{InvocationID: inv, RequestID: id})
			}
		}(name)
	}
	wg.Wait()
	ids := make([]uint64, 64)
	for i := range ids {
		ids[i] = uint64(i + 1)
	}
	for _, name := range names {
		assertCompletionIDs(t, name, ids...)
	}
}
