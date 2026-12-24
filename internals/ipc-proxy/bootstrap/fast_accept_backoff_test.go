//go:build linux && optimized

package main

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"syscall"
	"testing"
	"time"
)

// RLIMIT_NOFILE applies to the process, so exercise real exhaustion only in a
// child. The normal suite, its IPC collector, and other tests retain their limit.
func TestEventAcceptDescriptorExhaustion(t *testing.T) {
	const helper = "IPC_PROXY_ACCEPT_EXHAUSTION_TEST"
	if os.Getenv(helper) != "1" {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, os.Args[0], "-test.run=^TestEventAcceptDescriptorExhaustion$", "-test.timeout=12s")
		cmd.Env = append(os.Environ(), helper+"=1")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("descriptor exhaustion child failed: %v\n%s", err, output)
		}
		return
	}

	x := newReuseRetryFixture(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("existing exchange should use the already connected backend")
	}))
	address, err := syscall.Getsockname(x.listener)
	if err != nil {
		t.Fatal(err)
	}
	pending, err := net.Dial("tcp4", net.JoinHostPort("127.0.0.1", strconv.Itoa(address.(*syscall.SockaddrInet4).Port)))
	if err != nil {
		t.Fatal(err)
	}
	defer pending.Close()
	// Prove a real connection is queued before denying Accept its next FD.
	found := false
	for deadline := time.Now().Add(time.Second); !found && time.Now().Before(deadline); {
		events, err := x.loop.poll.wait()
		if err == syscall.EINTR {
			continue
		}
		if err != nil {
			t.Fatal(err)
		}
		for _, event := range events {
			found = found || event.fd == x.listener && event.read
		}
	}
	if !found {
		t.Fatal("queued connection did not make the listener readable")
	}

	var previous syscall.Rlimit
	if err := syscall.Getrlimit(syscall.RLIMIT_NOFILE, &previous); err != nil {
		t.Fatal(err)
	}
	limit := previous
	limit.Cur = min(limit.Cur, 128)
	if err := syscall.Setrlimit(syscall.RLIMIT_NOFILE, &limit); err != nil {
		t.Fatal(err)
	}
	defer func() {
		if err := syscall.Setrlimit(syscall.RLIMIT_NOFILE, &previous); err != nil {
			t.Error(err)
		}
	}()
	var held []int
	defer func() {
		for _, fd := range held {
			if fd >= 0 {
				syscall.Close(fd)
			}
		}
	}()
	for {
		fd, err := syscall.Open("/dev/null", syscall.O_RDONLY|syscall.O_CLOEXEC, 0)
		if err == syscall.EMFILE {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, fd)
	}
	if len(held) < 2 {
		t.Fatal("not enough disposable descriptors to exercise recovery")
	}

	x.loop.accept()
	if _, registered := x.loop.poll.live[x.listener]; registered {
		t.Fatal("EMFILE left the pending listener registered with level-triggered epoll")
	}
	if x.loop.server.clients.Load() != 1 {
		t.Fatal("exhausted Accept changed existing client reservations")
	}

	// Keep the FD limit exhausted while a real HTTP exchange uses only its
	// existing client and backend sockets. Backoff must not sleep the reactor.
	x.run()
	invocation := t.Name()
	scenarioWrite(t, x.public, reuseRetryRequest("GET", "/existing", invocation, 1, "", false))
	backendRequest, err := http.ReadRequest(bufio.NewReader(x.peer))
	if err != nil {
		t.Fatal(err)
	}
	if backendRequest.URL.Path != "/existing" {
		t.Fatalf("existing connection stalled or changed request: %s", backendRequest.URL.Path)
	}
	backendRequest.Body.Close()
	scenarioWrite(t, x.peer, "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok")
	response, body := scenarioResponse(t, bufio.NewReader(x.public), "GET")
	if response.StatusCode != http.StatusOK || string(body) != "ok" {
		t.Fatalf("existing exchange failed during acceptance backoff: %d %q", response.StatusCode, body)
	}
	assertCompletionIDs(t, invocation, 1)
	if x.loop.server.clients.Load() != 1 {
		t.Fatal("listener accepted while the descriptor limit remained exhausted")
	}

	// Linux can allocate a descriptor before discovering an empty accept
	// queue. Leave two free so the next Accept can succeed and then see EAGAIN.
	for i := 0; i < 2; i++ {
		syscall.Close(held[i])
		held[i] = -1
	}
	waitFor(t, func() bool { return x.loop.server.clients.Load() == 2 })
}

// Use the retry interface rather than new eventLoop fields so the live EMFILE
// regression above also compiles unchanged against the pre-fix implementation.
type acceptRetryController interface {
	backoffAccept(error, time.Time)
	resumeAccept(time.Time) error
}

func newAcceptBackoffLoop(t *testing.T) *eventLoop {
	t.Helper()
	listener, err := syscall.Socket(syscall.AF_INET, syscall.SOCK_STREAM, 0)
	if err != nil {
		t.Fatal(err)
	}
	configureEventSocket(listener, true)
	if err := syscall.Bind(listener, &syscall.SockaddrInet4{Addr: [4]byte{127, 0, 0, 1}}); err != nil {
		syscall.Close(listener)
		t.Fatal(err)
	}
	if err := syscall.Listen(listener, 8); err != nil {
		syscall.Close(listener)
		t.Fatal(err)
	}
	poll, err := newPoller(listener)
	if err != nil {
		syscall.Close(listener)
		t.Fatal(err)
	}
	f := newFrontend(1)
	loop := &eventLoop{listener: listener, poll: poll, server: f, conns: make(map[int]*eventConn), now: time.Now()}
	t.Cleanup(func() {
		for _, conn := range loop.conns {
			loop.closeConn(conn)
		}
		poll.close()
		if loop.listener >= 0 {
			syscall.Close(loop.listener)
		}
		f.transport.CloseIdleConnections()
	})
	return loop
}

func TestEventAcceptBackoffPolicy(t *testing.T) {
	for _, errno := range []syscall.Errno{syscall.EMFILE, syscall.ENFILE} {
		t.Run(errno.Error(), func(t *testing.T) {
			loop := newAcceptBackoffLoop(t)
			control, ok := any(loop).(acceptRetryController)
			if !ok {
				t.Fatal("reactor does not support acceptance backoff")
			}
			other, err := newPoller(loop.listener)
			if err != nil {
				t.Fatal(err)
			}
			defer other.close()
			now := time.Now()
			for _, delay := range []time.Duration{5, 10, 20, 40, 80, 160, 320, 640, 1000, 1000} {
				delay *= time.Millisecond
				control.backoffAccept(errno, now)
				if _, registered := loop.poll.live[loop.listener]; registered {
					t.Fatal("resource exhaustion did not suspend listener readiness")
				}
				if _, registered := other.live[loop.listener]; !registered {
					t.Fatal("suspending one reactor changed another reactor's listener")
				}
				if err := control.resumeAccept(now.Add(delay - time.Nanosecond)); err != nil {
					t.Fatal(err)
				}
				if _, registered := loop.poll.live[loop.listener]; registered {
					t.Fatalf("accepted before %s backoff elapsed", delay)
				}
				if err := control.resumeAccept(now.Add(delay)); err != nil {
					t.Fatal(err)
				}
				if _, registered := loop.poll.live[loop.listener]; !registered {
					t.Fatalf("listener did not resume after %s", delay)
				}
				now = now.Add(delay)
			}

			// A successful real Accept resets the next delay to five milliseconds.
			address, err := syscall.Getsockname(loop.listener)
			if err != nil {
				t.Fatal(err)
			}
			peer, err := net.Dial("tcp4", fmt.Sprintf("127.0.0.1:%d", address.(*syscall.SockaddrInet4).Port))
			if err != nil {
				t.Fatal(err)
			}
			defer peer.Close()
			loop.accept()
			if loop.server.clients.Load() != 1 {
				t.Fatal("queued connection did not accept")
			}
			control.backoffAccept(errno, now)
			if err := control.resumeAccept(now.Add(5 * time.Millisecond)); err != nil {
				t.Fatal(err)
			}
			if _, registered := loop.poll.live[loop.listener]; !registered {
				t.Fatal("successful acceptance did not reset exponential delay")
			}
		})
	}

	t.Run("non-resource-errors", func(t *testing.T) {
		loop := newAcceptBackoffLoop(t)
		control, ok := any(loop).(acceptRetryController)
		if !ok {
			t.Fatal("reactor does not support acceptance backoff")
		}
		for _, err := range []error{nil, syscall.EAGAIN, syscall.EINTR, syscall.ECONNABORTED} {
			control.backoffAccept(err, time.Now())
			if _, registered := loop.poll.live[loop.listener]; !registered {
				t.Fatalf("non-resource error %v suspended acceptance", err)
			}
		}
	})

	t.Run("draining", func(t *testing.T) {
		loop := newAcceptBackoffLoop(t)
		control, ok := any(loop).(acceptRetryController)
		if !ok {
			t.Fatal("reactor does not support acceptance backoff")
		}
		now := time.Now()
		control.backoffAccept(syscall.EMFILE, now)
		loop.server.draining.Store(true)
		if err := control.resumeAccept(now.Add(time.Hour)); err != nil {
			t.Fatal(err)
		}
		if _, registered := loop.poll.live[loop.listener]; registered {
			t.Fatal("draining reactor rearmed acceptance")
		}
	})

	t.Run("rearm-error", func(t *testing.T) {
		loop := newAcceptBackoffLoop(t)
		control, ok := any(loop).(acceptRetryController)
		if !ok {
			t.Fatal("reactor does not support acceptance backoff")
		}
		now := time.Now()
		control.backoffAccept(syscall.EMFILE, now)
		if err := syscall.Close(loop.listener); err != nil {
			t.Fatal(err)
		}
		loop.listener = -1
		if err := control.resumeAccept(now.Add(time.Second)); err == nil {
			t.Fatal("failed epoll rearm was ignored")
		}
	})
}
