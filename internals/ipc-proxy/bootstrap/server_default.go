//go:build !linux || !optimized

package main

import "net/http"

func serveProxy(server *http.Server, _ int, _ string) error {
	return server.ListenAndServe()
}
