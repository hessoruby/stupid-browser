# Security model

STUPID BROWSER treats every website, frame, redirect, URL, title, favicon, download filename and stored string as untrusted. Chromium vulnerabilities and compromised remote renderers are within the risk model; a hostile process already controlling the user's OS account is outside the protection offered by local browser passwords.

## Trust boundaries

1. The main process owns filesystem access, sessions, permissions and external process launches.
2. The trusted local shell runs sandboxed with context isolation. Only its exact live main frame receives validated privileged IPC actions. Internal resources are explicitly allowlisted and served with CSP excluding inline scripts and eval.
3. Internet WebContentsViews have no privileged preload, no Node integration, sandboxing, context isolation and web security. Popups are adopted through the same guest boundary; websites cannot choose privileged WebPreferences.
4. Normal Chromium storage persists inside the selected profile. Private and individual Temp sessions are ephemeral and separate. Website storage remains Chromium-owned. Browser-owned private histories, permissions and session restore must not persist.
5. Native media helpers are argument-array subprocesses, not browser-renderer code. They are not OS-sandboxed and remain a separate supply-chain/media-parser risk.

## Controls to retain

- Global sandbox enablement and secure guest preferences; no security-disable flags for performance or compatibility.
- Exact UI IPC sender/frame/URL checks, runtime schema/action allowlists and bounded arguments.
- Parsed navigation/restore/external URL policy, restricted custom resources, no arbitrary file proxy.
- TLS validation with certificate errors rejected; no HTTP downgrade workaround.
- Origin-scoped camera and microphone decisions, prompt invalidation, hardware denial and isolated private decisions.
- Explicit external-protocol confirmation and process APIs with argument arrays.
- Safe download filename/destination reservations; downloaded content never executes automatically.
- Bounded collections, validated records, private filesystem modes, atomic writes, backups and corruption recovery.
- Sandboxed favicon decoding and bounded cache/resources.
- Restricted filter syntax, bounded worker compilation, no filter-provided JavaScript or privileged page bridge.
- Production ASAR/fuses, unsafe startup-option rejection and no remotely exposed debugging port.

## Phase 1 corrections

See [BROWSER_AUDIT.md](BROWSER_AUDIT.md) and [SECURITY-AUDIT.md](SECURITY-AUDIT.md) for evidence and validation. Automatic client-certificate disclosure must be explicitly rejected. Ambiguous frame requests must fail closed rather than persisting stale grants. Closing private browsing must cancel its orphanable external work. Recording, sleeping and blocker asynchronous operations must preserve identity and current state.

## Explicit limits

This is not a claim of Chrome-equivalent security. Chromium supplies renderer sandboxing, Site Isolation, TLS, web-platform origin rules and storage partitioning; Electron application code must preserve and complement them. Electron does not supply Chrome's full Safe Browsing, browser-update infrastructure, security operations or extension compatibility.

Startup/profile passwords gate app access; they do not encrypt Chromium cookies, history or the browser-owned stores against local-account access. A short passcode and per-process three-attempt policy do not establish brute-force-resistant disk protection. No website password vault exists yet. Linux protected credential storage must check the actual OS backend and reject `basic_text` for a future vault.

An authenticated profile remains selected across ordinary restart until explicit logout. This is a durable access session, not a fresh profile-password challenge at every launch. The configured browser startup gate still precedes all browser UI and internet tabs. Saved selection contains only a validated profile ID; missing, damaged or inconsistent primary/backup records fail closed. Explicit profile launches still require a one-use ticket and cannot fall back to remembered access when the ticket is invalid. Logout revokes that profile's pending tickets and clears its matching selection without overwriting a newer selection made by another profile process.

Private/Temp isolation cannot remove files explicitly downloaded by the user, defeat a hostile OS or guarantee anonymity from a website/network. Tests validate specified boundaries, not the absence of every vulnerability. The current release recommendation remains **TESTING READY** pending sustained reliability, release/update/signing work and broader real-account compatibility testing.

References: [Electron security](https://www.electronjs.org/docs/latest/tutorial/security), [sandbox](https://www.electronjs.org/docs/latest/tutorial/sandbox), [session](https://www.electronjs.org/docs/latest/api/session), [safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage), [client certificate selection](https://www.electronjs.org/docs/latest/api/app#event-select-client-certificate).
