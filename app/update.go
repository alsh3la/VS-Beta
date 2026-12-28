package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

/* Updates come from this repository's GitHub releases. The new file is checked against the SHA-256 GitHub
   publishes for it, takes the running one's place, and is started; the open window stays and reloads. */

// A test build looks at a test server instead (-ldflags "-X main.latestRelease=...").
var latestRelease = "https://api.github.com/repos/alsh3la/VS-Beta/releases/latest"

type Updater struct {
	app     *App
	source  string // latestRelease, or a test server
	exe     string
	mu      sync.Mutex
	at      time.Time
	found   *Release
	State   string // "", downloading, ready, error
	percent float64
	failure string
}

type Release struct {
	Version string
	url     string
	sum     string
}

var plainVersion = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)$`)

// newer compares versions such as 2.1.0. A build without one (dev, local) never updates.
func newer(a, b string) bool {
	x, y := plainVersion.FindStringSubmatch(a), plainVersion.FindStringSubmatch(b)
	if x == nil || y == nil {
		return false
	}
	for i := 1; i <= 3; i++ {
		m, _ := strconv.Atoi(x[i])
		n, _ := strconv.Atoi(y[i])
		if m != n {
			return m > n
		}
	}
	return false
}

func (u *Updater) check(ctx context.Context, now bool) error {
	if plainVersion.FindString(version) == "" {
		return nil
	}
	u.mu.Lock()
	fresh := time.Since(u.at) < 5*time.Minute && !now
	u.at = time.Now()
	u.mu.Unlock()
	if fresh {
		return nil
	}
	ctx, stop := context.WithTimeout(ctx, 20*time.Second)
	defer stop()
	res, err := fetch(ctx, u.source)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	var r struct {
		Tag    string `json:"tag_name"`
		Assets []struct {
			Name   string `json:"name"`
			URL    string `json:"browser_download_url"`
			Digest string `json:"digest"`
		} `json:"assets"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&r); err != nil {
		return err
	}
	if !newer(r.Tag, version) {
		return nil
	}
	for _, f := range r.Assets {
		sum, ok := strings.CutPrefix(f.Digest, "sha256:")
		if f.Name == "VideoStudio.exe" && ok && hash.MatchString(sum) {
			u.mu.Lock()
			u.found = &Release{strings.TrimPrefix(r.Tag, "v"), f.URL, strings.ToLower(sum)}
			u.mu.Unlock()
			return nil
		}
	}
	return errors.New(r.Tag + " has no VideoStudio.exe with a checksum")
}

func (u *Updater) status(w http.ResponseWriter, r *http.Request) {
	err := u.check(r.Context(), r.URL.Query().Get("now") != "")
	if err != nil {
		log.Print("update: ", err)
	}
	u.mu.Lock()
	defer u.mu.Unlock()
	out := map[string]any{"version": version, "state": u.State, "progress": u.percent, "error": u.failure, "offline": err != nil}
	if u.found != nil {
		out["next"] = u.found.Version
	}
	reply(w, out)
}

func (u *Updater) start(w http.ResponseWriter, r *http.Request) {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.found == nil {
		fail(w, http.StatusNotFound, "There is no newer version.", nil)
		return
	}
	if u.State != "downloading" && u.State != "ready" {
		u.State, u.percent, u.failure = "downloading", 0, ""
		go u.download(*u.found)
	}
	reply(w, true)
}

func (u *Updater) download(r Release) {
	err := u.swap(r)
	u.mu.Lock()
	defer u.mu.Unlock()
	if err == nil {
		u.State = "ready"
		return
	}
	log.Print("update: ", err)
	u.State, u.failure = "error", "The update couldn't be downloaded. Try again later."
	if errors.Is(err, os.ErrPermission) {
		u.failure = "Video Studio can't write to its own folder. Move VideoStudio.exe to your Desktop or Downloads, or get the new version from GitHub."
	} else if diskFull(err) {
		u.failure = "The disk is full."
	}
}

// swap downloads next to the running program, then trades places with it. Windows lets a running program be
// renamed, not overwritten.
func (u *Updater) swap(r Release) error {
	dir := filepath.Dir(u.exe)
	t := tool{name: ".VideoStudio-new.exe", url: r.url, sum: r.sum}
	if err := install(u.app.ctx, dir, t, func(f float64) {
		u.mu.Lock()
		u.percent = f
		u.mu.Unlock()
	}); err != nil {
		return err
	}
	fresh, old := filepath.Join(dir, t.name), oldExe(u.exe)
	os.Remove(old)
	if err := os.Rename(u.exe, old); err != nil {
		os.Remove(fresh)
		return err
	}
	if err := os.Rename(fresh, u.exe); err != nil {
		if back := os.Rename(old, u.exe); back != nil {
			log.Print("update: couldn't put the old version back: ", back)
		}
		return err
	}
	return nil
}

func oldExe(exe string) string { return strings.TrimSuffix(exe, filepath.Ext(exe)) + ".old.exe" }

// restart hands the open window over to the new version.
func (u *Updater) restart(w http.ResponseWriter, r *http.Request) {
	u.mu.Lock()
	ready := u.State == "ready"
	u.mu.Unlock()
	if !ready {
		fail(w, http.StatusConflict, "The update isn't ready yet.", nil)
		return
	}
	if u.app.links.busy() {
		fail(w, http.StatusConflict, "A download or a cut is still running. Try again when it is done.", nil)
		return
	}
	cmd := exec.Command(u.exe, "--takeover")
	if err := cmd.Start(); err != nil {
		fail(w, http.StatusInternalServerError, "The new version couldn't start. Close Video Studio and open it again.", err)
		return
	}
	reply(w, true)
	go func() {
		time.Sleep(300 * time.Millisecond) // the answer gets out first
		os.Exit(0)
	}()
}

// takeover waits for the version before to let go of the address.
func takeover() (net.Listener, error) {
	var err error
	for i := 0; i < 100; i++ {
		var l net.Listener
		if l, err = net.Listen("tcp", addr); err == nil {
			return l, nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return nil, err
}
