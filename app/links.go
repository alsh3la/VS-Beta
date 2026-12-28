package main

import (
	"archive/zip"
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

/* Tools: yt-dlp, FFmpeg and Deno (yt-dlp needs a JavaScript engine for YouTube). Downloaded from their own
   GitHub releases the first time a link is used, and checked against the checksums published there. */

type tool struct {
	name  string // file it ends up as
	url   string
	sums  string
	asset string   // its line in the checksums
	zip   []string // files to take out of a zip; nil: the download is the program itself
	sum   string   // the checksum itself, when it is known already
}

func tool1(data, name string) string {
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(toolsFolder(data), name)
}

const releases = "https://github.com/%s/releases/latest/download/%s"

func tools() []tool { return toolsFor(runtime.GOOS) }

func toolsFor(system string) []tool {
	at := func(repo, file string) string { return fmt.Sprintf(releases, repo, file) }
	if system != "windows" { // for tests
		return []tool{{"yt-dlp", at("yt-dlp/yt-dlp", "yt-dlp_linux"), at("yt-dlp/yt-dlp", "SHA2-256SUMS"), "yt-dlp_linux", nil, ""}}
	}
	ff := "ffmpeg-master-latest-win64-gpl.zip"
	deno := "deno-x86_64-pc-windows-msvc.zip"
	return []tool{
		{"yt-dlp.exe", at("yt-dlp/yt-dlp", "yt-dlp.exe"), at("yt-dlp/yt-dlp", "SHA2-256SUMS"), "yt-dlp.exe", nil, ""},
		{"ffmpeg.exe", at("yt-dlp/FFmpeg-Builds", ff), at("yt-dlp/FFmpeg-Builds", "checksums.sha256"), ff, []string{"ffmpeg.exe", "ffprobe.exe"}, ""},
		{"deno.exe", at("denoland/deno", deno), at("denoland/deno", deno+".sha256sum"), "", []string{"deno.exe"}, ""},
	}
}

func toolsFolder(data string) string { return filepath.Join(data, "Tools") }

func toolsReady(data string) bool {
	for _, t := range tools() {
		if !exists(filepath.Join(toolsFolder(data), t.name)) {
			return false
		}
	}
	return true
}

var hash = regexp.MustCompile(`(?i)\b[0-9a-f]{64}\b`)

func fetch(ctx context.Context, address string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", address, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err == nil && res.StatusCode != http.StatusOK {
		res.Body.Close()
		err = fmt.Errorf("%s: %s", address, res.Status)
	}
	return res, err
}

func checksum(ctx context.Context, t tool) (string, error) {
	res, err := fetch(ctx, t.sums)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if err != nil {
		return "", err
	}
	for _, line := range strings.Split(string(raw), "\n") {
		fields := strings.Fields(line)
		if t.asset != "" && (len(fields) != 2 || strings.TrimPrefix(fields[1], "*") != t.asset) {
			continue
		}
		if h := hash.FindString(line); h != "" {
			return strings.ToLower(h), nil
		}
	}
	return "", errors.New("no checksum for " + t.name)
}

func install(ctx context.Context, dir string, t tool, progress func(float64)) error {
	want := t.sum
	if want == "" {
		var err error
		if want, err = checksum(ctx, t); err != nil {
			return err
		}
	}
	res, err := fetch(ctx, t.url)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".download-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()
	sum := sha256.New()
	var got int64
	buf := make([]byte, 256<<10)
	for {
		n, err := res.Body.Read(buf)
		if n > 0 {
			sum.Write(buf[:n])
			if _, err := tmp.Write(buf[:n]); err != nil {
				return err
			}
			got += int64(n)
			if res.ContentLength > 0 {
				progress(float64(got) / float64(res.ContentLength))
			}
		}
		if err == io.EOF {
			break
		}
		if err != nil {
			return err
		}
	}
	if have := hex.EncodeToString(sum.Sum(nil)); have != want {
		return fmt.Errorf("%s doesn't match its published checksum", t.name)
	}
	if t.zip == nil {
		if _, err := tmp.Seek(0, io.SeekStart); err != nil {
			return err
		}
		p := filepath.Join(dir, t.name)
		if err := writeFile(p, tmp, got); err != nil {
			return err
		}
		return os.Chmod(p, 0o755)
	}
	z, err := zip.NewReader(tmp, got)
	if err != nil {
		return err
	}
	for _, name := range t.zip {
		found := false
		for _, f := range z.File {
			if !strings.EqualFold(filepath.Base(filepath.FromSlash(f.Name)), name) || f.FileInfo().IsDir() {
				continue
			}
			r, err := f.Open()
			if err != nil {
				return err
			}
			err = writeFile(filepath.Join(dir, name), r, int64(f.UncompressedSize64))
			r.Close()
			if err != nil {
				return err
			}
			found = true
			break
		}
		if !found {
			return errors.New(name + " is missing from the download")
		}
	}
	return nil
}

/* Links ------------------------------------------------------------------------ */

type Links struct {
	app   *App
	mu    sync.Mutex
	jobs  map[string]*Link
	tools sync.Mutex // one installation at a time
}

type Link struct {
	ID       string  `json:"id"`
	State    string  `json:"state"` // tools, reading, downloading, done, error
	Progress float64 `json:"progress"`
	Text     string  `json:"text,omitempty"`
	Name     string  `json:"name,omitempty"`
	Error    string  `json:"error,omitempty"`
	Early    float64 `json:"early,omitempty"` // seconds a cut begins before the asked time
	Size     int64   `json:"size,omitempty"`
	path     string
	cancel   context.CancelFunc
}

func (l *Links) folder() string { return filepath.Join(l.app.data, "Links") }

func (l *Links) set(j *Link, change func()) {
	l.mu.Lock()
	defer l.mu.Unlock()
	change()
}

func (l *Links) get(id string) (Link, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if j := l.jobs[id]; j != nil {
		return *j, true
	}
	return Link{}, false
}

func (l *Links) path(id string) string { j, _ := l.get(id); return j.path }

func (l *Links) start(w http.ResponseWriter, r *http.Request) {
	var q struct {
		URL     string
		Quality string
	}
	if !body(w, r, &q) {
		return
	}
	u, err := url.Parse(strings.TrimSpace(q.URL))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		fail(w, http.StatusBadRequest, "Paste a full link that starts with https://", nil)
		return
	}
	j := l.add(func(ctx context.Context, j *Link) error { return l.run(ctx, j, u.String(), q.Quality) })
	reply(w, map[string]string{"id": j.ID})
}

// add starts a job in the background; status tells how it goes.
func (l *Links) add(run func(context.Context, *Link) error) *Link {
	id := make([]byte, 8)
	rand.Read(id)
	ctx, cancel := context.WithCancel(l.app.ctx)
	j := &Link{ID: hex.EncodeToString(id), State: "reading", cancel: cancel}
	l.mu.Lock()
	l.jobs[j.ID] = j
	l.mu.Unlock()
	go func() {
		defer cancel()
		if err := run(ctx, j); err != nil {
			log.Print("job: ", err)
			l.set(j, func() { j.State, j.Error = "error", explain(err) })
		}
	}()
	return j
}

func (l *Links) busy() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, j := range l.jobs {
		if j.State != "done" && j.State != "error" {
			return true
		}
	}
	return false
}

func (l *Links) status(w http.ResponseWriter, r *http.Request) {
	j, ok := l.get(r.PathValue("id"))
	if !ok {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	reply(w, j)
}

func (l *Links) file(w http.ResponseWriter, r *http.Request) {
	p := l.path(r.PathValue("id"))
	if p == "" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	serve(w, r, p)
}

// remove stops the download, or clears its file once the editor has it.
func (l *Links) remove(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	l.mu.Lock()
	j := l.jobs[id]
	delete(l.jobs, id)
	l.mu.Unlock()
	if j != nil {
		j.cancel()
		go func() {
			for i := 0; i < 10 && os.RemoveAll(filepath.Join(l.folder(), id)) != nil; i++ {
				time.Sleep(500 * time.Millisecond)
			}
		}()
	}
	reply(w, true)
}

// prepare gets the tools that are missing: all of them, or only those named.
func (l *Links) prepare(ctx context.Context, j *Link, only ...string) error {
	l.tools.Lock()
	defer l.tools.Unlock()
	dir := toolsFolder(l.app.data)
	missing := []tool{}
	for _, t := range tools() {
		if len(only) > 0 && !slices.Contains(only, strings.TrimSuffix(t.name, ".exe")) {
			continue
		}
		p := filepath.Join(dir, t.name)
		info, err := os.Stat(p)
		// Sites change often: yt-dlp older than a week is replaced. The others stay.
		if err != nil || (strings.HasPrefix(t.name, "yt-dlp") && time.Since(info.ModTime()) > 7*24*time.Hour) {
			missing = append(missing, t)
		}
	}
	for i, t := range missing {
		name := strings.TrimSuffix(t.name, ".exe")
		l.set(j, func() {
			j.State, j.Progress = "tools", float64(i)/float64(len(missing))
			j.Text = fmt.Sprintf("Getting %s (%d of %d)", name, i+1, len(missing))
		})
		err := install(ctx, dir, t, func(f float64) {
			l.set(j, func() { j.Progress = (float64(i) + f) / float64(len(missing)) })
		})
		if err != nil {
			if exists(filepath.Join(dir, t.name)) && ctx.Err() == nil { // an update that failed: the old one still works
				log.Print("update: ", err)
				continue
			}
			return &shown{"Couldn't download " + name + ". Check your connection and try again.", err}
		}
	}
	return nil
}

// shown is an error with a sentence for the person.
type shown struct {
	text string
	err  error
}

func (s *shown) Error() string { return s.text + " " + s.err.Error() }

func explain(err error) string {
	var s *shown
	if errors.As(err, &s) {
		return s.text
	}
	if diskFull(err) {
		return "The disk is full."
	}
	return "That didn't work. The log in %LOCALAPPDATA%\\VideoStudio has the details."
}

func format(quality string) string {
	height := map[string]string{"720": "[height<=720]", "1080": "[height<=1080]", "best": ""}
	h, ok := height[quality]
	if !ok {
		h = height["1080"]
	}
	// H.264 with AAC first: it plays and seeks smoothly everywhere.
	return "bv*[vcodec^=avc1]" + h + "+ba[ext=m4a]/bv*" + h + "+ba/b" + h + "/b"
}

const progressMark = "@vs@"

func (l *Links) run(ctx context.Context, j *Link, address, quality string) error {
	if err := l.prepare(ctx, j); err != nil {
		return err
	}
	l.set(j, func() { j.State, j.Progress, j.Text = "reading", 0, "" })
	out := filepath.Join(l.folder(), j.ID)
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	dir := toolsFolder(l.app.data)
	args := []string{"--ignore-config", "--no-playlist", "--no-warnings", "--newline", "--windows-filenames", "--no-mtime", "--no-cache-dir",
		"--encoding", "utf-8", "--progress-template", "download:" + progressMark + "%(progress._percent_str)s",
		"--paths", out, "--output", "%(title).120B.%(ext)s", "--ffmpeg-location", dir}
	if deno := filepath.Join(dir, "deno.exe"); exists(deno) {
		args = append(args, "--js-runtimes", "deno:"+deno)
	}
	if quality == "audio" {
		args = append(args, "--format", "ba[ext=m4a]/ba/b", "--extract-audio", "--audio-format", "m4a")
	} else {
		args = append(args, "--format", format(quality), "--merge-output-format", "mp4/mkv")
	}
	cmd := exec.CommandContext(ctx, filepath.Join(dir, tools()[0].name), append(args, "--", address)...)
	hide(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	var problem lastLines
	cmd.Stderr = &problem
	if err := cmd.Start(); err != nil {
		return err
	}
	lines := bufio.NewScanner(stdout)
	for lines.Scan() {
		_, p, ok := strings.Cut(lines.Text(), progressMark)
		if !ok {
			continue
		}
		if f, err := strconv.ParseFloat(strings.TrimSuffix(strings.TrimSpace(p), "%"), 64); err == nil {
			l.set(j, func() { j.State, j.Progress = "downloading", f/100 })
		}
	}
	if err := cmd.Wait(); err != nil {
		return &shown{reason(problem.String()), fmt.Errorf("%w: %s", err, problem.String())}
	}
	entries, err := os.ReadDir(out)
	if err != nil {
		return err
	}
	var best os.FileInfo
	for _, e := range entries {
		if info, err := e.Info(); err == nil && info.Mode().IsRegular() && filepath.Ext(e.Name()) != ".part" && (best == nil || info.Size() > best.Size()) {
			best = info
		}
	}
	if best == nil {
		return errors.New("nothing was downloaded")
	}
	l.set(j, func() {
		j.State, j.Progress, j.Name, j.path = "done", 1, best.Name(), filepath.Join(out, best.Name())
	})
	return nil
}

// reason turns yt-dlp's message into one short sentence.
func reason(text string) string {
	low := strings.ToLower(text)
	has := func(parts ...string) bool {
		for _, p := range parts {
			if strings.Contains(low, p) {
				return true
			}
		}
		return false
	}
	switch {
	case has("unsupported url"):
		return "This site isn't supported, or there is no video on that page."
	case has("drm"):
		return "This video is protected, so it can't be downloaded."
	case has("sign in", "log in", "login", "private", "cookies", "members-only"):
		return "This video needs an account, so it can't be downloaded."
	case has("unavailable", "not available", "removed", "404"):
		return "This video isn't available."
	case has("getaddrinfo", "timed out", "connection", "resolve"):
		return "Couldn't reach that site. Check your connection and the link."
	}
	return "Couldn't download this link. The site may have changed; try again in a few days."
}

// lastLines keeps the end of what a program printed.
type lastLines struct{ b []byte }

func (t *lastLines) Write(p []byte) (int, error) {
	t.b = append(t.b, p...)
	if n := len(t.b) - 4000; n > 0 {
		t.b = t.b[n:]
	}
	return len(p), nil
}
func (t *lastLines) String() string { return strings.TrimSpace(string(t.b)) }
