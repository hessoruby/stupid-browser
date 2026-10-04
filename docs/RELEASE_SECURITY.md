# Release security

## Current preview distribution

The [download page](https://www.hessoruby.in/stupid-browser) links to preview binaries, notices and checksums in the separate public [release repository](https://github.com/hessoruby/stupid-browser-downloads/releases/tag/v0.1.0-preview.20261003.1). Personal profiles, credentials, test fixtures and logs are excluded from distribution.

Version 0.1.0 targets Linux x86_64 and Windows x64. The published files are a Linux AppImage, Linux tar.gz and Windows portable ZIP. These are unsigned testing previews. No signed automatic update channel, anti-downgrade system or native Windows/macOS release qualification is implemented. HTTPS hosting and published SHA-256 checksums provide transport and corruption checks; checksums on the same hosting account do not independently authenticate a compromised release.

## Package boundaries

The ASAR allowlist contains only `dist/`, `assets/`, `package.json` and the project's MIT `LICENSE`. Production smoke tests require that license and reject development source, maps, logs, environment files and browser data. Electron/Chromium notices accompany the application; bundled dependency licenses and immutable MPL source references remain in `assets/filters/`.

Production fuses disable RunAsNode, Node options environment injection, CLI inspection and extra file-protocol privileges, while requiring the application ASAR. Website sandboxing, context isolation, Node restrictions, TLS verification and navigation/IPC policy are unchanged. DevTools remain a local browser feature; remote debugging flags are rejected by production startup.

The 2026-10-04 dependency audit reports one HIGH advisory in development-only `http-cache-semantics` 4.2.0, used by electron-builder's download tooling. [GHSA-ch52-4w7c-c8xp](https://github.com/advisories/GHSA-ch52-4w7c-c8xp) concerns cached-response disclosure through `max-stale` handling. npm reports an available fix; a compatible update still needs build and package validation. `npm audit --omit=dev` reports zero advisories at this snapshot. Audit results cover known reported vulnerabilities and do not establish the absence of other flaws.

## Build and verification

```bash
npm run typecheck
npm test
npm run build
npx electron-builder --linux AppImage tar.gz --config.directories.output=release/web-downloads
npx electron-builder --win zip --x64 --config.win.signExecutable=false --config.directories.output=release/web-downloads
PIXEL_PRODUCTION_DIRECTORY=release/web-downloads/linux-unpacked node scripts/production-smoke.mjs
```

The Windows ZIP uses the official Electron Windows runtime in the cross-build workflow. `signExecutable=false` skips signing while retaining executable resource editing; it does not alter Chromium security settings. Verify the runtime archive against publisher hashes.

The published preview has no NSIS installer. Native Windows installer generation and execution require separate validation.

Before publication, record the clean source commit, pinned tool/engine versions, artifact sizes and SHA-256 hashes in `BUILD_INFO.json` and `SHA256SUMS.txt`. Inspect every archive for unexpected files and traversal, verify fuses and notices, and compare embedded application bytes with the tested package. Download each published artifact anonymously and compare its full SHA-256 before deploying website links.

## Published preview metadata

Release `v0.1.0-preview.20261003.1` contains three binaries built from source commit `f07611cc2873d8ee2cf480d73766e06481fc41ce`. Its release assets include `BUILD_INFO.json` and `SHA256SUMS.txt`; use these to identify the source/toolchain and check downloaded bytes. Native Windows execution has not been validated.

## Remaining release work

Dedicated Windows/macOS runtime and installer testing, signing/notarization, CI provenance, a full SBOM process, independently authenticated update metadata, anti-downgrade protection, rollback and timely security release operations remain incomplete. This preview does not establish everyday-use readiness or Chrome security parity.
