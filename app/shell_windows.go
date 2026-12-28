package main

import (
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
	"unsafe"
)

/* Windows sees the window as the browser's: its taskbar button, and a pin made from it, would be Edge's.
   Here the window gets this program's own identity and icon, and Windows is told when the icon changed. */

const appID = "RS.VideoStudio"

// Raised when app.ico changes: Windows keeps showing the icon it saw first for a file.
const iconVersion = "2"

var (
	findWindowEx   = user32.NewProc("FindWindowExW")
	windowText     = user32.NewProc("GetWindowTextW")
	windowThread   = user32.NewProc("GetWindowThreadProcessId")
	windowVisible  = user32.NewProc("IsWindowVisible")
	sendMessage    = user32.NewProc("SendMessageTimeoutW")
	loadImage      = user32.NewProc("LoadImageW")
	windowStore    = shell32.NewProc("SHGetPropertyStoreForWindow")
	changeNotify   = shell32.NewProc("SHChangeNotify")
	storeInterface = syscall.GUID{Data1: 0x886D8EEB, Data2: 0x8CF2, Data3: 0x4446, Data4: [8]byte{0x8D, 0x02, 0xCD, 0xBA, 0x1D, 0xBD, 0xCF, 0x99}}
	appModel       = syscall.GUID{Data1: 0x9F4C2855, Data2: 0x9F79, Data3: 0x4B39, Data4: [8]byte{0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3}}
)

type propertyKey struct {
	set syscall.GUID
	id  uint32
}

type propVariant struct {
	kind uint16
	_    [6]byte
	text *uint16
	_    uintptr
}

type propertyStore struct {
	methods *struct{ query, addRef, release, count, at, get, set, commit uintptr }
}

func wide(s string) *uint16 { p, _ := syscall.UTF16PtrFromString(s); return p }

// browserProcess finds the browser running this profile: it keeps a hidden window named after the folder.
func browserProcess(profile string) uint32 {
	mine, err := os.Stat(profile)
	if err != nil {
		return 0
	}
	const messageOnly = ^uintptr(2) // HWND_MESSAGE
	class := wide("Chrome_MessageWindow")
	for w := uintptr(0); ; {
		w, _, _ = findWindowEx.Call(messageOnly, w, uintptr(unsafe.Pointer(class)), 0)
		if w == 0 {
			return 0
		}
		buf := make([]uint16, 1024)
		windowText.Call(w, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		if name := syscall.UTF16ToString(buf); name != "" {
			if other, err := os.Stat(name); err == nil && os.SameFile(mine, other) {
				var pid uint32
				windowThread.Call(w, uintptr(unsafe.Pointer(&pid)))
				return pid
			}
		}
	}
}

func windowsOf(pid uint32) (list []uintptr) {
	class := wide("Chrome_WidgetWin_1")
	for w := uintptr(0); ; {
		w, _, _ = findWindowEx.Call(0, w, uintptr(unsafe.Pointer(class)), 0)
		if w == 0 {
			return
		}
		var owner uint32
		windowThread.Call(w, uintptr(unsafe.Pointer(&owner)))
		if seen, _, _ := windowVisible.Call(w); owner == pid && seen != 0 {
			list = append(list, w)
		}
	}
}

// identify makes the taskbar treat a window as this program's, also when it is pinned.
func identify(window uintptr, exe string) bool {
	var store *propertyStore
	if hr, _, _ := windowStore.Call(window, uintptr(unsafe.Pointer(&storeInterface)), uintptr(unsafe.Pointer(&store))); hr != 0 || store == nil {
		return false
	}
	defer syscall.SyscallN(store.methods.release, uintptr(unsafe.Pointer(store)))
	// The ID goes last: the taskbar reads the others when it changes.
	for _, p := range []struct {
		id   uint32
		text string
	}{{2, `"` + exe + `"`}, {3, exe + ",0"}, {4, "Video Studio"}, {5, appID}} {
		key, value := propertyKey{appModel, p.id}, propVariant{kind: 31, text: wide(p.text)} // VT_LPWSTR
		if hr, _, _ := syscall.SyscallN(store.methods.set, uintptr(unsafe.Pointer(store)), uintptr(unsafe.Pointer(&key)), uintptr(unsafe.Pointer(&value))); int32(hr) < 0 {
			return false
		}
	}
	syscall.SyscallN(store.methods.commit, uintptr(unsafe.Pointer(store)))
	return true
}

func ask(window, msg, a, b uintptr) uintptr {
	var out uintptr
	sendMessage.Call(window, msg, a, b, 2, 500, uintptr(unsafe.Pointer(&out))) // not when it hangs
	return out
}

// dressWindows looks after every window of the profile for as long as the program runs.
func dressWindows(profile, exe string) {
	runtime.LockOSThread()
	ole32.NewProc("CoInitializeEx").Call(0, 2)
	module, _, _ := syscall.NewLazyDLL("kernel32.dll").NewProc("GetModuleHandleW").Call(0)
	icon := func(size uintptr) uintptr {
		h, _, _ := loadImage.Call(module, 1, 1, size, size, 0)
		return h
	}
	small, big := icon(32), icon(256)
	done := map[uintptr]bool{}
	for ; ; time.Sleep(time.Second) {
		pid := browserProcess(profile)
		if pid == 0 {
			continue
		}
		for _, w := range windowsOf(pid) {
			if !done[w] {
				if done[w] = identify(w, exe); !done[w] {
					log.Print("taskbar: this window keeps the browser's identity")
					done[w] = true
				}
			}
			const getIcon, setIcon = 0x7F, 0x80
			for kind, h := range []uintptr{small, big} {
				if h != 0 && ask(w, getIcon, uintptr(kind), 0) != h {
					ask(w, setIcon, uintptr(kind), h)
				}
			}
		}
	}
}

// refreshIcon makes Explorer, the desktop and the taskbar read the program's icon again, once after it changed.
func refreshIcon(data, exe string) {
	mark := filepath.Join(data, "icon.txt")
	want := iconVersion + " " + exe
	if was, _ := os.ReadFile(mark); string(was) == want {
		return
	}
	changeNotify.Call(0x2000, 0x1005, uintptr(unsafe.Pointer(wide(exe))), 0) // this file changed
	changeNotify.Call(0x08000000, 0x1000, 0, 0)                              // read icons again
	cmd := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "ie4uinit.exe"), "-show")
	hide(cmd)
	if err := cmd.Run(); err != nil {
		log.Print("icon cache: ", err)
	}
	os.WriteFile(mark, []byte(want), 0o600)
}
