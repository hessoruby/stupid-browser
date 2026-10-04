# Stupid Browser

A real desktop browser built with Electron's Chromium engine, strict TypeScript and a small vanilla HTML/CSS interface. Original black-and-white pixel icons, sharp controls and a keyboard-first workflow. Linux, especially Arch Linux, is the primary target.

The original internal `pixel://` URLs remain supported. The application is called **Stupid Browser** and the Fish launch command is **`sb`**.

[Download the testing preview](https://www.hessoruby.in/stupid-browser): Linux AppImage/tar.gz and Windows portable ZIP. The [release files and checksums](https://github.com/hessoruby/stupid-browser-downloads/releases/tag/v0.1.1-preview.20261004.1) are hosted separately from the source repository. Builds are unsigned; native Windows execution and installer validation remain pending. See [release security](docs/RELEASE_SECURITY.md).

## Screenshots

| New tab | Recording mode |
| --- | --- |
| ![STUPID BROWSER new tab](docs/screenshots/new-tab.png) | ![Current-tab recording](docs/screenshots/recording.png) |

| Downloads | Settings |
| --- | --- |
| ![Downloads and completed video](docs/screenshots/downloads.png) | ![STUPID BROWSER settings](docs/screenshots/settings.png) |

## Requirements

- Linux x86_64 with a graphical X11 or Wayland session.
- Node.js 22.12 or newer and npm for development. Installed release binaries bundle their runtime.
- A functioning Chromium sandbox: user namespaces must be available, or the distribution must correctly configure Chromium's sandbox helper.
- On Arch: GTK, NSS, ALSA, system printing libraries and graphics drivers. For Wayland screen sharing, install the portal backend for your desktop.

```bash
sudo pacman -S --needed nodejs npm gtk3 nss alsa-lib libxss libxtst cups fuse2 xdg-utils desktop-file-utils
sudo pacman -S --needed xdg-desktop-portal xdg-desktop-portal-hyprland
```

## Development

Clone your repository and enter the browser directory:

```bash
git clone https://github.com/hessoruby/stupid-browser.git
cd stupid-browser
npm install
npm run dev
```

`dev` compiles and launches the actual Chromium browser. It does not use a remote development server or require a frontend framework. Rebuild/restart after source changes.

```bash
npm run typecheck
npm test
npm run test:e2e
npm run build
npm start
```

The end-to-end tests launch the real Electron application with a temporary profile and a local website fixture. Sandbox and certificate validation stay enabled. Tests must run inside a graphical session. Do not run the browser as root.

## Production build and installation

```bash
npm run pack
npm run dist
npm run install:local
```

The local installer registers an application icon, a user desktop entry and a launcher under `~/.local/bin`. It uses the unpacked production build if present; otherwise it uses the built development application. Keep the project/build directory in place, since the launcher points to it. It also installs an autoloading Fish function:

```fish
sb
sb https://github.com
sb http://localhost:3000
```

For Bash or another shell:

```bash
~/.local/bin/stupid-browser https://github.com
stupid-browser https://github.com
```

Run the AppImage directly:

```bash
chmod +x release/Stupid-Browser-0.1.1-x86_64.AppImage
./release/Stupid-Browser-0.1.1-x86_64.AppImage https://github.com
```

If FUSE is unavailable:

```bash
./release/Stupid-Browser-0.1.1-x86_64.AppImage --appimage-extract
./squashfs-root/AppRun https://github.com
```

The tar.gz contains the portable application directory. Extract it and run its `stupid-browser` executable. There are no bundled `.deb` or `.rpm` targets in this release.

## Windows build

Build a portable Windows ZIP from Linux, macOS, or Windows:

```bash
npm run pack:win
```

The ZIP is written to `release/Stupid-Browser-0.1.1-x64.zip`. On Windows, extract it and run `stupid-browser.exe`.

For the optional graphical installer, use Windows or a Linux machine with Wine:

```bash
npm run dist:win
```

This produces an NSIS installer and a portable ZIP. The installer registers the application shortcuts; choosing it as the default browser remains an explicit Windows user action.

## Default browser

Installing the desktop entry does **not** change your default browser. In Settings, press **SET AS DEFAULT BROWSER**. The application uses `xdg-settings` and `xdg-mime` for HTTP, HTTPS and HTML.

You can make the same explicit choice from a terminal:

```bash
xdg-settings set default-web-browser stupid-browser.desktop
xdg-mime default stupid-browser.desktop x-scheme-handler/http
xdg-mime default stupid-browser.desktop x-scheme-handler/https
xdg-mime default stupid-browser.desktop text/html
xdg-settings get default-web-browser
```

External URLs open a tab in an existing normal window. If only private windows exist, an external launch creates a normal window. The application uses a single-instance lock.

## Features

- Native ad/tracker blocking with EasyList and EasyPrivacy, BALANCED/STRICT/OFF modes, a toolbar shield, per-site exceptions and cached filter updates. Private/temp exceptions remain temporary. Details: [blocker documentation](docs/BLOCKER.md).
- Permanent named profiles with password-checked deletion. A locally configured startup lock opens a white masked password screen and exits after three failed attempts. The passcode hash lives only in local user data; it is never distributed with the application. Profile files are not encrypted at rest.
- Separate sandboxed Chromium web contents per tab; multiple normal/private windows.
- Back, forward, reload, hard reload, stop, home and URL/search navigation.
- Tabs: close, duplicate, pin, mute, reopen, reorder with drag/drop or tab context menu, middle-click close and background links.
- Omnibox suggestions from history and bookmarks; Google, DuckDuckGo, Bing and custom search.
- New-tab search, editable/reorderable shortcuts.
- Persistent bookmarks and folders through the manager and Ctrl+D. The bookmark bar and address-bar bookmark button are intentionally hidden.
- Searchable history, selected/single-entry deletion and browsing-data controls.
- Real downloads with progress, transfer rate, pause/resume where supported, cancellation, retry, open and reveal.
- Chromium find, fullscreen, per-host zoom, DevTools, page source, saving and printing.
- Origin-bound permission prompts, separate microphone/camera choices and screen/window selection where supported by the platform.
- Safe popup handling and confirmation for supported external app protocols (`mailto`, `tel`, `steam`, `discord`).
- Persistent Chromium cookies, localStorage, IndexedDB and service workers; session restore including window bounds, pinned tabs and active ordering.
- Original monochrome icons, readable focus states and accessible control labels.

## Internal pages

`pixel://newtab`, `pixel://settings`, `pixel://history`, `pixel://downloads`, `pixel://bookmarks`, `pixel://about`, `pixel://profiles`.

These routes render locally inside the trusted browser shell. Remote websites never load into the privileged UI renderer. There is no Node or browser-control preload on website contents.

## Keyboard shortcuts

| Keys                      | Action                                                  |
| ------------------------- | ------------------------------------------------------- |
| Ctrl+L                    | Focus and select the address bar                        |
| Ctrl+T / Ctrl+W           | New / close tab                                         |
| Ctrl+Shift+T              | Reopen closed tab                                       |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab                                     |
| Ctrl+1–8 / Ctrl+9         | Numbered tab / last tab                                 |
| Ctrl+N / Ctrl+Shift+N     | Normal / private window                                 |
| Alt+Left / Alt+Right      | Back / forward                                          |
| Ctrl+R / F5               | Reload                                                  |
| Ctrl+Shift+R / Shift+F5   | Hard reload                                             |
| Ctrl+D                    | Toggle bookmark                                         |
| Ctrl+H / Ctrl+J           | History / downloads                                     |
| Ctrl+F                    | Find in page; Enter / Shift+Enter moves between results |
| Ctrl+P                    | System print dialog                                     |
| Ctrl++ / Ctrl+- / Ctrl+0  | Zoom in / out / reset                                   |
| Ctrl+Shift+I / F12        | Developer tools                                         |
| F11                       | Toggle fullscreen                                       |
| Escape                    | Close find, exit fullscreen or stop loading             |

## Architecture and data

See the [security model](docs/SECURITY_MODEL.md) for trust boundaries, profile access controls and privacy limits, and [release security](docs/RELEASE_SECURITY.md) for packaging and distribution requirements.

`src/main/` owns native windows, tab views, sessions, persistence, downloads, permissions, Linux registration and IPC. `src/preload/` exposes only a typed browser action bridge to the trusted UI. `src/renderer/` owns the chrome and local page modules. `src/shared/` defines the contract, URL policy and IPC validators. `scripts/` contains build, installation, packaging support and runtime verification. `assets/` contains the original artwork and desktop template.

The new-tab page uses the supplied monochrome illustration from `src/renderer/stupid-browser-newtab.png`. The build serves it through the trusted `pixel-app://ui` protocol, so it remains local and is included in packaged builds.

Normal website data is stored in Chromium's `persist:pixel-web` session inside Electron's user-data directory. Browser-owned JSON files live under the `browser/` subdirectory, written atomically with debouncing and restrictive file permissions. History is bounded to 10,000 URLs. Corrupt files are backed up rather than silently discarded.

Private windows share an ephemeral session until the last private window closes. Their visits, session restore entries, permission records and download metadata are not written to disk. Files downloaded and bookmarks explicitly created in private windows remain. Private mode does not anonymize network traffic.

## Limitations and maintenance

The toolbar's **Download Video** control discovers direct media and uses yt-dlp for YouTube and other supported video pages. Choose BEST AVAILABLE, a resolution or AUDIO ONLY, then DOWNLOAD. Use UPDATE HELPER to install/update the isolated helper without a terminal. On Windows x64, UPDATE HELPER downloads checksum-verified portable yt-dlp, Node.js and FFmpeg into your local application-data directory; Python and administrator access are not required. An internet connection is required for setup. Linux/macOS helper setup requires Python 3.10+, Node.js 22+ and FFmpeg. Open Downloads with Ctrl+J for progress, Linux pause/resume, cancellation, retry, open and reveal. Separate video/audio streams are merged by FFmpeg without re-encoding, using MKV when merging is needed. Direct files retain their original bytes. Results expire when the page changes.

Install the optional video helper from this source checkout:

```bash
sudo pacman -S python nodejs ffmpeg
npm run video:setup
```

On Linux/macOS the setup command installs yt-dlp and its JavaScript extraction dependencies into an isolated environment under your platform application-data directory. Windows x64 uses pinned portable executables instead of a Python environment. Packaged builds discover that environment automatically; it is not bundled in the AppImage. A system yt-dlp installation is also supported. Repeat `npm run video:setup` to update the helper when sites change.

The helper works independently of your browser login and does not automatically export cookies. DRM, live streams, inaccessible/private videos, login requirements and site restrictions can prevent downloading; the error appears in the panel or Downloads page. Highest available quality means the formats accessible to the helper, not an upscale or a guarantee of every site's original master. Up to two scans and three downloads run concurrently.

`npm run test:e2e` uses a temporary profile and real Electron windows. Run desktop automation scripts sequentially so they do not interfere with focus.

- Electron is not Google Chrome. Extensions, Chrome sync, built-in password management, Safe Browsing service integration and licensed Widevine DRM are not included. DRM streaming services may fail.
- Some authentication providers reject embedded browsers or require an approved browser/client. Cookie-based authentication works, but third-party account login policy cannot be bypassed safely.
- Geolocation needs an upstream location provider in Electron; allowing it does not guarantee a location result. Microphone/camera require working device drivers and system permissions.
- Screen sharing depends on the desktop portal. Linux system audio capture is not promised. Unsupported permission/device APIs fail closed.
- Interrupted downloads after a restart are marked interrupted and can be retried; byte-range continuation across process restarts is not implemented.
- HTTP 404 pages are displayed as the website supplied them. Connection, DNS, certificate and renderer failures have local error screens with Chromium's error code.
- Printing requires configured system printers. Custom title-bar behavior varies between window managers; native window resizing, minimizing and maximizing are retained.
- Session restore restores URLs, ordering, active tabs and pinned/muted state, rather than the full previous in-tab Chromium navigation stack.
- There is no automatic updater. Keep Electron current, review upstream security releases, rebuild, package and reinstall. Do not treat the custom interface as Chrome-equivalent security service coverage.

## Profiles

Click the profile icon or open `pixel://profiles`. Create a unique username (3–32 letters, numbers, dots, underscores or dashes) and password (at least six characters). A profile opens in its own process with separate cookies, localStorage, history, bookmarks, settings and session restore. Passwords are stored as salted scrypt hashes. The last authenticated profile stays selected across restart until logout; ordinary launch goes directly to its tabs, subject to the configured startup behavior. Logout clears its saved selection and requires its password on return. Invalid explicit launch tickets do not bypass profile selection. DELETE PROFILE requires that account's password and confirmation; the running profile must be closed first. The legacy Default profile retains existing data and cannot be deleted through this page.

When a startup passcode is locally configured, opening the application shows only a white screen and centered blinking cursor. Typing displays large literal `*` characters. Press Enter to unlock. Three incorrect attempts terminate the application. The passcode is stored only as a salted hash in local user data and is not supplied with a clone or packaged release. Named-profile passwords are separate from this startup gate.

Passwords control browser access; files are not encrypted against someone with access to your Linux account. Profiles are local accounts, without cloud synchronization or password recovery.

## Recording

Recording uses Chromium’s built-in video encoder when FFmpeg is unavailable. FFmpeg remains an optional encoder; install it on Arch with:

```bash
sudo pacman -S --needed ffmpeg
```

Click the scissors icon to record the entire current tab viewport. The button turns red while recording. Click it again to stop and save a WebM under `~/Recordings`. No desktop region picker is needed. The recording excludes browser chrome and other applications. Switching tabs stops and saves the current recording. Closing the tab or quitting normally also finalizes it. The Downloads page has an Open Recordings Folder button.

Recording captures video only at 15 fps. It records displayed pixels, including scrolling within the viewport, rather than the website video's original stream or the entire scrollable document at once. Resolution is fixed to the initial viewport; resizing scales subsequent frames into it. The built-in encoder limits output to 1920 × 1080 and cannot capture audio or defeat protected-media capture restrictions. FFmpeg and Chromium produce WebM video; some players report an unknown duration for Chromium’s streamed WebM files.

## Temp Tabs and tab sleep

Right-click a tab for **NEW TEMP TAB** or **MAKE TEMP TAB**. Each temporary tab has a separate in-memory Chromium session and a pixel flame indicator. Conversion reloads the current URL in the new session. Existing normal cookies are not copied. Temp visits are excluded from history, recently closed tabs and session recovery. Closing a Temp Tab clears its cookies, cache and storage. Downloads and explicitly saved bookmarks remain. Links opened from Temp Tabs create separate Temp Tabs; their `window.open()` call does not return a script-controllable child window.

Settings → Performance controls tab sleep, enabled after 30 minutes by default. Choose 15, 30, 60 minutes or NEVER. Right-click for **SLEEP TAB**, **WAKE TAB**, and **NEVER SLEEP THIS TAB**. Sleeping destroys the tab's web contents while preserving its session and tab metadata. Activation creates fresh contents, reloads the URL and restores mute, pin, zoom and scroll where practical. Wake reloads do not add a history visit.

Active and pinned tabs are excluded from automatic sleep. Media, transfers, permission prompts, capture permissions, fullscreen, DevTools, recording and detectable unsaved input also prevent sleep. Deadlines use one timer per eligible tab; blocked tabs retry after five minutes. Capture permission grants conservatively keep the page awake until navigation. Form detection cannot cover all custom editors or activity inside cross-origin frames; use NEVER SLEEP THIS TAB for work that must remain live. Sleeping loses the page's in-memory JavaScript state and navigation stack.

## Shortcut icons

Shortcut cards use Chromium favicon metadata first and a bounded local cache, with same-origin icon links and `/favicon.ico` as fallbacks. Fetches use a separate cookieless session with no referrer, timeouts and byte limits. The cache holds at most 128 origins and refreshes successful entries after seven days. Opening new tabs uses cached icons. Missing or broken images fall back to monochrome letter tiles.

The cards retain the pixel style at 100 × 90 pixels with 28-pixel icons. ADD opens a keyboard-accessible name/URL dialog; its URL can be a normal domain such as github.com. The three-dot menu provides edit, remove and open in new tab. Changing the URL refreshes the icon. Real favicons retain their original colors.

## Appearance and keyboard focus

Settings → Appearance → Beveled corners toggles angled corner cuts. Every new tab focuses the top address bar for immediate typing. The supplied wallpaper stays black and the narrower layout separates it from the search controls.

## Additional verification

```bash
npm run test:profiles
npm run test:recording
npm run test:recording:portable
npm run test:blocker:packaged
npm run test:tabs
npm run test:viewport
npm run test:focus
npm run test:stress
node scripts/favicons-smoke.mjs
npm run test:video -- --youtube
node scripts/youtube-browser-smoke.mjs
```

Recording automation captures a local fixture in its own tab and checks saved dimensions, pixel colors and complete video decoding.

The viewport suite checks background-page initialization, native popup adoption, Temp conversion and sleep/wake. The native focus check uses a dedicated Linux X11 display, Python 3 and system libX11/libXtst to verify actual keyboard delivery without Playwright or CDP. The bounded stress suite repeats tab creation, replacement, crash recovery and cleanup with disposable profiles. Run graphical suites sequentially; these checks do not establish long-duration or cross-platform reliability.

## Native benchmarks

Use an official Google Chrome or Google Chrome for Testing binary obtained from its publisher. The runner rejects a Chromium product label, uses disposable profiles and launches the packaged browser without Playwright or a debugging port:

```bash
npm run pack
SB_CHROME_BIN=/path/to/official/chrome
node --import tsx scripts/benchmark-native.mjs \
  --chrome "$SB_CHROME_BIN" \
  --stupid release/linux-unpacked/stupid-browser \
  --repetitions 5 --tabs 1,5,10,20 \
  --display-kind desktop \
  --output "$HOME/.local/state/stupid-browser-work/native-results.json"
```

Run in a graphical, non-root Linux session with a quiet desktop. Use `--display-kind xvfb` for a virtual display; the declaration and actual environment are retained. Raw trials include fixture readiness, process-tree RSS/PSS, CPU, sandbox evidence, failures and code/binary hashes. Reports also contain local paths and machine metadata; the example stores them outside the checkout. Protected or incomplete measurements stay unavailable. A fresh profile is not an OS-cold start, and a visible fixture is not proof of browser-UI startup or general web performance. Different browser versions, display setups and background workloads limit comparisons; no general performance winner is established.

## Troubleshooting

**Blank or absent window:** run `npm run dev` in a graphical user session and inspect terminal errors. Remove an inherited `ELECTRON_RUN_AS_NODE` environment variable. Verify the display variables and sandbox support. Never solve this by adding `--no-sandbox`.

**GPU/VA-API errors:** use Settings to disable hardware acceleration and restart if your drivers do not support it. A VA-API initialization failure can mean hardware video decoding is unavailable; software decoding may still work.

**AppImage fails to mount:** install `fuse2` on Arch or extract the AppImage as shown above.

**Default button fails:** run the local installer first, ensure `xdg-utils` is installed, and check the desktop entry. A minimal window manager may require desktop integration configuration.

**`sb` not found in Fish:** verify `~/.config/fish/functions/sb.fish` exists and run `functions sb`. Fish autoloads the function; it does not need a terminal restart.

**No screen-sharing sources:** install/start `xdg-desktop-portal` and the backend for your compositor, then restart the browser.

**Data problems:** inspect `.corrupt-*` backups under the user-data `browser/` directory. Do not delete the profile without backing it up if you need bookmarks or sessions.
