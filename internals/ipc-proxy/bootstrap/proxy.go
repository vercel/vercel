// proxy.go - IPC proxy for standalone servers on Vercel.
// This handles the IPC protocol required for executable runtime mode.
//
// The proxy:
// 1. Connects to VERCEL_IPC_PATH Unix socket
// 2. Starts the user's server on an internal port
// 3. Sends "server-started" IPC message
// 4. Reverse proxies requests to user's server
// 5. Handles /_vercel/ping health check
// 6. Sends "end" IPC message after each request

package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/exec"
	"strings"
	"sync"
	"time"

	"ipc-proxy/ipc"
)

// hijackAwareResponseWriter reports when an HTTP protocol upgrade has written
// and flushed its handshake response. ReverseProxy performs the hijack only
// after receiving and validating a 101 response from the upstream server.
//
// Unwrap preserves optional ResponseWriter capabilities used by ReverseProxy
// for ordinary and streaming HTTP responses.
type hijackAwareResponseWriter struct {
	http.ResponseWriter
	onUpgrade func()
}

func (w *hijackAwareResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func (w *hijackAwareResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	conn, readWriter, err := http.NewResponseController(w.ResponseWriter).Hijack()
	if err != nil {
		return conn, readWriter, err
	}

	upgradeWriter := &upgradeHandshakeWriter{
		writer:     readWriter.Writer,
		onComplete: w.onUpgrade,
	}
	return conn, bufio.NewReadWriter(
		readWriter.Reader,
		bufio.NewWriter(upgradeWriter),
	), nil
}

type upgradeHandshakeWriter struct {
	writer     *bufio.Writer
	onComplete func()
	header     bytes.Buffer
	complete   bool
}

func (w *upgradeHandshakeWriter) Write(data []byte) (int, error) {
	written, err := w.writer.Write(data)
	if err != nil {
		return written, err
	}
	if err := w.writer.Flush(); err != nil {
		return written, err
	}

	if !w.complete && written > 0 {
		_, _ = w.header.Write(data[:written])
		if bytes.Contains(w.header.Bytes(), []byte("\r\n\r\n")) {
			w.complete = true
			w.header.Reset()
			if w.onComplete != nil {
				w.onComplete()
			}
		}
	}

	return written, nil
}

func onceCallback(callback func()) func() {
	var once sync.Once
	return func() {
		once.Do(callback)
	}
}

func serveWithUpgradeLifecycle(
	handler http.Handler,
	w http.ResponseWriter,
	r *http.Request,
	onEnd func(),
) {
	endRequest := onceCallback(onEnd)
	// ReverseProxy panics with http.ErrAbortHandler when response copying
	// fails. Complete the invocation while preserving net/http's abort handling.
	defer endRequest()
	handler.ServeHTTP(&hijackAwareResponseWriter{
		ResponseWriter: w,
		onUpgrade:      endRequest,
	}, r)
}

const experimentalIPCProxyEnv = "VERCEL_EXPERIMENTAL_IPC_PROXY"

func experimentalIPCProxyEnabled() bool {
	return os.Getenv(experimentalIPCProxyEnv) == "1"
}

var (
	ipcClient *ipc.Client
	ipcReady  bool
	startTime time.Time
)

// fatal reports an unrecoverable error via IPC and exits.
func fatal(exitCode int, msg string) {
	fmt.Fprintln(os.Stderr, msg)
	ipcClient.Send(ipc.UnrecoverableErrorMessage{
		Type: "unrecoverable-error",
		Payload: ipc.UnrecoverableErrorPayload{
			ExitCode: exitCode,
			Message:  msg,
		},
	})
	os.Exit(proxyExitCode(exitCode))
}

// childExitCode derives the user server exit code to report from a cmd.Wait()
// error. A clean exit is reported as 0 even though it is fatal for the proxy.
func childExitCode(waitErr error) int {
	if waitErr == nil {
		return 0
	}

	var exitErr *exec.ExitError
	if errors.As(waitErr, &exitErr) {
		exitCode := exitErr.ExitCode()
		if exitCode >= 0 {
			return exitCode
		}
	}

	return 1
}

// proxyExitCode derives the proxy process exit code from the reported user
// server exit code. A clean child exit is still fatal because the process must
// keep serving requests.
func proxyExitCode(exitCode int) int {
	if exitCode <= 0 {
		return 1
	}
	return exitCode
}

func childExitMessage(waitErr error, reason string) string {
	msg := fmt.Sprintf(
		"Expected a long-running server process, but the user server %s",
		reason,
	)
	if waitErr == nil {
		return fmt.Sprintf("%s with exit code 0", msg)
	}
	return fmt.Sprintf("%s: %v", msg, waitErr)
}

func connectIPC() error {
	ipcPath := os.Getenv("VERCEL_IPC_PATH")
	if ipcPath == "" {
		// No IPC path - running in dev mode or locally
		return nil
	}

	client, err := ipc.Dial(ipcPath, 0)
	if err != nil {
		return fmt.Errorf("failed to connect to IPC socket: %w", err)
	}

	ipcClient = client
	return nil
}

func main() {
	startTime = time.Now()
	serviceRoutePrefix := resolveServiceRoutePrefix()

	// Connect to IPC socket
	if err := connectIPC(); err != nil {
		fmt.Fprintf(os.Stderr, "Warning: %v\n", err)
	}

	// Find a free port for the user's server
	userPort, err := findFreePort()
	if err != nil {
		fatal(1, fmt.Sprintf("Failed to find free port: %v", err))
	}

	// Start the user's server binary
	userBinary := "./user-server"
	if _, err := os.Stat(userBinary); os.IsNotExist(err) {
		fatal(1, fmt.Sprintf("User server binary not found: %s", userBinary))
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	cmd := exec.CommandContext(ctx, userBinary)
	cmd.Env = append(os.Environ(), fmt.Sprintf("PORT=%d", userPort))
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr

	if err := cmd.Start(); err != nil {
		fatal(1, fmt.Sprintf("Failed to start user server: %v", err))
	}

	// Race server readiness against early child death.
	childDone := make(chan error, 1)
	go func() { childDone <- cmd.Wait() }()

	serverReady := make(chan error, 1)
	go func() { serverReady <- waitForServer(userPort, 30*time.Second) }()

	select {
	case waitErr := <-childDone:
		// Child exited before the server became ready.
		fatal(
			childExitCode(waitErr),
			childExitMessage(waitErr, "exited during startup"),
		)
	case err := <-serverReady:
		if err != nil {
			cmd.Process.Kill()
			fatal(1, fmt.Sprintf("User server failed to start: %v", err))
		}
	}

	// Supervise the user server for the lifetime of the instance. If it
	// exits after startup, report an unrecoverable error so the platform
	// recycles this instance instead of leaving the proxy serving 502s
	// while the health check still reports OK.
	go func() {
		waitErr := <-childDone
		fatal(
			childExitCode(waitErr),
			childExitMessage(waitErr, "exited unexpectedly"),
		)
	}()

	listenPort := 3000
	server := &http.Server{
		Addr:    fmt.Sprintf("127.0.0.1:%d", listenPort),
		Handler: newProxyHandler(userPort, serviceRoutePrefix, nil),
	}

	// Send server-started IPC message
	initDuration := int(time.Since(startTime).Milliseconds())
	startMsg := ipc.StartMessage{
		Type: "server-started",
		Payload: ipc.StartPayload{
			InitDuration: initDuration,
			HTTPPort:     listenPort,
		},
	}

	if err := ipcClient.Send(startMsg); err != nil {
		fmt.Fprintf(os.Stderr, "Warning: Failed to send IPC start message: %v\n", err)
	} else {
		ipcReady = true
	}

	// If no IPC, print the port for local development
	if ipcClient == nil {
		fmt.Printf("Server listening on port %d (proxying to user server on port %d)\n", listenPort, userPort)
	}

	// Start the proxy server
	if err := serveProxy(server, userPort, serviceRoutePrefix); err != nil && err != http.ErrServerClosed {
		fmt.Fprintf(os.Stderr, "Server error: %v\n", err)
		os.Exit(1)
	}

	// Clean up
	cmd.Process.Kill()
}

// newProxyHandler is shared by the regular listener and optimized compatibility
// connections, including successful upgrades and service-prefix rewrites.
func newProxyHandler(userPort int, serviceRoutePrefix string, transport http.RoundTripper) http.Handler {
	experimental := experimentalIPCProxyEnabled()
	// Preserve the same request and lifecycle handling on compatibility paths.
	targetURL, _ := url.Parse(fmt.Sprintf("http://127.0.0.1:%d", userPort))
	proxy := httputil.NewSingleHostReverseProxy(targetURL)

	proxy.Transport = transport

	// Customize the proxy director to preserve headers
	originalDirector := proxy.Director
	proxy.Director = func(req *http.Request) {
		originalDirector(req)
		// Preserve the original Host header
		if host := req.Header.Get("X-Forwarded-Host"); host != "" {
			req.Host = host
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Handle Vercel health check
		if r.URL.Path == "/_vercel/ping" {
			w.WriteHeader(http.StatusOK)
			w.Write([]byte("OK"))
			return
		}

		// Extract Vercel internal headers using the shared runtime protocol.
		requestContext := ipc.ContextFromRequest(r)

		// Keep the legacy encoding unless the rollout is enabled.
		endRequest := func() {
			if requestContext.InvocationID != "" {
				if experimental {
					ipcClient.SendEnd(requestContext)
				} else {
					ipcClient.Send(ipc.EndMessage{Type: "end", Payload: ipc.EndPayload{Context: requestContext}})
				}
			}
		}

		// Remove internal headers before forwarding
		for key := range r.Header {
			if strings.HasPrefix(strings.ToLower(key), "x-vercel-internal-") {
				r.Header.Del(key)
			}
		}

		if r.URL != nil {
			originalPath := r.URL.Path
			r.URL.Path = stripServiceRoutePrefix(r.URL.Path, serviceRoutePrefix)
			if r.URL.Path != originalPath {
				// Keep URL path encoding fields consistent after rewrite.
				r.URL.RawPath = ""
			}
		}

		// Forward request to user's server
		serveWithUpgradeLifecycle(proxy, w, r, endRequest)
	})
}
