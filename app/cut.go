package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// cut saves part of a media file without encoding the picture again: seconds instead of minutes, and the same
// quality. A copy can only begin at a key frame, so it starts at the last one before the asked time.
func (l *Links) cut(w http.ResponseWriter, r *http.Request) {
	var q struct {
		Media    string
		Name     string
		From, To float64
		Mix      bool // several sound tracks into one: most players and Discord play only the first
	}
	if !body(w, r, &q) {
		return
	}
	in, err := l.app.resolve(q.Media)
	if err != nil || !strings.HasPrefix(q.Media, "media/") || !exists(in) {
		fail(w, http.StatusNotFound, "The clip's file is missing.", err)
		return
	}
	if !(q.From >= 0 && q.To > q.From) {
		fail(w, http.StatusBadRequest, "There is nothing to save.", nil)
		return
	}
	j := l.add(func(ctx context.Context, j *Link) error {
		if err := l.prepare(ctx, j, "ffmpeg"); err != nil {
			return err
		}
		l.set(j, func() { j.State, j.Progress, j.Text = "cutting", 0, "" })
		return l.runCut(ctx, j, in, q.Name, q.From, q.To, q.Mix)
	})
	reply(w, map[string]string{"id": j.ID})
}

func seconds(f float64) string { return strconv.FormatFloat(f, 'f', 6, 64) }

func (l *Links) run1(ctx context.Context, name string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, tool1(l.app.data, name), args...)
	hide(cmd)
	var problem lastLines
	cmd.Stderr = &problem
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("%s: %w: %s", name, err, problem.String())
	}
	return strings.TrimSpace(string(out)), nil
}

func (l *Links) runCut(ctx context.Context, j *Link, in, name string, from, to float64, mix bool) error {
	start, err := l.keyBefore(ctx, in, from)
	if err != nil {
		return err
	}
	tracks, err := l.run1(ctx, "ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", in)
	if err != nil {
		return err
	}
	sounds := len(strings.Fields(tracks))
	ext := strings.ToLower(filepath.Ext(in))
	dir := filepath.Join(l.folder(), j.ID)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	out := filepath.Join(dir, "cut"+ext)
	args := []string{"-v", "error", "-y", "-ss", seconds(start), "-i", in, "-t", seconds(to - start), "-map", "0:v:0"}
	if mix && sounds > 1 {
		inputs := ""
		for i := range sounds {
			inputs += fmt.Sprintf("[0:a:%d]", i)
		}
		codec := "aac"
		if ext == ".webm" {
			codec = "libopus"
		}
		args = append(args, "-filter_complex", fmt.Sprintf("%samix=inputs=%d:normalize=0,alimiter=limit=0.97:level=0[a]", inputs, sounds), "-map", "[a]", "-c:v", "copy", "-c:a", codec, "-b:a", "192k")
	} else {
		args = append(args, "-map", "0:a?", "-c", "copy")
	}
	args = append(args, "-avoid_negative_ts", "make_zero")
	if ext == ".mp4" || ext == ".mov" || ext == ".m4v" {
		args = append(args, "-movflags", "+faststart")
	}
	if _, err := l.run1(ctx, "ffmpeg", append(args, out)...); err != nil {
		return &shown{"This clip couldn't be saved without encoding it again. Use Export instead.", err}
	}
	f, err := openShared(out)
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	saved, err := storeExport(name+ext, f, info.Size())
	if err != nil {
		return err
	}
	l.set(j, func() { j.State, j.Progress, j.Name, j.Early = "done", 1, filepath.Base(saved), from-start })
	return nil
}

// keyBefore is the time of the last key frame at or before from. Recorders can put them many seconds apart.
func (l *Links) keyBefore(ctx context.Context, in string, from float64) (float64, error) {
	for _, back := range []float64{15, 120, from + 1} {
		out, err := l.run1(ctx, "ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time,flags", "-of", "csv=p=0",
			"-read_intervals", seconds(max(0, from-back))+"%"+seconds(from+0.05), in)
		if err != nil {
			return 0, err
		}
		best := -1.0
		for _, line := range strings.Split(out, "\n") {
			at, flags, _ := strings.Cut(strings.TrimSpace(line), ",")
			t, err := strconv.ParseFloat(at, 64)
			if err == nil && strings.Contains(flags, "K") && t <= from+0.001 && t > best {
				best = t
			}
		}
		if best >= 0 {
			return best, nil
		}
		if back > from {
			break
		}
	}
	if from < 1 {
		return 0, nil
	}
	return 0, errors.New("no key frame before " + seconds(from))
}
