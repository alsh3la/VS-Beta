package main

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	shell32  = syscall.NewLazyDLL("shell32.dll")
	ole32    = syscall.NewLazyDLL("ole32.dll")
	openWith = shell32.NewProc("ShellExecuteW")
)

func dataFolder() string { return filepath.Join(os.Getenv("LOCALAPPDATA"), "VideoStudio") }

func message(text string) {
	t, _ := syscall.UTF16PtrFromString(text)
	c, _ := syscall.UTF16PtrFromString("Video Studio")
	user32.NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(t)), uintptr(unsafe.Pointer(c)), 0x30)
}

var folderIDs = map[string]syscall.GUID{
	"Videos":    {Data1: 0x18989B1D, Data2: 0x99B5, Data3: 0x455B, Data4: [8]byte{0x84, 0x1C, 0xAB, 0x7C, 0x74, 0xE4, 0xDD, 0xFC}},
	"Downloads": {Data1: 0x374DE290, Data2: 0x123F, Data3: 0x4565, Data4: [8]byte{0x91, 0x64, 0x39, 0xC4, 0x92, 0x5E, 0x46, 0x7B}},
}

// knownFolder follows a folder the person moved (to another drive, say).
func knownFolder(name string) string {
	id := folderIDs[name]
	var p *uint16
	hr, _, _ := shell32.NewProc("SHGetKnownFolderPath").Call(uintptr(unsafe.Pointer(&id)), 0, 0, uintptr(unsafe.Pointer(&p)))
	if p != nil {
		defer ole32.NewProc("CoTaskMemFree").Call(uintptr(unsafe.Pointer(p)))
	}
	if hr == 0 && p != nil {
		n := 0
		for q := unsafe.Pointer(p); *(*uint16)(q) != 0; q = unsafe.Add(q, 2) {
			n++
		}
		return string(utf16.Decode(unsafe.Slice(p, n)))
	}
	return filepath.Join(os.Getenv("USERPROFILE"), name)
}

const noWindow = 0x08000000

func hide(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: noWindow}
}

// pickFolder shows the Windows folder window. The texts go in as environment variables, never as code.
func pickFolder(ctx context.Context, title, start string) (string, error) {
	const script = `[Console]::OutputEncoding=[Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$d=New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description=$env:VS_TITLE
$d.SelectedPath=$env:VS_START
$f=New-Object System.Windows.Forms.Form
$f.TopMost=$true
if($d.ShowDialog($f) -eq 'OK'){[Console]::Write($d.SelectedPath)}`
	cmd := exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-Command", script)
	cmd.Env = append(os.Environ(), "VS_TITLE="+title, "VS_START="+start)
	hide(cmd)
	out, err := cmd.Output()
	return strings.TrimSpace(strings.TrimPrefix(string(out), "\ufeff")), err
}

// show opens a folder, or its folder with the file selected.
func show(p string) error {
	info, err := os.Stat(p)
	if err != nil {
		return err
	}
	args := `"` + p + `"`
	if !info.IsDir() {
		args = `/select,"` + p + `"`
	}
	verb, _ := syscall.UTF16PtrFromString("open")
	exe, _ := syscall.UTF16PtrFromString("explorer.exe")
	a, err := syscall.UTF16PtrFromString(args)
	if err != nil {
		return err
	}
	if r, _, err := openWith.Call(0, uintptr(unsafe.Pointer(verb)), uintptr(unsafe.Pointer(exe)), uintptr(unsafe.Pointer(a)), 0, 1); r <= 32 {
		return err
	}
	return nil
}

func created(info fs.FileInfo) time.Time {
	if d, ok := info.Sys().(*syscall.Win32FileAttributeData); ok {
		return time.Unix(0, d.CreationTime.Nanoseconds())
	}
	return info.ModTime()
}

func open(p string, share uint32) (syscall.Handle, error) {
	name, err := syscall.UTF16PtrFromString(p)
	if err != nil {
		return 0, err
	}
	return syscall.CreateFile(name, syscall.GENERIC_READ, share, nil, syscall.OPEN_EXISTING, syscall.FILE_ATTRIBUTE_NORMAL, 0)
}

const shareDelete = 4

// openShared reads without stopping others from renaming or replacing the file meanwhile.
func openShared(p string) (*os.File, error) {
	h, err := open(p, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE|shareDelete)
	if err != nil {
		return nil, &fs.PathError{Op: "open", Path: p, Err: err}
	}
	return os.NewFile(uintptr(h), p), nil
}

// beingWritten: a recorder still has the file open (asking for it without writers fails).
func beingWritten(p string) bool {
	h, err := open(p, syscall.FILE_SHARE_READ|shareDelete)
	if err != nil {
		return true
	}
	syscall.CloseHandle(h)
	return false
}

// nvidiaFolder is where the NVIDIA overlay saves clips: its own setting, or the Videos folder it starts with.
func nvidiaFolder() string {
	const path = `Software\NVIDIA Corporation\Global\ShadowPlay\NVSPCAPS`
	sub, _ := syscall.UTF16PtrFromString(path)
	var key syscall.Handle
	if syscall.RegOpenKeyEx(syscall.HKEY_CURRENT_USER, sub, 0, syscall.KEY_READ, &key) != nil {
		return "" // the overlay was never set up here
	}
	defer syscall.RegCloseKey(key)
	name, _ := syscall.UTF16PtrFromString("DefaultPathW")
	var kind uint32
	buf := make([]uint16, 1024)
	size := uint32(len(buf) * 2)
	if syscall.RegQueryValueEx(key, name, nil, &kind, (*byte)(unsafe.Pointer(&buf[0])), &size) == nil {
		if p := strings.TrimSpace(syscall.UTF16ToString(buf[:size/2])); filepath.IsAbs(p) && exists(p) {
			return p
		}
	}
	if p := knownFolder("Videos"); exists(p) {
		return p
	}
	return ""
}

func samePath(a, b string) bool { return strings.EqualFold(filepath.Clean(a), filepath.Clean(b)) }

func inside(p, dir string) bool {
	return strings.HasPrefix(strings.ToLower(filepath.Clean(p))+`\`, strings.ToLower(filepath.Clean(dir))+`\`)
}

func diskFull(err error) bool {
	return errors.Is(err, syscall.Errno(112)) || errors.Is(err, syscall.Errno(39))
}
