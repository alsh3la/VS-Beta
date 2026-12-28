package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestNewer(t *testing.T) {
	for _, x := range []struct {
		a, b string
		want bool
	}{{"v2.1.0", "2.0.9", true}, {"2.10.0", "2.9.0", true}, {"2.0.0", "2.0.0", false}, {"2.0.0", "2.1.0", false}, {"v2.1.0", "dev", false}, {"latest", "2.0.0", false}} {
		if newer(x.a, x.b) != x.want {
			t.Error(x)
		}
	}
}

func TestUpdate(t *testing.T) {
	a, h, home := setup(t)
	old := version
	version = "2.0.0"
	defer func() { version = old }()
	program := "the new program"
	sum := sha256.Sum256([]byte(program))
	digest := hex.EncodeToString(sum[:])
	var s *httptest.Server
	s = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/exe" {
			io.WriteString(w, program)
			return
		}
		fmt.Fprintf(w, `{"tag_name":"v2.1.0","assets":[{"name":"VideoStudio.exe","browser_download_url":"%s/exe","digest":"sha256:%s"}]}`, s.URL, digest)
	}))
	defer s.Close()
	exe := filepath.Join(home, "VideoStudio.exe")
	os.WriteFile(exe, []byte("old"), 0o755)
	a.update.source, a.update.exe = s.URL, exe
	state := func() map[string]any {
		var out map[string]any
		json.Unmarshal(do(h, "GET", "/api/update", "").Body.Bytes(), &out)
		return out
	}
	wait := func(want string) map[string]any {
		for range 100 {
			if x := state(); x["state"] == want {
				return x
			}
			time.Sleep(20 * time.Millisecond)
		}
		t.Fatal("never", want, state())
		return nil
	}
	if w := do(h, "POST", "/api/update/restart", ""); w.Code != 409 {
		t.Error("restarted without an update", w.Code)
	}
	if x := state(); x["next"] != "2.1.0" {
		t.Fatal(x)
	}
	digest = strings.Repeat("0", 64)
	a.update.at = time.Time{}
	state()
	do(h, "POST", "/api/update", "")
	wait("error")
	if raw, _ := os.ReadFile(exe); string(raw) != "old" {
		t.Error("a file with the wrong checksum was installed")
	}
	digest = hex.EncodeToString(sum[:])
	a.update.at = time.Time{}
	state()
	do(h, "POST", "/api/update", "")
	wait("ready")
	if raw, _ := os.ReadFile(exe); string(raw) != program {
		t.Error(string(raw))
	}
	if !exists(oldExe(exe)) {
		t.Error("the running version was not kept aside")
	}
}

func TestNvidiaClips(t *testing.T) {
	a, h, home := setup(t)
	game := filepath.Join(home, "NVIDIA", "Valorant")
	os.MkdirAll(game, 0o755)
	time.Sleep(10 * time.Millisecond)
	for _, n := range []string{"Valorant 2026.12.28 - 07.10.22.03.DVR.mp4", "Valorant 2026.12.28 - 07.12.01.04.mp4", "holiday.mp4", "Valorant Screenshot 2026.12.28 - 07.10.22.03.png"} {
		os.WriteFile(filepath.Join(game, n), []byte("x"), 0o644)
	}
	now := time.Now()
	a.inbox.scan(now)
	a.inbox.scan(now.Add(time.Minute))
	if len(a.inbox.items) != 2 || a.inbox.items[0].Source != "nvidia" {
		t.Fatal(a.inbox.items)
	}
	do(h, "POST", "/api/nvidia", `{"on":false}`)
	a.inbox.scan(now.Add(2 * time.Minute))
	if len(a.inbox.items) != 0 {
		t.Error("still offered after switching it off")
	}
}

func TestCut(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("needs ffmpeg")
	}
	ffprobe, _ := exec.LookPath("ffprobe")
	a, h, _ := setup(t)
	os.MkdirAll(toolsFolder(a.data), 0o755)
	os.Symlink(ffmpeg, tool1(a.data, "ffmpeg"))
	os.Symlink(ffprobe, tool1(a.data, "ffprobe"))
	os.MkdirAll(filepath.Join(a.folder(), "media"), 0o755)
	in := filepath.Join(a.folder(), "media", "abc.mp4")
	// A key frame every 2 s, and two sound tracks like the NVIDIA overlay makes.
	if out, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=30:duration=20", "-f", "lavfi", "-i", "sine=440:duration=20", "-f", "lavfi", "-i", "sine=1000:duration=20",
		"-map", "0:v", "-map", "1:a", "-map", "2:a", "-c:v", "libx264", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", "-pix_fmt", "yuv420p", "-c:a", "aac", in).CombinedOutput(); err != nil {
		t.Skip(string(out))
	}
	for _, mix := range []bool{false, true} {
		w := do(h, "POST", "/api/cut", fmt.Sprintf(`{"media":"media/abc.mp4","name":"Ace: \"best\"","from":5.5,"to":9.5,"mix":%v}`, mix))
		var j Link
		json.Unmarshal(w.Body.Bytes(), &j)
		for range 200 {
			json.Unmarshal(do(h, "GET", "/api/links/"+j.ID, "").Body.Bytes(), &j)
			if j.State == "done" || j.State == "error" {
				break
			}
			time.Sleep(50 * time.Millisecond)
		}
		if j.State != "done" || j.Early < 1.49 || j.Early > 1.51 {
			t.Fatal(j)
		}
		out, err := exec.Command(ffprobe, "-v", "error", "-show_entries", "stream=codec_type,start_time,duration", "-of", "csv=p=0", filepath.Join(exportsFolder(), j.Name)).Output()
		if err != nil {
			t.Fatal(err)
		}
		lines := strings.Split(strings.TrimSpace(string(out)), "\n")
		want := 3
		if mix {
			want = 2
		}
		if len(lines) != want {
			t.Error(mix, lines)
		}
		for _, line := range lines {
			var start, length float64
			f := strings.Split(line, ",")
			fmt.Sscan(f[1], &start)
			fmt.Sscan(f[2], &length)
			if start > 0.08 || length < 5.4 || length > 5.6 {
				t.Error(mix, line)
			}
		}
	}
	if w := do(h, "POST", "/api/cut", `{"media":"projects/x.json","from":0,"to":1}`); w.Code != 404 {
		t.Error(w.Code)
	}
}
