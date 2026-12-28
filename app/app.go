package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Config is %LOCALAPPDATA%\VideoStudio\config.json.
type Config struct {
	Folder     string   `json:"folder"`               // projects and media
	Watch      []Watch  `json:"watch"`                // folders whose new files are offered
	SkipNvidia bool     `json:"skipNvidia,omitempty"` // don't offer clips from the NVIDIA overlay
	NvidiaFrom int64    `json:"nvidiaFrom"`
	SkipGrim   bool     `json:"skipGrim,omitempty"` // don't offer files Grim receives from the iPhone
	GrimFrom   int64    `json:"grimFrom"`           // files Grim received after this (Unix ms)
	Done       []string `json:"done"`               // inbox files already added or dismissed
}

type Watch struct {
	Path string `json:"path"`
	From int64  `json:"from"` // only files made after the folder was added (Unix ms)
}

type App struct {
	data   string
	ctx    context.Context
	close  context.CancelFunc
	mu     sync.Mutex
	config Config
	inbox  *Inbox
	links  *Links
	update *Updater
	picker sync.Mutex // one folder window at a time
}

func newApp(data string) *App {
	ctx, cancel := context.WithCancel(context.Background())
	a := &App{data: data, ctx: ctx, close: cancel}
	if raw, err := os.ReadFile(a.configFile()); err == nil {
		if err := json.Unmarshal(raw, &a.config); err != nil {
			log.Print("config: ", err)
		}
	}
	if a.config.Folder == "" {
		a.config.Folder = filepath.Join(knownFolder("Videos"), "Video Studio", "Projects")
	}
	if a.config.GrimFrom == 0 {
		a.config.GrimFrom = time.Now().UnixMilli()
	}
	if a.config.NvidiaFrom == 0 {
		a.config.NvidiaFrom = time.Now().UnixMilli()
	}
	a.save()
	exe, err := os.Executable()
	if err != nil {
		log.Print("exe: ", err)
	}
	a.update = &Updater{app: a, source: latestRelease, exe: exe}
	a.inbox = &Inbox{app: a, sizes: map[string]seen{}}
	a.links = &Links{app: a, jobs: map[string]*Link{}}
	os.RemoveAll(a.links.folder()) // what an earlier run left
	go a.inbox.run()
	return a
}

func (a *App) configFile() string { return filepath.Join(a.data, "config.json") }

// save writes the settings; the caller holds mu, or is the only one there.
func (a *App) save() {
	raw, _ := json.MarshalIndent(a.config, "", "  ")
	if err := writeFile(a.configFile(), strings.NewReader(string(raw)), -1); err != nil {
		log.Print("config: ", err)
	}
}

func (a *App) folder() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.config.Folder
}

func exportsFolder() string { return filepath.Join(knownFolder("Videos"), "Video Studio", "Exports") }

func (a *App) routes() http.Handler {
	m := http.NewServeMux()
	m.HandleFunc("GET /api/state", a.state)
	m.HandleFunc("GET /api/files/{path...}", a.readFile)
	m.HandleFunc("PUT /api/files/{path...}", a.putFile)
	m.HandleFunc("DELETE /api/files/{path...}", a.deleteFile)
	m.HandleFunc("GET /api/list/{path...}", a.listFiles)
	m.HandleFunc("POST /api/take", a.take)
	m.HandleFunc("POST /api/folder", a.chooseFolder)
	m.HandleFunc("POST /api/reveal", a.reveal)
	m.HandleFunc("POST /api/watch", a.addWatch)
	m.HandleFunc("DELETE /api/watch", a.removeWatch)
	m.HandleFunc("POST /api/grim", a.setGrim)
	m.HandleFunc("POST /api/nvidia", a.setNvidia)
	m.HandleFunc("GET /api/update", a.update.status)
	m.HandleFunc("POST /api/update", a.update.start)
	m.HandleFunc("POST /api/update/restart", a.update.restart)
	m.HandleFunc("POST /api/cut", a.links.cut)
	m.HandleFunc("PUT /api/finish", a.links.finish)
	m.HandleFunc("GET /api/inbox", a.inbox.list)
	m.HandleFunc("GET /api/inbox/{id}", a.inbox.read)
	m.HandleFunc("POST /api/inbox/done", a.inbox.done)
	m.HandleFunc("PUT /api/exports/{name}", a.saveExport)
	m.HandleFunc("POST /api/links", a.links.start)
	m.HandleFunc("GET /api/links/{id}", a.links.status)
	m.HandleFunc("GET /api/links/{id}/file", a.links.file)
	m.HandleFunc("DELETE /api/links/{id}", a.links.remove)
	return m
}

func reply(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(v)
}

// fail answers with a message for the person; the full error goes to the log.
func fail(w http.ResponseWriter, status int, text string, err error) {
	if err != nil {
		log.Printf("%s: %v", text, err)
	}
	if err != nil && diskFull(err) {
		status, text = http.StatusInsufficientStorage, "The disk is full."
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"error": text})
}

func body(w http.ResponseWriter, r *http.Request, v any) bool {
	if err := json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v); err != nil {
		fail(w, http.StatusBadRequest, "The request couldn't be read.", err)
		return false
	}
	return true
}

func (a *App) state(w http.ResponseWriter, r *http.Request) {
	grim, nvidia := grimFolder(), nvidiaFolder()
	a.mu.Lock()
	defer a.mu.Unlock()
	watch := []string{}
	for _, x := range a.config.Watch {
		watch = append(watch, x.Path)
	}
	reply(w, map[string]any{"version": version, "folder": a.config.Folder, "exports": exportsFolder(), "watch": watch,
		"grim":   map[string]any{"folder": grim, "on": !a.config.SkipGrim},
		"nvidia": map[string]any{"folder": nvidia, "on": !a.config.SkipNvidia}, "ffmpeg": exists(tool1(a.data, "ffmpeg")), "tools": toolsReady(a.data)})
}

/* Files ---------------------------------------------------------------------- */

// Names the editor uses: projects/p123.json, media/<hash>.mp4. No drive letters, streams or "..".
var plainPath = regexp.MustCompile(`^[A-Za-z0-9_-][A-Za-z0-9._-]*(/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$`)

func (a *App) resolve(p string) (string, error) {
	if !plainPath.MatchString(p) || !filepath.IsLocal(filepath.FromSlash(p)) {
		return "", errors.New("bad path: " + p)
	}
	return filepath.Join(a.folder(), filepath.FromSlash(p)), nil
}

func (a *App) readFile(w http.ResponseWriter, r *http.Request) {
	p, err := a.resolve(r.PathValue("path"))
	if err != nil {
		fail(w, http.StatusBadRequest, "That file name can't be used.", err)
		return
	}
	serve(w, r, p)
}

func serve(w http.ResponseWriter, r *http.Request, p string) {
	f, err := openShared(p)
	if errors.Is(err, fs.ErrNotExist) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "The file couldn't be read.", err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || info.IsDir() {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	io.Copy(w, f)
}

func (a *App) putFile(w http.ResponseWriter, r *http.Request) {
	p, err := a.resolve(r.PathValue("path"))
	if err != nil {
		fail(w, http.StatusBadRequest, "That file name can't be used.", err)
		return
	}
	if err := writeFile(p, r.Body, r.ContentLength); err != nil {
		fail(w, http.StatusInternalServerError, "The file couldn't be saved.", err)
		return
	}
	reply(w, true)
}

// writeFile replaces p in one step, so a crash or a full disk never leaves half a file under its name.
func writeFile(p string, from io.Reader, size int64) error {
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(p), ".saving-*")
	if err != nil {
		return err
	}
	n, err := io.Copy(f, from)
	if err == nil && size >= 0 && n != size {
		err = io.ErrUnexpectedEOF
	}
	if err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err == nil {
		err = replace(f.Name(), p)
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}

// replace renames over p; on Windows that fails for a moment while an antivirus or a backup reads p.
func replace(from, p string) (err error) {
	for i := 0; i < 20; i++ {
		if err = os.Rename(from, p); err == nil {
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return err
}

func (a *App) deleteFile(w http.ResponseWriter, r *http.Request) {
	p, err := a.resolve(r.PathValue("path"))
	if err == nil {
		err = os.RemoveAll(p)
	}
	if err != nil {
		fail(w, http.StatusInternalServerError, "The file couldn't be deleted.", err)
		return
	}
	reply(w, true)
}

func (a *App) listFiles(w http.ResponseWriter, r *http.Request) {
	p, err := a.resolve(r.PathValue("path"))
	if err != nil {
		fail(w, http.StatusBadRequest, "That folder name can't be used.", err)
		return
	}
	entries, err := os.ReadDir(p)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		fail(w, http.StatusInternalServerError, "The folder couldn't be read.", err)
		return
	}
	type item struct {
		Name     string `json:"name"`
		IsDir    bool   `json:"isDir"`
		Modified int64  `json:"modified"`
		Size     int64  `json:"size"`
	}
	out := []item{}
	for _, e := range entries {
		if info, err := e.Info(); err == nil && !strings.HasPrefix(e.Name(), ".") {
			out = append(out, item{e.Name(), e.IsDir(), info.ModTime().UnixMilli(), info.Size()})
		}
	}
	reply(w, out)
}

// take stores a watched or downloaded file as project media without sending it through the browser. On the
// same drive it takes no extra space (a second name for the same file); otherwise it is copied.
func (a *App) take(w http.ResponseWriter, r *http.Request) {
	var q struct{ Source, To string }
	if !body(w, r, &q) {
		return
	}
	to, err := a.resolve(q.To)
	if err != nil || !strings.HasPrefix(q.To, "media/") {
		fail(w, http.StatusBadRequest, "That file name can't be used.", err)
		return
	}
	kind, id, _ := strings.Cut(q.Source, ":")
	from := ""
	switch kind {
	case "inbox":
		from = a.inbox.path(id)
	case "link":
		from = a.links.path(id)
	}
	if from == "" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if err := linkOrCopy(from, to); err != nil {
		fail(w, http.StatusInternalServerError, "The file couldn't be saved.", err)
		return
	}
	reply(w, true)
}

func linkOrCopy(from, to string) error {
	if err := os.MkdirAll(filepath.Dir(to), 0o755); err != nil {
		return err
	}
	if err := os.Link(from, to); err == nil {
		return nil
	}
	f, err := openShared(from)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	return writeFile(to, f, info.Size())
}

/* Folders -------------------------------------------------------------------- */

func (a *App) chooseFolder(w http.ResponseWriter, r *http.Request) {
	old := a.folder()
	picked := a.pick("Choose where Video Studio keeps your projects", old)
	if picked == "" {
		reply(w, map[string]any{"canceled": true})
		return
	}
	next := projectsIn(picked)
	if samePath(next, old) {
		reply(w, map[string]any{"canceled": true})
		return
	}
	if inside(next, old) || inside(old, next) {
		fail(w, http.StatusBadRequest, "Choose a folder outside the current one.", nil)
		return
	}
	// The projects come along; the old folder stays as it is.
	if err := copyMissing(old, next); err != nil {
		fail(w, http.StatusInternalServerError, "The projects couldn't be copied there. Nothing was changed.", err)
		return
	}
	a.mu.Lock()
	a.config.Folder = next
	a.save()
	a.mu.Unlock()
	reply(w, map[string]any{"folder": next, "old": old})
}

// projectsIn: a folder that holds other things gets a folder of ours inside it.
func projectsIn(picked string) string {
	entries, _ := os.ReadDir(picked)
	if len(entries) == 0 || exists(filepath.Join(picked, "index.json")) {
		return picked
	}
	return filepath.Join(picked, "Video Studio")
}

// copyMissing copies what the new folder doesn't have. A project list that is there already is left out,
// so the editor makes a new one from both (see Library._rebuildIndex).
func copyMissing(from, to string) error {
	merging := exists(filepath.Join(to, "index.json"))
	if err := os.MkdirAll(to, 0o755); err != nil {
		return err
	}
	err := filepath.WalkDir(from, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			if p == from && errors.Is(err, fs.ErrNotExist) {
				return filepath.SkipAll
			}
			return err
		}
		rel, err := filepath.Rel(from, p)
		if err != nil || d.IsDir() || strings.HasPrefix(d.Name(), ".") || (merging && rel == "index.json") {
			return err
		}
		target := filepath.Join(to, rel)
		if exists(target) {
			return nil
		}
		f, err := openShared(p)
		if err != nil {
			return err
		}
		defer f.Close()
		return writeFile(target, f, -1)
	})
	if err == nil && merging {
		err = replace(filepath.Join(to, "index.json"), filepath.Join(to, "index.before-merge.json"))
	}
	return err
}

func (a *App) pick(title, start string) string {
	if !a.picker.TryLock() {
		return ""
	}
	defer a.picker.Unlock()
	p, err := pickFolder(a.ctx, title, start)
	if err != nil {
		log.Print("folder window: ", err)
	}
	return p
}

func (a *App) addWatch(w http.ResponseWriter, r *http.Request) {
	p := a.pick("Choose a folder to watch for new recordings", knownFolder("Videos"))
	if p == "" {
		reply(w, map[string]any{"canceled": true})
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if !slices.ContainsFunc(a.config.Watch, func(x Watch) bool { return samePath(x.Path, p) }) {
		a.config.Watch = append(a.config.Watch, Watch{p, time.Now().UnixMilli()})
		a.save()
	}
	reply(w, map[string]any{"path": p})
}

func (a *App) removeWatch(w http.ResponseWriter, r *http.Request) {
	var q struct{ Path string }
	if !body(w, r, &q) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	a.config.Watch = slices.DeleteFunc(a.config.Watch, func(x Watch) bool { return x.Path == q.Path })
	a.save()
	reply(w, true)
}

func (a *App) setGrim(w http.ResponseWriter, r *http.Request) {
	var q struct{ On bool }
	if !body(w, r, &q) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if q.On && a.config.SkipGrim {
		a.config.GrimFrom = time.Now().UnixMilli()
	}
	a.config.SkipGrim = !q.On
	a.save()
	reply(w, true)
}

func (a *App) setNvidia(w http.ResponseWriter, r *http.Request) {
	var q struct{ On bool }
	if !body(w, r, &q) {
		return
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if q.On && a.config.SkipNvidia {
		a.config.NvidiaFrom = time.Now().UnixMilli()
	}
	a.config.SkipNvidia = !q.On
	a.save()
	reply(w, true)
}

// reveal opens the projects folder, or shows an export in its folder.
func (a *App) reveal(w http.ResponseWriter, r *http.Request) {
	var q struct{ What, Name string }
	if !body(w, r, &q) {
		return
	}
	p := a.folder()
	if q.What == "export" {
		p = filepath.Join(exportsFolder(), filepath.Base(filepath.FromSlash(q.Name)))
	}
	if !exists(p) {
		os.MkdirAll(a.folder(), 0o755)
		p = a.folder()
	}
	if err := show(p); err != nil {
		fail(w, http.StatusInternalServerError, "The folder couldn't be opened.", err)
		return
	}
	reply(w, true)
}

/* Exports --------------------------------------------------------------------- */

var badName = regexp.MustCompile(`[\\/:*?"<>|\x00-\x1f]+`)

func (a *App) saveExport(w http.ResponseWriter, r *http.Request) {
	p, err := storeExport(r.PathValue("name"), r.Body, r.ContentLength)
	if err != nil {
		fail(w, http.StatusInternalServerError, "The video couldn't be saved.", err)
		return
	}
	reply(w, map[string]string{"name": filepath.Base(p), "path": p})
}

// storeExport saves into the exports folder under a name nothing there has, and returns its path.
func storeExport(name string, from io.Reader, size int64) (string, error) {
	name = strings.Trim(badName.ReplaceAllString(name, "-"), " .")
	ext := filepath.Ext(name)
	base := strings.TrimSpace(strings.TrimSuffix(name, ext))
	if base == "" || !filepath.IsLocal(name) {
		base = "Export"
	}
	dir := exportsFolder()
	p := filepath.Join(dir, base+ext)
	for n := 2; exists(p); n++ {
		p = filepath.Join(dir, base+" "+strconv.Itoa(n)+ext)
	}
	return p, writeFile(p, from, size)
}
