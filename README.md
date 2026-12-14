# BrixtonVibes

A hands-free Victoria line platform forecast for Stockwell → Brixton. The app
runs as a static site on GitHub Pages, including offline recording. The **Save to OneDrive** button uses the iPhone system sheet and existing
OneDrive account, with no new signup, server, card details, or running laptop.

## Earlier platform calls in release v44

On the 54 recorded journeys, the live display was correct 15 seconds before
Finish on **41/54**, up from **39/54**. It stayed correct from there through
Finish on **31/54**, up from **30/54**. Both releases finished correct on
**48/54**. Each journey was excluded from its own calibration.

With calibration frozen on the earlier 46 journeys, both releases stayed
correct from 15 seconds out on all eight newly added journeys at the standard
replay timing. Moving the screen refresh by a quarter, half or three quarters
of a second gave **7/8** for both. The new compass-based estimate is tentative.
Open **History → Settings → Check 15-second accuracy** to replay the
journeys saved on your own device. [Study and timing results](docs/early-prediction.md)

## Earlier November review — release v43

The 8 November export contains **46 distinct journeys, 23 left / 23 right**. It
retains October's 42 and adds four. Calibration frozen on October gets **3/4**
new journeys correct at Finish; the 5 November left-platform trip is the miss.
Across all 46, leaving each journey out of its own calibration gives **40/46
(87.0%)** correct at Finish, **36/46** at 12 seconds and **25/46** at 16 seconds.
The fixes preserve those branch decisions; they do not establish an earlier
reliable call. Compass accuracy on the new journeys is poor and it remains
recorded data rather than a prediction override.

Version 7 of the prediction engine fixes recovery after interrupted sensors,
stale timestamps and incomplete evidence windows. The wider review fixes
concurrent recording edits, failed deletion/import preservation, stale compass
capture and late calibration/wake-lock changes, and improves keyboard access and
recording recovery. The bundled relative-motion reference now uses all 46 trips.
Full findings and checks are in [the November project review](docs/november-review.md)
and [the detailed prediction review](docs/november-algorithm-review.md).

Releases deploy from `main` through the existing GitHub Pages site. Physical
iPhone sensor recording and actual OneDrive delivery still require a phone check.

## October development results (historical)

The October export contains **42 unique journeys, 21 left / 21 right**:
September's 35 plus seven new journeys. Original recordings remain private and
unchanged. Development used deduplicated whole-journey replay, leave-one-journey-out
validation, and chronological splits.

The previous branch rule remains strongest overall. Its final live reading is
correct on **37/42 (88.1%)** in development validation, and **7/7** new journeys
using calibration frozen on September. At 16 seconds before Finish it is only
25/42 correct; this cycle does **not** demonstrate a reliable earlier prediction.
The new confidence fitting improves final Brier score from 0.126 to 0.091
(lower is better), with some underconfidence before the braking hold.
Full comparisons, rejected alternatives, compass findings, timing and sample-size
limits are in [the prediction study](docs/algorithm-results.md).

## Recording on an iPhone

1. Before leaving Stockwell, tap **Start recording** and allow motion access if prompted.
2. Put the phone down and keep the app visible.
   The platform direction updates automatically, with confidence shown quietly
   beside it. There is no map or position display.
3. At Brixton, tap **Finish recording**. The app freezes the reading already on
   screen and saves the trip on this iPhone before asking anything else.
4. Optionally choose the left or right platform to improve future predictions,
   or tap **Skip for now**. Either choice keeps the finished trip. Then tap
   **Save to OneDrive**, choose OneDrive in the iPhone sheet, and confirm.
   Tap the clock icon to open **Recordings** for older trips and unfinished
   recordings. **Settings** in the same sheet contains backups and diagnostics.

One platform appears at a time. The early compass estimate gives a direction
with a tentative label. Motion-based probabilities appear in five-point steps.
New installations show 50% until sufficient real labelled journeys are
restored or collected. Missing sensors or interrupted data suppress a route
reading rather than invoking the retired classifier. Phone movement remains
contamination; mathematical orientation invariance cannot remove actual handling.

The app keeps a recovery draft every five seconds and at visibility changes.
The former six-minute raw-buffer truncation has been removed. A crash can lose
samples since the last successful draft. Failed local saves are visible and
offer retry/download after Finish; starting another trip cannot overwrite an
unsaved recording. Browser storage can still be evicted, so retain external backups.

Keep the screen visible: iOS may suspend sensors when the app is hidden or the
phone locks. Screen Wake Lock is requested where supported; it is optional.
The target is current iOS Safari / home-screen mode (iOS 16.4+ recommended).
Desktop Edge checks do not replace a physical iPhone test.

## What the app shows

The live card keeps the platform direction prominent and confidence deliberately
small and muted. Finish freezes that exact visible result; the app does not
replace it with a new answer after the train reaches the station.

## OneDrive without new accounts, cards, or a laptop

[Save to OneDrive instructions and limits](docs/onedrive-button.md) describe the
current implementation. A prepared real recording file is handed directly to
OneDrive through iOS's system share/save screen. It does not require downloading
and moving files manually, an Azure directory, Cloudflare hosting, a subscription,
or keeping this laptop on. It works on the existing public GitHub Pages app.

**The system sheet still requires destination selection and save confirmation.**
This is button-driven saving, not silent automatic upload. The browser cannot
force OneDrive as the destination or confirm that its upload completed. It says
**Check OneDrive for upload status** and retains the local copy after success, cancellation or
failure. The OneDrive app / Files provider must be installed and signed in.

The journal runs in native-only mode and makes no backend/auth requests. No
Microsoft access token, refresh token, client secret or drive write permission
enters the website. Each visitor only sees their own phone's destinations.

The earlier optional Cloudflare/Microsoft backend remains as reference code,
but is not deployed or being set up. This personal Microsoft account lacks a
registration directory; Microsoft's card-verification requirement conflicts
with the user's explicit constraints. No Azure signup or laptop relay was created.
Actual iOS/OneDrive delivery still needs a physical phone test.

## Code boundaries

| File | Responsibility |
| --- | --- |
| `fork-engine.js` | Causal branch decision, hold/re-arm state, calibrated confidence, sensor quality |
| `fork-engine-baseline.js` | Unchanged pre-development comparison |
| `track-position.js` | Causal movement frames and two position hypotheses used internally by the predictor; no map is shown |
| `track-reference.js` | Generated robust aggregate; no raw journeys |
| `onedrive-sync.js` | Durable recording journal; native-only mode makes no backend calls |
| `native-save.js` | Prepared file handoff to the iPhone system sheet |
| `onedrive-worker/` | Optional, inactive backend reference; no deployment required |
| `app.js` | Sensor capture, app lifecycle and interface orchestration |
| `training-set.js`, `raw-store.js` | Existing labelled dataset storage, import/export |
| `features.js`, `classifier.js` | Legacy feature compatibility; classifier is not a live fallback |

Existing storage names `victoria-line-training-set` and `motion-lab-raw` remain
unchanged. The independent journal uses `brixtonvibes-recording-outbox`.

If an older installation still shows the chart dashboard, open
[`update.html`](https://ccox1999.github.io/BrixtonVibes/update.html)
while not recording. It installs the current app files and reopens the app;
it never clears saved recordings, labels, localStorage or IndexedDB.

Release updates bump `CACHE_VERSION` in `sw.js`, `RELEASE` in
`app-bootstrap.js`, and their version URLs in `index.html`, `update.html`,
`update.js` and the precache list together. The bootstrap waits for the coherent
release before loading app code. Navigation checks the network when online;
offline uses the completed cached release. Updates do not navigate active
recording tabs. A finished saved session offers a safe Load update control.
API/authentication and recovery-page responses bypass offline caching.

## Reproducing checks

Development dependencies are locked; the root workspace includes the small
backend package. The following were executed here (they are developer references,
not steps required to use the app):

```text
npm install
npm test
npm run test:browser
npm run test:update
npm run test:journal
npm run verify
node analyze-development.mjs victoria-training-2026-09-27-19L16R.json victoria-training-2026-10-30-21L21R.json
node tools/analyze-track.mjs victoria-training-2026-09-27-19L16R.json victoria-training-2026-10-30-21L21R.json victoria-training-2026-11-08-23L23R.json --build
node onedrive-worker/build-assets.mjs
```

The Node tests cover inference causality, phone-axis rotation, missing sensors,
gaps, stops/restarts, deduplication, durable saving, network/session failures,
owner restrictions, CSRF, encryption, signed-token validation and upload revisions.
The browser check replays a real journey through the app, inspects five mobile
viewports, tests reload recovery and offline startup, and writes screenshots to
ignored `test-results/`. Private raw files are necessary for the replay/analysis,
but not the small synthetic unit tests. The cloud static builder copies an
explicit allowlist and excludes raw exports and server configuration.

`npm run verify` runs the full local sequence (unit/backend checks, mobile app
replay, real IndexedDB checks, old-installation updates and the public asset
build), stopping on failure. It does not upload recordings or publish the app.
