# RuStore export — offline Android app

Ludory Studio can derive a standalone Android project from a receipt-verified **narrative** Yandex candidate without editing its original game, archive, or SDK release. This is a new platform output, not a browser shortcut to a hosted site. The first implementation intentionally supports the compiled narrative contract only; other engines/platform bundles are refused rather than silently rewritten.

## Build

1. Produce the normal Ludory narrative Yandex candidate with its build receipt (existing output only; no upload required).
2. In the engine checkout, preview the conversion; an existing output directory is always refused:

```powershell
node packages/studio/bin/ludory.mjs export rustore --archive C:\game\yandex.zip --receipt C:\game\yandex.build.json --output C:\build\game-android --application-id ru.example.game --version-code 1 --version-name 1.0.0 --json
```

3. Add `--apply` to materialize the Gradle Android project. To use the approved icon, add `--icon assets/branding/icon.webp` (an exact existing ZIP member). No input files are edited.

Optional original-resolution image upgrade: supply both `--paired-receipt C:\game\paired.export.json --source-dir C:\game\original --quality 92`. Every upgraded PNG is SHA-256 verified against the paired candidate derivation and full source inventory, then decoded and converted to WebP at original dimensions; no upscale. If an original or receipt is missing, inconsistent, or altered, the conversion fails closed. All other media, fonts and OFL notices are copied byte-for-byte, and the original source images are never rewritten. Developer iteration may explicitly use --reuse-hq <prior generated Android directory>: prior local derivatives are checked against the exact candidate, each original hash, prior inventory and original dimensions. The new receipt identifies the number of reused assets. Do not treat an untrusted prior receipt as provenance.

4. Build using JDK 17, Android SDK platform 36, Gradle 8.13 and the pinned Android Gradle Plugin 8.13.2:

```powershell
$env:JAVA_HOME = 'C:\path\to\jdk17'
$env:ANDROID_HOME = 'C:\path\to\android-sdk'
gradle -p C:\build\game-android :app:assembleDebug --no-daemon --max-workers=1
```

The generated `app/build/outputs/apk/debug/app-debug.apk` is a development APK. It has no production signing, moderation, or publishing authority. Keep package/application ID stable after release. For production a separate signing and verification process is mandatory.

## Runtime contract

- Android Activity hosts only packaged game files via isolated local HTTPS origin; no INTERNET permission, no browser/address bar, no remote page, file/content URL access, or JavaScript native bridge.
- Local WebView storage uses an application-scoped key and preserves actual game state. Save/restore is run by the archived Ludory host; a corrupted restore does not authorize overwriting existing state. The original game's menu and reader remain intact.
- Native Back opens the game's own menu (or native story-back control for simpler templates), exits settings first, and prompts before exiting the app. Rotation preserves WebView; background/foreground pauses/resumes the host only when this lifecycle owns that pause. Audio remains authored; range responses support local packaged audio.
- Context menu and drag are suppressed in game content; no accidental selection of narrative text. Text entry controls retain text-selection accessibility.
- RuStore export removes the exact Yandex SDK/bootstrap and injects its own local bootstrap. Unknown executable contracts, mismatched inventories, foreign SDK code and unsafe archive paths fail closed.
- The authored `installNarrativeInterstitials` hook declares eligible story transitions. No hook means no ads. `createAdGateway` enforces a five-minute initial/after-attempt cooldown, at most two attempts per rolling 15 minutes, no overlap, and fail-open missing/offline provider. The default generated app is **NO_ADS**: no fake advertisements or production IDs. A native provider must be expressly integrated and verified separately before actual advertising.
- Every output file and HQ derivative is recorded in `rustore.export.json`. This is evidence of local conversion only. Real Android installation, gameplay, accessibility, device rotation, audio and offline tests, production signing, rights/metadata, network/privacy declarations and actual RuStore moderation remain separate gates.

References: [Android in-app content](https://developer.android.com/develop/ui/views/layout/webapps/load-local-content), [Android WebView security](https://developer.android.com/privacy-and-security/risks/webview-unsafe-file-inclusion), [RuStore moderation pitfalls](https://www.rustore.ru/developer/blog/chastye-oshibki-pri-podache-prilozheniya-na-moderaciyu-v-rustore).


## Mobile media and pagination

For the recognized authored responsive narrative shell, RuStore selects the portrait image before assigning the image URL, reuses the same stage when only prose changes, and warms up to three nearby decoded images (seven million cached pixels, a single speculative decoder; no all-story preload). The next authored choices are candidates, never predictions or changes to the story. It hands the actual decoded image node to the renderer rather than relying on disk HTTP caching. The previous decoded DOM stage can cover a cold transition for at most 2.2 seconds; no resampled canvas, heavy crossfade, external request or stale overlay on known error. Background/resize cancels the hold; background clears speculative image work. The original source art remains unchanged.

The reader computes its page capacity from actual viewport height, text line height and available panel space instead of a fixed five-line cutoff. Existing grapheme/sentence boundaries and the page-offset resize state are retained. The authored story and save format are unchanged; a small phone can still paginate long passages.

An optional `--portrait-manifest <path>` admits explicitly approved, separately authored portrait art. The JSON is an array of records: `{"desktop":"assets/landscape.webp","portrait":"assets/new-portrait.webp","source":"portrait-original.png","sha256":"<64 lowercase hex>"}`. Source PNGs live next to that JSON; existing candidate paths are read-only, output names must be new, portrait ratio must be at least 1.6 and resolution at least 650×1200. Each derivative is separately receipt-bound as Q92 WebP. This does not claim that a landscape crop is a genuine portrait or invent missing image content in the exporter. Unmapped landscape media remain unchanged until an approved portrait is supplied.

Targeted QA: `node --test packages/studio/test/rustore-media.test.mjs packages/studio/test/rustore-export.test.mjs`. An opt-in project-specific browser comparison can replay an authorized route over exact package bytes with a controlled simulated image-read delay using `packages/studio/test/browser/rustore-mobile-performance.mjs`. Browser timings are not physical Android measurements. Actual phone acceptance remains required.


## Optional authored travel journal

The existing engine journal (memories, photo album, keepsakes, messages and relation facts) is preserved. Some authored narratives do not populate those categories. In that case, an optional `--journal-manifest <approved-local-json>` can add a separate travel-notes section without changing the graph, save schema or choice behavior. The manifest is `{"schemaVersion":1,"sourceArchiveSha256":"<candidate hash>","notes":[{"id":"arrival","triggers":[{"beatId":"arrived"},{"beatId":"specific-choice","optionId":"agreed"}],"title":{"ru":"...","en":"..."},"text":{"ru":"...","en":"..."}}]}`. Notes require both locales, unique IDs and disjoint triggers. At runtime every trigger must resolve to an authored dialogue/echo or exact choice option. An ending beat cannot be registered as a completed-action trigger.

Notes are a projection of the validated current narrative `actionLog`, not a second mutable save. They become visible only after a committed action, never merely by entering a scene, predicting a branch or reading an unselected answer. Repeated triggers for the same note unlock it once. Native Back reverts the action log, so future/abandoned-branch notes disappear; an existing saved checkpoint reconstructs its note history without migration. The newest note is displayed first. Project-specific note content remains external and receipt-bound; the engine does not invent future story events.

QA: `node --test packages/studio/test/rustore-journal.test.mjs packages/studio/test/rustore-export.test.mjs`.

## Optional separate advertising demo (never a production release)

The default remains NO_ADS. To generate an isolated SDK verification build, use **an application ID ending in .adsdemo** and add `--ads-demo` to the same export command (new output directory). The app label has [DEMO], and release variants are disabled. The demo uses only `demo-interstitial-yandex` with pinned [Android Yandex Mobile Ads SDK 8.8.1](https://ads.yandex.com/helpcenter/ru/dev/android/quick-start). It cannot accept a production ad ID.

The native controller asks the tester before any SDK initialization or demo requests. A decline leaves the game playable; no ad identifier/location permission and no personalized consent are granted. A permitted demo enables only the test SDK; it preloads an ad, uses a scoped local-origin WebMessagePort (no generic native JavaScript interface), and refuses a request without a loaded ad or foreground Activity. The authored boundary hook and both JavaScript and native cooldown/caps remain in force. No-fill or failure does not retry in a loading failure callback and never fabricates a shown ad; a successful show is recognized only by the SDK callback.

Demo dependency resolution requires network access to Maven repositories; the actual device SDK logs, programmatic consent, background/fullscreen dismissal and offline no-fill behavior must be checked on a physical Android before using this adapter. Ads are never monetized in this demo. Production SDK integration, current legal/privacy/age requirements, actual account/ad unit IDs, RuStore declarations, store approval and RSYA moderation are separate gates.

References: [interstitial integration](https://ads.yandex.com/helpcenter/ru/dev/android/interstitial), [SDK demo blocks](https://ads.yandex.com/helpcenter/ru/dev/android/demo-blocks), [privacy](https://ads.yandex.com/helpcenter/ru/dev/android/gdpr).


An optional local browser QA can replay an authorized synthetic action trace with `packages/studio/test/browser/rustore-ads-boundary-smoke.mjs`: it substitutes a MessagePort test double, advances a test clock past the initial cooldown, and returns no-fill at the first authored episode boundary. This verifies actual boundary gating and continuation with no ad network or impression; it is not an Android device test.

## Production advertising configuration

`--ads-config <local-json>` is mutually exclusive with `--ads-demo`; it admits a separately approved application-specific RSYA interstitial block. The JSON must include `schemaVersion: 1`, `applicationId`, `sourceArchiveSha256`, `provider: "yandex-mobile-ads"`, `interstitialUnitId`, `privacyPolicyUrl`, `nonPersonalized: true`, `ageRating`, and matching `adContentAgeRating` (12, 16 or 18). The block ID must have the official R-M-number-number form, and the policy must have a public HTTPS URL without embedded credentials or query. Confirm the real account ownership, unit, age restrictions and live published policy externally; syntax does not prove any of these. Keep configuration out of the committed engine source.

The native production variant has no debug build. Fresh installs default to no ads and never display an automatic consent dialog. The optional Ads and privacy settings action opens the explicit permission choice and policy link; only a saved opt-in initiates SDK requests. The production variant never grants personalized-ad consent, disables location and ad analytics, and strips Google advertising-ID/location permissions. The user can revoke permission from the game settings; pending loads are cancelled and new requests stop. The SDK may already have processed data prior to revocation. No account or network is needed for gameplay. Ads can be attempted only at authored narrative breakpoints, with the same conservative caps and fail-open behavior as the demo; native frequency attempts are durably recorded before show, surviving app and process restart, and a backwards device clock or failed write blocks new ads; an ad is not a prerequisite to progress. For exact data disclosures use the current [SDK privacy documentation](https://ads.yandex.com/helpcenter/ru/dev/android/app-privacy-android).

The generated project remains unsigned and the receipt deliberately never marks a release or publication authorized. Native release signing, real device consent/revocation/offline/background testing, platform/RSYA approval and policy verification must precede production distribution. Never exercise live monetized impressions during development; use the isolated demo variant for SDK functionality tests.
