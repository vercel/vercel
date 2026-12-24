//go:build linux && optimized

package main

import (
	"reflect"
	"strings"
	"testing"
)

func compareHeaderParsers(t *testing.T, raw []byte, h *messageHeader) {
	t.Helper()
	expected, e := referenceParseHeader(raw)
	err := parseHeaderInto(raw, h)
	if (e == nil) != (err == nil) || e == nil && !reflect.DeepEqual(expected, *h) {
		t.Fatalf("header mismatch raw=%q old=%v new=%v", raw, e, err)
	}
	expected, e = referenceCheckedRequestHeader(raw)
	err = checkedRequestHeaderInto(raw, h)
	if (e == nil) != (err == nil) || e == nil && !reflect.DeepEqual(expected, *h) {
		t.Fatalf("request mismatch raw=%q old=%v new=%v", raw, e, err)
	}
	expected, status, e := referenceResponseHeader(raw)
	got, err := responseHeaderInto(raw, h)
	if (e == nil) != (err == nil) || e == nil && (got != status || !reflect.DeepEqual(expected, *h)) {
		t.Fatalf("response mismatch raw=%q old=%v new=%v", raw, e, err)
	}
}

func TestHeaderStorageResetAndEquivalence(t *testing.T) {
	var h messageHeader
	cases := []string{
		"GET /a HTTP/1.1\r\nHost: a.example\r\nContent-Length: 123\r\nConnection: close, X-Secret\r\nX-Secret: value\r\n\r\n",
		"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: keep-alive\r\n\r\n",
		"GET /b HTTP/1.1\r\nHost: b.example\r\n\r\n",
		"HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\n",
		"HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n",
		"GET /%2e%2e/ HTTP/1.1\r\nHost: a\r\n\r\n",
		"GET /a HTTP/1.1\r\nHost: a\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\n",
		"GET /a HTTP/1.1\r\nHost: a\r\n" + strings.Repeat("X-A: a\r\n", 128) + "\r\n",
		"", "invalid\r\n", "GET /a HTTP/1.1\r\nHost: a\r\nBad Name: a\r\n\r\n",
	}
	for repeat := 0; repeat < 3; repeat++ {
		for _, s := range cases {
			compareHeaderParsers(t, []byte(s), &h)
		}
	}
	h.reset()
	if h.n != 0 || h.length != -1 || h.line != nil || h.connection != nil || h.host != nil || h.close || h.hasLength || h.unsupported {
		t.Fatal("stale scalar state")
	}
	for _, f := range h.fields {
		if f.name != nil || f.value != nil || f.raw != nil {
			t.Fatal("stale slice retains a buffer")
		}
	}
}

func FuzzHeaderStorageEquivalence(f *testing.F) {
	for _, seed := range []string{"GET /a HTTP/1.1\r\nHost: example\r\n\r\n", "POST /upload HTTP/1.1\r\nHost: example\r\nContent-Length: 12\r\nConnection: close\r\n\r\n", "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n", "GET /%2f%2e%2e/ HTTP/1.1\r\nHost: a\r\n\r\n", "GET /a?b=% HTTP/1.1\r\nHost: a\r\n\r\n", "HTTP/1.1 103 Early Hints\r\nLink: </x>\r\n\r\n", ""} {
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, raw []byte) {
		if len(raw) > 65536 {
			t.Skip()
		}
		var h messageHeader
		compareHeaderParsers(t, []byte("POST /seed HTTP/1.1\r\nHost: seed\r\nContent-Length: 9\r\nConnection: close\r\n\r\n"), &h)
		compareHeaderParsers(t, raw, &h)
		compareHeaderParsers(t, []byte("GET /clean HTTP/1.1\r\nHost: clean\r\n\r\n"), &h)
	})
}

var benchmarkCount int
var benchmarkRequest = []byte("GET /small HTTP/1.1\r\nHost: 127.0.0.1:3000\r\nX-Vercel-Internal-Invocation-Id: bench\r\nX-Vercel-Internal-Request-Id: 1\r\n\r\n")
var benchmarkResponse = []byte("HTTP/1.1 200 OK\r\nDate: Wed, 21 Oct 2026 08:00:00 GMT\r\nContent-Length: 3\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n")

func BenchmarkRequestValue(b *testing.B) {
	for i := 0; i < b.N; i++ {
		h, e := referenceCheckedRequestHeader(benchmarkRequest)
		if e != nil {
			b.Fatal(e)
		}
		benchmarkCount = h.n
	}
}
func BenchmarkRequestReuse(b *testing.B) {
	var h messageHeader
	for i := 0; i < b.N; i++ {
		if e := checkedRequestHeaderInto(benchmarkRequest, &h); e != nil {
			b.Fatal(e)
		}
		benchmarkCount = h.n
		h.reset()
	}
}
func BenchmarkResponseValue(b *testing.B) {
	for i := 0; i < b.N; i++ {
		h, _, e := referenceResponseHeader(benchmarkResponse)
		if e != nil {
			b.Fatal(e)
		}
		benchmarkCount = h.n
	}
}
func BenchmarkResponseReuse(b *testing.B) {
	var h messageHeader
	for i := 0; i < b.N; i++ {
		if _, e := responseHeaderInto(benchmarkResponse, &h); e != nil {
			b.Fatal(e)
		}
		benchmarkCount = h.n
		h.reset()
	}
}
