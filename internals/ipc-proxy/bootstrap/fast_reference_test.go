//go:build linux && optimized

package main

import (
	"bytes"
	"errors"
	"strconv"
)

func referenceParseHeader(b []byte) (h messageHeader, err error) {
	h.length = -1
	i := bytes.Index(b, []byte("\r\n"))
	if i < 0 {
		return h, errors.New("line")
	}
	h.line = b[:i]
	for _, v := range h.line {
		if v < 32 || v > 126 {
			return h, errors.New("invalid start line")
		}
	}
	b = b[i+2:]
	for len(b) > 2 {
		i = bytes.Index(b, []byte("\r\n"))
		if i < 1 || h.n == len(h.fields) {
			return h, errors.New("headers")
		}
		raw := b[:i+2]
		line := b[:i]
		b = b[i+2:]
		colon := bytes.IndexByte(line, ':')
		if colon < 1 {
			return h, errors.New("field")
		}
		for _, v := range line[:colon] {
			if !token(v) {
				return h, errors.New("name")
			}
		}
		value := bytes.Trim(line[colon+1:], " \t")
		for _, v := range value {
			if v < 32 && v != '\t' || v == 127 {
				return h, errors.New("value")
			}
		}
		f := field{line[:colon], value, raw}
		h.fields[h.n] = f
		h.n++
		switch {
		case eq(f.name, "Content-Length"):
			if h.hasLength || len(value) == 0 {
				return h, errors.New("duplicate/empty length")
			}
			for _, v := range value {
				if v < '0' || v > '9' {
					return h, errors.New("length")
				}
			}
			h.length, err = strconv.ParseInt(string(value), 10, 64)
			if err != nil {
				return h, err
			}
			h.hasLength = true
		case eq(f.name, "Transfer-Encoding"), eq(f.name, "Upgrade"), eq(f.name, "Expect"), eq(f.name, "Trailer"):
			h.unsupported = true
		case eq(f.name, "Connection"):
			if h.connection != nil {
				return h, errors.New("duplicate connection")
			}
			h.connection = value
			for _, part := range bytes.Split(value, []byte(",")) {
				if eq(bytes.TrimSpace(part), "close") {
					h.close = true
				}
			}
		}
	}
	if err = validateFraming(&h); err != nil {
		return h, err
	}

	return h, nil
}

func referenceResponseHeader(b []byte) (messageHeader, int, error) {
	h, e := referenceParseHeader(b)
	if e != nil {
		return h, 0, e
	}
	version, tail, ok := bytes.Cut(h.line, []byte(" "))
	if !ok || !bytes.Equal(version, []byte("HTTP/1.1")) || len(tail) < 4 || tail[3] != ' ' {
		return h, 0, errors.New("invalid response line")
	}
	for _, c := range tail[:3] {
		if c < '0' || c > '9' {
			return h, 0, errors.New("invalid response status")
		}
	}
	status, e := strconv.Atoi(string(tail[:3]))
	if e != nil || status < 100 || status > 599 {
		return h, 0, errors.New("invalid response status")
	}
	return h, status, nil
}
func referenceCheckedRequestHeader(raw []byte) (messageHeader, error) {
	var h messageHeader
	if len(raw) > requestLimit || !bytes.HasSuffix(raw, []byte("\r\n\r\n")) || bytes.Index(raw, []byte("\r\n\r\n")) != len(raw)-4 {
		return h, errors.New("incomplete header")
	}
	h, e := referenceParseHeader(raw)
	if e != nil {
		return h, e
	}
	method, tail, first := bytes.Cut(h.line, []byte(" "))
	target, version, second := bytes.Cut(tail, []byte(" "))
	if !first || !second || len(method) == 0 || string(method) == "CONNECT" || string(version) != "HTTP/1.1" {
		return h, errors.New("HTTP/1.1 origin form required")
	}
	for _, c := range method {
		if !token(c) {
			return h, errors.New("invalid method")
		}
	}
	if _, e = validTarget(string(target)); e != nil {
		return h, e
	}
	hosts := 0
	for _, v := range h.fields[:h.n] {
		if eq(v.name, "Host") {
			hosts++
			h.host = v.value
			if !validHost(string(v.value)) {
				return h, errors.New("invalid Host")
			}
		}
	}
	if hosts != 1 {
		return h, errors.New("one Host required")
	}
	return h, nil
}
