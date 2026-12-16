package main

// #cgo pkg-config: libpq
// #include <libpq-fe.h>
import "C"

import (
	"fmt"
	"log"
	"net/http"
	"os"
	"strconv"
)

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /{$}", func(w http.ResponseWriter, r *http.Request) {
		version := int(C.PQlibVersion())
		if version <= 0 {
			http.Error(w, "invalid libpq version", http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("X-Libpq-Version", strconv.Itoa(version))
		_, _ = fmt.Fprintln(w, "cgo libpq ready RANDOMNESS_PLACEHOLDER")
	})

	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	log.Fatal(http.ListenAndServe(":"+port, mux))
}
