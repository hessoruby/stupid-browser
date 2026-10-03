# Release security

## Current preview distribution

The download page is `https://www.hessoruby.in/stupid-browser`. Preview binaries and notices use the separate public `hessoruby/stupid-browser-downloads` repository. Browser and website source repository visibility is unchanged. Personal profiles, credentials, test fixtures, logs and the local work log are excluded from distribution.

Version 0.1.0 targets Linux x86_64 and Windows x64. These are unsigned testing previews. No signed automatic update channel, anti-downgrade system or native Windows/macOS release qualification is implemented. HTTPS hosting and published SHA-256 checksums provide transport and corruption checks; checksums on the same hosting account do not independently authenticate a compromised release.

## Package boundaries

The ASAR allowlist contains only `dist/`, `assets/`, `package.json` and the project's MIT `LICENSE`. Production smoke tests require that license and reject development source, maps, logs, environment files and browser data. Electron/Chromium notices accompany the application; bundled dependency licenses and immutable MPL source references remain in `assets/filters/`.

Production fuses disable RunAsNode, Node options environment injection, CLI inspection and extra file-protocol privileges, while requiring the application ASAR. Website sandboxing, context isolation, Node restrictions, TLS verification and navigation/IPC policy are unchanged. DevTools remain a local browser feature; remote debugging flags are rejected by production startup.

## Build and verification

```bash
npm run typecheck
npm test
npm run build
npx electron-builder --linux AppImage tar.gz --config.directories.output=release/web-downloads
npx electron-builder --win nsis zip --x64 --config.win.signExecutable=false --config.directories.output=release/web-downloads
PIXEL_PRODUCTION_DIRECTORY=release/web-downloads/linux-unpacked node scripts/production-smoke.mjs
```

The Windows preview uses the supported cross-build workflow with Wine. `signExecutable=false` skips signing while retaining executable resource editing; it does not alter Chromium security settings. Wine build tooling is not evidence of native Windows browser compatibility.

Before publication, record the clean source commit, pinned tool/engine versions, artifact sizes and SHA-256 hashes in `BUILD_INFO.json` and `SHA256SUMS.txt`. Inspect every archive for unexpected files and traversal, verify fuses and notices, and compare embedded application bytes with the tested package. Download each published artifact anonymously and compare its full SHA-256 before deploying website links.

## Remaining release work

Dedicated Windows/macOS runtime and installer testing, signing/notarization, CI provenance, a full SBOM process, independently authenticated update metadata, anti-downgrade protection, rollback and timely security release operations remain separate roadmap work. This preview does not establish everyday-use readiness or Chrome security parity.
