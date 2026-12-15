//go:build linux && optimized

package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
	"time"

	"ipc-proxy/ipc"
)

// Keep the #2063 subprocess fixture intact. Optimized internal tests use an
// ephemeral public port and the same collector/audit without starting main().
var finishFastIPC func()

var experimentalScenarioFactories = []httpScenarioFactory{{"experimental", func(t testing.TB, h http.Handler) (string, func()) {
	t.Setenv(experimentalIPCProxyEnv, "1")
	return startOriginalProxy(t, h)
}}}

func resetIPC(t testing.TB) {
	t.Helper()
	t.Setenv(experimentalIPCProxyEnv, "1")
	if activeProxyTest != nil {
		t.Fatal("proxy fixtures cannot run concurrently")
	}
	writer, reader := net.Pipe()
	previous := ipcClient
	client := ipc.NewClient(writer)
	ipcClient = client
	p := newProxyTestProcess()
	p.wantStarts = 0
	p.sendBarrier = client.SendEnd
	activeProxyTest = p
	go p.collectConnection(reader)
	var once sync.Once
	finish := func() {
		once.Do(func() {
			// The reactor/transport must stop before its IPC writer closes.
			client.Close()
			select {
			case <-p.collected:
			case <-time.After(5 * time.Second):
				t.Error("IPC collector did not finish after writer closed")
				reader.Close()
				<-p.collected
			}
			p.audit(t)
			ipcClient = previous
			activeProxyTest = nil
			finishFastIPC = nil
		})
	}
	finishFastIPC = finish
	t.Cleanup(finish)
}

func finishProxyAssertions(t testing.TB, shutdown func()) func() {
	t.Helper()
	finish := finishFastIPC
	if finish == nil || activeProxyTest == nil {
		t.Fatal("missing in-process IPC fixture")
	}
	var once sync.Once
	return func() {
		once.Do(func() {
			defer finish()
			shutdown()
		})
	}
}

func waitFor(t testing.TB, predicate func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		if predicate() {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatal("condition not reached")
}

func startOptimizedProxy(t testing.TB, h http.Handler) (string, func()) {
	return startOptimizedProxyWithPrefix(t, h, "")
}
func startOptimizedProxyWithPrefix(t testing.TB, h http.Handler, prefix string) (string, func()) {
	address, _, stop := startOptimizedProxyWithState(t, h, prefix)
	return address, stop
}
func startOptimizedProxyWithState(t testing.TB, h http.Handler, prefix string) (string, *frontend, func()) {
	t.Helper()
	resetIPC(t)
	up := httptest.NewServer(h)
	t.Cleanup(up.Close)
	_, portText, err := net.SplitHostPort(up.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	uport, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	f := newFrontend(uport)
	f.servicePrefix = prefix
	f.handler = newProxyHandler(uport, prefix, &filteredTransport{base: f.transport})
	ln, e := net.ListenTCP("tcp", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if e != nil {
		t.Fatal(e)
	}
	address := "http://" + ln.Addr().String()
	done := make(chan error, 1)
	go func() { done <- serveEvents(ln, f) }()
	stop := finishProxyAssertions(t, func() {
		f.beginDrain()
		select {
		case e := <-done:
			if e != nil {
				t.Error(e)
			}
		case <-time.After(5 * time.Second):
			t.Error("reactor failed to drain")
		}
		f.wg.Wait()
		f.transport.CloseIdleConnections()
		up.Close()
		waitFor(t, func() bool {
			return f.clients.Load() == 0 && f.upstreams.Load() == 0 && f.slowCount.Load() == 0 && f.idleCount.Load() == 0
		})
		if socketCount.Load() != 0 || bufferBytes.Load() != 0 {
			t.Errorf("reservations leaked after drain: sockets=%d bytes=%d", socketCount.Load(), bufferBytes.Load())
		}
	})
	t.Cleanup(stop)
	return address, f, stop
}
func request(t *testing.T, client *http.Client, url, method, inv string, id int, body io.Reader) *http.Response {
	t.Helper()
	r, e := http.NewRequest(method, url, body)
	if e != nil {
		t.Fatal(e)
	}
	r.Header.Set("X-Vercel-Internal-Invocation-Id", inv)
	r.Header.Set("X-Vercel-Internal-Request-Id", strconv.Itoa(id))
	r.Header.Set("X-Forwarded-Host", "app.example")
	r.Header.Set("X-Vercel-Internal-Secret", "not-forwarded")
	res, e := client.Do(r)
	if e != nil {
		t.Fatal(e)
	}
	return res
}
