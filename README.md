# 🎬 GameReels

![GameReels](screenshots/00-best-home.png)

Turn full-game Veo film into social clips — vertical Reels, square feed posts, and 16:9 YouTube. **Best for lacrosse and soccer.**
Keyboard-first clipping, hotkey labels, click-to-track player badge overlays, one-button export and stitching.
See `PLAN.md` for the design.

## Start it

```
npm install        (first time only — also downloads a bundled ffmpeg, nothing to install)
npm start
```

Then open **http://localhost:4242** in your browser (Chrome/Edge). On Windows, `Start GameReels.bat`
does both: it opens the browser and starts the server.

1. Copy game files into the `games/` folder (Veo MP4 downloads work as-is), hit **⟳**.
2. Pick the game from the dropdown.
3. Open **Badge & Settings** once and fill in the player's name, number, and colors. Name and number start blank (`Player` / `#00` are placeholders).

## Two minutes: caption and share

Sample captions are synthetic. The gold **EXAMPLE** label stays on the caption bar, the clip, and the share sheet. GameReels does not upload them.

1. Start the app and open a game (about 15 seconds).
2. Mark a play with `I`, `O`, `C`, then `1`–`9` to label it — Goal, Draw Win, Dribble, and the other built-in labels (about 20 seconds).
3. Under the labels, choose **Lacrosse** or **Soccer**. Hold **Short** (100 characters or fewer), **Medium**, or **Hashtag pack**. Holding shows a preview and does not export (about 20 seconds).
4. Press **Apply** to keep that line on the clip. Apply still does not export or post (about 10 seconds).
5. Press **Share**. **Copy caption** copies the EXAMPLE line on this PC. **Open share intent** is a placeholder: Instagram and TikTok are not opened, and the sheet does not report an upload (about 30 seconds).
6. Press `E` when you want the MP4 in `clips/`. Export is the step that writes the video. It also writes a `.caption.txt` beside it, rebuilt from the preset, and it still does not share the file (about 25 seconds).

A label that is not one of the built-in play names stays off the sample caption (the line says "highlight" instead). Nothing in the sample copy is a roster name.

## The workflow

| Step | How |
|---|---|
| Find plays (lacrosse) | **Review** right away if the game has Veo tags; otherwise **Find Plays** → Claude lists the game's draws and goals in 1 to 3 minutes → **Review**: `Y` keep, `N` skip, `U` undo, `1`–`9` keep with another label, `I`/`O` move the start or end first |
| Scan the game | `Space` play, `L` cycles 1×/2×/4×/8×/16× (last speed is remembered), `J` back 10s, `Shift+←→` 1s |
| Found a play | `I` at the start, `O` at the end, `C` → clip created & auto-named |
| Fine trim | `←→` step one frame (33 ms); `,`/`.` nudge IN, `Shift+,`/`.` nudge OUT |
| Label it | `1`–`9` (Goal, Assist, Shot, Draw Win, Ground Ball, Dodge, Dribble, … — lacrosse and soccer defaults; edit the list in Settings) |
| Caption | Hold **Short**, **Medium**, or **Hashtag pack**, then **Apply**. The **EXAMPLE** label stays visible. Hold and Apply do not export or post. |
| Share | **Share** copies the caption or opens a placeholder. Nothing is uploaded. |
| Track with Claude | **Track N clips with Claude** above the clip list → click the player's feet once in each clip → **Check spots** when it's done: `Y` if the ring is on the right player, or click the right one |
| Track the player | `T` → click their feet → video auto-advances → click again → `Esc` when done (`U` undoes) |
| Check it | ▶ Review on the clip — overlay preview plays live |
| Pick a preset | **Social presets** bar: hold **9:16 Vertical**, **1:1 Square**, or **16:9 Landscape** to preview the crop. **Apply** commits that shape for the next export. Hold and Apply do not post or share. |
| Export | `E` (or Export per clip, or **Export All**) writes an MP4 on this PC into `clips/YouTube/`, `clips/Reels/`, or `clips/Square/` in the shape you Applied. Exports queue up and run in the background — keep clipping; progress shows on each clip and in the top bar, and **Cancel** / ✕ stops one. Nothing is posted. |
| Reorder | ▲▼ on a clip (or `Alt+↑↓`) — sets the numbering used in export filenames |
| Compilation | **🎞 Compilation Builder** — all exported clips from every game, with the open game's clips on top and already checked: reorder with ▲▼, stitch |
| Transitions | builder dropdown: hard cut, crossfade, fade through black, slide, circle reveal (0.5 s) |
| Intro/Outro | builder cards: photo + kicker/title/subtitle text on a dark highlight card, 3.5 s each |

## Find Plays

You review about 25 short clips of draws and goals instead of scrubbing through the game. Each one
loops at 2× until you answer, and your answers are saved, so you can stop and come back. Plays you
already clipped by hand are left out. The plays come from two places:

1. **Veo's own tags**, when the game has them. The review is ready as soon as you open the game, and
   it uses no Claude. When you finish, **Find Missed Plays** asks Claude for a second look, and only
   plays Veo didn't tag are added.
2. **Claude**, for games without Veo tags. Press **Find Plays**.

### Veo tags

- They live in `projects/veo-tags/veo-tags.json`, which stays on this PC. To use them on another PC,
  copy that folder. New games need their tags read from Veo again.
- A game file is matched by its length and by the date in its name. If that isn't certain, no tags are used.
- **Measured** on four games against clips made by hand: 19 of 20 draw wins and 8 of 9 goals. The
  other goal was tagged as a shot.
- They do not cover steals or ground balls, or say which team scored.
- Check them on your own games with `node tools/plays-score.js --veo` (no Claude).

### Claude

Claude looks through the whole game and lists every draw and goal it sees.

- **What is sent:** small still pictures (one every 4 seconds), through the Claude Code login on
  this PC. The video itself stays here. Nothing is sent until you press **Find plays** in the dialog.
- **Needs:** [Claude Code](https://claude.com/claude-code) installed and signed in with a Claude
  subscription. It never uses an API key: keys on the PC are ignored, and a login that bills an API
  account is refused. Usage counts toward your plan's limits. One game uses roughly 100,000 to 140,000 tokens of your plan.
- **Measured** on four games against clips made by hand: 20 of 20 draw wins and 7 of 9 goals. Goal
  times can be about 10 seconds late, so review starts early; press `I` at the real start.
- **It does not** find steals or ground balls, or know which plays are your player's.
- Check it on your own games with `node tools/plays-score.js` (this uses Claude).

## Track with Claude

Click the player once per clip and Claude follows them, looking at a still every half second. Three
clips run at a time, usually 15 to 40 seconds each, and you can keep working. When Claude wasn't sure
it's the same player, the clip asks you to check that spot. A corrected click sends the clip back
with every click so far.

- Hidden at the start of the clip? Move with `←` `→` before you click. Any moment in the clip works.
- In manual tracking (`T`), press `A` after one or more clicks to let Claude do the rest.
- Set the jersey number in **Badge & Settings**. Claude uses it when it can read it.
- **What is sent:** still pictures from those clips, through your Claude Code login. The app asks once.
  A clip uses roughly 50,000 tokens of your plan (5,000 to 6,000 for each second of film).
- **Measured** on 39 clips tracked by hand, from one click each: the ring was on the player at 97% of
  2,554 checked moments, and 35 of 39 clips were right nearly throughout. The others lost the player
  in a crowd. When Claude said it was sure, it was right 98 to 99% of the time.
- Watch each clip once (**Review**) before you export. It can still be wrong without saying so.
- Check it on your own games with `node tools/assist-score.js` (this uses Claude).

## Social export presets

Preview a shape, then **Apply**. The dashed guide is only a preview until you Apply.
Export uses the applied preset and writes a file on this PC. GameReels does not post
or invent footage — every frame comes from the game video you already have.

- **9:16 Vertical** — 1080×1920, for lacrosse and soccer highlights on Instagram Reels,
  YouTube Shorts, and TikTok. The crop **auto-follows the tracked player** using the
  tracking anchors (with smooth camera-style panning); untracked clips center-crop.
  Files land in `clips/Reels/` with a ` [9x16]` suffix.
- **1:1 Square** — 1080×1080, for Instagram and Facebook feed posts. It follows the
  tracked player the same way. On 16:9 Veo film the square is the full frame height, so
  it pans side to side; when a source is taller than the square, the crop also pans
  vertically. Files land in `clips/Square/` with a ` [1x1]` suffix.
- **16:9 Landscape** — the full Veo frame, usually 1920×1080, for YouTube. No crop.
  Files land in `clips/YouTube/`.

In 9:16 or 1:1, a dashed guide shows what the crop will keep. **Drag the video left/right**
to shift it off the tracked player when the action is beside them (double-click to recenter;
the shift is saved per clip). Holding a preset does not export. Apply does not export.
Only Export, Export All, or `E` writes a file, and only in the shape you Applied.

- Exports encode on the **NVIDIA GPU (NVENC)** when there is one — about 1.8× faster than the
  CPU on this PC — and fall back to the CPU (libx264) automatically; the server prints which one
  it picked at startup. `set CC_ENCODER=cpu` before `npm start` forces the CPU.
- Vertical exports get a ` [9x16]` suffix and square ones ` [1x1]`; exports are sorted into
  `clips/YouTube/`, `clips/Reels/` or `clips/Square/` by format.
- Stitching same-format clips from the same encoder is lossless (GPU and CPU exports have
  different H.264 headers, so mixing them re-encodes); mixing formats re-encodes with padding (the
  builder warns you — usually keep one format per compilation). Picking a transition or
  adding intro/outro cards always re-encodes (that's what blends the frames).
- Intro/outro cards: check the box in the builder, pick a photo, fill in the text
  (use `|` in the title for a line break). The card matches the compilation's shape —
  16:9 gets the left text panel, 9:16 and 1:1 get the bottom-third layout. Text is remembered;
  re-pick the photo each session.

Everything autosaves per game into `projects/` — close the browser, come back later,
your clips and tracking are still there. The previous save is kept as `.json.bak`, and a damaged
project file is restored from it automatically.

The server only answers on this PC (`127.0.0.1`) and only plays videos from `games/`, so other
devices on your network can't reach it.

## Tracking tips

- **Leave spacing at 15 frames (~0.5 s).** Measured on 39 real clips: the spline through
  15-frame clicks lands within ~3 px (p95 ≈ 10 px) of 5-frame clicks — the badge ring is ~90 px
  wide, so it's visually identical at a third of the clicks. Use **30 frames (~1 s)** on straight
  runs (≈5× fewer clicks, p95 ≈ 15 px); drop to **10** only for dodges and draw scrambles.
  Check your own footage anytime: `node tools/spacing-report.js`.
- Click the player's **feet** — the circle sits there and the name badge hangs just below it.
- If the player is briefly hidden behind someone else, press `→` to skip ahead without clicking.

## Folders

- `games/` — put full-game video files here
- `clips/YouTube/`, `clips/Reels/` and `clips/Square/` — exported clips by format; stitched compilations land in `clips/`
- `projects/` — autosaved work (one JSON per game; safe to back up)

## Health check

`node test-captions.js` checks the three EXAMPLE presets, Hold versus Apply, and the share-intent placeholder (no server).
`node test-gates.js` checks that `invent_upload`, `auto_post`, and `share_external` stay **403** (it starts the server if needed).
`node test-presets.js` checks preset labels, crop math, and Hold/Apply (no server needed).
`node test-picks.js` checks which clips the Compilation Builder starts with (no server needed).
`node test-claude.js` checks that Claude calls run on a subscription login only (no server, no usage).
`node test-plays.js` checks the play finder with a stand-in for Claude (no server, no usage).
`node test-veo.js` checks Veo tags: matching games, clip windows, merging with a Claude scan (no server, no usage).
`node test-assist.js` drives tracking with Claude end to end with a stand-in for Claude (starts its own server).
`node test-review.js` drives the play review screen (server running; not at the same time as `test-ui.js`).
`node test-export.js` (with the server running) round-trips a tracked export,
a plain cut, a 9:16 export, a 1:1 export, a caption sidecar, and a stitch against a synthetic test video;
`node test-ui.js` drives the real UI with Playwright, including preset hold and Apply, caption hold and Apply, and the share sheet.
Exports land in `clips/` or `clips/_test/` — `_test` is hidden from the Compilation
Builder — and the tests delete them when they finish.
