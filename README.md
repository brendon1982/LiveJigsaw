# Live Jigsaw

A browser jigsaw prototype built around live, self-running Phaser 4 scenes. Choose 40, 72, 144, 300, or 420 pieces, then choose square pieces or short or long rectangles in either orientation. Each puzzle draws the source into one shared texture.

The play area fills the window. Scroll the piece tray with the mouse wheel, scrollbar, or by dragging empty space. Drag the divider to make room for more columns. Drag the board to bring any puzzle corner to the center of the board viewport. The faint live image guides placement.

On a tablet, swipe vertically anywhere in the tray to scroll. Drag a piece to the right to pick it up. Drag the board with one finger to pan and pinch with two fingers to zoom.

Each source declares its maximum viewport for new puzzles. The shared texture matches the board dimensions, subject to the GPU texture limit. Existing 8-piece puzzles can still be resumed.

## Local development

Use Node.js 22.12 or newer and pnpm.

```sh
pnpm install
pnpm dev
```

Run `pnpm check` for type checking, `pnpm build` for the production build, and `pnpm preview` to serve that build locally.

Run `pnpm test` for fast puzzle-rule and geometry tests. Run `pnpm test:browser` with Google Chrome installed to verify scrolling, resizing, panning, and dragging. Set `LIVE_JIGSAW_BROWSER=msedge` to use Microsoft Edge.
The browser suite runs up to eight scenarios at once. Set `LIVE_JIGSAW_BROWSER_CONCURRENCY=1` for a serial run.

### Packaging for Windows x64

Use Node.js 22.13 or newer. From the repository root in PowerShell, install the workspace dependencies and provision the pinned Electron binary before packaging:

```powershell
pnpm install --frozen-lockfile
pnpm --filter @live-jigsaw/desktop exec install-electron
pnpm --filter @live-jigsaw/desktop package
& '.\desktop\out\Live Jigsaw-win32-x64\Live Jigsaw.exe'
```

Keep the whole `Live Jigsaw-win32-x64` folder with the executable. The unpacked game runs offline without a local server. Forge rebuilds and copies the shared Vite output; `pnpm dev`, `pnpm build`, and website deployment still work as before.

The desktop app saves progress in its Electron profile under `%APPDATA%\Live Jigsaw`. It uses the same save format as the website, but does not read or transfer browser saves. The game window is sandboxed and has no Node access.

After packaging, run `node --experimental-strip-types --test tests/electron-smoke.test.mjs` to exercise the actual executable with an isolated profile and networking disabled. The test opens static and animated puzzles, places a piece on a large board, and checks that progress survives a restart. It reports the WebGL renderer so you can confirm the run used a hardware GPU.

This milestone does not include an installer, signing, automatic updates, save import/export, or other platforms. Verify the artwork licenses allow offline redistribution before sharing the package publicly.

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
- [Play scene](src/ui/PlayPuzzleScene.ts) coordinates the board UI, piece tray, and the selected source.
- [Capture adapter](src/rendering/LivePuzzleCapture.ts) owns the source lifecycle and the shared Phaser texture.
- [Source catalog](src/puzzles/catalog.ts) lists the built-in scenes. Keep each scene, its artwork, and its assets in its own folder under `src/puzzles`. Export an entry with the scene and picker preview using the [source contract](src/puzzles/PuzzleSource.ts).
