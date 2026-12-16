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
	"testing"
	"time"
)

func TestChunkFramerFragmentsAndMalformed(t *testing.T) {
	wire := []byte("4 \t;name=value\r\ntest\r\n3\r\nabc\r\n0\r\nX-Result: done\r\n\r\n")
	for step := 1; step <= len(wire); step++ {
		var f chunkFramer
		for i := 0; i < len(wire); i += step {
			done, e := f.consume(wire[i:min(i+step, len(wire))])
			if e != nil || done != (i+step >= len(wire)) {
				t.Fatalf("step %d offset %d: %t %v", step, i, done, e)
			}
		}
	}
	for _, wire := range []string{"g\r\nx\r\n0\r\n\r\n", "1\r\nxZZ0\r\n\r\n", "0\r\n\r\nx", "0\r\nContent-Length: 2\r\n\r\n", "0\r\nX-Vercel-Internal-Secret: x\r\n\r\n", "8000000000000000\r\n"} {
		var f chunkFramer
		if _, e := f.consume([]byte(wire)); e == nil {
			t.Fatal("accepted malformed framing", wire)
		}
	}
	var f chunkFramer
	if done, e := f.consume([]byte("5\r\nabc")); done || e != nil {
		t.Fatal("truncated chunk marked complete")
	}
}

func TestReactorChunkedStreamingAndKeepAlive(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i < 16; i++ {
			w.Write(bytes.Repeat([]byte("x"), 4096))
			w.(http.Flusher).Flush()
			time.Sleep(2 * time.Millisecond)
		}
	}))
	defer stop()
	tr := &http.Transport{MaxIdleConnsPerHost: 1}
	defer tr.CloseIdleConnections()
	cl := &http.Client{Transport: tr, Timeout: 2 * time.Second}
	for i := 1; i <= 3; i++ {
		start := time.Now()
		res := request(t, cl, url+"/stream", "GET", "raw-stream", i, nil)
		b := make([]byte, 4096)
		if _, e := io.ReadFull(res.Body, b); e != nil {
			t.Fatal(e)
		}
		first := time.Since(start)
		rest, e := io.ReadAll(res.Body)
		res.Body.Close()
		if e != nil || !bytes.Equal(append(b, rest...), bytes.Repeat([]byte("x"), 65536)) || time.Since(start)-first < 15*time.Millisecond {
			t.Fatal("chunked streaming failed", e)
		}
	}
	waitFor(t, func() bool { return len(completions("raw-stream")) == 3 })
}

func TestUploadedRequestFallbackWithoutReplay(t *testing.T) {
	count := 0
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		count++
		n, e := io.Copy(io.Discard, r.Body)
		if e != nil || n != 65536 {
			t.Error("lost upload", n, e)
		}
		w.Header().Set("Trailer", "X-Result")
		fmt.Fprintf(w, "%d", n)
		w.(http.Flusher).Flush()
		w.Header().Set("X-Result", "done")
	}))
	defer stop()
	tr := &http.Transport{MaxIdleConnsPerHost: 1}
	defer tr.CloseIdleConnections()
	cl := &http.Client{Transport: tr, Timeout: 2 * time.Second}
	for i := 1; i <= 3; i++ {
		res := request(t, cl, url+"/upload", "POST", "upload-fallback", i, bytes.NewReader(bytes.Repeat([]byte("u"), 65536)))
		b, e := io.ReadAll(res.Body)
		res.Body.Close()
		if e != nil || string(b) != "65536" || res.Trailer.Get("X-Result") != "done" {
			t.Fatal(string(b), e, res.Trailer)
		}
	}
	waitFor(t, func() bool { return len(completions("upload-fallback")) == 3 })
	if count != 3 {
		t.Fatal("replayed upload", count)
	}
}

func TestFragmentedUploadPipelining(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n, e := io.Copy(io.Discard, r.Body)
		if e != nil {
			t.Error(e)
		}
		fmt.Fprintf(w, "%d", n)
	}))
	defer stop()
	c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	fmt.Fprint(c, "POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 65536\r\nX-Vercel-Internal-Invocation-Id: pipeline\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n")
	b := bytes.Repeat([]byte("u"), 65536)
	for i := 0; i < len(b); i += 777 {
		if _, e = c.Write(b[i:min(i+777, len(b))]); e != nil {
			t.Fatal(e)
		}
	}
	fmt.Fprint(c, "GET /next HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: pipeline\r\nX-Vercel-Internal-Request-Id: 2\r\n\r\n")
	rd := bufio.NewReader(c)
	for _, want := range []string{"65536", "0"} {
		res, e := http.ReadResponse(rd, nil)
		if e != nil {
			t.Fatal(e)
		}
		b, e := io.ReadAll(res.Body)
		res.Body.Close()
		if e != nil || string(b) != want {
			t.Fatal(string(b), e)
		}
	}
	waitFor(t, func() bool { return len(completions("pipeline")) == 2 })
}

func TestInformationalResponseDuringUpload(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NewResponseController(w).EnableFullDuplex()
		w.Header().Set("Link", "</a>; rel=preload")
		w.WriteHeader(103)
		w.WriteHeader(102)
		n, e := io.Copy(io.Discard, r.Body)
		if e != nil {
			t.Error(e)
		}
		fmt.Fprintf(w, "%d", n)
	}))
	defer stop()
	c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	fmt.Fprint(c, "POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 65536\r\nX-Vercel-Internal-Invocation-Id: hints\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu")
	rd := bufio.NewReader(c)
	res, e := http.ReadResponse(rd, nil)
	if e != nil || res.StatusCode != 103 {
		t.Fatal("missing early hints", res, e)
	}
	res.Body.Close()
	res, e = http.ReadResponse(rd, nil)
	if e != nil || res.StatusCode != 102 {
		t.Fatal("missing second informational response", res, e)
	}
	res.Body.Close()
	if _, e = c.Write(bytes.Repeat([]byte("u"), 65535)); e != nil {
		t.Fatal(e)
	}
	res, e = http.ReadResponse(rd, nil)
	if e != nil {
		t.Fatal(e)
	}
	b, e := io.ReadAll(res.Body)
	res.Body.Close()
	if e != nil || string(b) != "65536" {
		t.Fatal(string(b), e)
	}
	waitFor(t, func() bool { return len(completions("hints")) == 1 })
}

func TestEarlyFinalResponseDuringUpload(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NewResponseController(w).EnableFullDuplex()
		var one [1]byte
		r.Body.Read(one[:])
		w.WriteHeader(413)
		io.WriteString(w, "too large")
		w.(http.Flusher).Flush()
	}))
	defer stop()
	c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	fmt.Fprint(c, "POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 1048576\r\nX-Vercel-Internal-Invocation-Id: early-final\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu")
	res, e := http.ReadResponse(bufio.NewReader(c), nil)
	if e != nil {
		t.Fatal(e)
	}
	b, e := io.ReadAll(res.Body)
	res.Body.Close()
	if e != nil || res.StatusCode != 413 || string(b) != "too large" || !res.Close {
		t.Fatal(res.StatusCode, string(b), res.Close, e)
	}
	waitFor(t, func() bool { return len(completions("early-final")) == 1 })
}

func TestEarlyTrailerResponseDuringUpload(t *testing.T) {
	url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.NewResponseController(w).EnableFullDuplex()
		var one [1]byte
		r.Body.Read(one[:])
		w.Header().Set("Trailer", "X-Result")
		w.WriteHeader(413)
		io.WriteString(w, "too large")
		w.(http.Flusher).Flush()
		w.Header().Set("X-Result", "done")
	}))
	defer stop()
	c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
	if e != nil {
		t.Fatal(e)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	fmt.Fprint(c, "POST /upload HTTP/1.1\r\nHost: test\r\nContent-Length: 1048576\r\nX-Vercel-Internal-Invocation-Id: early-trailer\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\nu")
	res, e := http.ReadResponse(bufio.NewReader(c), nil)
	if e != nil {
		t.Fatal(e)
	}
	b, e := io.ReadAll(res.Body)
	res.Body.Close()
	if e != nil || res.StatusCode != 413 || string(b) != "too large" || !res.Close || res.Trailer.Get("X-Result") != "done" {
		t.Fatal(res.StatusCode, string(b), res.Close, res.Trailer, e)
	}
	waitFor(t, func() bool { return len(completions("early-trailer")) == 1 })
}

func TestResponseBackpressure(t *testing.T) {
	for _, chunked := range []bool{false, true} {
		t.Run(fmt.Sprint(chunked), func(t *testing.T) {
			const size = 4 << 20
			url, stop := startOptimizedProxy(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if !chunked {
					w.Header().Set("Content-Length", fmt.Sprint(size))
				}
				block := bytes.Repeat([]byte("z"), 16384)
				for i := 0; i < size/len(block); i++ {
					if _, e := w.Write(block); e != nil {
						return
					}
					if chunked {
						w.(http.Flusher).Flush()
					}
				}
			}))
			defer stop()
			c, e := net.Dial("tcp", strings.TrimPrefix(url, "http://"))
			if e != nil {
				t.Fatal(e)
			}
			defer c.Close()
			c.SetDeadline(time.Now().Add(5 * time.Second))
			c.(*net.TCPConn).SetReadBuffer(65536)
			inv := fmt.Sprint("backpressure-", chunked)
			fmt.Fprintf(c, "GET /large HTTP/1.1\r\nHost: test\r\nX-Vercel-Internal-Invocation-Id: %s\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n", inv)
			rd := bufio.NewReader(c)
			res, e := http.ReadResponse(rd, nil)
			if e != nil {
				t.Fatal(e)
			}
			time.Sleep(100 * time.Millisecond)
			b, e := io.ReadAll(res.Body)
			res.Body.Close()
			if e != nil || len(b) != size || !bytes.Equal(b, bytes.Repeat([]byte("z"), size)) {
				t.Fatal("backpressure corruption", len(b), e)
			}
			waitFor(t, func() bool { return len(completions(inv)) == 1 })
		})
	}
}
