"""Runs the finished VideoStudio.exe the way a person would, on a real Windows machine with Edge.

    python tests/windows.py app/VideoStudio.exe
"""
import http.server
import json
import math
import os
import pathlib
import random
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import wave

from playwright.sync_api import sync_playwright

EXE = str(pathlib.Path(sys.argv[1]).resolve())
SHOTS = pathlib.Path("screenshots")
SHOTS.mkdir(exist_ok=True)
HOME = pathlib.Path(tempfile.mkdtemp(prefix="vs-"))
DATA = HOME / "VideoStudio"
RECORDINGS = HOME / "OBS"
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
    DATA.mkdir()
    (DATA / "config.json").write_text(json.dumps({"watch": [{"path": str(RECORDINGS), "from": 1}]}))
    app = subprocess.Popen([EXE, "--serve"], env=ENV)
    state = until("the app answers", lambda: api("state"))
    print(state)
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
        c.close()
        assert not errors, errors
    projects = pathlib.Path(api("state")["folder"])
    assert list((projects / "projects").glob("*.json")) and list((projects / "media").iterdir())
    ok("the project is on the disk")


def window_part():
    app = subprocess.Popen([EXE], env=ENV)
    lock = DATA / "Profile" / "lockfile"
    until("the Edge window opens", lock.exists)
    time.sleep(6)
    assert app.poll() is None, "the app closed while its window is open"
    find = f"Get-CimInstance Win32_Process -Filter \"Name='msedge.exe'\" | Where-Object {{ $_.CommandLine -like '*{DATA.name}*Profile*' }}"
    subprocess.run(["powershell", "-NoProfile", "-Command", find + " | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"], check=True)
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
print("All good.")
