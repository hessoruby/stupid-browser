# Browser audit and implementation roadmap

Date: 2026-10-03. Baseline: `873c93dd87a5276e94eac33678565d14d4d638b9`.

This is an existing working desktop browser, not a UI prototype. The audit covers tracked application code, dependencies, build scripts, tests and package configuration. Tests use disposable profiles. The everyday profile and system default-browser settings are excluded.

## Current architecture

| System | Implementation |
|---|---|
| Engine | Electron 44.5.1, Chromium 152.0.7977.130; pinned package, installed version and embedded binary version agree. |
| Startup | `src/main/main.ts` checks runtime options, selects an authenticated profile, enables sandboxing, obtains a single-instance lock, gates startup with the local passcode, then opens/restores windows. |
| Application | `src/main/application.ts` owns Chromium sessions, windows, stores, permissions, downloads, favicons, recordings and blocker. |
| UI | Vanilla TypeScript and DOM, bundled by esbuild. `src/renderer/browser.ts`, `chrome.ts` and `pages/` render the existing monochrome interface. No React dependency. |
| Trusted UI | `pixel-app://ui/index.html`, an ephemeral UI partition, a resource allowlist and restrictive CSP. `src/preload/preload.ts` exposes fixed actions and subscriptions. |
| IPC | `src/shared/types.ts`, `validation.ts` and `src/main/ipc/actions.ts`. Runtime checks bind requests to a live owning UI WebContents, its main frame and the exact local page. Websites receive no privileged preload. |
| Tabs | `src/main/tabs/tab.ts` uses `WebContentsView`, not deprecated BrowserView or webview. Each live tab has guest WebContents. Sleep destroys/recreates guests while retaining session identity. |
| Sessions | Persistent normal partition; shared ephemeral private-window partition; unique ephemeral Temp partition per tab. Private/Temp visits and sessions are excluded from persistent recovery. |
| Profiles | Separate process/data directory per named profile; scrypt authentication, one-use launch tickets, staged deletion. Profile and startup passwords are access gates, not disk encryption or a website-password vault. |
| Storage | Bounded, separately validated JSON collections; private filesystem modes, atomic rename/fsync, recovery copies and corruption quarantine. Chromium owns website storage. |
| Downloads | Native DownloadItem tracking and optional external yt-dlp/FFmpeg helpers; progress, speed, pause/resume/cancel/retry/open/reveal. |
| Recording | `src/main/recordings/manager.ts` owns preparation, file finalization and quit coordination; `tab-recorder.ts` owns native frame capture and the FFmpeg child. Current-tab recordings produce video-only WebM. |
| Permissions | Origin-scoped choices, separate camera/microphone decisions, private decisions in memory, capture/prompt cancellation. Hardware access defaults to denial. |
| Blocker | Indexed Ghostery engine, maintained lists, bounded worker compilation/cache, centralized network listener and restricted CSS cosmetics. |
| Build/package | Strict TypeScript, esbuild, electron-builder, ASAR and production fuses; Linux AppImage/tar and Windows NSIS/ZIP configuration. Windows runtime/signing is not established. |
| Tests | Node policy/storage tests and Playwright Electron smoke suites for workflows, isolation, profiles, blocker, recording, downloads and layout. No tracked CI workflow at the baseline. |

The existing internal route is `pixel://`. Future `stupid://` aliases can be considered without breaking saved links; Phase 1 does not rename routes or redesign pages.

## Before-change runtime baseline

`npm run typecheck` and all **49** unit tests passed before product edits.

The first `npm run test:e2e` failed capturing a screenshot on the compositor's normal Xwayland display. With a separate rootful Xwayland display supplied through `DISPLAY` (the selected Ozone backend was not instrumented), **17 workflow groups passed**: actual navigation, history, Node isolation, storage, WebGL, back/forward, zoom/find, tabs, bookmarks, popups, uploads, IndexedDB/service workers, fixture media playback, native downloads, permissions, unsafe navigation, private isolation, fullscreen/DevTools and crash recovery. The next keyboard workflow timed out; this is recorded as a failed baseline, not complete success. Remaining groups did not run in that attempt. Follow-up results belong in the Phase 1 validation section.

These fixtures establish real Chromium behavior, not authenticated compatibility with every public website. Existing public-site scripts need network access; their previous results are not a fresh authenticated compatibility result.

## New findings at this baseline

| ID | Severity | Evidence and planned correction |
|---|---|---|
| P01 | HIGH privacy | No client-certificate selection handler. Electron can select the first matching local identity automatically. Explicitly deny automatic selection until a deliberate certificate-selection flow exists. |
| P02 | MEDIUM | Permission requests identify frames by URL and choose the first match. Duplicate-URL frames can leave a stale grant valid; fail closed when frame identity is ambiguous and bind screen capture to its supplied frame. |
| P03 | MEDIUM | Closing the last private window removes private Temp download records without cancelling their external jobs. Cancel visible-private work before metadata removal; preserve normal-window Temp behavior. |
| P04 | MEDIUM | Recording start awaits filesystem operations after its cancellation check. Stop can remove the job before FFmpeg spawns, orphaning a waiting child. Preparation also starts without a recording ID: close/quit events can reach the renderer before it can stop that job, then late preparation can reserve a recorder or overwrite newer state. Bind preparation/reservation identity, cancel closing or shutting-down work in the main process, finalize pending files, and resolve quit coordination after cleanup. |
| P05 | MEDIUM | Blocker configuration captures exceptions before asynchronous compilation. Concurrent site changes can be overwritten. Commit against current preferences. |
| P06 | MEDIUM compatibility | SPA navigation drops the inserted CSS key. Turning blocking off can leave hiding CSS installed. Retain/remove styles with generation-aware lifecycle handling. |
| P07 | MEDIUM reliability | An external URL batch can exceed the 200-tab limit and throw out of an event handler. Bound processing and handle failure without crashing the application. |
| P08 | MEDIUM reliability | Sleep's asynchronous document snapshot has no navigation generation check. Reject stale snapshots rather than destroying a different document. |
| P09 | MEDIUM integrity | Failed saves retain dirty data but only surface warnings when another window opens; no bounded retry. Use the existing notice channel and bounded retries. |
| P10 | INFORMATIONAL performance | Whole-state IPC includes full library collections, and JSON/fsync runs synchronously on the main thread. Measure before redesigning persistence or introducing incremental state. |
| P11 | HIGH upstream advisory, build-only dependency | The final full dependency audit reports `http-cache-semantics` <=4.2.0 through the packager's download tooling. No patched upstream release is published; runtime-only audit is clear. Retain the tested packager rather than forcing an incompatible downloader override; document the exposure and follow-up. |

Findings come from source review and focused reproductions; production-code fixes require regression evidence. Existing fixed findings remain in [SECURITY-AUDIT.md](SECURITY-AUDIT.md).

## Benchmark baseline

At the original Phase 1 checkpoint, Google Chrome was absent from PATH, installed package discovery and its usual Linux installation path. Phase 2 subsequently obtained official Chrome for Testing in a separate engineering cache; no system/default installation changed.

The existing blocker benchmark was run against the unmodified built baseline on this machine. Raw measurements and metadata are in [phase1-baseline.json](../benchmarks/phase1-baseline.json). Warm-start medians: blocker OFF **433 ms**, BALANCED **437 ms**, three samples each. Request-matching p50/p95/p99: **3.83/7.88/14.32 microseconds**. These measure this machine under its current desktop load, not a Chrome comparison.

The disposable benchmark profile has no configured passcode; human entry time is not measured. The script's first sample called `cold` means a fresh profile, not a flushed OS cache. Memory is an immediate Electron process snapshot, not stabilized idle memory or proportional-set size. The local ad fixture deliberately delays one script by 200 ms. Its single page-load samples are not a general speed claim. Those Phase 1 samples did not measure Speedometer, CPU/GPU utilization, 5/10/20-tab memory, true cold start, installer size or Chrome. The completed native Phase 2 fixture comparison is documented separately in [CHROME_COMPARISON.md](CHROME_COMPARISON.md).

## Incremental phases and exact module seams

Phase 1 remains complete. The requested startup/profile correction is committed as `3a10c17`: 48px bold literal stars and durable authenticated profile selection until logout, with the startup gate preserved. At the startup/profile and Phase 2 tooling checkpoint, profile, gate, normal restart/logout and persistent-cookie isolation checks passed, as did eight installed-archive production checks, typecheck/build, 121 unit tests, 22 real-desktop workflow groups, 12 security groups, six tab groups, ten blocker groups, recording, video/progress, profiles/lock and 30 internal-page layouts plus blocker bounds. These updates do not implement a website-password vault or change the browser's main appearance. The later Phase 3 checkpoint is recorded below.

Phase 2 native tooling is implemented and its eight-case pilot passed. Earlier pilot failures remain in `benchmarks/`; their causes and measurement limits are recorded in [CHROME_COMPARISON.md](CHROME_COMPARISON.md). The repeated baseline is complete: 80 measured and 40 priming launches passed with verified sandbox evidence, on clean source commit `a6f7874`. Each of the 16 cases has five readiness/memory observations; 73 of 80 measured CPU totals were complete, with unavailable readings preserved. Raw evidence is [phase2-native-baseline-20261003.json](../benchmarks/phase2-native-baseline-20261003.json). No dependency versions or licenses changed. Its zero-sized background viewports motivated the narrow Phase 3 geometry/focus checkpoint below; the UI remains frozen.

Each phase ends with build, disposable-profile runtime tests, regressions fixed, documentation and a commit. Performance claims require raw repeated measurements. Later phases are proposals, not implemented capabilities.

| Phase | Work | Existing files / new module seams |
|---|---|---|
| 1 | Audit, preserve security baseline, fix concrete lifecycle/privacy defects, regression tests | `main.ts`, `application.ts`, `permissions/manager.ts`, `downloads/manager.ts`, `recordings/manager.ts`, `recordings/tab-recorder.ts`, `blocker/manager.ts`, `tabs/tab.ts`, `storage/store.ts`; corresponding tests and smoke scripts. Recording preparation/close/quit ownership is covered by `tests/recording-manager-lifecycle.test.ts`, with native cancellation/finalization cases in `tests/recorder-lifecycle.test.ts`. No renderer/style changes. |
| 2 | Reproducible same-machine Chrome baseline | `scripts/benchmark-native.mjs`, `scripts/bench/`, benchmark tests, `benchmarks/`, `docs/CHROME_COMPARISON.md`. Native launches, disposable profiles, seeded repeated trials, process identity/sandbox checks, medians and raw failures. Official Chrome for Testing is available separately from the project. |
| 3 | Recovery and stability | `tabs/tab.ts`, `windows/browser-window.ts`, `storage/files.ts`, `store.ts`, downloads and lifecycle tests; sustained crash/restart/save-failure tests. |
| 4 | Secure local credential vault | New `main/passwords/`; OS-provider capability checks, exact-origin credential matching, narrowly scoped IPC and internal page. Linux `basic_text` must not be accepted as protected vault storage. Design an isolated form bridge before autofill. |
| 5 | Separately reviewed autofill/generator | Isolated form controller and credential-service boundary; exact top/frame/form origins, gestures and malicious-form tests. No privileged remote preload or blanket credential IPC. |
| 6 | Supported extensions | New `main/extensions/`, profile metadata, persistent-session attachment in `application.ts`, narrowly scoped URL policy and internal page. Audit the interaction with the existing webRequest listener. See [EXTENSION_COMPATIBILITY.md](EXTENSION_COMPATIBILITY.md). |
| 7 | Malicious-site protection | New `main/safe-browsing/`, navigation/redirect/download gates and warning page. Provider terms, freshness, privacy and credentials must be decided first; blocker malware lists are not a full reputation service. |
| 8 | Configuration foundation | Schema/versioned configuration, settings and command registries; safe migration/import/reset, with core security boundaries excluded from customization. |
| 9 | Themes/CSS/layout | Theme/layout/shortcut managers and Safe Mode; retain simple defaults and keep styling separate from website privileges. |
| 10 | Permission-based browser mods | Versioned mod API and isolated execution; no implicit filesystem, shell, vault or arbitrary IPC grants. |
| 11 | Measured startup/memory optimization | `main.ts`, `application.ts`, `tabs/`, state dispatch and persistence. Profile startup and resident memory before deferring initialization or changing serialization. Preserve sandbox and Site Isolation. |
| 12 | Optional encrypted sync | New `main/sync/`, versioned data/conflicts/deletion handling; own or self-hosted backend and explicit consent. No Google private Chrome Sync APIs. Password sync requires separately reviewed end-to-end encryption and recovery. |
| 13 | Secure releases/updates | Platform-specific updater, signing, integrity, anti-downgrade and rollback design; CI, provenance, SBOM and release checklist. No arbitrary unsigned code execution. |
| 14 | Lawful DRM investigation | New `main/media/` provider/capability diagnostics and packaging adapter only after licensed vendor/runtime selection. No Chrome-extracted CDMs. Protected playback must actually pass before declaring support. |
| 15 | Cross-platform hardening | Dedicated Windows/macOS installers, signing, key storage, media, permissions, profiles, default-browser and update validation. Linux evidence is insufficient for these platforms. |
| 16 | Compatibility and competitive loop | Extend disposable capability fixtures plus opt-in real-site matrix; authenticated flows require test accounts. Repeat measured comparisons and retain earlier results. |

This table follows the latest sixteen-phase master roadmap. Phase 1 and the initial Phase 2 native baseline are complete. The narrow Phase 3 checkpoint below does not complete the broader recovery/stability roadmap; later rows remain proposals. Secure updates remain a release prerequisite. The existing MIT license is unchanged; public-repository/community-policy work and any license change need an explicit licensing decision rather than an automatic rewrite.

## Chrome gaps and legitimate limits

Password storage, extensions, sync, reputation protection, a signed automatic update channel and licensed Widevine playback are **absent**, rather than broken controls to toggle. Chrome also has security operations, Safe Browsing infrastructure and extensive compatibility/fuzzing coverage that this project does not inherit from Electron.

Electron supports a subset of extension APIs and only unpacked extensions in persistent sessions; full Chrome Web Store parity is not established. `safeStorage` depends on the platform's key provider. Stock Electron has no documented turnkey Widevine distribution path; [Google's prerequisites](https://developers.google.com/widevine/drm/overview) and [Castlabs ECS](https://github.com/castlabs/electron-releases) require licensing/runtime/signing review. Electron's built-in updater does not cover Linux. These constraints need designs and tests, not placeholder UI.

## Phase 1 validation

P01-P09 are fixed with regression coverage. P10 is a measured-optimization follow-up; Phase 1 does not introduce a persistence rewrite. P11 remains an upstream build-tool limitation described below. No renderer, preload, artwork, typography, styles or toolbar layouts changed.

| Verification | Result |
|---|---|
| `npm run typecheck` | Passed. |
| `npm test` | **85 passed**, zero failed, skipped or cancelled. Baseline was 49. |
| `npm run build` | Passed. |
| `npm run test:e2e` | **22 workflow groups passed** on the desktop display, including actual WebGL, media, uploads, downloads, keyboard focus, crash recovery and restart. |
| `npm run test:security` | **12 groups passed**, including sandbox/IPC, popup OAuth opener, TLS rejection and normal/private/Temp storage isolation. |
| `npm run test:tabs` | **6 groups passed** for Temp conversion, cleanup, sleep/wake and shortcuts. |
| `npm run test:blocker` | **10 groups passed**; live remote list updating was not enabled in this run. |
| `npm run test:profiles`, `test:lock` | Passed; lock suite covers three groups. Disposable profiles only. |
| `npm run test:recording` | Passed after the final close guard: current-tab viewport/pixels, recording state, playable saved output and quit finalization. Output was VP9 WebM, 900×536, 2.4 seconds. |
| `npm run test:video`, `test:video-progress` | Passed actual local helper merging and native download progress/bytes/Referer tests. This does not establish every site's extraction support. |
| `npm run test:layout` | **30 page layouts and blocker panel at six widths passed**, 320-1920px. Large and narrow New Tab screenshots were visually inspected. |
| Linux unpacked package | Built with electron-builder; `scripts/production-smoke.mjs` passed **8 checks**, ASAR resource allowlist, hardened fuses and strict filter-worker loading. |
| Dependency audit | Runtime dependencies: **0 reported advisories**. Full graph: **8 HIGH paths to one unpatched build-only advisory**, not eight independent browser flaws. |
| Syntax, diff and repository checks | Script syntax and `git diff --check` passed. Targeted private-key/token patterns found no matches in application code, scripts, tests and engineering documents. This is not an exhaustive secret-detection guarantee. |

Final unit/build/package logs and runtime JSON/screenshots are in ignored `test-results/`. Packaged output is in ignored `release/phase1-security/`; test profiles and logs are not included in the ASAR or commit. Automated tests did not use the everyday profile, change the default browser or access the real client-certificate store.

The final virtual-display workflow attempt passed two groups then failed its WebGL assertion because Chromium blocklisted WebGL on that display. The same suite passed all 22 groups on the real desktop display without GPU/security bypass flags. Initial screenshot and hardcoded-tab-count failures are retained as failed attempts; the count checks now use the actual prior tab count. Deliberately invalid TLS and obstructed persistence tests emitted `ERR_CERT_AUTHORITY_INVALID` and `EISDIR` as expected. They were not hidden.

Thirteen public landing URLs were exercised with disposable data: Google, YouTube, GitHub, Reddit, Wikipedia, Gmail, Google Docs, Discord, WhatsApp, Spotify, Twitch, ChatGPT and Vercel. No browser load error remained at the deadline. Reddit returned a challenge page; Gmail returned its public marketing page; Docs returned sign-in; WhatsApp's QR interface was not verified. No authenticated account flow, protected playback or full public-site compatibility claim follows from these results.

The full audit advisory is [GHSA-ch52-4w7c-c8xp](https://github.com/advisories/GHSA-ch52-4w7c-c8xp), affecting the packager's `http-cache-semantics` 4.2.0 through `cacheable-request`, `got` and `@electron/get`. Upstream lists no patched version and the registry's latest remains 4.2.0. Overriding `@electron/get` to 5 would change downloader options/proxy behavior and is not a verified compatible fix. The inspected build configuration does not enable Got's shared HTTP response cache; the separate downloaded-artifact cache is not that mechanism. No vulnerable shared-cache path is configured in this default flow. The runtime package excludes build-tool dependencies. The tested Electron and electron-builder pins remain intentionally unchanged pending a compatible upstream remedy.

Not run or established by Phase 1: Google Chrome comparison (the later Phase 2 Chrome for Testing fixture baseline is linked above), Speedometer, true OS-cold startup, long-duration stress/fuzzing, Windows/macOS execution/signing, real mutual-TLS identity selection, authenticated public accounts, extensions, a credential vault, encrypted sync, Safe Browsing service, licensed Widevine and a signed update channel. The exact future modules and prerequisites remain in the phase table above.

## Phase 3 geometry/focus and bounded lifecycle checkpoint, 2026-10-03

The historical Phase 2 run recorded 320 of 360 STUPID completed-load page beacons with a 0×0 viewport: all background pages in the measured five/ten/twenty-tab cases. Chrome for Testing recorded none. Those 80 measured trials and their timings/memory remain the unchanged pre-fix baseline. A separate native keyboard reproduction also found background-popup focus theft in both that baseline and the initial geometry-only build.

`src/main/windows/browser-window.ts` now attaches and sizes new, adopted-popup and Temp replacement views before navigation or adoption returns. `src/main/tabs/tab.ts` follows the same ordering on wake. Layout updates all live view rectangles before applying visibility; existing hidden remote views remain hidden. Background creation/replacement/wake restores only the previously focused UI or active attached guest of the same live, still-focused owner. It never focuses another BrowserWindow.

Guest creation and popup overrides set `focusOnNavigation: false` before native popup creation. Electron documents this [WebPreferences option](https://www.electronjs.org/docs/latest/api/structures/web-preferences); its [44.5.1 navigation implementation](https://github.com/electron/electron/blob/v44.5.1/shell/browser/api/electron_api_web_contents.cc#L2351-L2373) otherwise applies initial focus to adopted top-level contents at commit. Foreground activation and address-bar submission retain their explicit guest-focus paths. Renderer, preload, artwork, typography, styles, toolbar layout, session partitioning and security protections are unchanged.

| Checkpoint verification | Result |
|---|---|
| `npm run typecheck`, `npm run build`, `npm test` | Passed; **134 unit tests**. Focused geometry tests cover attachment/bounds/navigation ordering, unchanged visibility, foreground activation, owner/lifetime guards and failure-path focus restoration. |
| `npm run test:viewport` | **8 groups passed**: first-script startup/background initialization, a widget that rejects zero-width initialization, inactive Temp replacement, hidden bounds on resize, background sleep/wake, native popup adoption and session restore. |
| `npm run test:focus` | Passed native Linux X11 keyboard delivery without Playwright or CDP: the original input retained focus and received the next character; the background popup initialized with a nonzero viewport and remained hidden and unfocused. |
| `npm run test:stress` | **4 groups passed**: 60 background guests across three cycles, 12 sleep/wake replacements, one isolated Temp renderer crash/reload with retained session storage, exact retired WebContents/view cleanup, and normal shutdown/restart restoring only normal tabs. |
| Resumed runtime regressions | **22 E2E groups** on real X11, **12 security**, **6 tab**, **10 blocker**, **3 lock** groups; recording, profiles, video and video-progress passed. Layout passed **30 internal-page cases plus blocker bounds at six widths**. |
| Linux package and production smoke | Rebuilt at `release/phase3-stability/linux-unpacked`; **8 checks passed**. Log: `test-results/phase3-resume-production.log`. Earlier package results above remain historical. |

Raw checkpoint evidence is in ignored `test-results/background-viewport/results.json`, `native-focus.json` in that directory, and `test-results/lifecycle-stress-results.json`; logs/screenshots and disposable profiles are excluded from distribution. Both stress shutdowns used `app.quit`, exited with code 0 and no signal, and needed no forced cleanup. The report has no page or cleanup errors and records disposable-profile removal; it does not assert exit of every OS descendant process. The viewport suite records Playwright's emulated DOM focus/visibility separately from native view geometry; the independent native keyboard test supplies the focus evidence. A hidden renderer can retain its previous size after a later resize until activation even though its native bounds are current.

Failed stress attempts remain in `test-results/lifecycle-stress-first-failure.json` and `lifecycle-stress-injection-diagnostic.json`. Calling `forcefullyCrashRenderer()` did not produce the required crash event for this fixture, so those attempts are not counted as recovery success. The corrected fixture checks the exact guest, unique owned renderer PID and start time before sending SIGKILL, observes the actual `render-process-gone` event and recoverable error, then reloads and verifies Temp storage. The final guard also verifies a live `/proc` ancestry chain from the target to the test Electron root with PID/start-time identity rereads before signaling; its rerun passed all four groups, recorded in `test-results/phase3-resume-stress-final.log`. Normal restart uses a cookie with an explicit Max-Age so the fixture measures persistent storage rather than expecting a session cookie to survive ordinary shutdown. No production crash handling or cookie policy was changed for the test.

This is bounded Linux/disposable-profile evidence, not long-duration fuzzing, cross-platform reliability or completion of all Phase 3 recovery work. The corrected product has not rerun the repeated Chrome comparison; no new startup, memory or CPU win is claimed. Recommendation remains **TESTING READY**.

Recommendation: **TESTING READY**. The local fixes and regression evidence support controlled use and the next engineering phase; they do not establish Chrome parity or a guarantee against compromise.
