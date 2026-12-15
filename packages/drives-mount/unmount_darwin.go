package main

import (
	"os/exec"
	"path/filepath"
	"syscall"
)

func forceUnmount(mountpoint string) error {
	return exec.Command("umount", "-f", mountpoint).Run()
}

// mounted reports whether a filesystem is still mounted at mountpoint.
func mounted(mountpoint string) bool {
	var st syscall.Statfs_t
	if err := syscall.Statfs(mountpoint, &st); err != nil {
		return true
	}
	on := make([]byte, 0, len(st.Mntonname))
	for _, c := range st.Mntonname {
		if c == 0 {
			break
		}
		on = append(on, byte(c))
	}
	return string(on) == filepath.Clean(mountpoint)
}
