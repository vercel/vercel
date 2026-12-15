package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
)

// forceUnmount detaches the mount even while it is busy. Without root the
// kernel refuses, so it falls back to the setuid fusermount tools.
func forceUnmount(mountpoint string) error {
	if syscall.Unmount(mountpoint, syscall.MNT_DETACH) == nil {
		return nil
	}
	err := exec.Command("fusermount3", "-uz", mountpoint).Run()
	if err != nil {
		err = exec.Command("fusermount", "-uz", mountpoint).Run()
	}
	return err
}

// mounted reports whether mountpoint is still in this process's mount table.
func mounted(mountpoint string) bool {
	data, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return true
	}
	escaped := strings.NewReplacer(" ", `\040`, "\t", `\011`, "\n", `\012`, `\`, `\134`).Replace(filepath.Clean(mountpoint))
	for _, line := range strings.Split(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) > 4 && fields[4] == escaped {
			return true
		}
	}
	return false
}
