// This HTTP server is a producer-contract fixture, not a route.go compiler.
// The test compiles it before passing its binary to the deployment adapter.
package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"sync"
)

func main() {
	if value := os.Getenv("GO_ADAPTER_EXIT_ON_START"); value != "" {
		code, _ := strconv.Atoi(value)
		os.Exit(code)
	}

	var gates sync.Map
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Query().Get("mode") {
		case "stream":
			id := r.URL.Query().Get("id")
			gate := make(chan struct{})
			gates.Store(id, gate)
			defer gates.Delete(id)
			w.Header().Set("Content-Type", "text/plain")
			fmt.Fprint(w, "first\n")
			w.(http.Flusher).Flush()
			select {
			case <-gate:
				fmt.Fprint(w, "last\n")
			case <-r.Context().Done():
			}
			return
		case "release":
			if gate, ok := gates.LoadAndDelete(r.URL.Query().Get("id")); ok {
				close(gate.(chan struct{}))
				w.WriteHeader(http.StatusNoContent)
			} else {
				http.Error(w, "missing stream", http.StatusNotFound)
			}
			return
		case "exit":
			os.Exit(23)
		}

		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		asset, err := os.ReadFile("assets/message.txt")
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Go-Fixture", "ready")
		json.NewEncoder(w).Encode(map[string]any{
			"method":   r.Method,
			"url":      r.URL.RequestURI(),
			"host":     r.Host,
			"body":     string(body),
			"env":      os.Getenv("GO_ADAPTER_FIXTURE_VALUE"),
			"asset":    string(asset),
			"pid":      os.Getpid(),
			"internal": r.Header.Get("X-Vercel-Internal-Secret") != "",
		})
	})

	if err := http.ListenAndServe("127.0.0.1:"+os.Getenv("PORT"), handler); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
