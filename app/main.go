// Video Studio for Windows: serves the built editor from inside this file on 127.0.0.1, opens it in its own
// Edge (or Chrome) app window, and gives it what a web page can't have: a normal folder for projects, watched
// folders, downloads from links and an exports folder.
package main

import (
	"embed"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
	"time"
)

//go:embed all:dist
var files embed.FS

// Set by the release build.
var version = "dev"

// The port never changes: the browser keeps its own data per address, so another port would look like a new app.
const addr = "127.0.0.1:55170"
const origin = "http://" + addr
const marker = "video-studio-windows"

// Windows can have wrong types in its registry (.js as text/plain), which stops the app from loading.
var types = map[string]string{
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm", ".svg": "image/svg+xml",
	".png": "image/png", ".ico": "image/x-icon", ".woff": "font/woff", ".woff2": "font/woff2",
	".tflite": "application/octet-stream", ".task": "application/octet-stream",
}

func handler(app *App) http.Handler {
	root, err := fs.Sub(files, "dist")
	if err != nil {
		panic(err)
	}
	server := http.FileServerFS(root)
	api := app.routes()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Only this address: a web page that points its own name at 127.0.0.1 gets nothing.
		if r.Host != addr {
			http.Error(w, "Not found", http.StatusNotFound)
			return
		}
		if r.URL.Path == "/__alive" {
			io.WriteString(w, marker)
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			// Other sites can't send this header without permission, which this server never gives.
			if o := r.Header.Get("Origin"); r.Header.Get("X-Video-Studio") != "1" || (o != "" && o != origin) {
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			api.ServeHTTP(w, r)
			return
		}
		if t := types[strings.ToLower(path.Ext(r.URL.Path))]; t != "" {
			w.Header().Set("Content-Type", t)
		}
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		server.ServeHTTP(w, r)
	})
}

func alreadyRunning() bool {
	client := http.Client{Timeout: 2 * time.Second}
	res, err := client.Get(origin + "/__alive")
	if err != nil {
		return false
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(res.Body, 64))
	return string(body) == marker
}

func browser() string {
	for _, app := range []string{`Microsoft\Edge\Application\msedge.exe`, `Google\Chrome\Application\chrome.exe`} {
		for _, base := range []string{"ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"} {
			if dir := os.Getenv(base); dir != "" {
				if p := filepath.Join(dir, app); exists(p) {
					return p
				}
			}
		}
	}
	return ""
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

// Opens the window and waits until every window of it is closed (or hands over to one that is open already).
func openWindow(data string) error {
	exe := browser()
	if exe == "" {
		return exec.ErrNotFound
	}
	profile := filepath.Join(data, "Profile")
	if err := os.MkdirAll(profile, 0o700); err != nil {
		return err
	}
	err := exec.Command(exe, "--app="+origin+"/", "--user-data-dir="+profile, "--no-first-run", "--no-default-browser-check",
		"--disable-background-mode", "--window-size=1440,900",
		// A background export must not slow down while its window is minimized or covered.
		"--disable-renderer-backgrounding", "--disable-background-timer-throttling", "--disable-backgrounding-occluded-windows").Run()
	// The browser can restart itself (after an update) or be opened again meanwhile: it holds this file
	// for as long as any window of this profile is open.
	waitForWindows(data)
	return err
}

func waitForWindows(data string) {
	for time.Sleep(3 * time.Second); exists(filepath.Join(data, "Profile", "lockfile")); time.Sleep(2 * time.Second) {
	}
}

func main() {
	data := dataFolder()
	os.MkdirAll(data, 0o700)
	mode := ""
	if len(os.Args) > 1 {
		mode = os.Args[1]
	}
	listen := func() (net.Listener, error) { return net.Listen("tcp", addr) }
	if mode == "--takeover" { // started by the version before, whose window is still open
		listen = takeover
	}
	listener, err := listen()
	if err != nil {
		if alreadyRunning() {
			openWindow(data)
			return
		}
		message("Another program is using port 55170, so Video Studio can't start.\n\n" + err.Error())
		return
	}
	if f, err := os.Create(filepath.Join(data, "log.txt")); err == nil {
		log.SetOutput(f)
	}
	app := newApp(data)
	defer app.close()
	if mode == "--serve" { // only the server, for testing
		http.Serve(listener, handler(app))
		return
	}
	if exe, err := os.Executable(); err == nil {
		// What the last update left. The old version can take a moment to end.
		go func() {
			for i := 0; i < 20 && exists(oldExe(exe)); i++ {
				os.Remove(oldExe(exe))
				time.Sleep(time.Second)
			}
		}()
		go refreshIcon(data, exe)
		go dressWindows(filepath.Join(data, "Profile"), exe)
	}
	go http.Serve(listener, handler(app))
	if mode == "--takeover" {
		waitForWindows(data)
		return
	}
	if err := openWindow(data); err != nil {
		if err == exec.ErrNotFound {
			message("Video Studio needs Microsoft Edge or Google Chrome.")
		} else if _, closed := err.(*exec.ExitError); !closed {
			message("Couldn't open the window: " + err.Error())
		}
	}
}
