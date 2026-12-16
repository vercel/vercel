package main

// This opt-in harness runs the real serving engines in separate processes. It
// deliberately does not use the production main(): benchmarks own ephemeral
// ports and exclude startup / child supervision from steady-state hop overhead.
import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"math/bits"
	"net"
	"net/http"
	"net/http/httptrace"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"testing"
	"time"

	"ipc-proxy/ipc"
)

const benchmarkRoleEnv = "IPC_PROXY_BENCHMARK_ROLE"
const benchmarkConfigEnv = "IPC_PROXY_BENCHMARK_CONFIG"

// Set only by the linux && optimized companion file. An enabled environment
// variable on macOS must never produce a result labeled as the reactor.
var benchmarkHasExperimental bool

type benchmarkScenario struct {
	Name          string `json:"name"`
	Method        string `json:"method"`
	Path          string `json:"path"`
	ResponseBytes int    `json:"responseBytes"`
	UploadBytes   int    `json:"uploadBytes"`
	Headers       int    `json:"headers"`
	ChunkBytes    int    `json:"chunkBytes"`
	DelayMS       int    `json:"delayMs"`
	ChunkedUpload bool   `json:"chunkedUpload"`
	Trailers      bool   `json:"trailers"`
	Prefix        string `json:"prefix"`
}

var benchmarkScenarios = []benchmarkScenario{
	{Name: "empty", Method: "GET", Path: "/empty"},
	{Name: "small", Method: "GET", Path: "/fixed", ResponseBytes: 128},
	{Name: "fixed-16k", Method: "GET", Path: "/fixed", ResponseBytes: 16 << 10},
	{Name: "fixed-1m", Method: "GET", Path: "/fixed", ResponseBytes: 1 << 20},
	{Name: "head", Method: "HEAD", Path: "/fixed", ResponseBytes: 16 << 10},
	{Name: "headers", Method: "GET", Path: "/fixed", ResponseBytes: 128, Headers: 32},
	{Name: "upload-64k", Method: "POST", Path: "/upload", UploadBytes: 64 << 10, ResponseBytes: 128},
	{Name: "chunked-upload-64k", Method: "POST", Path: "/upload", UploadBytes: 64 << 10, ResponseBytes: 128, ChunkedUpload: true},
	{Name: "chunked-64k", Method: "GET", Path: "/stream", ResponseBytes: 64 << 10, ChunkBytes: 4096},
	{Name: "stream-delayed", Method: "GET", Path: "/stream", ResponseBytes: 16 << 10, ChunkBytes: 4096, DelayMS: 1},
	{Name: "encoded-path", Method: "GET", Path: "/a%2Fb?query=1", ResponseBytes: 128},
	{Name: "trailers", Method: "GET", Path: "/trailers", ResponseBytes: 16 << 10, ChunkBytes: 4096, Trailers: true},
	{Name: "service-prefix", Method: "GET", Path: "/fixed", ResponseBytes: 128, Prefix: "/service"},
}

type benchmarkConfig struct {
	Scenarios   []string `json:"scenarios"`
	Concurrency []int    `json:"concurrency"`
	IPC         []bool   `json:"ipc"`
	Connections []string `json:"connections"`
	Modes       []string `json:"modes"`
	DurationMS  int64    `json:"durationMs"`
	Requests    int64    `json:"requests"`
	Repeats     int      `json:"repeats"`
	Warmup      int64    `json:"warmup"`
	TimeoutMS   int64    `json:"timeoutMs"`
	Procs       int      `json:"procs"`
	Revision    string   `json:"revision"`
	List        bool     `json:"list"`
}

type benchmarkHelperConfig struct {
	Scenario benchmarkScenario `json:"scenario"`
	Address  string            `json:"address"`
	Port     int               `json:"port"`
	Socket   string            `json:"socket"`
}

type benchmarkReady struct {
	Address string `json:"address"`
	Control string `json:"control"`
}

type benchmarkProcessStats struct {
	CPUSeconds   *float64 `json:"cpuSeconds,omitempty"`
	PeakRSSBytes *uint64  `json:"peakRssBytes,omitempty"`
	AllocBytes   uint64   `json:"allocBytes"`
	AllocObjects uint64   `json:"allocObjects"`
	GCs          uint32   `json:"gcs"`
	HeapBytes    uint64   `json:"heapBytes"`
	Ends         uint64   `json:"ends"`
	Invalid      uint64   `json:"invalid"`
}

type benchmarkCost struct {
	CPUUSPerRequest  *float64 `json:"cpuUsPerRequest,omitempty"`
	BytesPerRequest  float64  `json:"bytesPerRequest"`
	AllocsPerRequest float64  `json:"allocsPerRequest"`
	GCs              uint32   `json:"gcs"`
	HeapBytes        uint64   `json:"heapBytes"`
	PeakRSSBytes     *uint64  `json:"peakRssBytes,omitempty"`
}

func benchmarkProcessCost(before, after benchmarkProcessStats, requests uint64) benchmarkCost {
	cost := benchmarkCost{
		BytesPerRequest:  float64(after.AllocBytes-before.AllocBytes) / float64(requests),
		AllocsPerRequest: float64(after.AllocObjects-before.AllocObjects) / float64(requests),
		GCs:              after.GCs - before.GCs, HeapBytes: after.HeapBytes, PeakRSSBytes: after.PeakRSSBytes,
	}
	if before.CPUSeconds != nil && after.CPUSeconds != nil {
		cpu := (*after.CPUSeconds - *before.CPUSeconds) * 1e6 / float64(requests)
		cost.CPUUSPerRequest = &cpu
	}
	return cost
}

func benchmarkSelfSnapshot() benchmarkProcessStats {
	var m runtime.MemStats
	runtime.ReadMemStats(&m)
	cpu, rss := benchmarkResourceUsage()
	return benchmarkProcessStats{
		CPUSeconds: cpu, PeakRSSBytes: rss, AllocBytes: m.TotalAlloc,
		AllocObjects: m.Mallocs, GCs: m.NumGC, HeapBytes: m.HeapAlloc,
	}
}

type benchmarkFinalAudit struct {
	expected atomic.Uint64
	armed    atomic.Bool
}

func (a *benchmarkFinalAudit) validate(ends, invalid uint64) error {
	if !a.armed.Load() {
		return errors.New("IPC EOF without a final audit expectation")
	}
	if ends != a.expected.Load() || invalid != 0 {
		return fmt.Errorf("final IPC audit: ends=%d expected=%d invalid=%d", ends, a.expected.Load(), invalid)
	}
	return nil
}

func benchmarkControl(ends, invalid *atomic.Uint64, audit *benchmarkFinalAudit) (net.Listener, error) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	go func() {
		_ = http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path == "/audit" {
				if r.Method != http.MethodPost || audit == nil {
					http.Error(w, "unsupported audit request", http.StatusMethodNotAllowed)
					return
				}
				expected, err := strconv.ParseUint(r.URL.Query().Get("expected"), 10, 64)
				if err != nil {
					http.Error(w, "invalid expected count", http.StatusBadRequest)
					return
				}
				audit.expected.Store(expected)
				audit.armed.Store(true)
				w.WriteHeader(http.StatusNoContent)
				return
			}
			stats := benchmarkSelfSnapshot()
			stats.Ends, stats.Invalid = ends.Load(), invalid.Load()
			_ = json.NewEncoder(w).Encode(stats)
		}))
	}()
	return listener, nil
}

// Invoked only by benchmarks/run.mjs or its own helper subprocesses. Normal
// test runs skip it; CI never accidentally launches a load test.
func TestIPCProxyBenchmarkProcess(t *testing.T) {
	role := os.Getenv(benchmarkRoleEnv)
	if role == "" {
		t.Skip("opt-in benchmark process")
	}
	if role == "driver" {
		var config benchmarkConfig
		if err := json.Unmarshal([]byte(os.Getenv(benchmarkConfigEnv)), &config); err != nil {
			t.Fatal(err)
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		if err := runIPCProxyBenchmarks(ctx, config); err != nil {
			t.Fatal(err)
		}
		return
	}
	var config benchmarkHelperConfig
	if err := json.Unmarshal([]byte(os.Getenv(benchmarkConfigEnv)), &config); err != nil {
		t.Fatal(err)
	}
	var ends, invalid atomic.Uint64
	var audit *benchmarkFinalAudit
	if role == "sink" {
		audit = &benchmarkFinalAudit{}
	}
	control, err := benchmarkControl(&ends, &invalid, audit)
	if err != nil {
		t.Fatal(err)
	}
	defer control.Close()
	ready := benchmarkReady{Control: "http://" + control.Addr().String()}
	switch role {
	case "backend":
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		ready.Address = "http://" + listener.Addr().String()
		if err := json.NewEncoder(os.Stdout).Encode(ready); err != nil {
			t.Fatal(err)
		}
		t.Fatal(http.Serve(listener, benchmarkBackend(config.Scenario)))
	case "sink":
		listener, err := net.Listen("unix", config.Socket)
		if err != nil {
			t.Fatal(err)
		}
		defer listener.Close()
		if err := json.NewEncoder(os.Stdout).Encode(ready); err != nil {
			t.Fatal(err)
		}
		conn, err := listener.Accept()
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		reader := bufio.NewReader(conn)
		for {
			frame, err := reader.ReadBytes(0)
			if errors.Is(err, io.EOF) && len(frame) == 0 {
				if err := audit.validate(ends.Load(), invalid.Load()); err != nil {
					t.Fatal(err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			var message ipc.EndMessage
			if json.Unmarshal(frame[:len(frame)-1], &message) != nil || message.Type != "end" || message.Payload.Context.InvocationID != "benchmark" || message.Payload.Context.RequestID == 0 {
				invalid.Add(1)
			} else {
				ends.Add(1)
			}
		}
	case "proxy":
		if config.Socket != "" {
			ipcClient, err = ipc.Dial(config.Socket, 0)
			if err != nil {
				t.Fatal(err)
			}
			defer ipcClient.Close()
		}
		ready.Address = "http://" + config.Address
		if err := json.NewEncoder(os.Stdout).Encode(ready); err != nil {
			t.Fatal(err)
		}
		// The driver probes health before starting any measured request. A bind
		// failure after the ephemeral-port reservation is closed fails readiness.
		t.Fatal(serveProxy(&http.Server{Addr: config.Address, Handler: newProxyHandler(config.Port, config.Scenario.Prefix, nil)}, config.Port, config.Scenario.Prefix))
	default:
		t.Fatalf("unknown benchmark role %q", role)
	}
}

func benchmarkBackend(s benchmarkScenario) http.Handler {
	body := bytes.Repeat([]byte("b"), s.ResponseBytes)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/_bench_ready" {
			_, _ = io.WriteString(w, "ready")
			return
		}
		n, err := io.Copy(io.Discard, r.Body)
		if err != nil || n != int64(s.UploadBytes) || r.Method != s.Method || r.URL.RequestURI() != s.Path {
			http.Error(w, "benchmark request mismatch", http.StatusBadRequest)
			return
		}
		for i := 0; i < s.Headers; i++ {
			w.Header().Set(fmt.Sprintf("X-Bench-%02d", i), strings.Repeat("h", 64))
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		if s.Trailers {
			w.Header().Set("Trailer", "X-Bench-Trailer")
		}
		if s.ChunkBytes == 0 {
			w.Header().Set("Content-Length", strconv.Itoa(len(body)))
			w.WriteHeader(http.StatusOK)
			if s.Method != "HEAD" {
				_, _ = w.Write(body)
			}
			return
		}
		for offset := 0; offset < len(body); offset += s.ChunkBytes {
			if offset > 0 && s.DelayMS > 0 {
				time.Sleep(time.Duration(s.DelayMS) * time.Millisecond)
			}
			if _, err := w.Write(body[offset:min(offset+s.ChunkBytes, len(body))]); err != nil {
				return
			}
			if err := http.NewResponseController(w).Flush(); err != nil {
				return
			}
		}
		if s.Trailers {
			w.Header().Set("X-Bench-Trailer", "complete")
		}
	})
}

type benchmarkProcess struct {
	benchmarkReady
	cmd  *exec.Cmd
	done chan struct{}
	err  error
}

func (p *benchmarkProcess) close() {
	_ = p.cmd.Process.Kill()
	<-p.done
}

func startBenchmarkProcess(ctx context.Context, role string, config benchmarkHelperConfig, experimental bool, procs int) (*benchmarkProcess, error) {
	exe, err := os.Executable()
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(config)
	if err != nil {
		return nil, err
	}
	cmd := exec.CommandContext(ctx, exe, "-test.run=^TestIPCProxyBenchmarkProcess$", "-test.timeout=0")
	cmd.WaitDelay = time.Second
	for _, entry := range os.Environ() {
		key, _, _ := strings.Cut(entry, "=")
		switch key {
		case benchmarkRoleEnv, benchmarkConfigEnv, experimentalIPCProxyEnv, proxyTestHelper, rolloutBenchmarkHelperEnv, "GOMAXPROCS":
			continue
		}
		cmd.Env = append(cmd.Env, entry)
	}
	flag := ""
	if experimental {
		flag = "1"
	}
	cmd.Env = append(cmd.Env, benchmarkRoleEnv+"="+role, benchmarkConfigEnv+"="+string(data), experimentalIPCProxyEnv+"="+flag, "GOMAXPROCS="+strconv.Itoa(procs))
	cmd.Stderr = os.Stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &benchmarkProcess{cmd: cmd, done: make(chan struct{})}
	go func() { p.err = cmd.Wait(); close(p.done) }()
	decoded := make(chan error, 1)
	go func() {
		reader := bufio.NewScanner(stdout)
		for reader.Scan() {
			line := reader.Bytes()
			if bytes.HasPrefix(line, []byte("{")) {
				decoded <- json.Unmarshal(line, &p.benchmarkReady)
				return
			}
			fmt.Fprintf(os.Stderr, "%s helper: %s\n", role, line)
		}
		err := reader.Err()
		if err == nil {
			err = io.ErrUnexpectedEOF
		}
		decoded <- err
	}()
	select {
	case err := <-decoded:
		if err != nil {
			p.close()
			return nil, fmt.Errorf("%s startup: %w", role, err)
		}
		return p, nil
	case <-ctx.Done():
		p.close()
		return nil, ctx.Err()
	case <-time.After(10 * time.Second):
		p.close()
		return nil, fmt.Errorf("%s startup timed out", role)
	}
}

// Keep this literal here so portable benchmark builds don't depend on the
// Linux-only rollout-test file that defines its own helper constant.
const rolloutBenchmarkHelperEnv = "GO_WANT_IPC_PROXY_ROLLOUT_HELPER"

func benchmarkSnapshot(ctx context.Context, client *http.Client, p *benchmarkProcess) (benchmarkProcessStats, error) {
	var stats benchmarkProcessStats
	r, err := http.NewRequestWithContext(ctx, "GET", p.Control, nil)
	if err != nil {
		return stats, err
	}
	response, err := client.Do(r)
	if err != nil {
		return stats, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return stats, fmt.Errorf("stats status %d", response.StatusCode)
	}
	err = json.NewDecoder(response.Body).Decode(&stats)
	return stats, err
}

// Logarithmic histogram with 64 subdivisions per power of two: bounded memory,
// exact nanoseconds below 128ns, and <1.6% bucket width above that. Quantiles
// report the bucket's upper bound instead of silently sampling away tail values.
type benchmarkHistogram struct {
	bins  [4096]uint64
	count uint64
	sum   float64
}

func (h *benchmarkHistogram) add(d time.Duration) {
	n := uint64(max(d, 0))
	i := n
	if n >= 64 {
		e := bits.Len64(n) - 1
		i = uint64(64+(e-6)*64) + (n >> uint(e-6)) - 64
	}
	h.bins[i]++
	h.count++
	h.sum += float64(n)
}

func (h *benchmarkHistogram) merge(other *benchmarkHistogram) {
	for i, count := range other.bins {
		h.bins[i] += count
	}
	h.count += other.count
	h.sum += other.sum
}

func (h *benchmarkHistogram) quantile(q float64) float64 {
	if h.count == 0 {
		return 0
	}
	want := uint64(math.Ceil(q * float64(h.count)))
	var count uint64
	for i, n := range h.bins {
		count += n
		if count >= want {
			upper := uint64(i)
			if i >= 64 {
				upper = (uint64(65+(i-64)%64) << uint((i-64)/64)) - 1
			}
			return float64(upper) / 1e3
		}
	}
	panic("unreachable histogram quantile")
}

type benchmarkLatency struct {
	MeanUS float64 `json:"meanUs"`
	P50US  float64 `json:"p50Us"`
	P95US  float64 `json:"p95Us"`
	P99US  float64 `json:"p99Us"`
}

func (h *benchmarkHistogram) summary() benchmarkLatency {
	if h.count == 0 {
		return benchmarkLatency{}
	}
	return benchmarkLatency{h.sum / float64(h.count) / 1e3, h.quantile(.5), h.quantile(.95), h.quantile(.99)}
}

type benchmarkWorker struct {
	latency, ttfb benchmarkHistogram
	errors        uint64
	firstError    error
}
type benchmarkPhase struct {
	benchmarkWorker
	elapsed time.Duration
}

func runBenchmarkPhase(ctx context.Context, client *http.Client, address string, s benchmarkScenario, concurrency int, ipcEnabled, proxied bool, duration time.Duration, requests int64, ids *atomic.Uint64) benchmarkPhase {
	workers := make([]benchmarkWorker, concurrency)
	upload := bytes.Repeat([]byte("u"), s.UploadBytes)
	var issued atomic.Int64
	start := make(chan struct{})
	var wg sync.WaitGroup
	begin := time.Now()
	deadline := begin.Add(duration)
	for i := range workers {
		wg.Add(1)
		go func(stats *benchmarkWorker) {
			defer wg.Done()
			<-start
			for ctx.Err() == nil {
				if requests > 0 {
					if issued.Add(1) > requests {
						break
					}
				} else if time.Now().After(deadline) {
					break
				}
				began := time.Now()
				var body io.Reader
				if s.UploadBytes > 0 {
					body = bytes.NewReader(upload)
					if s.ChunkedUpload {
						body = io.NopCloser(body)
					}
				}
				path := s.Path
				if proxied {
					path = s.Prefix + path
				}
				r, err := http.NewRequestWithContext(ctx, s.Method, address+path, body)
				if err != nil {
					stats.errors++
					stats.firstError = err
					break
				}
				r.Header.Set("Accept-Encoding", "identity")
				r.Header.Set("X-Forwarded-Host", "benchmark.example")
				for i := 0; i < s.Headers; i++ {
					r.Header.Set(fmt.Sprintf("X-Request-%02d", i), strings.Repeat("h", 64))
				}
				if ipcEnabled && proxied {
					r.Header.Set("X-Vercel-Internal-Invocation-Id", "benchmark")
					r.Header.Set("X-Vercel-Internal-Request-Id", strconv.FormatUint(ids.Add(1), 10))
				}
				var firstByte time.Duration
				r = r.WithContext(httptrace.WithClientTrace(r.Context(), &httptrace.ClientTrace{GotFirstResponseByte: func() { firstByte = time.Since(began) }}))
				response, err := client.Do(r)
				if err == nil {
					var n int64
					n, err = io.Copy(io.Discard, response.Body)
					closeErr := response.Body.Close()
					if err == nil {
						err = closeErr
					}
					want := s.ResponseBytes
					if s.Method == "HEAD" {
						want = 0
					}
					if err == nil && (response.StatusCode != http.StatusOK || n != int64(want) || s.Trailers && response.Trailer.Get("X-Bench-Trailer") != "complete" || firstByte == 0) {
						err = fmt.Errorf("invalid response: status=%d bytes=%d want=%d trailer=%q ttfb=%s", response.StatusCode, n, want, response.Trailer.Get("X-Bench-Trailer"), firstByte)
					}
				}
				if err != nil {
					stats.errors++
					if stats.firstError == nil {
						stats.firstError = err
					}
					continue
				}
				stats.latency.add(time.Since(began))
				stats.ttfb.add(firstByte)
			}
		}(&workers[i])
	}
	close(start)
	wg.Wait()
	result := benchmarkPhase{}
	for i := range workers {
		result.latency.merge(&workers[i].latency)
		result.ttfb.merge(&workers[i].ttfb)
		result.errors += workers[i].errors
		if result.firstError == nil {
			result.firstError = workers[i].firstError
		}
	}
	result.elapsed = time.Since(begin)
	return result
}

type benchmarkResult struct {
	Type              string           `json:"type"`
	Valid             bool             `json:"valid"`
	Scenario          string           `json:"scenario"`
	Mode              string           `json:"mode"`
	IPC               bool             `json:"ipc"`
	Concurrency       int              `json:"concurrency"`
	Connections       string           `json:"connections"`
	Repeat            int              `json:"repeat"`
	Requests          uint64           `json:"requests"`
	Errors            uint64           `json:"errors"`
	ElapsedSeconds    float64          `json:"elapsedSeconds"`
	HTTPSeconds       float64          `json:"httpSeconds"`
	IPCDrainSeconds   float64          `json:"ipcDrainSeconds"`
	RequestsPerSecond float64          `json:"requestsPerSecond"`
	Latency           benchmarkLatency `json:"latency"`
	TTFB              benchmarkLatency `json:"ttfb"`
	Generator         benchmarkCost    `json:"generator"`
	Backend           benchmarkCost    `json:"backend"`
	Proxy             *benchmarkCost   `json:"proxy,omitempty"`
	Receiver          *benchmarkCost   `json:"receiver,omitempty"`
}

func benchmarkCase(ctx context.Context, config benchmarkConfig, s benchmarkScenario, mode, connections string, concurrency, repeat int, ipcEnabled bool) (benchmarkResult, error) {
	result := benchmarkResult{Type: "result", Scenario: s.Name, Mode: mode, IPC: ipcEnabled, Concurrency: concurrency, Connections: connections, Repeat: repeat}
	backend, err := startBenchmarkProcess(ctx, "backend", benchmarkHelperConfig{Scenario: s}, false, config.Procs)
	if err != nil {
		return result, err
	}
	defer backend.close()
	controlTransport := &http.Transport{Proxy: nil, MaxIdleConnsPerHost: 3}
	defer controlTransport.CloseIdleConnections()
	control := &http.Client{Transport: controlTransport, Timeout: time.Duration(config.TimeoutMS) * time.Millisecond}
	var proxy, sink *benchmarkProcess
	address := backend.Address
	if mode != "direct" {
		_, port, err := net.SplitHostPort(strings.TrimPrefix(backend.Address, "http://"))
		if err != nil {
			return result, err
		}
		backendPort, err := strconv.Atoi(port)
		if err != nil {
			return result, err
		}
		reservation, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			return result, err
		}
		proxyConfig := benchmarkHelperConfig{Scenario: s, Address: reservation.Addr().String(), Port: backendPort}
		if err := reservation.Close(); err != nil {
			return result, err
		}
		if ipcEnabled {
			directory, err := os.MkdirTemp("", "ipcb-")
			if err != nil {
				return result, err
			}
			defer os.RemoveAll(directory)
			proxyConfig.Socket = filepath.Join(directory, "ipc.sock")
			sink, err = startBenchmarkProcess(ctx, "sink", proxyConfig, false, config.Procs)
			if err != nil {
				return result, err
			}
			defer sink.close()
		}
		proxy, err = startBenchmarkProcess(ctx, "proxy", proxyConfig, mode == "experimental", config.Procs)
		if err != nil {
			return result, err
		}
		defer proxy.close()
		address = proxy.Address
		// A disposable health connection prevents an experimental compatibility
		// handoff from moving the load generator's persistent connection off fast path.
		transport := &http.Transport{Proxy: nil, DisableKeepAlives: true}
		probe := &http.Client{Transport: transport, Timeout: 100 * time.Millisecond}
		defer transport.CloseIdleConnections()
		deadline := time.Now().Add(10 * time.Second)
		for {
			r, _ := http.NewRequestWithContext(ctx, "GET", address+"/_vercel/ping", nil)
			response, e := probe.Do(r)
			if e == nil {
				_, _ = io.Copy(io.Discard, response.Body)
				response.Body.Close()
				if response.StatusCode == 200 {
					break
				}
			}
			select {
			case <-proxy.done:
				return result, fmt.Errorf("proxy exited: %v", proxy.err)
			default:
			}
			if time.Now().After(deadline) || ctx.Err() != nil {
				return result, fmt.Errorf("proxy readiness failed: %v", e)
			}
			time.Sleep(5 * time.Millisecond)
		}
	}
	transport := &http.Transport{Proxy: nil, DisableCompression: true, DisableKeepAlives: connections == "close", MaxIdleConns: concurrency, MaxIdleConnsPerHost: concurrency, MaxConnsPerHost: concurrency}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: time.Duration(config.TimeoutMS) * time.Millisecond}
	var ids atomic.Uint64
	warm := runBenchmarkPhase(ctx, client, address, s, concurrency, ipcEnabled, mode != "direct", 0, max(config.Warmup, int64(concurrency)*2), &ids)
	if warm.errors > 0 || ctx.Err() != nil {
		return result, fmt.Errorf("warmup failed: %v (%v)", warm.firstError, ctx.Err())
	}
	waitIPC := func() error {
		if sink == nil {
			return nil
		}
		deadline := time.Now().Add(time.Duration(config.TimeoutMS) * time.Millisecond)
		for {
			stats, err := benchmarkSnapshot(ctx, control, sink)
			if err != nil {
				return err
			}
			if stats.Invalid > 0 || stats.Ends > ids.Load() {
				return fmt.Errorf("IPC audit: ends=%d expected=%d invalid=%d", stats.Ends, ids.Load(), stats.Invalid)
			}
			if stats.Ends == ids.Load() {
				return nil
			}
			if time.Now().After(deadline) {
				return fmt.Errorf("IPC did not drain: got=%d expected=%d", stats.Ends, ids.Load())
			}
			time.Sleep(time.Millisecond)
		}
	}
	if err := waitIPC(); err != nil {
		return result, err
	}
	processes := []*benchmarkProcess{backend, proxy, sink}
	before := make([]benchmarkProcessStats, len(processes))
	for i, process := range processes {
		if process != nil {
			before[i], err = benchmarkSnapshot(ctx, control, process)
			if err != nil {
				return result, err
			}
		}
	}
	generatorBefore := benchmarkSelfSnapshot()
	measured := runBenchmarkPhase(ctx, client, address, s, concurrency, ipcEnabled, mode != "direct", time.Duration(config.DurationMS)*time.Millisecond, config.Requests, &ids)
	result.Requests, result.Errors = measured.latency.count, measured.errors
	result.HTTPSeconds = measured.elapsed.Seconds()
	result.Latency, result.TTFB = measured.latency.summary(), measured.ttfb.summary()
	if measured.errors > 0 || measured.latency.count == 0 || ctx.Err() != nil {
		return result, fmt.Errorf("measurement failed: %v (%v)", measured.firstError, ctx.Err())
	}
	drainBegin := time.Now()
	if err := waitIPC(); err != nil {
		return result, err
	}
	if sink != nil {
		result.IPCDrainSeconds = time.Since(drainBegin).Seconds()
	}
	result.ElapsedSeconds = result.HTTPSeconds + result.IPCDrainSeconds
	result.RequestsPerSecond = float64(result.Requests) / result.ElapsedSeconds
	result.Generator = benchmarkProcessCost(generatorBefore, benchmarkSelfSnapshot(), result.Requests)
	for i, process := range processes {
		if process == nil {
			continue
		}
		after, err := benchmarkSnapshot(ctx, control, process)
		if err != nil {
			return result, err
		}
		cost := benchmarkProcessCost(before[i], after, result.Requests)
		switch i {
		case 0:
			result.Backend = cost
		case 1:
			result.Proxy = &cost
		case 2:
			result.Receiver = &cost
		}
	}
	if sink != nil {
		// Final correctness validation is outside all timing/resource snapshots.
		// Arm before closing the sender so EOF rejects late or partial frames.
		auditCtx, cancel := context.WithTimeout(ctx, time.Duration(config.TimeoutMS)*time.Millisecond)
		defer cancel()
		request, err := http.NewRequestWithContext(auditCtx, http.MethodPost,
			sink.Control+"/audit?expected="+strconv.FormatUint(ids.Load(), 10), nil)
		if err != nil {
			return result, err
		}
		response, err := control.Do(request)
		if err != nil {
			return result, fmt.Errorf("arm final IPC audit: %w", err)
		}
		response.Body.Close()
		if response.StatusCode != http.StatusNoContent {
			return result, fmt.Errorf("arm final IPC audit: status %d", response.StatusCode)
		}
		proxy.close()
		select {
		case <-sink.done:
			if sink.err != nil {
				return result, fmt.Errorf("final IPC receiver audit: %w", sink.err)
			}
		case <-auditCtx.Done():
			return result, fmt.Errorf("final IPC receiver audit: %w", auditCtx.Err())
		}
	}
	result.Valid = true
	return result, nil
}

func runIPCProxyBenchmarks(ctx context.Context, config benchmarkConfig) error {
	if len(config.Scenarios) == 0 {
		for _, s := range benchmarkScenarios {
			config.Scenarios = append(config.Scenarios, s.Name)
		}
	}
	if len(config.Modes) == 0 {
		config.Modes = []string{"direct", "legacy"}
		if benchmarkHasExperimental {
			config.Modes = append(config.Modes, "experimental")
		}
	}
	if len(config.Concurrency) == 0 || len(config.IPC) == 0 || len(config.Connections) == 0 || config.DurationMS <= 0 || config.Repeats < 1 || config.Warmup < 0 || config.TimeoutMS <= 0 || config.Procs < 1 || config.Requests < 0 {
		return errors.New("invalid benchmark configuration")
	}
	for _, mode := range config.Modes {
		if mode != "direct" && mode != "legacy" && mode != "experimental" || mode == "experimental" && !benchmarkHasExperimental {
			return fmt.Errorf("unsupported mode %q on %s (experimental requires Linux and -tags optimized)", mode, runtime.GOOS)
		}
	}
	for _, c := range config.Concurrency {
		if c < 1 || c > 128 {
			return errors.New("concurrency must be between 1 and 128")
		}
	}
	for _, c := range config.Connections {
		if c != "keepalive" && c != "close" {
			return fmt.Errorf("unknown connection mode %q", c)
		}
	}
	selected := make([]benchmarkScenario, 0, len(config.Scenarios))
	for _, name := range config.Scenarios {
		found := false
		for _, s := range benchmarkScenarios {
			if s.Name == name {
				selected = append(selected, s)
				found = true
				break
			}
		}
		if !found {
			return fmt.Errorf("unknown scenario %q", name)
		}
	}
	encoder := json.NewEncoder(os.Stdout)
	if err := encoder.Encode(struct {
		Type          string              `json:"type"`
		SchemaVersion int                 `json:"schemaVersion"`
		GOOS          string              `json:"goos"`
		GOARCH        string              `json:"goarch"`
		GoVersion     string              `json:"goVersion"`
		CPUs          int                 `json:"cpus"`
		DriverProcs   int                 `json:"driverProcs"`
		Experimental  bool                `json:"experimentalAvailable"`
		Config        benchmarkConfig     `json:"config"`
		Scenarios     []benchmarkScenario `json:"scenarios"`
	}{"metadata", 1, runtime.GOOS, runtime.GOARCH, runtime.Version(), runtime.NumCPU(), runtime.GOMAXPROCS(0), benchmarkHasExperimental, config, selected}); err != nil {
		return err
	}
	if config.List {
		return nil
	}
	for _, s := range selected {
		for _, c := range config.Concurrency {
			for _, ipcEnabled := range config.IPC {
				for _, connections := range config.Connections {
					for repeat := 1; repeat <= config.Repeats; repeat++ {
						// Counterbalance the execution order across repeats to reduce systematic
						// warm-cache / thermal bias. Report every raw sample, not just the best.
						for index := range config.Modes {
							mode := config.Modes[(index+repeat-1)%len(config.Modes)]
							result, err := benchmarkCase(ctx, config, s, mode, connections, c, repeat, ipcEnabled)
							if encodeErr := encoder.Encode(result); encodeErr != nil {
								return encodeErr
							}
							if err != nil {
								return fmt.Errorf("%s/%s/c=%d/ipc=%t/connections=%s/repeat=%d: %w", s.Name, mode, c, ipcEnabled, connections, repeat, err)
							}
						}
					}
				}
			}
		}
	}
	return nil
}

func TestIPCProxyBenchmarkHistogram(t *testing.T) {
	var first, second benchmarkHistogram
	values := []time.Duration{0, 1, 63, 64, 127, 128, 129, time.Microsecond, time.Millisecond, time.Second, time.Minute}
	for i, value := range values {
		if i%2 == 0 {
			first.add(value)
		} else {
			second.add(value)
		}
	}
	first.merge(&second)
	sort.Slice(values, func(i, j int) bool { return values[i] < values[j] })
	for _, q := range []float64{.5, .95, .99, 1} {
		want := float64(values[int(math.Ceil(q*float64(len(values))))-1])
		got := first.quantile(q) * 1e3
		if got < want || got > want*1.016+1 {
			t.Fatalf("quantile %g: %g outside [%g,%g]", q, got, want, want*1.016+1)
		}
	}
	if first.count != uint64(len(values)) || (&benchmarkHistogram{}).summary() != (benchmarkLatency{}) {
		t.Fatal("histogram count / empty summary")
	}
}

func TestIPCProxyBenchmarkProcessCosts(t *testing.T) {
	startCPU, endCPU := 1.25, 1.75
	before := benchmarkProcessStats{CPUSeconds: &startCPU, AllocBytes: 1000, AllocObjects: 10, GCs: 2}
	after := benchmarkProcessStats{CPUSeconds: &endCPU, AllocBytes: 51000, AllocObjects: 1010, GCs: 3, HeapBytes: 999}
	cost := benchmarkProcessCost(before, after, 100)
	if cost.CPUUSPerRequest == nil || *cost.CPUUSPerRequest != 5000 || cost.BytesPerRequest != 500 || cost.AllocsPerRequest != 10 || cost.GCs != 1 || cost.HeapBytes != 999 {
		t.Fatalf("incorrect process cost: %+v", cost)
	}
	before.CPUSeconds, after.CPUSeconds = nil, nil
	if benchmarkProcessCost(before, after, 100).CPUUSPerRequest != nil {
		t.Fatal("missing CPU telemetry reported as zero")
	}
}

func TestIPCProxyBenchmarkFinalAudit(t *testing.T) {
	for _, tc := range []struct {
		name                    string
		armed                   bool
		expected, ends, invalid uint64
		wantError               bool
	}{
		{name: "unarmed", ends: 3, wantError: true},
		{name: "exact", armed: true, expected: 3, ends: 3},
		{name: "empty", armed: true},
		{name: "missing", armed: true, expected: 3, ends: 2, wantError: true},
		{name: "late excess", armed: true, expected: 3, ends: 4, wantError: true},
		{name: "invalid frame", armed: true, expected: 3, ends: 3, invalid: 1, wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var audit benchmarkFinalAudit
			audit.expected.Store(tc.expected)
			audit.armed.Store(tc.armed)
			if err := audit.validate(tc.ends, tc.invalid); (err != nil) != tc.wantError {
				t.Fatalf("validate() = %v; want error %t", err, tc.wantError)
			}
		})
	}
}
