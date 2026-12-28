package main

import (
	"bufio"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

/* Looks: the editor hands over a finished video at a high bitrate, and FFmpeg gives it a last pass and the
   bitrate that was asked for. Or it makes one file of each look, to compare them. */

//go:embed shaders/ArtCNN_C4F32_DS.glsl
var sharpNet []byte

const netFile = "net.glsl" // beside the video: a Windows path can't stand in a filter

type look struct{ id, title, filter string }

var looks = []look{
	{"none", "As it is", ""},
	{"crisp", "Crisp", "cas=0.4"},
	{"clean", "Clean and crisp", "deblock=filter=strong:block=8,hqdn3d=1.5:1.5:3:3,cas=0.3"},
	{"smooth", "Smooth", "deblock=filter=strong:block=8,hqdn3d=3:3:5:5"},
	// Drawn twice as big by a small neural network on the graphics card, and made small again.
	{"ai", "AI sharp", "libplacebo=w=iw*2:h=ih*2:custom_shader_path=" + netFile + ":format=rgba,hwdownload,format=rgba,scale=iw/2:ih/2:flags=lanczos:out_color_matrix=bt709:out_range=tv,format=yuv420p"},
}

func (l *Links) finish(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	number := func(name string, low, high float64) float64 {
		f, err := strconv.ParseFloat(q.Get(name), 64)
		if err != nil || !(f >= low) {
			return low
		}
		return min(f, high)
	}
	mbps, length := number("mbps", 0.1, 400), number("seconds", 0.04, 1e6)
	list := looks
	if id := q.Get("look"); id != "all" {
		list = nil
		for _, x := range looks {
			if x.id == id {
				list = []look{x}
			}
		}
	}
	name, hevc := q.Get("name"), q.Get("codec") == "hevc"
	ext := strings.ToLower(filepath.Ext(name))
	if list == nil || (ext != ".mp4" && ext != ".mov") {
		fail(w, http.StatusBadRequest, "This look isn't known.", nil)
		return
	}
	dir, err := os.MkdirTemp(l.folder(), "finish-")
	if errors.Is(err, os.ErrNotExist) {
		os.MkdirAll(l.folder(), 0o755)
		dir, err = os.MkdirTemp(l.folder(), "finish-")
	}
	if err == nil {
		if err = writeFile(filepath.Join(dir, "in"+ext), r.Body, r.ContentLength); err == nil {
			err = os.WriteFile(filepath.Join(dir, netFile), sharpNet, 0o600)
		}
	}
	if err != nil {
		os.RemoveAll(dir)
		fail(w, http.StatusInternalServerError, "The video couldn't be saved.", err)
		return
	}
	j := l.add(func(ctx context.Context, j *Link) error {
		defer os.RemoveAll(dir)
		if err := l.prepare(ctx, j, "ffmpeg"); err != nil {
			return err
		}
		l.set(j, func() { j.State, j.Progress, j.Text = "finishing", 0, "" })
		f := &finisher{l: l, j: j, dir: dir, in: "in" + ext, ext: ext, mbps: mbps, length: length, hevc: hevc}
		if q.Get("look") == "all" {
			return f.compare(ctx, strings.TrimSuffix(name, filepath.Ext(name)))
		}
		return f.one(ctx, list[0], name)
	})
	reply(w, map[string]string{"id": j.ID})
}

type finisher struct {
	l            *Links
	j            *Link
	dir, in, ext string
	mbps, length float64
	hevc         bool
	from, share  float64 // the part of the whole progress the running step is
}

func rate(mbps float64) []string {
	k := func(f float64) string { return strconv.Itoa(int(mbps*f*1000)) + "k" }
	return []string{"-b:v", k(1), "-maxrate", k(1.5), "-bufsize", k(2)}
}

func (f *finisher) ffmpeg(ctx context.Context, args ...string) error {
	cmd := exec.CommandContext(ctx, tool1(f.l.app.data, "ffmpeg"), append([]string{"-v", "error", "-y", "-nostats", "-progress", "pipe:1"}, args...)...)
	cmd.Dir = f.dir
	hide(cmd)
	var problem lastLines
	cmd.Stderr = &problem
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	for lines := bufio.NewScanner(out); lines.Scan(); {
		if us, ok := strings.CutPrefix(lines.Text(), "out_time_us="); ok {
			if t, err := strconv.ParseFloat(us, 64); err == nil && t > 0 {
				f.l.set(f.j, func() { f.j.Progress = f.from + f.share*min(1, t/1e6/f.length) })
			}
		}
	}
	if err := cmd.Wait(); err != nil {
		return fmt.Errorf("ffmpeg: %w: %s", err, problem.String())
	}
	return nil
}

var color = []string{"-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-color_range", "tv", "-c:a", "copy", "-movflags", "+faststart"}

// make writes the video with a look, encoded by the graphics card when it can.
func (f *finisher) make(ctx context.Context, x look, out string) error {
	var before []string
	if strings.Contains(x.filter, "libplacebo") {
		before = []string{"-init_hw_device", "vulkan=v", "-filter_hw_device", "v"}
	}
	start := append(before, "-i", f.in, "-map", "0:v:0", "-map", "0:a?")
	if x.filter != "" {
		start = append(start, "-vf", x.filter)
	}
	card, processor := "h264_nvenc", []string{"-c:v", "libx264", "-preset", "medium", "-profile:v", "high"}
	if f.hevc {
		card, processor = "hevc_nvenc", []string{"-c:v", "libx265", "-preset", "medium", "-tag:v", "hvc1", "-x265-params", "log-level=error"}
	}
	nvidia := []string{"-c:v", card, "-preset", "p7", "-tune", "hq", "-rc", "vbr", "-spatial-aq", "1", "-temporal-aq", "1"}
	if f.hevc {
		nvidia = append(nvidia, "-tag:v", "hvc1")
	}
	var err error
	for _, encoder := range [][]string{nvidia, processor} {
		args := append([]string{}, start...)
		args = append(append(append(append(args, encoder...), rate(f.mbps)...), color...), out)
		if err = f.ffmpeg(ctx, args...); err == nil || ctx.Err() != nil {
			return err
		}
	}
	return err
}

const noCard = "AI sharp needs a graphics card with a current driver. Try another look."

func (f *finisher) one(ctx context.Context, x look, name string) error {
	f.share = 1
	out := filepath.Join(f.dir, "out"+f.ext)
	if err := f.make(ctx, x, out); err != nil {
		if x.id == "ai" {
			return &shown{noCard, err}
		}
		return err
	}
	in, err := openShared(out)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	saved, err := storeExport(name, in, info.Size())
	if err != nil {
		return err
	}
	f.done(filepath.Base(saved), info.Size())
	return nil
}

func (f *finisher) done(name string, size int64) {
	f.l.set(f.j, func() { f.j.State, f.j.Progress, f.j.Name, f.j.Size = "done", 1, name, size })
}

// compare makes a folder with every look, and each again as small as TikTok makes it.
func (f *finisher) compare(ctx context.Context, name string) error {
	name = strings.Trim(badName.ReplaceAllString(name, "-"), " .")
	if name == "" {
		name = "Video"
	}
	dir := filepath.Join(exportsFolder(), name+" looks")
	for n := 2; exists(dir); n++ {
		dir = filepath.Join(exportsFolder(), fmt.Sprintf("%s looks %d", name, n))
	}
	small := filepath.Join(dir, "As TikTok shows them")
	if err := os.MkdirAll(small, 0o755); err != nil {
		return err
	}
	made := 0
	var last error
	for i, x := range looks {
		f.l.set(f.j, func() { f.j.Text = x.title })
		part := 1 / float64(len(looks))
		file := fmt.Sprintf("%d %s%s", i+1, x.title, f.ext)
		f.from, f.share = float64(i)*part, part*0.7
		err := f.make(ctx, x, filepath.Join(dir, file))
		if err == nil {
			f.from, f.share = f.from+f.share, part*0.3
			args := []string{"-i", filepath.Join(dir, file), "-map", "0:v:0", "-map", "0:a?", "-vf", "scale='if(lt(iw,ih),min(1080,iw),-2)':'if(lt(iw,ih),-2,min(1080,ih))'",
				"-c:v", "libx264", "-preset", "fast"}
			err = f.ffmpeg(ctx, append(append(append(args, rate(1.6)...), color...), filepath.Join(small, file))...)
		}
		if err != nil {
			os.Remove(filepath.Join(dir, file))
			os.Remove(filepath.Join(small, file))
			if ctx.Err() != nil {
				os.RemoveAll(dir)
				return err
			}
			log.Print("look: ", x.id, ": ", err)
			last = err
			continue
		}
		made++
	}
	if made == 0 {
		os.RemoveAll(dir)
		return last
	}
	if made < len(looks) {
		f.l.set(f.j, func() { f.j.Text = fmt.Sprintf("%d of %d looks worked on this PC.", made, len(looks)) })
	} else {
		f.l.set(f.j, func() { f.j.Text = "" })
	}
	f.done(filepath.Base(dir), 0)
	return nil
}
