package main

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestLooks(t *testing.T) {
	ffmpeg, err := exec.LookPath("ffmpeg")
	if err != nil {
		t.Skip("needs ffmpeg")
	}
	all := looks
	looks = looks[:4] // the network takes minutes without a graphics card
	defer func() { looks = all }()
	a, h, _ := setup(t)
	os.MkdirAll(toolsFolder(a.data), 0o755)
	os.Symlink(ffmpeg, tool1(a.data, "ffmpeg"))
	in := filepath.Join(t.TempDir(), "in.mp4")
	if out, err := exec.Command(ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=180x320:rate=30:duration=2", "-f", "lavfi", "-i", "sine=440:duration=2",
		"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", in).CombinedOutput(); err != nil {
		t.Skip(string(out))
	}
	video, _ := os.ReadFile(in)
	run := func(look string) Link {
		w := do(h, "PUT", "/api/finish?name=Ace%3A+one.mp4&codec=avc&mbps=2&seconds=2&look="+look, string(video))
		var made struct{ ID string }
		json.Unmarshal(w.Body.Bytes(), &made)
		for i := 0; i < 300; i++ {
			if j, ok := a.links.get(made.ID); !ok || j.State == "done" || j.State == "error" {
				return j
			}
			time.Sleep(100 * time.Millisecond)
		}
		t.Fatal("too slow")
		return Link{}
	}
	for range 2 {
		if j := run("clean"); j.State != "done" || j.Size < 1000 || !strings.HasPrefix(j.Name, "Ace- one") || !exists(filepath.Join(exportsFolder(), j.Name)) {
			t.Fatalf("%+v", j)
		}
	}
	j := run("all")
	for _, f := range []string{"1 As it is.mp4", "3 Clean and crisp.mp4", "As TikTok shows them/2 Crisp.mp4"} {
		if info, err := os.Stat(filepath.Join(exportsFolder(), j.Name, f)); err != nil || info.Size() < 1000 {
			t.Error(f, err, j)
		}
	}
	if left, _ := filepath.Glob(filepath.Join(a.links.folder(), "finish-*")); len(left) != 0 {
		t.Error("left behind:", left)
	}
	if w := do(h, "PUT", "/api/finish?name=x.mp4&look=nope", "x"); w.Code != 400 {
		t.Error(w.Code)
	}
}
