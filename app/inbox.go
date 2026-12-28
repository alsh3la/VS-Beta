package main

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// Inbox finds finished media files in the watched folders and in the folder Grim saves iPhone files to.
type Inbox struct {
	app   *App
	mu    sync.Mutex
	items []Item
	sizes map[string]seen
}

type seen struct {
	size  int64
	mod   time.Time
	since time.Time // unchanged since
}

type Item struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Size   int64  `json:"size"`
	Made   int64  `json:"made"`
	Found  int64  `json:"found"`
	Source string `json:"source"` // "grim", "nvidia" or "folder"
	Folder string `json:"folder"`
	path   string
}

const settle = 5 * time.Second // a file still being written changes more often than this
const maxDepth = 3             // ShadowPlay puts each game in its own folder

var mediaExt = map[string]bool{".mp4": true, ".mov": true, ".mkv": true, ".webm": true, ".m4v": true, ".ts": true, ".m2ts": true, ".mts": true,
	".mp3": true, ".m4a": true, ".wav": true, ".ogg": true, ".flac": true, ".aac": true, ".opus": true,
	".jpg": true, ".jpeg": true, ".png": true, ".webp": true, ".gif": true, ".avif": true}

func (b *Inbox) run() {
	for {
		b.scan(time.Now())
		select {
		case <-b.app.ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

// grimFolder is where Grim (the Windows app) saves files from the iPhone: its setting, or Downloads\Grim.
func grimFolder() string {
	var s struct{ ReceiveDirectory string }
	if raw, err := os.ReadFile(filepath.Join(filepath.Dir(dataFolder()), "Grim", "settings.json")); err == nil {
		json.Unmarshal([]byte(strings.TrimPrefix(string(raw), "\ufeff")), &s)
	}
	for _, p := range []string{s.ReceiveDirectory, filepath.Join(knownFolder("Downloads"), "Grim")} {
		if p != "" && exists(p) {
			return p
		}
	}
	return ""
}

// Names the NVIDIA overlay gives: "Valorant 2026.12.28 - 07.10.22.03.DVR.mp4" for a saved replay, the same
// without DVR for a recording. Screenshots end in .png.
var nvidiaName = regexp.MustCompile(`(?i) \d{4}\.\d{2}\.\d{2} - \d{2}\.\d{2}\.\d{2}\.\d+(\.DVR)?\.mp4$`)

func (b *Inbox) scan(now time.Time) {
	a := b.app
	a.mu.Lock()
	config := a.config
	config.Watch = slices.Clone(config.Watch)
	done := map[string]bool{}
	for _, id := range config.Done {
		done[id] = true
	}
	a.mu.Unlock()

	type place struct {
		path, source string
		from         int64
	}
	places := []place{}
	if grim := grimFolder(); grim != "" && !config.SkipGrim {
		places = append(places, place{grim, "grim", config.GrimFrom})
	}
	if folder := nvidiaFolder(); folder != "" && !config.SkipNvidia {
		places = append(places, place{folder, "nvidia", config.NvidiaFrom})
	}
	for _, w := range config.Watch {
		places = append(places, place{w.Path, "folder", w.From})
	}
	b.mu.Lock()
	known := map[string]Item{}
	for _, it := range b.items {
		known[it.path] = it
	}
	sizes := b.sizes
	b.mu.Unlock()

	next := []Item{}
	nextSizes := map[string]seen{}
	taken := map[string]bool{}
	own := filepath.Join(knownFolder("Videos"), "Video Studio")
	for _, at := range places {
		filepath.WalkDir(at.path, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			rel, _ := filepath.Rel(at.path, p)
			if d.IsDir() {
				// Not our own projects and exports, which can be inside a watched Videos folder.
				if p != at.path && (strings.HasPrefix(d.Name(), ".") || samePath(p, own) || samePath(p, config.Folder) || strings.Count(rel, string(filepath.Separator)) >= maxDepth) {
					return filepath.SkipDir
				}
				return nil
			}
			if strings.HasPrefix(d.Name(), ".") || !mediaExt[strings.ToLower(filepath.Ext(p))] || taken[p] {
				return nil
			}
			if at.source == "nvidia" && !nvidiaName.MatchString(d.Name()) {
				return nil
			}
			info, err := d.Info()
			if err != nil || info.Size() == 0 || !info.Mode().IsRegular() {
				return nil
			}
			// Files from the iPhone can keep their old date, so the time they appeared here counts too.
			made := max(info.ModTime().UnixMilli(), created(info).UnixMilli())
			if made < at.from {
				return nil
			}
			taken[p] = true
			s, ok := sizes[p]
			if !ok || s.size != info.Size() || !s.mod.Equal(info.ModTime()) {
				s = seen{info.Size(), info.ModTime(), now}
			}
			nextSizes[p] = s
			id := itemID(p, info)
			if done[id] {
				return nil
			}
			if it, ok := known[p]; ok && it.ID == id {
				next = append(next, it)
				return nil
			}
			if now.Sub(s.since) < settle || beingWritten(p) {
				return nil
			}
			next = append(next, Item{ID: id, Name: d.Name(), Size: info.Size(), Made: made, Found: now.UnixMilli(), Source: at.source, Folder: at.path, path: p})
			return nil
		})
	}
	slices.SortFunc(next, func(x, y Item) int { return cmp.Compare(y.Made, x.Made) })
	if len(next) > 200 {
		next = next[:200]
	}
	b.mu.Lock()
	b.items, b.sizes = next, nextSizes
	b.mu.Unlock()
}

func itemID(p string, info fs.FileInfo) string {
	sum := sha256.Sum256(fmt.Appendf(nil, "%s|%d|%d", p, info.Size(), info.ModTime().UnixNano()))
	return hex.EncodeToString(sum[:12])
}

func (b *Inbox) list(w http.ResponseWriter, r *http.Request) {
	b.mu.Lock()
	items := append([]Item{}, b.items...)
	b.mu.Unlock()
	reply(w, map[string]any{"now": time.Now().UnixMilli(), "items": items})
}

func (b *Inbox) path(id string) string {
	b.mu.Lock()
	defer b.mu.Unlock()
	for _, it := range b.items {
		if it.ID == id {
			return it.path
		}
	}
	return ""
}

func (b *Inbox) read(w http.ResponseWriter, r *http.Request) {
	p := b.path(r.PathValue("id"))
	if p == "" {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	serve(w, r, p)
}

// done forgets files that were added or dismissed. The files themselves are never touched.
func (b *Inbox) done(w http.ResponseWriter, r *http.Request) {
	var q struct{ IDs []string }
	if !body(w, r, &q) {
		return
	}
	a := b.app
	a.mu.Lock()
	for _, id := range q.IDs {
		if len(id) == 24 && !slices.Contains(a.config.Done, id) {
			a.config.Done = append(a.config.Done, id)
		}
	}
	if n := len(a.config.Done) - 5000; n > 0 {
		a.config.Done = a.config.Done[n:]
	}
	a.save()
	a.mu.Unlock()
	b.mu.Lock()
	b.items = slices.DeleteFunc(b.items, func(it Item) bool { return slices.Contains(q.IDs, it.ID) })
	b.mu.Unlock()
	reply(w, true)
}
