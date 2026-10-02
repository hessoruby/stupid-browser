# STUPID BROWSER security audit

Date: 2026-10-02. Scope: the existing Electron browser after the security and reliability pass. The interface remains unchanged except for the requested video download progress rows.

## Threat model

Every website, frame, popup, redirect, title, favicon, download filename, external URL, and persisted string is untrusted. A renderer compromise must not provide Node.js, Electron, filesystem, OS commands, browser-owned stores, privileged IPC, another tab, or another session. Profile corruption, abrupt shutdown, stale native objects, and unbounded browser-owned data are also in scope. A malicious process already running as the same Linux user can replace application or profile files; profile passwords are not encryption against that attacker.

## Current security architecture

The trusted browser shell is served from `pixel-app://ui/index.html` in a nonpersistent UI session. Its preload exposes only a fixed action API. Every action is validated at runtime and checked against the owning window, top frame, exact trusted URL, and live WebContents. Internet WebContentsViews have no preload, no Node integration, context isolation, sandboxing, web security, and disabled webview support. Normal browsing uses a persistent Chromium partition; private windows use an ephemeral partition; each temporary tab receives its own ephemeral partition. Internal pages are kept in the trusted shell. Certificates fail closed. External protocols use parsed allowlists and an explicit confirmation. Linux process launches use argument arrays.

## Findings and fixes

| ID | Severity | Finding | Fix and evidence |
|---|---|---|---|
| S01 | HIGH | Temporary-tab zoom and video metadata could be persisted as normal data. | Temporary sessions now use isolated storage and ephemeral browser-owned metadata. Covered by `tests/security-store.test.ts` and the disposable runtime suite. |
| S02 | HIGH | IPC and permission requests needed stronger sender/frame/origin binding. | Structured IPC replies, exact trusted sender checks, typed allowlists, frame-bound permission decisions, independent camera/microphone decisions, and stale-request rejection. Covered by `tests/security-permissions.test.ts` and runtime popup/IPC/permission groups. |
| S03 | HIGH | Internal and external URL policy had inconsistent scheme and credential handling. | One parsed URL policy rejects credentials, controls, privileged schemes, traversal, unsafe restore URLs, and malformed blob origins. Covered by `tests/security-runtime.test.ts` and runtime navigation tests. |
| S04 | MEDIUM | Corrupt or interrupted persistence could lose valid browser state. | Bounded schemas, salvage of valid records, atomic mode-600 writes, fsync, recovery copies, quarantine, and bounded recovery files. Covered by `tests/security-store.test.ts` and `tests/security-profiles.test.ts`. |
| S05 | MEDIUM | Native download names and destinations accepted unsafe filesystem edge cases. | Path components are sanitized and bounded; reservations use exclusive creation; broken symlinks, collisions, traversal, and cleanup are covered by `tests/security-downloads.test.ts`. |
| S06 | MEDIUM | Hostile favicon bytes were decoded in the main process and cross-origin icon fetches were insufficiently constrained. | Container dimensions and sizes are checked; decoding runs in a sandboxed, no-Node WebContents; cached data is bounded; cross-origin supplied icons require HTTPS and public DNS endpoints. Runtime favicon checks pass for GitHub, YouTube, Reddit, itch.io, and Wikipedia. |
| S07 | MEDIUM | Renderer crashes and stale tab references could leave prompts, recording, uploads, or capture state active. | Crash and destruction handlers clear state, stop capture/recording, invalidate pending permissions, and preserve a recoverable tab error. Runtime crash and tab lifecycle groups pass. |
| S08 | MEDIUM | Production startup switches and debugging capabilities were not explicitly guarded. | Unsafe Chromium switches are rejected, implicit Electron file-access handling is removed, production debugging switches are denied, and compatible Electron fuses disable RunAsNode, Node options, Node inspect, file protocol extra privileges, and non-ASAR loading. |
| S09 | LOW | Browser-owned caches and collections could grow without practical limits. | History, shortcuts, bookmarks, downloads, favicon entries, permissions, closed tabs, windows, popups, live downloads, and helper scans have bounds. |
| S10 | INFORMATIONAL | Chromium/Electron does not provide Chrome’s Safe Browsing service, signed automatic updates, browser-wide fuzzing, or profile encryption by default. | Documented as a remaining limitation; no claim of Chrome-equivalent security is made. |

## Tests and evidence

Passed: `npm run typecheck`, `npm test` (36 tests), `npm run build`, `npm run test:security` (11 disposable-profile groups), `npm run test:e2e` (full existing workflow), `npm run test:tabs`, `npm run test:profiles`, `npm run test:recording`, `npm run test:video`, and the favicon smoke test. The security runtime suite covers Node/bridge isolation, workers and frames, IPC rejection, internal protocol traversal, popup privilege inheritance, external protocol confirmation, stored-XSS text rendering, permission origin isolation, normal/private/temp storage separation, temporary video downloads, TLS failure, and renderer crash cleanup.

The existing YouTube smoke test can fail when the live site does not expose an inspectable media page or network access changes. That is an external-site limitation, not a security bypass. The live public-sites suite is network-dependent and is not used as proof of security.

Destructive checks use disposable profiles and temporary download directories. No everyday profile, cookies, history, default-browser setting, or installed user data was cleared.

## Known limitations and recommendation

The video helper and FFmpeg are native child processes and are not an OS-level sandbox. Downloaded files are never executed automatically, but users can choose to open them. Linux profile files are protected by filesystem permissions rather than encrypted at rest. There is no signed auto-update channel or Safe Browsing backend. DNS can change after favicon resolution, so public-endpoint checks reduce but cannot eliminate a DNS rebinding race. Full account, DRM, compositor, and long-duration stress coverage remains outside the automated suite.

Security protections inherited from Chromium include site isolation, TLS validation, sandboxed renderer processes, permission prompts, storage partitioning, Web APIs, and media security. STUPID BROWSER adds trusted-shell separation, IPC validation, URL/navigation policy, session isolation, permission origin binding, download path safety, bounded persistence, crash cleanup, favicon isolation, production switch checks, and Linux launcher validation.

Recommendation: **TESTING READY**. The evidence supports continued development and controlled personal testing. It does not support claiming Chrome-level security or an unattended production distribution.

References: [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security), [Electron session API](https://www.electronjs.org/docs/latest/api/session), and [Electron fuses](https://www.electronjs.org/docs/latest/tutorial/fuses).
