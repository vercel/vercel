package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"syscall"
	"testing"
	"time"

	"github.com/hanwen/go-fuse/v2/fuse"
)

// fakeCLI answers the helper's requests from files, the way the CLI answers
// them from the Drives API, and counts the reads it gets.
func fakeCLI(t *testing.T, files map[string][]byte) (*client, *int) {
	t.Helper()
	toHelper, fromCLI := io.Pipe()
	fromHelper, toCLI := io.Pipe()
	reads := 0
	go func() {
		decoder := json.NewDecoder(fromHelper)
		encoder := json.NewEncoder(fromCLI)
		for {
			var req request
			if err := decoder.Decode(&req); err != nil {
				fromCLI.Close()
				return
			}
			data, ok := files[req.Path]
			if !ok {
				encoder.Encode(response{ID: req.ID, Errno: "ENOENT"})
				continue
			}
			reads++
			end := min(req.Offset+req.Length, int64(len(data)))
			encoder.Encode(response{ID: req.ID, Data: data[min(req.Offset, end):end]})
		}
	}()
	t.Cleanup(func() { toCLI.Close() })
	return newClient(toHelper, toCLI), &reads
}

func TestReadClampsToFileSize(t *testing.T) {
	data := bytes.Repeat([]byte("abcdefgh"), blockSize/4)
	c, reads := fakeCLI(t, map[string][]byte{"/f": data})
	m := &mount{client: c}
	f := &fileNode{m: m, path: "/f", e: entry{Size: int64(len(data))}}

	for _, tc := range []struct {
		off, n int64
		want   []byte
	}{
		{0, 4, data[:4]},
		{blockSize - 2, 4, data[blockSize-2 : blockSize+2]},
		{int64(len(data)) - 3, 100, data[len(data)-3:]},
		{int64(len(data)) + 10, 100, nil},
	} {
		res, errno := f.Read(context.Background(), nil, make([]byte, tc.n), tc.off)
		if errno != 0 {
			t.Fatalf("read at %d: errno %v", tc.off, errno)
		}
		got, _ := res.Bytes(nil)
		if !bytes.Equal(got, tc.want) {
			t.Fatalf("read at %d: got %d bytes, want %d", tc.off, len(got), len(tc.want))
		}
	}
	if *reads != 2 {
		t.Fatalf("got %d block reads, want 2", *reads)
	}
}

func TestShortBlockIsAnErrorAndNotKept(t *testing.T) {
	data := []byte("short")
	c, reads := fakeCLI(t, map[string][]byte{"/f": data})
	f := &fileNode{m: &mount{client: c}, path: "/f", e: entry{Size: 100}}
	for range 2 {
		if _, errno := f.Read(context.Background(), nil, make([]byte, 10), 0); errno != syscall.EIO {
			t.Fatalf("got %v, want EIO", errno)
		}
	}
	if *reads != 2 {
		t.Fatalf("got %d block reads, want 2", *reads)
	}
}

func TestFailedListingIsRetried(t *testing.T) {
	c, _ := fakeCLI(t, nil)
	m := &mount{client: c}
	first, errno := m.list(context.Background(), "/")
	if errno == 0 {
		t.Fatal("listing a missing directory succeeded")
	}
	if again, _ := m.list(context.Background(), "/"); again == first {
		t.Fatal("failed listing was kept")
	}
}

func TestErrnoFromCLI(t *testing.T) {
	c, _ := fakeCLI(t, nil)
	if _, errno := c.call(context.Background(), request{Op: "read", Path: "/missing", Length: 1}); errno != syscall.ENOENT {
		t.Fatalf("got %v, want ENOENT", errno)
	}
}

func TestCallsFailOnceCLIStops(t *testing.T) {
	toHelper, fromCLI := io.Pipe()
	fromHelper, toCLI := io.Pipe()
	c := newClient(toHelper, toCLI)
	go func() {
		var req request
		json.NewDecoder(fromHelper).Decode(&req)
		fromCLI.Close()
	}()
	if _, errno := c.call(context.Background(), request{Op: "list", Path: "/"}); errno != syscall.EIO {
		t.Fatalf("waiting call: got %v, want EIO", errno)
	}
	<-c.closed
	if _, errno := c.call(context.Background(), request{Op: "list", Path: "/"}); errno != syscall.EIO {
		t.Fatalf("later call: got %v, want EIO", errno)
	}
}

func TestBlockCacheDropsOldestBlocks(t *testing.T) {
	var cache blockCache
	first := cache.get(blockKey{"/f", 0})
	for i := int64(1); i <= maxBlocks; i++ {
		cache.get(blockKey{"/f", i})
	}
	if cache.get(blockKey{"/f", 0}) == first {
		t.Fatal("oldest block was kept")
	}
	if cache.recent.Len() != maxBlocks {
		t.Fatalf("cache holds %d blocks, want %d", cache.recent.Len(), maxBlocks)
	}
}

func TestAttrsBelongToTheMountingUser(t *testing.T) {
	var a fuse.Attr
	setAttr(&a, entry{Type: "file", Mode: 0o044, Size: 3})
	if a.Mode&0o777 != 0o444 {
		t.Fatalf("mode %o, want 444", a.Mode&0o777)
	}
	if a.Uid != uint32(os.Getuid()) || a.Gid != uint32(os.Getgid()) {
		t.Fatalf("owner %d:%d, want the current user", a.Uid, a.Gid)
	}
}

// silentCLI reads the helper's requests and never answers them.
func silentCLI(t *testing.T) *client {
	t.Helper()
	toHelper, fromCLI := io.Pipe()
	fromHelper, toCLI := io.Pipe()
	t.Cleanup(func() { fromCLI.Close(); fromHelper.Close() })
	go io.Copy(io.Discard, fromHelper)
	return newClient(toHelper, toCLI)
}

func TestCancelledCallStopsWaiting(t *testing.T) {
	c := silentCLI(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, errno := c.call(ctx, request{Op: "list", Path: "/"}); errno != syscall.EINTR {
		t.Fatalf("got %v, want EINTR", errno)
	}
	if len(c.waiting) != 0 {
		t.Fatalf("%d calls still waiting", len(c.waiting))
	}
}

func TestUnansweredCallTimesOut(t *testing.T) {
	old := requestTimeout
	requestTimeout = 10 * time.Millisecond
	t.Cleanup(func() { requestTimeout = old })
	c := silentCLI(t)
	if _, errno := c.call(context.Background(), request{Op: "read", Path: "/f", Length: 1}); errno != syscall.EIO {
		t.Fatalf("got %v, want EIO", errno)
	}
	if len(c.waiting) != 0 {
		t.Fatalf("%d calls still waiting", len(c.waiting))
	}
}

func TestCallerThatGivesUpDoesNotFailOthers(t *testing.T) {
	toHelper, fromCLI := io.Pipe()
	fromHelper, toCLI := io.Pipe()
	t.Cleanup(func() { fromCLI.Close(); fromHelper.Close() })
	m := &mount{client: newClient(toHelper, toCLI)}
	asked := make(chan request)
	go func() {
		var req request
		json.NewDecoder(fromHelper).Decode(&req)
		asked <- req
	}()

	ctx, cancel := context.WithCancel(context.Background())
	gaveUp := make(chan syscall.Errno)
	go func() {
		_, errno := m.list(ctx, "/")
		gaveUp <- errno
	}()
	req := <-asked
	other := make(chan syscall.Errno)
	go func() {
		_, errno := m.list(context.Background(), "/")
		other <- errno
	}()
	cancel()
	if errno := <-gaveUp; errno != syscall.EINTR {
		t.Fatalf("caller that gave up: got %v, want EINTR", errno)
	}
	json.NewEncoder(fromCLI).Encode(response{ID: req.ID, Entries: []entry{{Name: "a"}}})
	if errno := <-other; errno != 0 {
		t.Fatalf("other caller: got %v, want the listing", errno)
	}
}

func TestLateAnswerIsDropped(t *testing.T) {
	old := requestTimeout
	requestTimeout = 10 * time.Millisecond
	t.Cleanup(func() { requestTimeout = old })
	toHelper, fromCLI := io.Pipe()
	fromHelper, toCLI := io.Pipe()
	t.Cleanup(func() { fromCLI.Close(); fromHelper.Close() })
	c := newClient(toHelper, toCLI)
	requests := json.NewDecoder(fromHelper)
	answers := json.NewEncoder(fromCLI)
	cancelled := make(chan request, 1)
	go func() {
		var first, cancel, second request
		requests.Decode(&first)
		requests.Decode(&cancel)
		cancelled <- cancel
		requests.Decode(&second)
		answers.Encode(response{ID: first.ID, Errno: "ENOENT"})
		answers.Encode(response{ID: second.ID})
	}()
	if _, errno := c.call(context.Background(), request{Op: "read", Path: "/a", Length: 1}); errno != syscall.EIO {
		t.Fatalf("first call: got %v, want EIO", errno)
	}
	if cancel := <-cancelled; cancel.Op != "cancel" || cancel.ID != 1 {
		t.Fatalf("got %+v, want a cancel of request 1", cancel)
	}
	requestTimeout = time.Minute
	if _, errno := c.call(context.Background(), request{Op: "read", Path: "/b", Length: 1}); errno != 0 {
		t.Fatalf("second call got the first call's late answer: %v", errno)
	}
}
