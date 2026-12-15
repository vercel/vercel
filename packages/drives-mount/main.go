// Command drives-mount serves a read-only FUSE mount of a drive snapshot. The
// Vercel CLI starts it and answers its list and read requests, so the CLI
// keeps making every API call.
//
// Protocol, one JSON object per line: the helper writes requests to stdout
// ({"id":1,"op":"list","path":"/"} or {"id":2,"op":"read","path":"/a",
// "offset":0,"length":1048576}) and an {"event":"ready"} line once mounted.
// The CLI answers on stdin with {"id":1,"entries":[...]} or {"id":2,
// "data":"<base64>"}, or {"id":n,"errno":"ENOENT"}. The helper unmounts on
// SIGINT, SIGTERM, SIGHUP or when stdin closes.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/hanwen/go-fuse/v2/fs"
	"github.com/hanwen/go-fuse/v2/fuse"
)

const (
	unmountTries = 5
	loopsTimeout = 5 * time.Second
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: drives-mount <mountpoint>")
		os.Exit(2)
	}
	mountpoint := os.Args[1]

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP)
	signal.Ignore(syscall.SIGPIPE)

	client := newClient(os.Stdin, os.Stdout)
	ttl := time.Hour
	server, err := fs.Mount(mountpoint, newRoot(client), &fs.Options{
		EntryTimeout:    &ttl,
		AttrTimeout:     &ttl,
		NegativeTimeout: &ttl,
		MountOptions: fuse.MountOptions{
			FsName:        "vercel-drive",
			Name:          "vercel-drive",
			Options:       []string{"ro"},
			MaxReadAhead:  blockSize,
			DisableXAttrs: true,
			Debug:         os.Getenv("DRIVES_MOUNT_DEBUG") == "1",
		},
	})
	if err != nil {
		fmt.Fprintln(os.Stderr, "mount:", err)
		os.Exit(1)
	}
	client.send(map[string]string{"event": "ready"})

	go func() {
		select {
		case <-signals:
		case <-client.closed:
		}
		unmount(server, mountpoint, signals)
	}()
	server.Wait()
}

// unmount retries while the mount is busy, on a timer or on another signal,
// then unmounts it by force so the helper never stays behind a dead mount.
func unmount(server *fuse.Server, mountpoint string, signals <-chan os.Signal) {
	for try := 1; try <= unmountTries; try++ {
		err := unmountOnce(server, mountpoint)
		if err == nil {
			os.Exit(0)
		}
		fmt.Fprintf(os.Stderr, "drives-mount: couldn't unmount %s, is a shell or program still using it? %s\n", mountpoint, strings.Join(strings.Fields(err.Error()), " "))
		select {
		case <-signals:
		case <-time.After(time.Duration(try) * time.Second):
		}
	}
	if err := forceUnmount(mountpoint); err != nil {
		fmt.Fprintln(os.Stderr, "drives-mount: unmount:", err)
		os.Exit(1)
	}
	fmt.Fprintf(os.Stderr, "drives-mount: unmounted %s anyway, programs still using it get errors\n", mountpoint)
	os.Exit(0)
}

// unmountOnce unmounts, then gives go-fuse's request loops loopsTimeout to
// stop. Server.Unmount waits for them with no limit, and we've seen them stay
// blocked reading from the kernel after the mount was gone. If the mount is
// gone by then, exiting closes the FUSE connection and ends them.
func unmountOnce(server *fuse.Server, mountpoint string) error {
	done := make(chan error, 1)
	go func() { done <- server.Unmount() }()
	select {
	case err := <-done:
		return err
	case <-time.After(loopsTimeout):
		if mounted(mountpoint) {
			return errors.New("still mounted")
		}
		return nil
	}
}
