package route

import (
	"embed"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"example.com/next-go-adapter/internal/message"
	"github.com/google/uuid"
)

//go:embed assets/*
var assets embed.FS

func GET(w http.ResponseWriter, r *http.Request) {
	handle(w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handle(w, r)
}

func handle(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	asset, _ := assets.ReadFile("assets/message.txt")
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("X-Native-Route", "yes")
	w.Header().Add("Set-Cookie", "first=1; Path=/")
	w.Header().Add("Set-Cookie", "second=2; Path=/")
	w.WriteHeader(201)
	json.NewEncoder(w).Encode(map[string]any{
		"id": r.PathValue("id"), "method": r.Method, "body": string(body),
		"path": r.URL.EscapedPath(), "requestURI": r.RequestURI, "query": r.URL.RawQuery,
		"proxy":      r.Header.Get("X-Proxy-Count"),
		"dependency": uuid.Nil.String(), "transitive": message.Text(),
		"sibling": sibling(), "embedded": strings.TrimSpace(string(asset)),
	})
}
