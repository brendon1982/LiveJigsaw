# Jigsaws 4 My Wife

Jigsaws 4 My Wife is a jigsaw game for the web and Windows, with still artwork and animated scenes that keep moving as you put the pieces together.

I started making it for my wife and finally found a use for the game assets I’d bought over the years but never used. She loves jigsaws, and I love making games that never get released. It was a match made in heaven. When she asked for art styles I couldn’t find in my asset packs, I went out and bought more art. Somewhere along the way, I realized I had a game I could actually release.

## How to play

Choose 40, 72, 144, 300, or 420 pieces, then choose square pieces or short or long rectangles in either orientation.

The play area fills the window. Scroll the piece tray with the mouse wheel, scrollbar, or by dragging empty space. Drag the divider to make room for more columns. Drag the board to bring any puzzle corner to the center of the board viewport. The faint live image guides placement.

On a tablet, swipe vertically anywhere in the tray to scroll. Drag a piece to the right to pick it up. Drag the board with one finger to pan and pinch with two fingers to zoom.

Each puzzle renders its Phaser 4 source scene into a shared texture that matches the board dimensions, subject to the GPU texture limit. Each source declares its maximum viewport for new puzzles. Existing 8-piece puzzles can still be resumed.

## Local development

Use Node.js 22.12 or newer and pnpm.

```sh
pnpm install
pnpm dev
```

Run `pnpm check` for type checking, `pnpm build` for the production build, and `pnpm preview` to serve that build locally.

In `pnpm dev`, press `Ctrl+Shift+F` while playing to finish the current puzzle and preview the completion celebration. This records a normal completion in your local save.

Run `pnpm test` for fast puzzle-rule and geometry tests. Run `pnpm test:browser` with Google Chrome installed to verify scrolling, resizing, panning, and dragging. Set `JIGSAWS_4_MY_WIFE_BROWSER=msedge` to use Microsoft Edge.
The browser suite runs up to four scenarios at once. Set `JIGSAWS_4_MY_WIFE_BROWSER_CONCURRENCY=1` for a serial run.

### Packaging for Windows x64

Use Node.js 22.13 or newer. From the repository root in PowerShell, install the workspace dependencies and provision the pinned Electron binary before packaging:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @jigsaws-4-my-wife/desktop exec install-electron
pnpm build:electron
& '.\desktop\out\Jigsaws 4 My Wife-win32-x64\Jigsaws 4 My Wife.exe'
```

Keep the whole `Jigsaws 4 My Wife-win32-x64` folder with the executable. The unpacked game runs offline without a local server. Forge rebuilds and copies the shared Vite output; `pnpm dev`, `pnpm build`, and website deployment still work as before.

The desktop app saves to `%APPDATA%\Jigsaws 4 My Wife\Saves\save.json`. The website retains its existing `localStorage` saves; the desktop app does not import saves from the website or from unreleased Electron builds. The game window is sandboxed and has no Node access.

After packaging, run `node --experimental-strip-types --test tests/electron-smoke.test.mjs` to exercise the actual executable with an isolated profile and networking disabled. The test opens static and animated puzzles and verifies that progress survives an immediate normal quit and relaunch. It reports the WebGL renderer so you can confirm the run used a hardware GPU.

This milestone does not include an installer, signing, automatic updates, save import/export, or other platforms. Verify the artwork licenses allow offline redistribution before sharing the package publicly.

### App artwork

Use the [amber-on-plum vector artwork](public/jigsaws-4-my-wife-icon.svg) for print or arbitrary sizes, or the [1024 × 1024 PNG](branding/jigsaws-4-my-wife-icon-1024.png) for tools that need a raster image. The website uses the SVG as its favicon. To refresh the PNG and the Windows icon after editing the SVG, run `node scripts/generate-app-icons.mjs` with Chrome installed (or set `JIGSAWS_4_MY_WIFE_BROWSER=msedge` for Edge).

### Steam Auto-Cloud on Windows

In the app's [Steam Cloud settings](https://partner.steamgames.com/doc/features/cloud), add one Auto-Cloud root path:

| Field | Value |
| --- | --- |
| Root | `WinAppDataRoaming` |
| Subdirectory | `Jigsaws 4 My Wife/Saves` |
| Pattern | `save.json` |
| OS | Windows |
| Recursive | No |

Set **Number of Files** to `1` and **Byte Quota** to `8388608` (8 MiB, the desktop save size limit), with room for completion history. Do not sync Chromium storage, caches, or temporary files. Steam accounts using the same Windows user profile share the local save file; the game has no per-account slots.

The game saves locally during play, even offline or outside Steam, and waits for pending writes on normal quit. Steam handles cloud downloads before launch and uploads after exit when online. Offline progress stays on disk until Steam can sync it. The game does not sync during a session or merge conflicting saves; use Steam's conflict prompt to choose the copy to keep. Forced termination can lose pending changes.

#### Verify with a Steam test build

1. Set the rule on the test App ID and make the Windows build available to an entitled test account. If the app is already public, enable **cloud support for developers only** and use an account with a Developer Comp license before enabling sync for players.
2. On the first Windows environment, sign in to the test account, enable Steam Cloud, and open `steam://open/console`. Run `testappcloudpaths <AppID>` and `set_spew_level 4 4`. Launch from Steam, place a piece, and quit normally. Confirm the console resolves the path above and Steam uploads only `save.json`.
3. On a second Windows environment with a clean user profile, use the same Steam account and repeat the console setup. Launch from Steam and confirm Steam downloaded the file before the game opened and that Resume shows the first placement. Place another piece, quit, and confirm the new upload.
4. Relaunch through Steam on the first environment and confirm the second placement appears. Run `testappcloudpaths 0` and `set_spew_level 0 0` on both clients when done. Review the rule before publishing cloud support for players.

### Listing Unsplash artists

Run `pnpm --silent artists:unsplash` to print a sorted list of unique Unsplash profile URLs from the puzzle and landing artwork credits, one per line. The command reads the local catalogs and does not need internet access.

### Preparing sprite atlases

Run `pnpm atlas:prepare input.png input.xml path/to/output.xml` to prepare a Phaser `TextureAtlas` XML sheet. The tool writes `output.xml` and `output.png` together. It repeats each frame's edge pixels into a two-pixel gutter so linear filtering can sample the edge without picking up a neighboring sprite's colors. The XML still describes the original frame dimensions.

Check in the prepared PNG and XML alongside the puzzle that uses them. You can run the tool on an already prepared sheet because it reads each frame from the rectangles in the XML.

### Deploying from Windows to Linux

Install `rsync` in a WSL Linux distribution and on the server (on Ubuntu or Debian, `sudo apt install rsync`). From that WSL distribution, connect with `ssh paperriver@your-server` once and verify the server's host-key fingerprint before accepting it. The script uses WSL's SSH config and known hosts, not Windows' OpenSSH settings. For a custom port, configure a host alias in WSL's `~/.ssh/config` and pass that alias as `-SshTarget`. Use `-Distribution Ubuntu` if Ubuntu isn't your default WSL distribution.

The script defaults to account `paperriver` and directory `/home/www/livejigsaw`. Make sure this **dedicated game directory** is writable by the account, replace `your-server` with the hostname or IP address, and run from an interactive PowerShell window:

```powershell
.\scripts\deploy.ps1 -SshTarget your-server
.\scripts\deploy.ps1 -SshTarget your-server -Apply
```

Both commands build the site locally, then SSH prompts for your password if the server allows password authentication. The script does not store the password. The first command previews changes without writing to the server; `*deleting` lines show which remote entries would be removed. The second checks again, uploads new or changed files by checksum, and removes entries that aren't in `dist`. To override the defaults, pass `-SshTarget user@host` or `-RemoteDirectory /path/to/game`. **Don't target a shared web root or keep server-only files in this directory.** Serve the game at the URL root of its site.

## Reading the code

- [Domain](src/domain/Puzzle.ts) owns the board, piece outlines, drop rules, and completion.
- [Browsing UI](src/ui/browse) owns the landing screen, puzzle picker, cards, and catalog filters.
- [Play UI](src/ui/play) coordinates the board, piece tray, and selected source.
- [Shared controls](src/ui/components) and [dialogs](src/ui/dialogs) are reused across screens. [Settings](src/ui/settings) owns the in-game menu and artwork filter; [desktop UI](src/ui/desktop) handles the closing overlay.
- [Capture adapter](src/rendering/LivePuzzleCapture.ts) owns the source lifecycle and the shared Phaser texture.
- [Source catalog](src/puzzles/catalog.ts) lists the built-in scenes. Keep each scene, its artwork, and its assets in its own folder under `src/puzzles`. Export an entry with the scene and picker preview using the [source contract](src/puzzles/PuzzleSource.ts).
