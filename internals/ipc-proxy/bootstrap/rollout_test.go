//go:build linux && optimized

package main

import (
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"
)

const rolloutTestHelper = "GO_WANT_IPC_PROXY_ROLLOUT_HELPER"

// A distinct server handler and backend distinguish the actual serving engines:
// the legacy engine invokes Handler, while the reactor forwards to the backend.
// Each flag value starts a fresh process so environment reads during startup and
// process-global state are exercised without changing the parent test process.
func TestProxyRolloutDispatch(t *testing.T) {
	if os.Getenv(rolloutTestHelper) == "1" {
		port, err := strconv.Atoi(os.Getenv("IPC_PROXY_ROLLOUT_BACKEND_PORT"))
		if err != nil {
			t.Fatal(err)
		}
		server := &http.Server{
			Addr: os.Getenv("IPC_PROXY_ROLLOUT_ADDRESS"),
			Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				fmt.Fprint(w, "legacy handler")
			}),
		}
		t.Fatal(serveProxy(server, port, ""))
		return
	}

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fmt.Fprint(w, "experimental backend")
	}))
	defer backend.Close()
	_, backendPort, err := net.SplitHostPort(strings.TrimPrefix(backend.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name, flag, want string
		set              bool
	}{
		{name: "unset", want: "legacy handler"},
		{name: "empty", set: true, want: "legacy handler"},
		{name: "zero", flag: "0", set: true, want: "legacy handler"},
		{name: "false", flag: "false", set: true, want: "legacy handler"},
		{name: "true", flag: "true", set: true, want: "legacy handler"},
		{name: "one", flag: "1", set: true, want: "experimental backend"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			reservation, err := net.Listen("tcp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			address := reservation.Addr().String()
			if err := reservation.Close(); err != nil {
				t.Fatal(err)
			}
			cmd := exec.Command(executable, "-test.run=^TestProxyRolloutDispatch$")
			for _, entry := range os.Environ() {
				key, _, _ := strings.Cut(entry, "=")
				switch key {
				case "VERCEL_EXPERIMENTAL_IPC_PROXY", proxyTestHelper, rolloutTestHelper,
					"IPC_PROXY_ROLLOUT_ADDRESS", "IPC_PROXY_ROLLOUT_BACKEND_PORT":
					continue
				}
				cmd.Env = append(cmd.Env, entry)
			}
			cmd.Env = append(cmd.Env, rolloutTestHelper+"=1",
				"IPC_PROXY_ROLLOUT_ADDRESS="+address,
				"IPC_PROXY_ROLLOUT_BACKEND_PORT="+backendPort)
			if tc.set {
				cmd.Env = append(cmd.Env, "VERCEL_EXPERIMENTAL_IPC_PROXY="+tc.flag)
			}
			var output lockedTestBuffer
			cmd.Stdout, cmd.Stderr = &output, &output
			if err := cmd.Start(); err != nil {
				t.Fatal(err)
			}
			done := make(chan struct{})
			var exitErr error
			go func() { exitErr = cmd.Wait(); close(done) }()
			t.Cleanup(func() {
				_ = cmd.Process.Kill()
				select {
				case <-done:
				case <-time.After(5 * time.Second):
					t.Error("rollout helper did not exit after kill")
				}
			})
			transport := &http.Transport{DisableKeepAlives: true, Proxy: nil}
			defer transport.CloseIdleConnections()
			client := &http.Client{Transport: transport, Timeout: 250 * time.Millisecond}
			deadline := time.Now().Add(5 * time.Second)
			for time.Now().Before(deadline) {
				select {
				case <-done:
					t.Fatalf("rollout helper exited: %v\n%s", exitErr, output.String())
				default:
				}
				response, err := client.Get("http://" + address + "/dispatch")
				if err != nil {
					time.Sleep(10 * time.Millisecond)
					continue
				}
				body, err := io.ReadAll(response.Body)
				response.Body.Close()
				if err != nil {
					t.Fatalf("read dispatch response: %v", err)
				}
				if response.StatusCode != http.StatusOK || string(body) != tc.want {
					t.Fatalf("flag %q (set=%v): status %d, body %q; want 200, %q", tc.flag, tc.set, response.StatusCode, body, tc.want)
				}
				return
			}
			t.Fatalf("rollout helper never served HTTP\n%s", output.String())
		})
	}
}
