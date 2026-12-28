# Video Studio for Windows

A video editor in one file: `VideoStudio.exe`. No installation, no account. It is a changed copy of
[Puter's Video Studio](https://github.com/HeyPuter/everything/tree/main/src/video-studio) (commit `29453ae`) with a small Windows app around it.

**Download:** the newest `VideoStudio.exe` is under [Releases](../../releases).

## What was added

| Feature | Where |
| --- | --- |
| Projects are normal files in a folder you choose | Home, or Preferences |
| Files sent from Grim on the iPhone join the open project | New files button in Media |
| Watched folders (OBS, ShadowPlay) | New files, Watch a folder |
| Import from a link (yt-dlp) | Link button in Media |
| Find loud moments, mark them or keep only them | Edit menu |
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

Build it with `build.bat` (needs Node 22.12+ and Go 1.24+). Every push is built and tested by GitHub.
To publish a version: Actions, Build, Run workflow, and type a number such as `2.0.1`.

## License

AGPL-3.0, like the original: see [LICENSE](LICENSE). Copyright (c) 2026 Puter Technologies Inc. for the original.
