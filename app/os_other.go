//go:build !windows

// Only for running the tests on Linux.
package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
)

func dataFolder() string             { return filepath.Join(os.Getenv("VS_HOME"), "Local", "VideoStudio") }
func message(text string)            { fmt.Println(text) }
func knownFolder(name string) string { return filepath.Join(os.Getenv("VS_HOME"), name) }
func hide(*exec.Cmd)                 {}
func pickFolder(context.Context, string, string) (string, error) {
	raw, err := os.ReadFile(filepath.Join(os.Getenv("VS_HOME"), "pick"))
	return strings.TrimSpace(string(raw)), err
}
func nvidiaFolder() string {
	if p := filepath.Join(os.Getenv("VS_HOME"), "NVIDIA"); exists(p) {
		return p
	}
	return ""
}
func show(string) error { return nil }
func created(info fs.FileInfo) time.Time {
	s := info.Sys().(*syscall.Stat_t)
	return time.Unix(s.Ctim.Sec, s.Ctim.Nsec)
}
func openShared(p string) (*os.File, error) { return os.Open(p) }
func beingWritten(string) bool              { return false }
func samePath(a, b string) bool             { return filepath.Clean(a) == filepath.Clean(b) }
func inside(p, dir string) bool {
	return strings.HasPrefix(filepath.Clean(p)+"/", filepath.Clean(dir)+"/")
}
func diskFull(err error) bool     { return errors.Is(err, syscall.ENOSPC) }
func dressWindows(string, string) {}
func refreshIcon(string, string)  {}
