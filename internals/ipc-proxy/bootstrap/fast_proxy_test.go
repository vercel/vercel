//go:build linux && optimized

package main

import (
	"bufio"
	"bytes"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestRawKeepAliveMetadataAndHealth(t *testing.T) {
	count := 0
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count++
		if r.Host != "app.example" {
			t.Error("forwarded Host lost", r.Host)
		}
		if r.Header.Get("X-Vercel-Internal-Secret") != "" {
			t.Error("internal secret leaked")
		}
		if r.Header.Get("X-Vercel-Internal-Invocation-Id") != "" {
			t.Error("internal header leaked")
		}
		if r.Header.Get("X-Forwarded-For") == "" {
			t.Error("missing forwarded address")
		}
		io.WriteString(w, "ok\n")
	}))
	defer stop()
	tr := &http.Transport{MaxIdleConnsPerHost: 1}
	defer tr.CloseIdleConnections()
	cl := &http.Client{Transport: tr, Timeout: time.Second}
	for i := 1; i <= 8; i++ {
		res := request(t, cl, url+"/small", "GET", "raw", i, nil)
		b, e := io.ReadAll(res.Body)
		res.Body.Close()
		if e != nil || res.StatusCode != 200 || string(b) != "ok\n" {
			t.Fatal(res.StatusCode, string(b), e)
		}
	}
	res := request(t, cl, url+"/_vercel/ping", "GET", "health", 1, nil)
	b, _ := io.ReadAll(res.Body)
	res.Body.Close()
	if string(b) != "OK" || res.StatusCode != 200 {
		t.Fatal("health failure")
	}
	assertCompletionIDs(t, "raw", 1, 2, 3, 4, 5, 6, 7, 8)
	assertCompletionIDs(t, "health")
	if count != 8 {
		t.Fatal("duplicate request or health completion")
	}
	for i, id := range completions("raw") {
		if id != uint64(i+1) {
			t.Fatal("bad IDs")
		}
	}
}
func TestUploadChunkedTrailersAndStreamingNoReplay(t *testing.T) {
	release := make(chan struct{})
	var once sync.Once
	unblock := func() { once.Do(func() { close(release) }) }
	var mu sync.Mutex
	counts := map[string]int{}
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		counts[r.URL.Path]++
		mu.Unlock()
		if r.Host != "app.example" || r.Header.Get("X-Vercel-Internal-Secret") != "" {
			t.Error("fallback identity/header mismatch")
		}
		switch r.URL.Path {
		case "/upload":
			b, e := io.ReadAll(r.Body)
			if e != nil || len(b) != 65536 || !bytes.Equal(b, bytes.Repeat([]byte("u"), 65536)) {
				t.Error("upload corrupted")
			}
			fmt.Fprintf(w, "%d", len(b))
		case "/stream":
			w.Header().Set("Trailer", "X-Result")
			chunk := bytes.Repeat([]byte("x"), 4096)
			if _, err := w.Write(chunk); err != nil {
				t.Error(err)
				return
			}
			w.(http.Flusher).Flush()
			select {
			case <-release:
			case <-r.Context().Done():
				return
			}
			for i := 1; i < 16; i++ {
				if _, err := w.Write(chunk); err != nil {
					t.Error(err)
					return
				}
				w.(http.Flusher).Flush()
			}
			w.Header().Set("X-Result", "done")
		}
	}))
	defer stop()
	defer unblock()
	cl := &http.Client{Timeout: 2 * time.Second}
	defer cl.CloseIdleConnections()
	for i := 1; i <= 2; i++ {
		var body io.Reader = bytes.NewReader(bytes.Repeat([]byte("u"), 65536))
		if i == 2 {
			body = io.LimitReader(body, 65536)
		}
		res := request(t, cl, url+"/upload", "POST", "upload", i, body)
		b, e := io.ReadAll(res.Body)
		res.Body.Close()
		if e != nil || string(b) != "65536" {
			t.Fatal("upload result", string(b), e)
		}
	}
	res := request(t, cl, url+"/stream", "GET", "stream", 1, nil)
	defer res.Body.Close()
	b := make([]byte, 4096)
	if _, e := io.ReadFull(res.Body, b); e != nil {
		t.Fatal(e)
	}
	if !bytes.Equal(b, bytes.Repeat([]byte("x"), 4096)) {
		t.Fatal("first stream chunk corrupted")
	}
	ipcBarrier(t)
	if got := completions("stream"); len(got) != 0 {
		t.Fatalf("stream completed before the backend was released: %v", got)
	}
	unblock()
	rest, e := io.ReadAll(res.Body)
	res.Body.Close()
	if e != nil || len(rest) != 65536-4096 || !bytes.Equal(append(b, rest...), bytes.Repeat([]byte("x"), 65536)) || res.Trailer.Get("X-Result") != "done" {
		t.Fatal("stream failed", e)
	}
	assertCompletionIDs(t, "stream", 1)
	assertCompletionIDs(t, "upload", 1, 2)
	mu.Lock()
	defer mu.Unlock()
	if counts["/upload"] != 2 || counts["/stream"] != 1 {
		t.Fatal("request replayed", counts)
	}
}
func TestUpgradeCompletionBeforeTunnelClose(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, b, e := w.(http.Hijacker).Hijack()
		if e != nil {
			return
		}
		defer c.Close()
		fmt.Fprint(b, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n")
		b.Flush()
		io.Copy(c, b)
	}))
	defer stop()
	c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(2 * time.Second))
	fmt.Fprint(c, "GET /up HTTP/1.1\r\nHost: test\r\nConnection: Upgrade\r\nUpgrade: echo\r\nX-Vercel-Internal-Invocation-Id: upgrade\r\nX-Vercel-Internal-Request-Id: 7\r\n\r\nearly")
	rd := bufio.NewReader(c)
	res, e := http.ReadResponse(rd, nil)
	if e != nil || res.StatusCode != 101 {
		t.Fatal("upgrade", e)
	}
	b := make([]byte, 5)
	if _, e = io.ReadFull(rd, b); e != nil || string(b) != "early" {
		t.Fatal("early upgrade data", e)
	}
	assertCompletionIDs(t, "upgrade", 7)
	c.Close()
	stop()
}
func TestDisconnectCancelsUpstream(t *testing.T) {
	cancelled := make(chan struct{})
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("first"))
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		close(cancelled)
	}))
	defer stop()
	c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if e != nil {
		t.Fatal(e)
	}
	c.SetDeadline(time.Now().Add(2 * time.Second))
	fmt.Fprint(c, "GET /cancel HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: cancel\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n")
	rd := bufio.NewReader(c)
	res, e := http.ReadResponse(rd, nil)
	if e != nil {
		t.Fatal(e)
	}
	b := make([]byte, 5)
	io.ReadFull(res.Body, b)
	c.Close()
	select {
	case <-cancelled:
	case <-time.After(2 * time.Second):
		t.Fatal("upstream not cancelled")
	}
	waitFor(t, func() bool { return len(completions("cancel")) == 1 })
}
