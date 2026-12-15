// A server that compiles only once the install command generated installed.go,
// and that reports whether the configured build command built it.
package main

import (
	"fmt"
	"net/http"
	"os"
)

// builtBy is set by the configured build command.
var builtBy = "go build"

func main() {
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "%s, built by %s\n", installed, builtBy)
	})
	port := os.Getenv("PORT")
	if port == "" {
		port = "3000"
	}
	_ = http.ListenAndServe(":"+port, nil)
}
