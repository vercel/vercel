package proxy

import (
	"net/http"

	"nextjs.org/go/proxy"
)

var Config = proxy.Config{Matcher: []proxy.Matcher{{Source: "/from-go"}}}

func Proxy(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("X-Go-Proxy", "yes")
	proxy.Rewrite(w, "/api/proxy-target")
}
