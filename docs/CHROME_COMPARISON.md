# Chrome comparison

Date: 2026-10-03. **Native pilot completed; the repeated baseline is next. No performance winner is established.** The comparator is official **Google Chrome for Testing 154.0.8037.92**, not Chromium or Playwright Chromium. STUPID uses Electron 44.5.1 / Chromium 152.0.7977.130. This version/flavor difference limits attribution and does not establish parity with consumer Chrome.

The recorded [Phase 1 baseline](../benchmarks/phase1-baseline.json) compares blocker OFF/BALANCED within STUPID. Playwright injects automation/background/network switches in that launcher; those samples must not be presented as stock production startup. Phase 2 uses native packaged executables, no debugging port, no Playwright loader and no security-disabling switches.

## Comparator provenance

Chrome for Testing was obtained from Google's [published Stable metadata](https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json) and official HTTPS archive. [Acquisition provenance](../benchmarks/chrome-for-testing-provenance-20261003.json) records its version, revision, archive SHA-256, matching Google object MD5 and passing ZIP CRC. These integrity checks are not an independently signed publisher digest. The acquisition record predates headed runtime validation; actual renderer evidence belongs to the trial reports.

Google describes [Chrome for Testing](https://developer.chrome.com/docs/automation-and-testing/chrome-for-testing) as a testing flavor with automatic updates disabled. It remains an external comparator, is not bundled with STUPID, and is not used to extract a CDM or any other proprietary component. Consumer Chrome and same-major-version comparisons remain further work.

## Pilot evidence

- [First pilot](../benchmarks/phase2-native-pilot-20261003.json): stopped because the harness did not recognize Chrome's flattened Linux process command line. The fixture loaded; unavailable sandbox evidence was retained rather than bypassed.
- [Second pilot](../benchmarks/phase2-native-pilot-v2-20261003.json): six cases passed; two STUPID five-tab cases timed out because the harness rejected hidden views' zero-sized viewport in load beacons. This was a measurement validation bug, not proof that those pages failed to load.
- [Third pilot](../benchmarks/phase2-native-pilot-v3-20261003.json): all eight one/five-tab fresh/warm cases passed, including actual renderer namespace/seccomp evidence. One observation per case validates the runner; it does not establish a performance winner.

The harness has regressions for process/PID reuse, detached helper cleanup, protected/incomplete memory, CPU accounting, seeded ordering, malformed beacons, flattened argv and machine metadata. The full current unit suite has 121 passing tests. Product regression and packaged checks are recorded in [BROWSER_AUDIT.md](BROWSER_AUDIT.md).

| Category | Status | Evidence needed |
|---|---|---|
| Cold/warm startup | ⚠ NOT TESTABLE for an overall claim | Native fixture readiness pilot available; repeated fresh/warmed-profile trials next. True OS-cold/UI-ready timing remains unmeasured. |
| RAM, CPU, process count | ⚠ NOT TESTABLE for an overall claim | Pilot samples exist; repeated 1/5/10/20-tab initial-open workload next. This is not an all-tabs-visited workload or steady-state idle proof. |
| GPU and tab switching | ⚠ NOT TESTABLE YET | Stable hardware/display setup, timestamped traces. |
| Page loads, Speedometer, JavaScript | ⚠ NOT TESTABLE YET | Same fixtures/version, repeated raw results and medians. |
| Website compatibility | ⚠ NOT TESTABLE YET for parity | Disposable capability tests plus authenticated/OAuth/media flows. Landing-page load is insufficient. |
| Extensions | Gap: not implemented | Electron supports a subset; representative real extension tests are required. |
| Passwords | Gap: not implemented | OS-backed vault, isolated autofill and origin tests. |
| Sync | Gap: not implemented | Own opt-in backend, encryption, conflicts/recovery tests. |
| Security | No defensible winner | Boundary tests and operational limitations, not one fabricated security score. |
| Safe Browsing | Gap: no reputation service | Legitimate provider, privacy/freshness/terms compliance and tests. |
| Privacy | Design comparison only | No app telemetry/account requirement; network/storage inspection required for objective claims. |
| DRM | Gap: protected playback unverified | Licensed runtime/provider and actual service playback. |
| Downloads and stability | ⚠ NOT TESTABLE YET for parity | Shared workload, interrupted/resume/restart/crash stress. |
| UI simplicity | Subjective | User evaluation; no objective winner assigned. |
| Installer/application size | ⚠ NOT TESTABLE YET | Same OS/architecture, comparable installed and compressed formats. |

## Native measurement protocol

Run `node --import tsx scripts/benchmark-native.mjs --help`; [README commands](../README.md#native-benchmarks) describe the packaged workflow. Both products receive the same deterministic local HTML/form/list fixture and 1200×850 outer window request/default. Only one measured browser runs at a time. A recorded seed randomizes cases within each repetition; five repetitions yield 80 measured launches across browser, fresh/warmed profile and 1/5/10/20-tab cases, plus 40 priming launches.

Readiness means native spawn to server receipt of a visible, nonzero fixture beacon after controls are installed and two animation frames. It includes local beacon delivery. A separate metric records receipt of completed-load beacons from every tab. These are fixture metrics, not browser-UI readiness, Speedometer or authenticated website compatibility.

Fresh means a unique empty temporary profile; warm means another unique profile initialized by one separate one-tab launch and reused once. Fixture HTML uses `no-store`. OS file caches are not flushed; executable hashing also warms files. Neither mode is a true OS-cold launch. The startup passcode is unconfigured in disposable profiles, so human entry time is excluded explicitly.

The initial-open workload does not activate every tab before sampling. STUPID's newly hidden views report 0×0 until activation; Chrome's hidden pages retain a nonzero viewport. Actual sizes/visibility are in raw beacons. Do not turn these samples into a fully visited many-tab memory win. The Xvfb display is also unsuitable for an everyday GPU/battery claim. Other desktop activity and network background services are uncontrolled; power/CPU policies are recorded at run boundaries rather than modified.

RSS sums double-count shared mappings; PSS apportions them. The sampler covers the observed root/descendant tree; already detached helpers may be omitted. Process counts therefore do not prove all-browser totals. Non-atomic snapshots, missing protected reads, PID reuse and process churn have explicit completeness flags and nullable totals. CPU is observed lifetime accounting, with lower-bound/complete intervals distinguished; it is not a system-wide trace.

Each launch must supply owned renderer identity, namespace separation relative to the browser root, seccomp mode 2 and `NoNewPrivs=1`. Unknown evidence fails rather than enabling unsafe switches. Cleanup uses recorded PID/starttime identities and the unique test-profile crashpad path; uncertain cleanup retains the temporary directory. Signal shutdown may preserve unclean-exit metadata, so warmed-profile results are not guaranteed to represent ordinary graceful user shutdown.

Raw reports retain failures, priming launches, environment, code/module/binary hashes, per-process samples, sample counts, medians, ranges and nearest-rank p95. Five observations make p95 equal the maximum. A successful trial can still have unavailable individual metrics; missing observations are not zero. Mark a winner only for a sufficiently comparable, reproducible metric with evidence. No general Chrome victory follows from a pilot or one local fixture.
