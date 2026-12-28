"""Runs the finished VideoStudio.exe the way a person would, on a real Windows machine with Edge.

    python tests/windows.py app/VideoStudio.exe app/Old.exe
"""
import hashlib
import http.server
import json
import math
import os
import pathlib
import random
import shutil
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import wave
import winreg

from playwright.sync_api import sync_playwright

EXE = str(pathlib.Path(sys.argv[1]).resolve())
OLD = pathlib.Path(sys.argv[2]).resolve()
SHOTS = pathlib.Path("screenshots")
SHOTS.mkdir(exist_ok=True)
HOME = pathlib.Path(tempfile.mkdtemp(prefix="vs-"))
DATA = HOME / "VideoStudio"
RECORDINGS = HOME / "OBS"
REPLAYS = HOME / "NVIDIA"
URL = "http://127.0.0.1:55170"
ENV = {**os.environ, "LOCALAPPDATA": str(HOME)}


def api(path, data=None, method=None):
    req = urllib.request.Request(f"{URL}/api/{path}", headers={"X-Video-Studio": "1"}, method=method,
                                 data=None if data is None else json.dumps(data).encode())
    with urllib.request.urlopen(req, timeout=30) as res:
        return json.loads(res.read())


def until(what, check, seconds=60):
    end = time.time() + seconds
    while time.time() < end:
        try:
            if value := check():
                return value
        except OSError:
            pass
        time.sleep(0.5)
    raise SystemExit(f"FAILED: {what}")


def ok(text):
    print("ok:", text, flush=True)


def sound(path, seconds=40, shouts=((12, 13.5), (28, 29))):
    rate = 16000
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(b"".join(struct.pack("<h", int(32000 * (0.7 if any(a <= i / rate < b for a, b in shouts) else 0.02) * math.sin(i / 6)))
                               for i in range(seconds * rate)))


def server_part():
    RECORDINGS.mkdir()
    REPLAYS.mkdir()
    # Where the NVIDIA overlay says it saves.
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, r"Software\NVIDIA Corporation\Global\ShadowPlay\NVSPCAPS") as key:
        winreg.SetValueEx(key, "DefaultPathW", 0, winreg.REG_BINARY, (str(REPLAYS) + "\0").encode("utf-16-le"))
    DATA.mkdir()
    (DATA / "config.json").write_text(json.dumps({"watch": [{"path": str(RECORDINGS), "from": 1}]}))
    app = subprocess.Popen([EXE, "--serve"], env=ENV)
    state = until("the app answers", lambda: api("state"))
    print(state)
    assert state["nvidia"]["folder"] == str(REPLAYS), state["nvidia"]
    ok("starts, projects in " + state["folder"])

    # A file is offered only once its recorder lets go of it.
    clip = RECORDINGS / "Talk.wav"
    sound(clip)
    held = open(clip, "ab")
    time.sleep(11)
    assert api("inbox")["items"] == [], "offered while still being recorded"
    held.close()
    until("the recording is offered", lambda: api("inbox")["items"], 20)
    ok("waits for a recording to finish")

    # The real Windows yt-dlp, FFmpeg and Deno, on a file served from here.
    web = HOME / "web"
    web.mkdir()
    sound(web / "My clip.wav", 3, ())
    handler = lambda *a: http.server.SimpleHTTPRequestHandler(*a, directory=str(web))
    site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    job = api("links", {"url": f"http://127.0.0.1:{site.server_port}/My%20clip.wav", "quality": "audio"})["id"]
    done = until("the link downloads", lambda: (j := api(f"links/{job}"))["state"] in ("done", "error") and j, 420)
    assert done["state"] == "done", (done, (DATA / "log.txt").read_text())
    assert done["name"] == "My clip.m4a", done
    ok("imports from a link with yt-dlp and FFmpeg")
    return app


def editor_part():
    with sync_playwright() as p:
        c = p.chromium.launch_persistent_context(str(HOME / "test-profile"), channel="msedge", headless=True,
                                                 viewport={"width": 1440, "height": 900},
                                                 args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
        errors = []
        c.on("page", lambda q: q.on("pageerror", lambda e: errors.append(str(e))))
        page = c.pages[0]
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.set_default_timeout(60_000)
        page.goto(URL)
        page.click("text=New project")
        page.click(".pc-inbox-btn")
        page.wait_for_selector(".pc-files .btn")
        page.screenshot(path=SHOTS / "new-files.png")
        page.click("text=Add all")
        page.wait_for_selector(".pc-none")
        page.keyboard.press("Escape")
        page.dblclick('.folder-tile:has-text("OBS")')
        page.focus("[data-asset]")
        page.keyboard.press("Enter")
        page.wait_for_timeout(1500)
        ok("a recording joins the project")

        page.click('.menubar-item:has-text("Edit")')
        page.click("text=Find loud moments")
        page.wait_for_selector(".loud-list button")
        found = [b.inner_text() for b in page.query_selector_all(".loud-list button")]
        page.screenshot(path=SHOTS / "loud-moments.png")
        # The shouts last from 12 to 13.5 and from 28 to 29: any time inside them is right.
        assert len(found) == 2 and found[0] in ("00:12", "00:13") and found[1] in ("00:28", "00:29"), found
        page.click("text=Keep only these")
        ok("finds the loud moments")

        page.click(".export-btn")
        page.wait_for_function("!document.querySelector('.export-footer .btn.primary').disabled")
        page.select_option('select:has(option[value="size"])', "size")
        page.screenshot(path=SHOTS / "export.png")
        print(page.inner_text(".export-codec-note"))
        page.click("text=In the background")
        folder = pathlib.Path(api("state")["exports"])
        file = until("the background export", lambda: next(iter(folder.glob("*.mp4")), None), 400)
        page.wait_for_selector("text=is ready")
        page.screenshot(path=SHOTS / "exported.png")
        size = file.stat().st_size
        assert 10_000 < size < 10_000_000, size
        probe = subprocess.run([str(DATA / "Tools" / "ffprobe.exe"), "-v", "error", "-show_entries", "stream=codec_name:format=duration", "-of", "csv", str(file)],
                               capture_output=True, text=True, check=True).stdout
        print(probe)
        assert "h264" in probe, probe
        ok(f"exports in the background, {size / 1e6:.1f} MB")
        page.wait_for_timeout(2500)

        # A replay with the microphone on its own track, as the overlay saves it.
        name = "Valorant 2026.12.28 - 07.10.22.03.DVR.mp4"
        (REPLAYS / "Valorant").mkdir()
        subprocess.run([str(DATA / "Tools" / "ffmpeg.exe"), "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=60:duration=12",
                        "-f", "lavfi", "-i", "sine=440:duration=12", "-f", "lavfi", "-i", "sine=1000:duration=12", "-map", "0:v", "-map", "1:a", "-map", "2:a",
                        "-c:v", "libx264", "-preset", "ultrafast", "-g", "120", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a:1", "192k", str(REPLAYS / "Valorant" / name)], check=True)
        page.click('.toast-action:has-text("Add to timeline")')
        page.click('[aria-label^="Zoom to fit"] >> visible=true')  # only clips in view are drawn
        page.screenshot(path=SHOTS / "replay.png")
        page.wait_for_selector('.tl-clip.type-audio[aria-label*="Microphone"]')
        ok("an NVIDIA replay arrives with its microphone track")
        page.click('.tl-clip.type-video[aria-label*="Valorant"]')
        page.click('.menubar-item:has-text("File")')
        page.click("text=Save clip instantly")
        page.click("dialog[open] .btn.primary")
        cut = until("the instant cut", lambda: next(iter(folder.glob("*cut.mp4")), None), 60)
        page.screenshot(path=SHOTS / "nvidia.png")
        streams = subprocess.run([str(DATA / "Tools" / "ffprobe.exe"), "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(cut)],
                                 capture_output=True, text=True, check=True).stdout.split()
        assert streams == ["h264", "aac"], streams
        ok("saves a clip instantly, its sound tracks mixed")
        req = urllib.request.Request(f"{URL}/api/finish?name=Ace.mp4&codec=avc&mbps=4&seconds=12&look=all", headers={"X-Video-Studio": "1"}, method="PUT", data=cut.read_bytes())
        with urllib.request.urlopen(req, timeout=60) as res:
            job = json.loads(res.read())["id"]
        done = until("the looks", lambda: (j := api(f"links/{job}"))["state"] in ("done", "error") and j, 300)
        made = sorted(p.name for p in (folder / done.get("name", "-")).rglob("*.mp4"))
        print(done, made)
        assert len(made) >= 8, (done, (DATA / "log.txt").read_text(errors="replace")[-1500:])
        ok("compares the looks")
        page.wait_for_timeout(2500)
        c.close()
        assert not errors, errors
    projects = pathlib.Path(api("state")["folder"])
    assert list((projects / "projects").glob("*.json")) and list((projects / "media").iterdir())
    ok("the project is on the disk")


def close_edge():
    find = f"Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object {{ $_.CommandLine -like '*{DATA.name}*Profile*' }}"
    subprocess.run(["powershell", "-NoProfile", "-Command", find + " | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], check=True)


def update_part():
    """Version 0.0.1 finds, installs and hands over to the new one while its window stays open."""
    new = pathlib.Path(EXE).read_bytes()
    release = {"tag_name": "v9.9.9", "assets": [{"name": "VideoStudio.exe", "browser_download_url": "http://127.0.0.1:55180/exe", "digest": "sha256:" + hashlib.sha256(new).hexdigest()}]}

    class Releases(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            data = new if self.path == "/exe" else json.dumps(release).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    threading.Thread(target=http.server.ThreadingHTTPServer(("127.0.0.1", 55180), Releases).serve_forever, daemon=True).start()
    mine = HOME / "My apps" / "VideoStudio.exe"
    mine.parent.mkdir()
    shutil.copy(OLD, mine)
    app = subprocess.Popen([str(mine)], env=ENV)
    until("the update is found", lambda: api("update").get("next") == "9.9.9")
    api("update", {}, "POST")
    until("the update is installed", lambda: api("update")["state"] == "ready")
    api("update/restart", {}, "POST")
    # Published as another version, the new file is what matters here: it answers, with the window still open.
    until("the new version takes over", lambda: app.poll() is not None and api("update")["version"] != "0.0.1", 30)
    assert mine.read_bytes() == new
    until("the old file is cleaned up", lambda: not (mine.parent / "VideoStudio.old.exe").exists(), 30)
    time.sleep(6)
    assert api("state")["version"] != "0.0.1", "closed while its window is open"
    close_edge()

    def gone():
        try:
            api("state")
        except OSError:
            return True

    until("the new version closes with its window", gone, 40)
    ok("updates itself")


def taskbar():
    """What the taskbar knows about the open window: { property: text }."""
    code = r"""
Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
[ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IStore { void GetCount(out uint n); void GetAt(uint i, out Key k); void GetValue(ref Key k, out Var v); void SetValue(ref Key k, ref Var v); void Commit(); }
[StructLayout(LayoutKind.Sequential, Pack=4)] public struct Key { public Guid f; public uint id; }
[StructLayout(LayoutKind.Sequential)] public struct Var { public ushort t; public ushort a, b, c; public IntPtr p; public IntPtr q; }
public static class W {
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr h, ref Guid g, [MarshalAs(UnmanagedType.Interface)] out IStore s);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr p, IntPtr a, string c, string t);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  public static void Show() {
    for (IntPtr h = FindWindowEx(IntPtr.Zero, IntPtr.Zero, "Chrome_WidgetWin_1", null); h != IntPtr.Zero; h = FindWindowEx(IntPtr.Zero, h, "Chrome_WidgetWin_1", null)) {
      if (!IsWindowVisible(h)) continue;
      var g = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"); IStore s;
      if (SHGetPropertyStoreForWindow(h, ref g, out s) != 0) continue;
      for (uint i = 2; i <= 5; i++) { var k = new Key { f = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), id = i }; Var v; s.GetValue(ref k, out v); Console.WriteLine(i + "=" + (v.t == 31 ? Marshal.PtrToStringUni(v.p) : "")); }
    }
  }
}
'@
[W]::Show()"""
    out = subprocess.run(["powershell", "-NoProfile", "-Command", code], capture_output=True, text=True)
    print(out.stdout, out.stderr[-500:])
    return out.stdout


def window_part():
    app = subprocess.Popen([EXE], env=ENV)
    lock = DATA / "Profile" / "lockfile"
    until("the Edge window opens", lock.exists)
    time.sleep(6)
    assert app.poll() is None, "the app closed while its window is open"
    known = taskbar()
    assert "5=RS.VideoStudio" in known and f'2="{EXE}"' in known and f"3={EXE},0" in known, "the taskbar takes the window for the browser's\n" + (DATA / "log.txt").read_text()
    until("the icon is refreshed", lambda: (DATA / "icon.txt").exists(), 20)
    ok("has its own name and icon in the taskbar")
    close_edge()
    until("the app closes with its window", lambda: app.poll() is not None, 40)
    ok("opens its own window and closes with it")


random.seed(1)
app = server_part()
try:
    editor_part()
finally:
    print((DATA / "log.txt").read_text(errors="replace"))
    app.terminate()
    app.wait()
window_part()
update_part()
print("All good.")
