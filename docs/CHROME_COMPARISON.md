# Chrome comparison

Date: 2026-10-03. **Repeated native baseline completed: 80 measured launches passed. No general performance winner is established.** The comparator is official **Google Chrome for Testing 154.0.8037.92**, not Chromium or Playwright Chromium. STUPID uses Electron 44.5.1 / Chromium 152.0.7977.130. This version/flavor difference limits attribution and does not establish parity with consumer Chrome.

The recorded [Phase 1 baseline](../benchmarks/phase1-baseline.json) compares blocker OFF/BALANCED within STUPID. Playwright injects automation/background/network switches in that launcher; those samples must not be presented as stock production startup. Phase 2 uses native packaged executables, no debugging port, no Playwright loader and no security-disabling switches.

## Comparator provenance

Chrome for Testing was obtained from Google's [published Stable metadata](https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json) and official HTTPS archive. [Acquisition provenance](../benchmarks/chrome-for-testing-provenance-20261003.json) records its version, revision, archive SHA-256, matching Google object MD5 and passing ZIP CRC. These integrity checks are not an independently signed publisher digest. The acquisition record predates headed runtime validation; actual renderer evidence belongs to the trial reports.

Google describes [Chrome for Testing](https://developer.chrome.com/docs/automation-and-testing/chrome-for-testing) as a testing flavor with automatic updates disabled. It remains an external comparator, is not bundled with STUPID, and is not used to extract a CDM or any other proprietary component. Consumer Chrome and same-major-version comparisons remain further work.

## Pilot evidence

- [First pilot](../benchmarks/phase2-native-pilot-20261003.json): stopped because the harness did not recognize Chrome's flattened Linux process command line. The fixture loaded; unavailable sandbox evidence was retained rather than bypassed.
- [Second pilot](../benchmarks/phase2-native-pilot-v2-20261003.json): six cases passed; two STUPID five-tab cases timed out because the harness rejected hidden views' zero-sized viewport in load beacons. This was a measurement validation bug, not proof that those pages failed to load.
- [Third pilot](../benchmarks/phase2-native-pilot-v3-20261003.json): all eight one/five-tab fresh/warm cases passed, including actual renderer namespace/seccomp evidence. One observation per case validates the runner; it does not establish a performance winner.

The harness has regressions for process/PID reuse, detached helper cleanup, protected/incomplete memory, CPU accounting, seeded ordering, malformed beacons, flattened argv and machine metadata. The Phase 2 tooling checkpoint had 121 passing unit tests. Later product regression and packaged checks are recorded by checkpoint in [BROWSER_AUDIT.md](BROWSER_AUDIT.md).

| Category | Status | Evidence needed |
|---|---|---|
| Cold/warm startup | ⚠ NOT TESTABLE for an overall claim | Five native fresh/warmed-profile trials per case recorded below. True OS-cold/UI-ready timing remains unmeasured. |
| RAM, CPU, process count | ⚠ NOT TESTABLE for an overall claim | Five 1/5/10/20-tab initial-open trials per case below; CPU counts are explicit. This is not an all-tabs-visited workload or steady-state idle proof. |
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

## Repeated native baseline

[Raw baseline](../benchmarks/phase2-native-baseline-20261003.json), source commit `a6f787467404d15f64b7fed942490b07710146cb`, clean tree at launch. Run: 2026-10-03 09:31:06–09:48:42 UTC. All **80 measured trials and 40 priming launches passed**; all 120 supplied owned renderer sandbox evidence. Final cleanup reported no errors, and disposable profiles were removed. Earlier failed pilots remain available above.

Values below are **median (minimum–maximum)**, calculated from five measured launches per case unless noted. Memory/process summaries use the final process sample after a five-second settle and three one-second CPU intervals. The raw report includes all observations and nearest-rank p95; with five observations that p95 is the maximum.

| Profile | Tabs | STUPID visible-fixture readiness, ms | Chrome for Testing readiness, ms | STUPID PSS, MiB | Chrome for Testing PSS, MiB |
|---|---|---|---|---|---|
| fresh | 1 | 2976 (1408–3043) | 1694 (1315–1801) | 379.8 (377.3–383.7) | 570.0 (567.3–576.3) |
| fresh | 5 | 2732 (1537–2949) | 2283 (1857–2536) | 449.5 (440.2–451.6) | 634.0 (627.5–635.2) |
| fresh | 10 | 1837 (1558–3019) | 2707 (2469–2872) | 531.4 (521.1–532.8) | 699.7 (697.6–700.4) |
| fresh | 20 | 2207 (1960–2500) | 3680 (3178–4055) | 695.1 (691.6–701.1) | 847.2 (843.7–854.8) |
| warm | 1 | 1301 (1276–1402) | 1494 (1391–1584) | 358.5 (355.6–360.0) | 536.2 (533.9–539.2) |
| warm | 5 | 1583 (1243–1693) | 1986 (1723–2292) | 421.8 (417.3–424.4) | 593.7 (586.8–597.7) |
| warm | 10 | 1679 (1629–1750) | 2569 (2436–2718) | 505.9 (500.6–508.7) | 664.4 (661.5–666.0) |
| warm | 20 | 2036 (1915–2342) | 3426 (3042–3990) | 669.2 (665.2–671.4) | 808.0 (802.0–813.0) |

| Profile | Tabs | STUPID summed RSS, MiB | Chrome for Testing summed RSS, MiB | STUPID observed idle CPU, % | Chrome for Testing observed idle CPU, % | STUPID / Chrome descendant processes |
|---|---|---|---|---|---|---|
| fresh | 1 | 894.9 (894.1–898.7) | 1955.2 (1950.8–1970.5) | 0.00 (0.00–0.65); n=5 | 0.00 (0.00–0.65); n=5 | 8 (8–8) / 15 (15–15) |
| fresh | 5 | 1299.7 (1289.7–1303.0) | 2515.0 (2490.2–2523.7) | 0.65 (0.33–3.25); n=4 | 0.32 (0.00–0.97); n=5 | 12 (12–12) / 19 (19–19) |
| fresh | 10 | 1788.0 (1774.1–1799.7) | 3172.0 (3144.4–3180.1) | 0.32 (0.00–0.97); n=5 | 0.96 (0.64–0.96); n=4 | 17 (17–17) / 24 (24–24) |
| fresh | 20 | 2789.7 (2784.5–2793.5) | 4201.0 (4134.4–4556.2) | 0.32 (0.00–0.96); n=5 | 1.28 (0.32–1.60); n=5 | 27 (27–27) / 34 (34–34) |
| warm | 1 | 876.2 (871.3–880.2) | 1713.5 (1712.9–1719.5) | 0.33 (0.00–0.65); n=4 | 0.00 (0.00–0.65); n=5 | 8 (8–8) / 13 (13–13) |
| warm | 5 | 1272.0 (1266.1–1275.4) | 2254.8 (2221.3–2280.5) | 0.65 (0.33–2.93); n=5 | 0.64 (0.00–3.89); n=5 | 12 (12–12) / 17 (17–17) |
| warm | 10 | 1770.1 (1754.0–1772.5) | 2924.6 (2901.3–2934.3) | 0.32 (0.00–0.64); n=4 | 8.01 (0.64–15.10); n=5 | 17 (17–17) / 22 (22–22) |
| warm | 20 | 2754.6 (2751.8–2773.5) | 4221.4 (3909.4–4271.6) | 0.32 (0.00–0.32); n=3 | 0.96 (0.32–1.59); n=4 | 27 (27–27) / 32 (32–32) |

| Profile | Tabs | STUPID all-fixture-tabs-loaded, ms | Chrome for Testing all-fixture-tabs-loaded, ms |
|---|---|---|---|
| fresh | 1 | 1394 (1310–1435) | 1700 (1318–1808) |
| fresh | 5 | 1688 (1127–1860) | 2308 (1875–2560) |
| fresh | 10 | 2019 (1703–2066) | 2712 (2558–2874) |
| fresh | 20 | 2672 (2306–2915) | 3968 (3270–4344) |
| warm | 1 | 1303 (1281–1406) | 1495 (1388–1588) |
| warm | 5 | 1583 (1356–1693) | 1996 (1747–2296) |
| warm | 10 | 1881 (1831–1908) | 2609 (2530–2821) |
| warm | 20 | 2449 (2408–2841) | 3673 (3431–4129) |

CPU summaries have **73 complete measured trials out of 80**, with each cell's count shown. Process discovery/read races made seven trial CPU totals unavailable. Those trials remain successful for other checks; unavailable CPU is not zero. CPU percent uses observed process CPU seconds divided by elapsed wall time; 100% means one logical CPU. A measured zero means no ticks in this short interval, not proof of zero long-term CPU use. All final memory/process-count summaries have five readings per case, within the recorded descendant-tree scope.

This specific run shows lower measured STUPID PSS and descendant counts in each case. Visible-fixture readiness favors Chrome for Testing in the fresh one/five-tab cases and STUPID in the other six cases. These observations are not general category wins: versions differ, the display is Xvfb, background pages are not all activated, and initial hidden viewport geometry differs. Power policy was `intel_pstate`/`powersave` with `power` preference and the battery was discharging at both run boundaries. Other user activity and background services were not controlled. RSS includes shared mappings repeatedly; it is not equivalent to PSS or total system memory consumption.

The unexpectedly late visible-ready beacons in several STUPID fresh cases, relative to their completed-load beacons, warrant tracing visibility/layout timing. Retain the measurements rather than dropping slow samples. The zero-sized hidden viewport motivated the Phase 3 compatibility correction below; measuring its performance effect requires a new before/after workload, not reinterpreting this baseline as the corrected product.

This establishes a reproducible initial native baseline, not completion of all requested performance measurements. True OS-cold startup, trusted-UI readiness, fully activated many-tab memory, tab switching, Speedometer, GPU/power and authenticated public-site behavior remain unmeasured. Broader comparison remains part of the later competitive loop.

## Phase 3 compatibility checkpoint

The historical baseline recorded **320/360 STUPID completed-load page beacons at 0×0**, covering every measured background page; Chrome for Testing recorded **0/360** at 0×0. The narrow Phase 3 correction now sizes newly attached views before initialization and preserves original keyboard focus during background creation/adopted popups. Eight viewport groups and an independent native X11 keyboard check passed; bounded lifecycle and broader regression results are recorded in [BROWSER_AUDIT.md](BROWSER_AUDIT.md#phase-3-geometryfocus-and-bounded-lifecycle-checkpoint-2026-10-03). The main UI and security protections remain unchanged. The rebuilt Linux package passed eight production checks.

These checks establish corrected fixture behavior, not a measured performance improvement. The 80-trial baseline, 40 priming launches, failed pilots, tables and incomplete CPU observations above remain historical evidence from `a6f7874`. No repeated comparison of the corrected product has run, so no corrected startup/memory/CPU values or general performance winner are claimed.

## Native measurement protocol

Run `node --import tsx scripts/benchmark-native.mjs --help`; [README commands](../README.md#native-benchmarks) describe the packaged workflow. Both products receive the same deterministic local HTML/form/list fixture and 1200×850 outer window request/default. Only one measured browser runs at a time. A recorded seed randomizes cases within each repetition; five repetitions yield 80 measured launches across browser, fresh/warmed profile and 1/5/10/20-tab cases, plus 40 priming launches.

Readiness means native spawn to server receipt of a visible, nonzero fixture beacon after controls are installed and two animation frames. It includes local beacon delivery. A separate metric records receipt of completed-load beacons from every tab. These are fixture metrics, not browser-UI readiness, Speedometer or authenticated website compatibility.

Fresh means a unique empty temporary profile; warm means another unique profile initialized by one separate one-tab launch and reused once. Fixture HTML uses `no-store`. OS file caches are not flushed; executable hashing also warms files. Neither mode is a true OS-cold launch. The startup passcode is unconfigured in disposable profiles, so human entry time is excluded explicitly.

The historical initial-open workload did not activate every tab before sampling. In that baseline, STUPID's newly hidden views reported 0×0 until activation; Chrome's hidden pages retained a nonzero viewport. Actual sizes/visibility are in raw beacons. Do not turn these samples into a fully visited many-tab memory win. The Xvfb display is also unsuitable for an everyday GPU/battery claim. Other desktop activity and network background services were uncontrolled; power/CPU policies were recorded at run boundaries rather than modified.

RSS sums double-count shared mappings; PSS apportions them. The sampler covers the observed root/descendant tree; already detached helpers may be omitted. Process counts therefore do not prove all-browser totals. Non-atomic snapshots, missing protected reads, PID reuse and process churn have explicit completeness flags and nullable totals. CPU is observed lifetime accounting, with lower-bound/complete intervals distinguished; it is not a system-wide trace.

Each launch must supply owned renderer identity, namespace separation relative to the browser root, seccomp mode 2 and `NoNewPrivs=1`. Unknown evidence fails rather than enabling unsafe switches. Cleanup uses recorded PID/starttime identities and the unique test-profile crashpad path; uncertain cleanup retains the temporary directory. Signal shutdown may preserve unclean-exit metadata, so warmed-profile results are not guaranteed to represent ordinary graceful user shutdown.

Raw reports retain failures, priming launches, environment, code/module/binary hashes, per-process samples, sample counts, medians, ranges and nearest-rank p95. Five observations make p95 equal the maximum. A successful trial can still have unavailable individual metrics; missing observations are not zero. Mark a winner only for a sufficiently comparable, reproducible metric with evidence. No general Chrome victory follows from a pilot or one local fixture.


## Corrected-viewport runner validation, 2026-10-03

A separate [eight-case native pilot](../benchmarks/phase3-native-viewport-pilot-20261003.json) ran on clean commit `8408a3d` against the tested Phase 3 package: official Chrome for Testing and STUPID, fresh/warm profiles, one/five tabs, one sample per case. All eight measured and four priming launches passed their sandbox checks; there were no finalization/owned-process cleanup errors and disposable profiles were removed. SHA-256: `2fb100a73c2fddfdac3a645f04459cb15bb86506f22d4db13d34980a739dd9a6`.

Each browser supplied 12 measured completed-load page beacons; none had a zero-sized viewport. STUPID reported 1200×716 or 1200×736, and Chrome for Testing 1200×707. This verifies the corrected geometry in the native runner, not equal viewport workloads. Only two of eight measured CPU totals were complete; missing totals remain unavailable. One sample per case cannot establish a performance improvement or a winner. The earlier 80-trial baseline and all failed pilots remain unchanged. A repeated corrected-product comparison, all-tabs-activated workloads and the other unmeasured categories remain follow-ups.
