# Native ad and tracker blocking

The integration uses **@ghostery/adblocker 2.18.2**, the maintained indexed core behind Ghostery's Electron adapter. The core was chosen instead of its session adapter so that Stupid Browser keeps ownership of its existing security, upload and video request handlers. Electron supports one listener for each webRequest event; registering a second adapter would replace existing behavior.

## Rules and modes

BALANCED is the default: EasyList and EasyPrivacy network rules plus safe site-specific hiding rules. STRICT adds Fanboy's Annoyance List and basic generic hiding rules. OFF evaluates no blocking rules and removes inserted hiding styles. EasyList and EasyPrivacy can be individually disabled. Main-frame navigation is not blocked, preserving navigation and recovery from a broken site.

Snapshots and a compiled default are shipped for offline first startup. Their original authors, versions and licenses are retained in `assets/filters`. EasyList and EasyPrivacy are redistributed under CC BY-SA 3.0; Fanboy's Annoyance List uses CC BY 3.0. Ghostery's unmodified engine is MPL-2.0, and tldts uses MIT. Included license files and `NOTICE.txt` describe the compiled adaptation and third-party attribution.

## Network integration

`PixelApplication.configureSession` composes the centralized URL policy and the blocker in the existing `onBeforeRequest` listener. A matching subresource request is cancelled before its response downloads. Initiator/frame origins are passed to Ghostery's request parser, which uses public-suffix domain parsing. There is no arbitrary third-party heuristic. Localhost, loopback and `.test` development pages are exempt.

The existing secure popup handler checks recognized popup URLs against network/subframe rules before creating untrusted contents. OAuth and ordinary popups keep their existing sandboxed behavior. Dedicated `$popup` rules are not supported by this core; this is not a general popup blocker.

## Site exceptions and privacy

The toolbar shield opens page counters and a site toggle. Disabling a site reloads it. An exception covers its registrable domain and label-delimited subdomains: `example.com` covers `www.example.com`, but never `badexample.com` or `example.com.evil.org`. Private public suffixes such as `github.io` keep unrelated tenants separate. IP exceptions match the exact address. Public-suffix-only exceptions are rejected.

Normal profile preferences persist in `browser/blocker.json`. Private and temporary sessions copy the profile's defaults when created and keep subsequent changes only in memory. Closing an isolated session removes its exception state. Compiled filter rules are shared read-only. Closing, sleeping and recreating WebContents clears associated counters and stylesheet handles.

Counters are in memory and reset on top-level navigation and same-document page changes, excluding fragment-only changes. Updates are batched at most every 250 ms while requests are actually blocked. No blocked URLs, page titles, account information or browsing history are sent to filter maintainers or recorded in a blocker log. Category counts describe the winning rule's subscription; overlapping rules and nuisance rules do not provide a definitive semantic classification of every request.

## Updates and safety

An event-driven timer refreshes approximately every 24 hours, with a five-minute startup grace period and one-hour retry after failure. Startup reads the last valid compiled cache instead of requesting lists. The settings update button runs the same download/validate/compile/replace path.

Only three fixed HTTPS subscriptions can be fetched. Requests omit credentials, reject redirects, time out after 20 seconds and cap each decoded list at 8 MiB. Titles, headers, rule counts and control characters are validated. Compilation runs in a worker with a 256 MiB heap and 30-second deadline. Individual lines above 8 KiB are ignored, while a list containing lines above 64 KiB is rejected. This supports long maintained subscriptions without feeding unbounded rules to the parser.

Scriptlets, arbitrary JavaScript, HTML rewrites, resource redirects, parameter rewriting, CSP modifications, custom cosmetic declarations, extended selectors and full regex filters are excluded. Accepted cosmetics only produce `display:none!important` user stylesheets through Electron's `insertCSS`. There is no website preload, cosmetic IPC bridge or DOM observer injection. Sandbox, context isolation, Node isolation and web security remain enabled.

Cache metadata, hashes, engine versions and serialized integrity are checked. Files use atomic mode-600 replacement in a mode-700 profile directory. Network, validation and compilation failures retain active rules and their last successful timestamp. Abrupt failure during a multi-file cache update can leave individual valid cache generations with different dates; restart validates each cache independently and recompiles invalid/missing selections. This is not a signed filter distribution channel: HTTPS, bounded parsing and restricted supported syntax reduce exposure, but trust in maintainers and the engine remains necessary.

## Measured impact

Earlier development measurements on this Arch Linux machine used disposable profiles and sequential launches. The fresh-profile sample does not establish OS-cold startup. Current Phase 1 raw measurements and methodology limits are recorded in [BROWSER_AUDIT.md](BROWSER_AUDIT.md) and [phase1-baseline.json](../benchmarks/phase1-baseline.json); different desktop load/display conditions can change results.

| Measurement | OFF | BALANCED |
| --- | ---: | ---: |
| First fresh-profile launch to trusted UI | 1,151 ms | 1,023 ms |
| Median of three cached startups | 915 ms | 971 ms |
| Median browser-process working set | 281.0 MiB | 299.8 MiB |
| Synthetic page load | 343 ms | 142 ms |

The synthetic page contains one filter-listed ad script with an intentional 200 ms server delay. It demonstrates avoiding that request, not a general website speed guarantee. Browser-process working set includes native allocations and is noisy; GPU/utility/renderer values are recorded separately. The default serialized engine is 3.85 MiB. Node-side decode took 46.33 ms with an approximate 5.84 MiB heap increase. After warm-up, 10,000 match timings including URL parsing measured 9.39 µs median, 17.03 µs p95 and 29.95 µs p99. Cold OFF startup compiles its initial empty selection, while BALANCED uses the bundled compiled default.

Reproduce with `npm run bench:blocker`. Detailed local results are in the ignored `test-results/blocker/performance.json`. These observations do not establish a universal speedup or fixed RAM overhead.

## Verification

`npm test` includes list matching, modes, third-party behavior, cross-list exceptions, safe cosmetics, corrupt downloads, cache integrity, update failure retention, restart reuse, IDNs, public suffixes, local development and strict IPC schemas.

`npm run test:blocker` runs real Electron requests and verifies that ad and tracker requests never reach the fixture server, ordinary scripts still execute, counters/reset/panel controls work, private/temp exceptions do not leak, STRICT compiles, list switches work, localhost is untouched, file downloads succeed, and an OAuth opener remains usable. `PIXEL_TEST_FILTER_UPDATE=1 npm run test:blocker` additionally clicks the settings update button against the maintained live lists, then checks filtering and restart cache reuse.

The full browser, security, tab/sleep, profile, recording, video and favicon suites were also run with temporary profiles. Public Google, YouTube, GitHub, Reddit, Wikipedia, Gmail, Discord, ChatGPT and Vercel landing pages loaded over HTTPS. Real account authentication, payments and protected playback were not verified.

## Limitations

No guarantee covers every ad, tracking method or site. First-party delivery and streaming ad systems may remain visible. There are no YouTube JavaScript patches, Premium impersonation or DRM bypasses. Dynamic DOM-based and scriptlet-dependent filters are intentionally unsupported. STRICT may require site exceptions. A compromised OS/user account can replace application/profile files; this blocker and its cache hashes are not a defense against that attacker.

References: [Ghostery filtering engine](https://github.com/ghostery/adblocker), [Electron webRequest](https://www.electronjs.org/docs/latest/api/web-request), [EasyList subscriptions](https://easylist.to/pages/about.html), [EasyList licensing](https://easylist.to/pages/licence.html).
