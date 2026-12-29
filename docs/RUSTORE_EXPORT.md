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

## Optional separate advertising demo (never a production release)

The default remains NO_ADS. To generate an isolated SDK verification build, use **an application ID ending in .adsdemo** and add `--ads-demo` to the same export command (new output directory). The app label has [DEMO], and release variants are disabled. The demo uses only `demo-interstitial-yandex` with pinned [Android Yandex Mobile Ads SDK 8.8.1](https://ads.yandex.com/helpcenter/ru/dev/android/quick-start). It cannot accept a production ad ID.

The native controller asks the tester before any SDK initialization or demo requests. A decline leaves the game playable; no ad identifier/location permission and no personalized consent are granted. A permitted demo enables only the test SDK; it preloads an ad, uses a scoped local-origin WebMessagePort (no generic native JavaScript interface), and refuses a request without a loaded ad or foreground Activity. The authored boundary hook and both JavaScript and native cooldown/caps remain in force. No-fill or failure does not retry in a loading failure callback and never fabricates a shown ad; a successful show is recognized only by the SDK callback.

Demo dependency resolution requires network access to Maven repositories; the actual device SDK logs, programmatic consent, background/fullscreen dismissal and offline no-fill behavior must be checked on a physical Android before using this adapter. Ads are never monetized in this demo. Production SDK integration, current legal/privacy/age requirements, actual account/ad unit IDs, RuStore declarations, store approval and RSYA moderation are separate gates.

References: [interstitial integration](https://ads.yandex.com/helpcenter/ru/dev/android/interstitial), [SDK demo blocks](https://ads.yandex.com/helpcenter/ru/dev/android/demo-blocks), [privacy](https://ads.yandex.com/helpcenter/ru/dev/android/gdpr).
