# Chrome comparison

Date: 2026-10-03. **No Chrome comparison has been measured.** Google Chrome is not installed/discoverable on this machine. Bundled Chromium or Playwright Chromium must not be relabeled Google Chrome.

The recorded [baseline](../benchmarks/phase1-baseline.json) compares blocker OFF/BALANCED within STUPID BROWSER. It is not evidence that either browser wins. It contains repeated warm-start samples, immediate per-process working-set snapshots and a synthetic filtering microbenchmark. It is not a complete benchmark suite.

| Category | Status | Evidence needed |
|---|---|---|
| Cold/warm startup | ⚠ NOT TESTABLE YET against Chrome | Same launch-to-usable definition, separate fresh/cached profiles, OS-cache policy, repeated trials. |
| RAM, CPU, process count | ⚠ NOT TESTABLE YET against Chrome | Stabilized idle and 1/5/10/20-tab workload; aggregate process accounting and sharing caveats. |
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

## Phase 2 protocol

Use a legally installed official Google Chrome and dedicated temporary profiles for both browsers on the same machine. Record version, commit, OS, CPU/RAM/GPU, display, power state, workload and timestamps. Run only one measured browser at a time, randomize order, separate fresh profile from OS cold cache, retain raw per-trial data and use at least five samples per category with medians and dispersion. Exclude account prompts from launch timing consistently; separately report the startup passcode gate rather than secretly disabling it for a favorable result.

Count all descendant processes and document whether memory is RSS, working set or PSS. Use a stable local workload for page loads and a versioned official benchmark for Speedometer. Record failures and unavailable metrics. Package sizes require matching release formats. Mark **STUPID WINS**, **COMPARABLE** or **CHROME WINS** only when the results and method justify it; subjective categories remain labeled subjective.
