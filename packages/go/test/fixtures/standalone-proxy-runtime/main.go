package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

func main() {
	if value, ok := strings.CutPrefix(os.Getenv("GO_PROXY_TEST_EXIT"), "before:"); ok {
		code, _ := strconv.Atoi(value)
		os.Exit(code)
	}
	released := make(chan struct{})
	var release sync.Once
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/up":
			c, b, err := w.(http.Hijacker).Hijack()
			if err != nil {
				return
			}
			defer c.Close()
			io.WriteString(b, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n")
			b.Flush()
			io.Copy(c, b)
		case "/stream":
			io.WriteString(w, "first\n")
			w.(http.Flusher).Flush()
			<-released
			io.WriteString(w, "last\n")
		case "/release-stream":
			release.Do(func() { close(released) })
			io.WriteString(w, "released")
		case "/slow":
			time.Sleep(16 * time.Second)
			io.WriteString(w, "completed")
		case "/exit":
			code, _ := strconv.Atoi(r.URL.Query().Get("code"))
			io.WriteString(w, "exiting")
			go func() { time.Sleep(100 * time.Millisecond); os.Exit(code) }()
		default:
			body, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			internal := false
			for name := range r.Header {
				if strings.HasPrefix(strings.ToLower(name), "x-vercel-internal-") {
					internal = true
				}
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(struct {
				Method, URI, Host, Body, TE string
				Internal                    bool
			}{r.Method, r.RequestURI, r.Host, string(body), r.Header.Get("Te"), internal})
		}
	})
	if err := http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), nil); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
