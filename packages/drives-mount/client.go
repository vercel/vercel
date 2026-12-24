package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"sync"
	"syscall"
	"time"
)

// How long a request waits for the CLI to answer before it fails with EIO. The
// CLI gives up on each of its API calls sooner, and a listing of a big folder
// takes many calls.
var (
	requestTimeout = 60 * time.Second
	listTimeout    = 10 * time.Minute
)

type entry struct {
	Name       string `json:"name"`
	Type       string `json:"type"`
	Size       int64  `json:"size"`
	Mode       uint32 `json:"mode"`
	Mtime      int64  `json:"mtime"`
	LinkTarget string `json:"linkTarget,omitempty"`
}

type request struct {
	ID     uint64 `json:"id"`
	Op     string `json:"op"`
	Path   string `json:"path"`
	Offset int64  `json:"offset,omitempty"`
	Length int64  `json:"length,omitempty"`
}

type response struct {
	ID      uint64  `json:"id"`
	Entries []entry `json:"entries"`
	Data    []byte  `json:"data"`
	Errno   string  `json:"errno"`
}

// client sends requests to the CLI and matches its answers by ID. Once the CLI
// stops answering, because stdin closed or stdout broke, every call fails with
// EIO and closed is closed.
type client struct {
	mu      sync.Mutex
	out     *json.Encoder
	nextID  uint64
	waiting map[uint64]chan response
	done    bool
	closed  chan struct{}
}

func newClient(in io.Reader, out io.Writer) *client {
	c := &client{
		out:     json.NewEncoder(out),
		waiting: map[uint64]chan response{},
		closed:  make(chan struct{}),
	}
	go c.readAnswers(in)
	return c
}

func (c *client) send(v any) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.done {
		return
	}
	if err := c.out.Encode(v); err != nil {
		c.closeLocked()
	}
}

func (c *client) readAnswers(in io.Reader) {
	decoder := json.NewDecoder(in)
	for {
		var r response
		if err := decoder.Decode(&r); err != nil {
			if !errors.Is(err, io.EOF) {
				os.Stderr.WriteString("drives-mount: reading the CLI: " + err.Error() + "\n")
			}
			break
		}
		c.mu.Lock()
		ch := c.waiting[r.ID]
		delete(c.waiting, r.ID)
		c.mu.Unlock()
		if ch != nil {
			ch <- r
		}
	}
	c.mu.Lock()
	c.closeLocked()
	c.mu.Unlock()
}

// closeLocked fails every waiting call and marks the client closed. c.mu must
// be held, so no call can register a waiter after the drain.
func (c *client) closeLocked() {
	if c.done {
		return
	}
	c.done = true
	for id, ch := range c.waiting {
		ch <- response{ID: id, Errno: "EIO"}
		delete(c.waiting, id)
	}
	close(c.closed)
}

// call sends req and waits for its answer. It stops waiting with EINTR when
// ctx is done, and with EIO when the request times out or the CLI stops
// answering. When it stops waiting, it tells the CLI to cancel the request.
func (c *client) call(ctx context.Context, req request) (response, syscall.Errno) {
	ch := make(chan response, 1)
	c.mu.Lock()
	if c.done {
		c.mu.Unlock()
		return response{}, syscall.EIO
	}
	c.nextID++
	req.ID = c.nextID
	c.waiting[req.ID] = ch
	if err := c.out.Encode(req); err != nil {
		c.closeLocked()
	}
	c.mu.Unlock()

	timeout := requestTimeout
	if req.Op == "list" {
		timeout = listTimeout
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case r := <-ch:
		return r, toErrno(r.Errno)
	case <-ctx.Done():
		c.forget(req.ID)
		return response{}, syscall.EINTR
	case <-timer.C:
		c.forget(req.ID)
		return response{}, syscall.EIO
	}
}

func (c *client) forget(id uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, ok := c.waiting[id]; !ok {
		return
	}
	delete(c.waiting, id)
	if !c.done {
		if err := c.out.Encode(request{ID: id, Op: "cancel"}); err != nil {
			c.closeLocked()
		}
	}
}

func toErrno(name string) syscall.Errno {
	switch name {
	case "":
		return 0
	case "ENOENT":
		return syscall.ENOENT
	case "ENOTDIR":
		return syscall.ENOTDIR
	case "EISDIR":
		return syscall.EISDIR
	case "EACCES":
		return syscall.EACCES
	case "EAGAIN":
		return syscall.EAGAIN
	default:
		return syscall.EIO
	}
}
