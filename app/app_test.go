package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func setup(t *testing.T) (*App, http.Handler, string) {
	home := t.TempDir()
	t.Setenv("VS_HOME", home)
	os.MkdirAll(filepath.Join(home, "Downloads", "Grim"), 0o755)
	a := newApp(dataFolder())
	t.Cleanup(a.close)
	return a, handler(a), home
}

func do(h http.Handler, method, p, text string, change ...func(*http.Request)) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, origin+p, strings.NewReader(text))
	r.Header.Set("X-Video-Studio", "1")
	for _, f := range change {
		f(r)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestOnlyTheAppItself(t *testing.T) {
	_, h, _ := setup(t)
	for name, change := range map[string]func(*http.Request){
		"no header":    func(r *http.Request) { r.Header.Del("X-Video-Studio") },
		"other origin": func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") },
	} {
		if w := do(h, "GET", "/api/state", "", change); w.Code != 403 {
			t.Error(name, w.Code)
		}
	}
	if w := do(h, "GET", "/api/state", "", func(r *http.Request) { r.Host = "evil.example" }); w.Code != 404 {
		t.Error("host", w.Code)
	}
	w := do(h, "OPTIONS", "/api/state", "", func(r *http.Request) { r.Header.Set("Origin", "https://evil.example") })
	if w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Error("allows other sites")
	}
}

func TestFiles(t *testing.T) {
	a, h, _ := setup(t)
	if w := do(h, "PUT", "/api/files/projects/p1.json", `{"a":1}`); w.Code != 200 {
		t.Fatal(w.Code, w.Body)
	}
	if w := do(h, "GET", "/api/files/projects/p1.json", ""); w.Body.String() != `{"a":1}` {
		t.Fatal(w.Body)
	}
	if w := do(h, "GET", "/api/files/projects/none.json", ""); w.Code != 404 {
		t.Fatal(w.Code)
	}
	if w := do(h, "GET", "/api/list/projects", ""); !strings.Contains(w.Body.String(), `"name":"p1.json"`) {
		t.Fatal(w.Body)
	}
	for _, p := range []string{"%2e%2e/config.json", "..%2f..%2fconfig.json", "a:b", "C:%5Cx", ".hidden", "a/..%2f..%2fb", "%5c%5chost%5cx"} {
		if w := do(h, "PUT", "/api/files/"+p, "x"); w.Code == 200 {
			t.Error("wrote", p)
		}
	}
	// A body cut short leaves the old file.
	w := do(h, "PUT", "/api/files/projects/p1.json", "{", func(r *http.Request) { r.ContentLength = 100 })
	if raw, _ := os.ReadFile(filepath.Join(a.folder(), "projects", "p1.json")); w.Code == 200 || string(raw) != `{"a":1}` {
		t.Error("half a file was kept", w.Code, string(raw))
	}
	if left, _ := filepath.Glob(filepath.Join(a.folder(), "projects", ".saving-*")); len(left) > 0 {
		t.Error("left", left)
	}
	do(h, "DELETE", "/api/files/projects/p1.json", "")
	if w := do(h, "GET", "/api/files/projects/p1.json", ""); w.Code != 404 {
		t.Error("not deleted")
	}
}

func TestInbox(t *testing.T) {
	a, h, home := setup(t)
	videos := filepath.Join(home, "Videos")
	os.MkdirAll(filepath.Join(videos, "Game"), 0o755)
	os.WriteFile(filepath.Join(videos, "old.mp4"), []byte("old"), 0o644)
	time.Sleep(20 * time.Millisecond)
	os.WriteFile(filepath.Join(home, "pick"), []byte(videos), 0o644)
	do(h, "POST", "/api/watch", "")
	time.Sleep(20 * time.Millisecond)
	os.WriteFile(filepath.Join(videos, "Game", "new.mp4"), []byte("video"), 0o644)
	os.WriteFile(filepath.Join(videos, "Game", "notes.txt"), []byte("text"), 0o644)
	os.MkdirAll(a.folder()+"/media", 0o755)
	os.WriteFile(filepath.Join(a.folder(), "media", "own.mp4"), []byte("own"), 0o644)
	phone := filepath.Join(home, "Downloads", "Grim", "IMG_1.MOV")
	os.WriteFile(phone, []byte("phone"), 0o644)
	os.Chtimes(phone, time.Unix(1, 0), time.Unix(1, 0)) // the date it was filmed

	names := func() string {
		var out struct{ Items []Item }
		json.Unmarshal(do(h, "GET", "/api/inbox", "").Body.Bytes(), &out)
		s := []string{}
		for _, it := range out.Items {
			s = append(s, it.Source+":"+it.Name)
		}
		return strings.Join(s, " ")
	}
	now := time.Now()
	a.inbox.scan(now)
	if names() != "" {
		t.Fatal("too early:", names())
	}
	a.inbox.scan(now.Add(settle + 5*time.Second))
	got := names()
	if !strings.Contains(got, "folder:new.mp4") || !strings.Contains(got, "grim:IMG_1.MOV") || strings.Contains(got, "own") || strings.Contains(got, "old.mp4") || strings.Contains(got, "notes") {
		t.Fatal(got)
	}
	id := ""
	for _, it := range a.inbox.items {
		if it.Name == "new.mp4" {
			id = it.ID
		}
	}
	if w := do(h, "GET", "/api/inbox/"+id, ""); w.Body.String() != "video" {
		t.Fatal(w.Body)
	}
	if w := do(h, "POST", "/api/take", `{"source":"inbox:`+id+`","to":"media/abc.mp4"}`); w.Code != 200 {
		t.Fatal(w.Body)
	}
	do(h, "POST", "/api/inbox/done", `{"ids":["`+id+`"]}`)
	a.inbox.scan(now.Add(time.Minute))
	if strings.Contains(names(), "new.mp4") {
		t.Error("came back")
	}
	os.Remove(filepath.Join(videos, "Game", "new.mp4"))
	if raw, _ := os.ReadFile(filepath.Join(a.folder(), "media", "abc.mp4")); string(raw) != "video" {
		t.Error("project media went with the recording")
	}
}

func TestMoveFolder(t *testing.T) {
	a, h, home := setup(t)
	do(h, "PUT", "/api/files/projects/p1.json", "one")
	do(h, "PUT", "/api/files/index.json", "[1]")
	next := filepath.Join(home, "Backup")
	os.MkdirAll(filepath.Join(next, "projects"), 0o755)
	os.WriteFile(filepath.Join(next, "index.json"), []byte("[2]"), 0o644)
	os.WriteFile(filepath.Join(next, "projects", "p2.json"), []byte("two"), 0o644)
	old := a.folder()
	os.WriteFile(filepath.Join(home, "pick"), []byte(next), 0o644)
	if w := do(h, "POST", "/api/folder", ""); w.Code != 200 || a.folder() != next {
		t.Fatal(w.Body, a.folder())
	}
	for _, p := range []string{"p1", "p2"} {
		if !exists(filepath.Join(next, "projects", p+".json")) {
			t.Error("missing", p)
		}
	}
	if exists(filepath.Join(next, "index.json")) || !exists(filepath.Join(old, "projects", "p1.json")) {
		t.Error("the list must be rebuilt and the old folder kept")
	}
	// A folder with other things in it gets one of ours inside.
	docs := filepath.Join(home, "Docs")
	os.MkdirAll(docs, 0o755)
	os.WriteFile(filepath.Join(docs, "cv.txt"), nil, 0o644)
	os.WriteFile(filepath.Join(home, "pick"), []byte(docs), 0o644)
	do(h, "POST", "/api/folder", "")
	if a.folder() != filepath.Join(docs, "Video Studio") {
		t.Error(a.folder())
	}
}

func TestExports(t *testing.T) {
	_, h, _ := setup(t)
	do(h, "PUT", "/api/exports/Clip.mp4", "1")
	if w := do(h, "PUT", "/api/exports/Clip.mp4", "2"); !strings.Contains(w.Body.String(), `"Clip 2.mp4"`) {
		t.Error(w.Body)
	}
	do(h, "PUT", "/api/exports/..%2F..%2Fx.mp4", "3")
	if all, _ := os.ReadDir(exportsFolder()); len(all) != 3 {
		t.Error("wrote outside the exports folder")
	}
}

func TestInstall(t *testing.T) {
	var z bytes.Buffer
	zw := zip.NewWriter(&z)
	f, _ := zw.Create("build/bin/ffmpeg.exe")
	io.WriteString(f, "program")
	zw.Close()
	sum := sha256.Sum256(z.Bytes())
	good := true
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/sums" {
			h := hex.EncodeToString(sum[:])
			if !good {
				h = strings.Repeat("0", 64)
			}
			io.WriteString(w, strings.Repeat("1", 64)+"  other.zip\n"+h+"  ff.zip\n")
			return
		}
		w.Write(z.Bytes())
	}))
	defer s.Close()
	dir := t.TempDir()
	tl := tool{"ffmpeg.exe", s.URL + "/ff.zip", s.URL + "/sums", "ff.zip", []string{"ffmpeg.exe"}, ""}
	if err := install(context.Background(), dir, tl, func(float64) {}); err != nil {
		t.Fatal(err)
	}
	if raw, _ := os.ReadFile(filepath.Join(dir, "ffmpeg.exe")); string(raw) != "program" {
		t.Error(string(raw))
	}
	os.Remove(filepath.Join(dir, "ffmpeg.exe"))
	good = false
	if err := install(context.Background(), dir, tl, func(float64) {}); err == nil || exists(filepath.Join(dir, "ffmpeg.exe")) {
		t.Error("a file with the wrong checksum was used")
	}
}

func TestBadLinks(t *testing.T) {
	_, h, _ := setup(t)
	for _, u := range []string{"file:///etc/passwd", "--exec=x", "youtube.com/x", "ftp://a/b", ""} {
		b, _ := json.Marshal(map[string]string{"url": u})
		if w := do(h, "POST", "/api/links", string(b)); w.Code != 400 {
			t.Error(u, w.Code)
		}
	}
}
