# Video Studio for Windows

A video editor in one file: `VideoStudio.exe`. No installation, no account. It is a changed copy of
[Puter's Video Studio](https://github.com/HeyPuter/everything/tree/main/src/video-studio) (commit `29453ae`) with a small Windows app around it.

**Download:** the newest `VideoStudio.exe` is under [Releases](../../releases).

## What was added

| Feature | Where |
| --- | --- |
| Projects are normal files in a folder you choose | Home, or Preferences |
| Files sent from Grim on the iPhone join the open project | New files button in Media |
| NVIDIA overlay clips join the open project | New files (on by itself) |
| Watched folders (OBS) | New files, Watch a folder |
| A microphone recorded on its own track gets its own track | By itself |
| Save a clip instantly, without encoding it again | File menu, Ctrl+Shift+S |
| Updates itself from the Releases here | Home |
| Import from a link (yt-dlp) | Link button in Media |
| Find loud moments, mark them or keep only them | Edit menu |
| Game looks: 11 color presets shown on your own picture, for all videos or one clip | Color tab |
| TikTok version: a vertical copy of the timeline in four layouts, one with the minimap and the kill feed kept on screen, and TikTok export settings | File menu, Export |
| Looks: a last pass for the exported video (crisp, clean, smooth, AI), and one short file of each to compare, also as TikTok would show them | Export |
| Game look: more contrast, color and sharpness on every video at once (again to take it off) | Edit menu |
| Montage to a song: finds your kills and cuts the best plays so every kill lands on a beat | Edit menu |
| Find my kills in a Call of Duty recording (reads the kill feed), play only them, split them out, mark them or keep only them | Edit menu |
| Export in the background | Export, In the background |
| Fit a file size (10 MB for Discord) | Export, Quality |

## Where things are on the PC

| What | Folder |
| --- | --- |
| Projects and media | `Videos\Video Studio\Projects` (can be changed) |
| Finished videos | `Videos\Video Studio\Exports` |
| Settings, log, yt-dlp and FFmpeg | `%LOCALAPPDATA%\VideoStudio` |

## The code

| Folder | What it is |
| --- | --- |
| `app/` | The Windows app (Go): serves the editor on this PC only, folders, links, exports |
| `editor/` | The editor (JavaScript). Our additions are mostly in `editor/src/pc/` |
| `tests/windows.py` | Runs the finished exe on a real Windows machine on GitHub |

Build it with `build.bat` (needs Node 22.12+ and Go 1.24+).
Or let GitHub build and test it: Actions, Build, Run workflow. With a number such as `2.1.0` it also publishes that version.

## License

AGPL-3.0, like the original: see [LICENSE](LICENSE). Copyright (c) 2026 Puter Technologies Inc. for the original.
