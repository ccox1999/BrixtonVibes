# BrixtonVibes — Project Context

## Early approach prediction — v44 / engine v8

The 27 November 26L28R export adds eight journeys to the earlier 46.
Release 44 uses relative compass turn during the moving approach when
historical headings and current sensors support it. Its early direction
carries no numeric probability. The braking hold and Finish preserve the
display. Settings can replay saved journeys against the 15-second deadline.
See [the comparison with v43](docs/early-prediction.md) for calibration,
timing sensitivity, sustained accuracy and limits. The physical track
reference remains the independent 46-journey movement profile.

## November review — v43 / engine v7 (8 November 2026)

The new 23L23R export has 46 distinct journeys: October's identical 42 plus four
recorded 4–7 November. Frozen October calibration gets 3/4 new journeys correct;
example-44 (5 November, left) is a genuine miss at roughly 60% right. All 46
leave-one-journey-out scores are 40/46 at Finish, 36/46 at 12 s and 25/46 at 16 s.
Version 7 correctness fixes preserve those direction counts, weighting and hold
thresholds. No earlier reliable call or compass override has been demonstrated.
Read docs/november-review.md and docs/november-algorithm-review.md for details.

Interrupted-window recovery, stale/duplicate timestamps and incomplete reading
windows are checked; legacy model metadata/nonfinite values are protected.
Journal patches serialize their reads/writes; database failures recover; import
conflicts and malformed raw rows reject before replacing history; deletion waits
for metadata durability. UI calibration cannot change an active journey; compass
expires; optional compass permission cannot block granted motion; late wake locks
release; rescue downloads preserve the unsaved current recording; label sheet
supports keyboard focus/Escape. Storage keys remain unchanged.

The bundled track reference now aggregates 46 trips. Track observations require
real temporal coverage; missing gravity is not zero. Experimental reconstruction
anchors stops by actual frame timestamps, not compressed indexes after gaps.
It remains research, not a physical map or live predictor. Raw exports and
individual derived traces remain private. Native-only OneDrive is unchanged;
no additional account or hosting was created. App release 43 deploys from
`main` through the existing GitHub Pages site. `npm run verify` runs the complete
local suite. Physical iPhone/OneDrive delivery remains unverified.

## Offline update repair — v42

An actual iPhone still showed v38 after v41 deployed. A new worker/cache alone
did not reload an already-open old document, and unversioned HTML/assets could
be served from separate old caches. app-bootstrap.js now installs the matching
release before loading app.js; HTML/bootstrap/CSS use version URLs; shell
precache bypasses HTTP cache. Online navigation is network-first; offline still
uses a complete cached release. update.html?release=42 is the one-time safe
migration URL for old installations. Never clear IndexedDB/localStorage or
automatically navigate legacy recording tabs. Test tools/test-update.mjs installs
the actual5800ff2v38 before migration and checks preservation/recording safety.

## Current save decision — v41

User explicitly rejects additional signups, payment-card verification, paid or
freemium hosting, and any laptop-on relay. Microsoft account has no Entra tenant;
do not retry Azure/billing setup. The app now uses NativeRecordingSave and
OneDriveSync({nativeOnly:true}): Save to OneDrive after Finish opens iOS's
file/share screen with a prepared real JSON file. OS confirmation is necessary;
never present a share handoff as a confirmed cloud upload. No auto backend or
laptop bridge is deployed. See docs/onedrive-button.md. Retain local recordings
on cancel/failure and hide sharing during recording. Earlier backend notes are
historical/optional and must not override these explicit user constraints.

## October 30 development — v6 confidence, relative position, protected recordings (sw v40)

Read README.md and docs/algorithm-results.md, docs/track-reference.md and
docs/onedrive-setup.md before extending the app. October's export is cumulative:
42 unique real journeys (21L/21R), not 77. The old decision survives untouched;
37/42 LOJO at Finish and 7/7 new journeys with September calibration. v6 changes
probability fitting and missing-data behaviour, not historical branch decisions.
No validated earlier prediction improvement was demonstrated. The promising
7-trip compass separation remains exploratory and is NOT a deployed override.

TrackPosition matches a relative historical movement profile, not metres.
Its broad intervals and pause handling are tested, but there is no measured
junction position or surveyed track geometry. The SVG is explicitly illustrative.
Do not turn its display split into a classifier or claim geographic accuracy.

Finish journals raw data before labelling, even on Skip. Five-second drafts,
recovery/download, no six-minute truncation. Live view is hands-free and fits
iPhone sizes; a single direction/probability replaces the two-row podium.
The historical classifier must not answer when the main engine lacks evidence.

OneDrive requires external Microsoft/Cloudflare setup. To meet the literal
no-Microsoft-token-in-browser rule, the Worker keeps tokens encrypted server-side
and hosts app/API on the same origin for iOS cookie reliability. GitHub Pages
remains local-only. No secrets, deployment, or real OneDrive delivery were created
or tested here; the bundle dry-run and mocked security/failure tests pass.
Never cache /api/ routes or include personal exports in deployment assets.

The earlier notes below describe historical versions, not current behaviour.

## Compass recording (2026-09-28, sw v38) — data collection only

Every motion sample now also carries `heading` (compass degrees clockwise from magnetic north, 0.01°) and `headingAccuracy` (± degrees, iOS only), or `null` when there is no reading. iOS: `webkitCompassHeading`/`webkitCompassAccuracy` on `deviceorientation` (permission requested in the same tap as motion; motion alone still decides whether recording can start). Other browsers: `360 − alpha` from `deviceorientationabsolute`. **Nothing predicts from it** — the engine (v5.1) and everything else is unchanged. The user will collect trips for a few weeks; the point is to test whether a heading reference can see the turn at the points early (the junction-timing requirement the motion sensors could not meet). Before using it: the raw heading is the PHONE's heading, so it moves when the phone turns in the hand — any feature must be a heading CHANGE over a short window with the phone still, and must be checked against orientation (hard requirement), the tunnel's magnetic noise (traction current, steel; watch `headingAccuracy`), and the usual prospective test on trips it was not tuned on. Trips before v38 have no heading fields. `__live-test.html` now feeds a synthetic compass, labels the trip, and checks the saved recording.

## v5.1 (2026-09-28, sw v37) — signal waits no longer shown as firm

The v36 misses were attacked in order. **Changes of mind (0.57 → 0.06 per trip; prospective 1.33 → 0.11): fixed.** All of them came from signal waits outside Brixton, which brake to a halt exactly like the platform. But a wait is further back along the line, so fewer seconds of MOVING have passed (vibration ≥ 0.6 × the 75th-pct cruise; stationary time excluded, so it ignores when recording started and mid-route holds): final freezes 63–93 s, waits 51–72 s. A freeze before 63 moving-seconds is shown frozen but NOT firm (phase `held`, "could be a signal stop"). The cut is the lowest final freeze, chosen with no left/right labels; fitted on the 26 older trips it is the same 63 and, on the 9 newer, catches 8/9 waits and downgrades 0/8 finals. Accuracy is identical at every lead (same value on screen, only the styling differs). Firm calls on screen before the junction (>16 s out): 16/35 trips → 2/35; wrong ones 11/35 → 1/35.

**Still not met, and why (measured):** 80% at 16 s — the best of every reading tried in this project, calibrated at that lead and picked afterwards, is 27/35 (77%): the points are not yet crossed. 80% at 12 s — one pairing reaches 30/35 offline but only 71% streamed; all nine window pairings streamed top out at the shipped 74%; faster display refresh changes ≤ 1 trip either way. A firm call at the junction itself — the freeze needs the final braking (~10–12 s out); median first firm call 8 s before Stop. Prospective frozen-at-Stop 7/9 (78%): trip 27 never re-freezes after its wait (its final braking never gets quiet enough), trip 31 freezes on the wrong side; not tuned on, since those 9 are the only honest test. `__live-test.html?trip=example-32` now checks the signal-wait state in the real app.

**Tried and rejected: "commit early when confident"** (firm call at the first provisional reading past 63 moving-seconds with |z| ≥ c, then stick). Confident readings before the braking are NOT reliable: c=2 → 9/35 trips commit early, only 6 right; c=1.5 → 10/18 right; c=1 → 17/26. Every threshold lowers the frozen-at-Stop number (LOOCV 89% → 80% at c=2, 66–71% below; prospective 78% → 56–67%). With these signals a firm call at the junction and ≥ 80% at Stop are in direct conflict. Moving further needs more trips (especially more waits and right-platform trips) or a new sensor cue, not tuning.

## Current state (2026-09-28) — live call frozen at braking; no post-Stop verdict (FORK_ENGINE_VERSION 4, sw v36)

**User requirement (hard):** only the LIVE call matters. The app exists to impress people in real time; once Stop is tapped the platform is in view and any answer is worthless. So: tapping Stop freezes the screen exactly as it was; there is NO post-Stop verdict anywhere user-facing (`finalVerdict` and its skew calibration were deleted); the live call may never use the current trip's Stop time (past trips' stop times for calibration are fine); nothing may look like a firm call before the junction; success is judged on the display from the junction to the Stop tap and on changes of mind after the call firms up.

**What shipped (fork-engine.js v5 note has the detail).** Same rolling reading as v4 (yaw 16 s + skew 14 s, calibrated at Stop−10 s). New freeze: vibration < 0.45 × cruise for 2 s, where cruise is the **75th percentile** of per-second vibration (v4's median was dragged down by waits outside Brixton, so the final braking never looked quiet enough); holds the reading from when the low run began. Release (train moved off after a wait): ≥ 0.5 × cruise for 4 s, then the screen is cleared for 8 s and the rolling reading resumes. Phases: `provisional` (dimmed, dashed), `firm` (bold), `cleared`. The save pop-up now replays every trip through the real engine (`replayDisplay`, leave-one-out) and reports the display 12 s before Stop and at the Stop tap.

**How it was chosen honestly.** The freeze TRIGGER was picked with no left/right labels: 165 candidates scored only on whether the frozen reading lands 9–12 s before Stop (where the reading peaks: 28–31/35, vs ≤24 from 14 s out). Labels decided only hold 2 s vs 3 s, calibration lead, and the 8 s clear; best-of-family permutation p = 0.0005 (2000 shuffles; shuffled best-of-family median 21/35, 95th pct 25/35, real 31/35).

**Measured (analyze-loocv.mjs, streamed through the shipped class, nothing shown = wrong):**

| s before Stop | 16 | 12 | 10 | 8 | 6 | 4 | 2 | **0** | changes after firm |
|---|---|---|---|---|---|---|---|---|---|
| v4 LOOCV 35 | 63 | 71 | 83 | 77 | 74 | 69 | 74 | **66** | 0.74 |
| **v5 LOOCV 35** | 60 | 74 | 91 | 89 | 89 | 89 | 89 | **89** | 0.57 |
| v4 prospective 9 | 78 | 78 | 89 | 67 | 78 | 78 | 89 | **78** | 1.78 |
| **v5 prospective 9** | 78 | 78 | 78 | 78 | 78 | 78 | 78 | **78** | 1.33 |

(Prospective = calibrated on the 26 trips before 2026-09-01, scored on the 9 after; one trip = 11 points.) Goal targets on LOOCV: frozen-at-Stop ≥ 80% **met** (89%); every point 10 s→Stop ≥ 80% **met** (89–91%); no regression at 10 s **met** (83→91). **Not met:** changes of mind ≤ 0.2 (0.57); stretch ≥ 80% at 12 s (74%) and 16 s (60%). Prospectively v5 is 78% at Stop — the same as v4, below 80%, and one trip worse than v4 at 10 s.

**Why the misses are structural, not tuning.** (1) The final firm call appears 6–9 s before Stop (on screen and right on 46% of trips 8 s out, 86% 4 s out), not at the junction: the braking that marks the moment starts ~10–12 s out, and freezing earlier reads a worse window. (2) A wait outside Brixton (16/35 trips) looks exactly like arriving until the train moves off; the freeze there reads a pre-junction window that is a coin toss (10/19 right) with full apparent confidence. All 20 changes of mind (0.57/trip) come from 14 of those trips (none on the trips without a wait). Cues tested to tell a wait from arriving at freeze time — elapsed time, time since release, vibration before the freeze, sign-free turn activity — either overlap completely or differ by platform side (vibration before the freeze: right trips are rougher), which would bias the call; none was used. A scale-free second trigger (vibration vs its recent maximum) added nothing.

**Tests:** `__live-test.html` (new, ~2 min) plays a real trip into the real app as devicemotion events at real speed, taps Stop, and checks: nothing shown before arming, provisional before firm, firm at Stop, screen unchanged by Stop, no post-Stop verdict, side matches `replayDisplay` — 8/8. `__export-test.html` 13/13 (F2 now checks the replayed pop-up figures: 26/35 at 12 s, 31/35 at Stop), `__v4-test.html` 34/34. The engine's per-sample loop was de-allocated (unused gravity/horizontal-accel filters removed, map/reduce → loops): replay output byte-identical, ~2× faster.

## Renamed and tidied (2026-09-27, sw v34)

Formerly "Victoria Line Motion Lab" / repo `Viccy-Line-Accel-App-Fable-Refactor`. Now **BrixtonVibes**: GitHub repo `ccox1999/BrixtonVibes`, Pages at `https://ccox1999.github.io/BrixtonVibes/`, local folder `Victoria Line Predictor\BrixtonVibes`. Only DISPLAY names changed. **Never rename the storage names** — localStorage key `victoria-line-training-set`, IndexedDB `motion-lab-raw` — or every phone loses its saved trips. Backup files keep the `victoria-training-*.json` name, which `.gitignore` relies on to keep personal data off the public repo.

Removed as obsolete: `fork-engine-v2-report.html` (v2 engine, replaced twice), `ML-INTEGRATION-GUIDE.md` (June plan, long done), `TESTING.md` (duplicated README; console helpers moved there), `__restore-test.html` (needed a deleted file), `__v4-test.html` section F (same), and the `Victoria line vibrations check` folder beside this one (every real trip in its four exports verified identical in the 35-trip file; its July Python prototype was superseded by fork-engine.js). Local test pages run with `node __serve-tests.mjs <page>` (all `__*` files gitignored): `__v4-test.html` 34/34, `__export-test.html` 9/9.

**Save-alert accuracy fixed (sw v35; superseded by the v36 live-display figures above).** It used to report the OLD kNN/logreg classifier's CV accuracy. It now calls `fork-engine.js` `estimateAccuracy(trips)`: leave-one-out over the user's own trips, reporting the rolling live reading 10 s before Stop and the post-Stop verdict (35 trips: 29/35 and 31/35, the same as `analyze-loocv.mjs`; 43 ms in the browser). `calibrate()` was split into `measureTrip` (window values, once per trip) + `fitCalibration` so folds only refit; output verified byte-identical on all 35 trips and all 35 folds. The raw data is loaded once (`loadLabelledTrips`) and shared with `refreshForkCalibration`, which Restore now also calls, so a restored install calibrates immediately instead of at next launch. The 2026-06-20 trip (`Test data.json`, never part of the dataset) was deleted at the user's request.

## Current state (2026-09-27) — first prospective test; live path rebuilt (FORK_ENGINE_VERSION 3, sw v32)

`victoria-training-2026-09-27-19L16R.json` (in this folder, gitignored) adds 9 trips (examples 27-35, 5L/4R) recorded AFTER the skew/kurtosis constants were chosen on examples 1-26 — the first genuinely prospective test. Measured with the new `analyze-loocv.mjs`, which streams every trip through the shipped `ForkEngine` class once per second (the app's cadence), counts silence as wrong, and refits calibration per fold.

**What held and what didn't** (calibrated on the old 26 only, scored on the new 9):
- v3 live path, junction-anchored kurtosis: **4/9, AUC 0.55 — chance.** Retired.
- Post-Stop skew verdict `[arr-22, arr-8]`: **6/9** (was 25/26). 3 of 4 new right trips have skew 0.22-0.32, in the left range. The recordings did not change (60 Hz, |g|, carry pose, every trip ends 2-3 s after the halt) — the jolt that marked right arrivals weakened. Left unchanged (31/35 LOOCV overall) because the alternatives (yaw 8/9 prospective but 28/35 overall) can't be separated on 9 trips.
- Yaw integral `[arr-26, arr-10]` (the July physics hypothesis, fixed on trips 1-15): AUC 0.80 old, **0.85 new** — the one signal that held up.

**New live path (v4, fork-engine.js).** A trailing window needs no arrival estimate: read 10 s before Stop, yaw over `[t-16, t]` and skew over `[t-14, t]` ARE the arrival-anchored windows. Both are z-scored against the user's own trips at exactly that lead and averaged. Once vibration drops below 0.55 x cruise for 3 s (the final braking) the reading from when the decline began is held; it re-arms if vibration returns to cruise for 5 s (a pre-platform hold). LOOCV all 35: **83% at 10 s before Stop** (v3: 74%); prospective **8/9** (v3: 4/9); best-of-family permutation p = 0.0015.

**Not met / known limits.** Flips between 30 and 10 s out: 1.26/trip (target was <= 1) — before ~12 s out the junction hasn't been crossed and the reading is near chance. After long pre-platform holds the hold sometimes fails to re-engage (cruise median includes stationary time), so the last seconds can decay. Shown confidence is under-confident (69% shown vs 83% correct).

**The 2026-09-27 overhaul prompt was tested and mostly rejected.** Its premise — that the post-Stop verdict is ~96% right and the live path is merely held back — is false on new data (6/9). Measured at 10 s out: skew-first/no braking gate 74%, adaptive `[t-30,t]`→`[t-22,t-8]` 63%, plus hysteresis 57%. Passing `recordingComplete=true` in `makeLivePrediction` has no effect (that call only feeds the kNN fallback, which never runs while the engine answers), and confidence caps change the number shown, never the side. Run `node analyze-loocv.mjs <export.json> [--train-before YYYY-MM-DD] [--trips]` to re-measure after any change; treat the next several trips as the next prospective test.

**Backups are now compact (sw v33).** `exportAsFile` writes `JSON.stringify(data)` with no indentation: the raw data is ~250k small nested objects, so indentation made a 35-trip backup 98 MB instead of 65 MB. Restore parses both forms. The 19L16R file had been rewritten by an earlier session with PowerShell `ConvertTo-Json` (220 MB, BOM, column-aligned indentation) while stripping 10 Test-Data fakes from the app's 24L21R export; it was re-saved compactly and verified identical. **Never round-trip these exports through PowerShell's ConvertFrom/ConvertTo-Json** — use Node. Verified in headless Edge by `__export-test.html` (9/9: restore compact + old indented files, backup, round trip, dedup, fork calibration). Headless Edge gotchas: pass `--disable-extensions --disable-sync` (force-installed extensions otherwise start their own sign-in flows), and on Windows `path.resolve` the server root before a `startsWith` containment check or every request 403s.

---

## Previous state (2026-07-31) — fork-engine.js is now the live prediction path

Analysis of `victoria-training-2026-07-31-9L6R.json` (15 trips, 9L/6R, full raw) found a **physics-derived rule that beats the learned pipeline**, and it is now wired in as the primary live engine ([fork-engine.js](fork-engine.js), FORK_ENGINE_VERSION 1). FEATURE_VERSION is **untouched** — no re-extraction, the kNN/logreg path is intact and still runs as the fallback when the engine has no verdict.

**Signal.** Signed yaw (rotation vector projected onto gravity — orientation-invariant, hard requirement satisfied) integrated over a bounded window before arrival. LOOCV, threshold refit per fold: `[arr-26, arr-10]` AUC 0.98 (final call), `[arr-22, arr-16]` AUC 0.91 (pre-visibility). The S-bend cancellation documented on 2026-07-09 is REAL and is exactly why the window is bounded — widen it to `[arr-34, arr-4]` and AUC collapses to 0.67. Separation does **not** invert under ±4 s of window shift, so this is not a single-S-lobe artefact.

**Why it can beat the passenger's own eyes.** The train must cross the points to reach its platform and the points are upstream of the platform mouth, so the deciding evidence is necessarily recorded before the platform is visible. Backward-integrated braking profiles put the middle carriage at the tunnel mouth ~16 s before the stop (65 m to go, 10-12 m/s).

**Triggering — the part that was actually hard.** Sensors cannot distinguish the final approach from an intermediate stop or a Brixton pre-platform hold (the 2026-07-22 finding). The fix is a **route prior**, not a signal heuristic: the user's protocol is Stockwell departure -> Brixton arrival, nothing outside. Over 15 trips the fastest journey is **93.1 s** and every mid-journey stop began between **37 s and 94 s**, so a stop starting before `MIN_JOURNEY` (85 s) is never the arrival — that one rule rejects 13/14 mid-journey stops with certainty. `AUTO_ARM_AT` (75 s) then makes the braking detector sensitive for the real approach. Dead reckoning was tried as an alternative anchor and **failed** (58-753 m estimated for a ~1.4 km route): a hand-held phone has no heading reference without a magnetometer. Elapsed time is drift-free.

**Measured, LOOCV with sign+threshold+scale refit per fold, streaming through the shipped JS:**

| when | correct |
|---|---|
| 22 s before arrival | 11/15 (73%) |
| 20 s before arrival | 12/15 (80%) |
| 18 s before arrival | 13/15 (87%) |
| 16 s before arrival (platform visible) | 13/15 (87%) |
| final call on Stop | 13/15 (87%) |

Base rate (always-left) is 9/15 = 60%.

**Architecture notes.**
- `finalVerdict()` is the authoritative answer and is only called once the user taps Stop, because it trusts the recording's endpoint as the arrival instant. The live path genuinely cannot know it has arrived — the same live/complete split `recordingComplete` already encodes. An earlier version tried to detect arrival live via sustained quiet and **fired on 0/15 trips**, because the user stops within ~1 s of the halt so a dwell never exists (the 2026-07-19 lesson, rediscovered).
- `calibrate()` derives sign/threshold from the user's OWN labelled trips. gx/gy/gz sign conventions differ per platform, so a hard-coded sign could silently invert every prediction on a new device. Runs off the hot path (`refreshForkCalibration()` at init and after each label) because it reads every raw recording out of IndexedDB.
- `yawIntegral` binary-searches its start index; it runs ~1x/s against a buffer that grows to ~9000 samples. Only the last sample of each batch computes the verdict.

**Known limitations (do not paper over).**
- The live reading flips several times per approach and is poor in the last few seconds, where the trailing window has passed the fork into a dead zone. An "evidence floor" that held the last informative reading halved the flipping but cost real accuracy earlier (18 s out 87%->73%, 20 s out 80%->60%), so it was **rejected** — earliness is the point. The note text marks the live reading provisional.
- `MIN_JOURNEY`/`AUTO_ARM_AT` are route- and habit-specific (Stockwell->Brixton, this boarding protocol). They are wrong for any other journey and there is no runtime check that the user is on that route.
- Selection-corrected permutation for the pre-visibility window is p=0.057 at n=15 — a real effect, borderline significance. Constants are fitted on all 15 trips; only the per-fold threshold is honest-by-construction.
- Learned models were tested on the same pre-visibility window (logistic L1/L2, LDA, MLP 8 and 32x16, random forest, each fitted inside LOOCV): best 0.73, all below the single physical feature's 0.87, none significant. Don't reach for a NN at this n.

---

## Current state (2026-07-22) — MAJOR: anchor was landing on Brixton's pre-platform hold, not the true arrival

At n=9 (6L/3R, `Wednesday_vibrations_2.json` uploaded by the user, not in-repo), investigating the user's "how does it handle mid-journey stops" question found the v5 anchor was systematically wrong: on **5 of 9 real trips**, it locked onto a stop ~75-95s in, followed by **30-70+ seconds of further genuine train motion** that never settled before the recording ended (confirmed: NOT walking, user always stops recording at the true halt). User confirmed the physical mechanism: Brixton, a busy terminus, sometimes makes the train wait for the platform to clear before its final approach — the anchor was catching that wait, not the arrival, meaning the fork window had been sampling the wrong segment of the journey on more than half the "dwell"-type trips.

Tried and REJECTED three universal signal-only fixes after real-data validation (each looked good in isolation, broke on real cruising/tail data): reject-if-any-later-motion (breaks legitimate long walk-off tails), a braking-trend gate (real curves/speed-limits produce equally strong false "braking" slopes 20-55% of the time in known-cruising windows), stationary-threshold recalibration (no single value both catches the true end and avoids flagging real cruising as a stop). **Conclusion: no signal-only heuristic can reliably tell "arrived, imperfectly settled" from "still moving" — this is a hard sensor limitation, not a tuning problem.**

**Shipped fix (FEATURE_VERSION 6, commit 39bf8ff):** scope the assumption to where it's actually true rather than fight the physics. [features.js](features.js) `anchoredForkWindow` — tiers 1/2 now reject a candidate if meaningful motion resumes before the recording ends (quiet_remainder, tolerates a brief trailing grab burst) — correct in both live and saved contexts, a pure improvement. New **tier 4 "assume-complete"**: trusts the recording's own grab-trimmed endpoint when no earlier tier qualifies, but ONLY when the caller passes `recordingComplete=true` (new 4th param on `extractForkFeatures`/threaded through `computeApproachProfile`, which always passes true internally since it's only ever called on finished recordings). [app.js](app.js) wiring: the live forecast (`makeLivePrediction`) leaves it false/default (unaffected, still conservative); `labelAndSaveToTrainingSet`, both `reprocessFeatures` call sites, and `generateFakeTrainingData` all pass true. This architectural split — not a better threshold — is what made the fix work: a live, in-progress recording genuinely cannot know it has less to distinguish a wait from arrival, but a recording the user has already tapped Stop on can lean on that fact.

**Validated:** all 5 previously-mis-anchored real trips now land within 1-2s of the true end (was 48-62s off) — checked through the actual shipped code, not just a Python port. Harness grew to 39 assertions (new section I: tier-4 + reject-early-hold regressions; G6 retargeted to the live-mode-relevant path). **Payoff:** `world_yaw_mean` — the original feature the whole orientation-invariant design was built around, which had shown ~zero separation in every prior round of this project — now shows AUC 0.89 between classes. Still not proven at n=9 (permutation p≈0.22, majority-baseline-tying deployed-pipeline LOOCV since Fisher weighting needs 5/class and right=3) — a large, real effect-size jump, honestly not yet statistically significant. Next right-platform trips are high-value: right is still the bottleneck class, and each new trip both grows n AND is now extracted from the physically-correct window.

---

## Previous state (2026-07-21) — 7-trip analysis: Fisher-weighting threshold raised 3→5

Analysed the current dataset (`Newest vibration data.json`, 7 real trips, 4L/3R, all with full raw data and correctly v5-anchored — 4 dwell, 2 short-stop, 1 end-of-braking; anchor type does NOT correlate with label, ruling out a windowing-artifact confound). Headline finding, established by proper permutation test (re-ranking/re-fitting inside every shuffle, not just the real fold): **the deployed classifier (all 27 orientation-invariant features, Fisher-weighted from 3/class) scored LOOCV 1/7 — worse than 93–97% of random label permutations.** That's not "no signal", it's actively anti-correlated: with only 3–4 examples per class, Fisher's within-class spread estimate is itself too noisy to trust, so it amplifies incidental noise directions instead of the real one. Disabling Fisher weighting at the same n (plain uniform z-scored kNN) reverted to unremarkable chance-level accuracy (2–3/7, p≈0.6) — confirming the weighting mechanism, not the data, was the problem.

**Fix:** [classifier.js](classifier.js) `KNNClassifier._ensureNormCache` — Fisher-weighting activation threshold raised from `>= 3` to `>= 5` per class, matching the bar `selectBestModel`'s CV search already requires elsewhere before trusting anything data-driven. Pure classifier-side change, no feature extraction touched, so FEATURE_VERSION is unaffected — no re-extraction or user action needed, takes effect on the next classifier build. Verified via harness (36 assertions; new H1 confirms Fisher weighting still correctly resolves a borderline case once 5/class is reached — the fix doesn't break the mechanism, just gates it appropriately). Full Python permutation-test scripts from this session are NOT saved in-repo (scratch analysis); rerun similarly against any future export if revisiting.

**Diagnostic-only teaser (not validated, do not deploy on this alone):** among individual features, `approach_yaw_lead` and `approach_yaw_trend` (the S-bend swing-order features) direction roughly matches the physics hypothesis again (right trips lean toward positive lead / near-zero trend, left trips negative lead / positive trend), and single-feature threshold LOOCV hits 5/7 on several candidates — but at n=7 this is exactly the kind of cherry-picked-from-27-features result the permutation testing above shows can't be trusted yet. No feature-set change made on this basis.

**Status:** still below the 5/class bar for the classifier's own CV-search and Fisher weighting to activate meaningfully (4L/3R). Next 1–2 right-platform trips are the most valuable data — right is the bottleneck side.

---

## Previous state (2026-07-19) — v5: arrival anchor no longer needs stillness

Post-fix real trips (2026-07-14/16/17, all with full raw data — the IndexedDB fix works) revealed the user's actual recording habit: the recording is stopped within ~2 s of the train halting, sometimes while it is still crawling, so the v4 anchor's required 8 s stationary dwell NEVER exists and every trip fell to the unanchored trailing window (contaminated by the phone-grab burst). **The anchor must not require stillness at the end — user requirement.**

`anchoredForkWindow` is now three tiers, tried in order (returns `{start, cease, type}`):
1. **"dwell"** — the old ≥8 s stationary stretch, scanned from the end (unchanged, most reliable; catches walk-off recordings like the 07-09 trip).
2. **"short-stop"** — a quiet run ≥1 s (`SHORT_STOP_SEC`) within the last 45 s (`TAIL_SEARCH_SEC`): scanning backwards, the LAST sub-threshold run is the arrival, since walking/handling never produces one; a trailing grab burst is skipped naturally.
3. **"end-of-braking"** — no quiet run at all (stopped while crawling): trim up to 6 trailing seconds whose RMS jumps >1.8× (`HANDLING_TRIM_RATIO`) the **minimum** of the preceding 4 s (min, not mean — the braking ramp inflates a mean and hides the grab spike), then anchor at the trimmed end, gated on the last 2 s being at crawl level (< `NEAR_STOP_RMS` 0.45) so a mid-cruise cut is never mistaken for an arrival.

**FEATURE_VERSION → 5** (window semantics changed for any recording without a long dwell) — on next load/restore every raw-carrying example re-extracts and gets a fresh profile; profiles now record `anchorType`. Validated on all 4 real raw trips (dwell / short-stop ×2 / end-of-braking, arrival points sensible, tails excluded) and in the harness: `__v4-test.html` now 35 assertions (G1–G6 cover the three tail habits, feature agreement between dwell and stop-at-halt tails of the same physics, and the mid-cruise no-anchor gate); `__restore-test.html` 7 assertions proves the real 4-trip restore file re-extracts to v5 with ALL FOUR ANCHORED. Known transient: during live recording, a smooth/slow moment can briefly satisfy tier 3 and anchor the rolling forecast early — harmless (re-evaluated every second), never affects stored training data. sw cache **v24**.

Current dataset: `victoria-training-2026-07-19-3L1R-raw-only.json` (parent folder) = the 4 real full-raw trips (3L/1R). The 28 few-second test blips from 07-09 and the 9 raw-less old trips are excluded. Classifier needs 5+ per side — right-platform trips are the bottleneck (1 raw right total).

---

## Previous state (2026-07-09) — dataset analysis + raw-data fix + feature v4

Analysed the first 11 REAL labelled trips (`victoria-training-2026-07-09-5L6R.json`, 5L/6R, kept outside the repo). Three findings drove this session's changes:

1. **The localStorage quota fallback was destroying raw data.** One trip's `rawMotionData` is ~3 MB of JSON vs Safari's ~5 MB quota, so from the second real trip onward every `TrainingSet.save()` hit quota and the fallback stripped raw data from EVERY stored example. Only the newest example survived with raw data (plus example-1, which lives in `Test data.json`). **Fix:** new `raw-store.js` (IndexedDB, keyed by recordingId); `save()` moves raw there first and localStorage keeps only features/metadata/profile. Exports (`exportAsFile`/`triggerDownload`, now **async**) re-inline raw from IDB so backups stay self-contained v3-format files; `load()` migrates any legacy inline raw to IDB; `remove()`/`clear()` delete from IDB; `reprocessFeatures()` fetches raw from IDB on demand. `navigator.storage.persist()` requested at init.
2. **The stored v3 feature vectors carry NO validated left/right signal.** LOOCV of the deployed pipeline: **3/11** (majority baseline 6/11). Best honest protocol found (roughness features + logistic regression): 7/11, permutation test p≈0.17 — chance. Physics explains it: the Brixton approach crossover is an **S-bend onto a parallel road → ~zero net heading change**, so `world_yaw_mean` over any window averages the fork away by construction (confirmed in both raw recordings: lefts read −0.48 mean, rights −0.88 — same sign, no separation). The discriminating information is the S-curve's TIME ORDER and where the switch-clatter roughness sits — destroyed by every v3 aggregate, and unrecoverable for the 9 raw-less trips.
3. **FEATURE_VERSION 4** adds orientation-invariant approach-shape features over the last 30 s before the terminal stop: per-third clipped world-yaw means (`approach_yaw_early/mid/late/net`), OLS `approach_yaw_trend` + `approach_yaw_swing` + `approach_yaw_lead` (which way it swerved first) over the last 20 s, and per-third vertical-accel RMS (`approach_vert_rms_*` — the switch-clatter hypothesis: rights looked rougher, AUC≈0.7, unproven). Every trip now also stores a compact per-second `approachProfile` (yaw/vertRms/horizRms for the last ≤60 s before rest, ~1 KB) in localStorage — the analysis lifeline that would have made this session's dead end impossible. `computeApproachProfile` is exported by features.js; reprocessFeatures takes it as an optional 4th arg and backfills.
4. **Classifier now trains ONLY on `ORIENTATION_INVARIANT_KEYS`** (exported by features.js; classifier.js imports it and prunes in selectBestModel). Device-frame features are still extracted for debugging but structurally cannot influence predictions — verified by a poisoning test. This is a user HARD REQUIREMENT: the model must never learn carry orientation as a label proxy.

**Verification:** headless-Edge harness (`__v4-test.html`, gitignored, kept in repo folder) — 29/29 assertions: orientation invariance across random device orientations (<1e-6), synthetic S-bend trips classified correctly in unseen orientations, IDB round-trip/migration/export-inlining/reprocess/delete, real-dataset load + reprocess (exactly 1 raw-carrying example upgraded). Run it: `python analyze-server` style — serve the PARENT folder (`python -m http.server` won't take POSTs; use the report-server pattern: page POSTs results to `/report`) and open the page in `msedge --headless=new` (note: `--dump-dom --virtual-time-budget` does NOT wait for dynamic imports/IndexedDB — use the POST-back pattern). sw.js cache → **v23**, `raw-store.js` added to APP_SHELL.

**Honest status:** on the existing 11 trips nothing beats chance (new pipeline LOOCV 4/11 on stored vectors — expected, the vectors are information-free). The v4 features are validated on synthetic physics only. **Next step is DATA:** ~10+ new trips recorded with the fixed app (raw + profile retained). Collection protocol: keep the phone still (pocket/lap) from ~1 min before arrival until the train fully stops — example-1's fork window is contaminated by pre-arrival passenger movement (163 °/s hand jerks vs the ~5 °/s fork signal). Then re-run the offline analysis (see `ANALYSIS-2026-07-09.md` in the parent folder) against the raw data + profiles to find the real discriminator and set the window/features accordingly.

---

## Previous state (2026-07-01) — review pass: import hardening + fixes

Review of the whole app; all fixes verified by a headless-Edge test harness (17 assertions) that replayed the exact Restore-button flow against a REAL v3 export from the live app (`Test data.json`, 1 example, pre-`featureVersion`), so **backward compatibility with the current export format is proven**, not assumed. Changes:

- **`TrainingSet.mergeFrom` assigns FRESH local ids to merged examples** (was: kept imported ids). Every device numbers from `example-1`, so restoring a backup into a non-empty set virtually guaranteed id collisions — and `remove(id)` / the history delete button silently deleted the WRONG recording. `recordingId` (the cross-device dedup key) is preserved; exports that lack one get it backfilled from the new id instead of all deduping against each other as `undefined`.
- **`TrainingSet.fromJSON` validates + normalises labels** (lowercases; skips non-left/right with a warning). One bad label in a hand-edited backup used to make every later `addTrainingExample` throw — killing the live forecast and making the post-label save alert report a false "Failed to save". `selectBestModel` also filters malformed examples as defense-in-depth.
- **`stopRecording` retries `ensureTrainSet()`** before offering the label sheet, so a transient startup failure can no longer silently discard a labelled trip.
- **`state.epochBase` re-anchored at every `startRecording`** — `Date.now()` ticks during iOS page suspension, `performance.now()` doesn't, so the load-time offset drifted by total suspended time and put exported `rawMotionData` epoch times hours behind reality on a long-lived PWA. Relative spacing was always correct.
- **History delete reads `e.currentTarget`** (not `e.target`) so future markup inside the button can't break it.
- **`.gitignore` added** — `Test data.json` (a real 3.9 MB personal sensor export sitting untracked in the folder) and `victoria-training-*.json` can no longer be accidentally committed to the public repo.
- README drift fixed (forecast updates every ~1 s from the fork-anchored window, not "every 5 s from the last 10 s"; model selection documented; icons section updated — they exist).
- Service worker cache → **v22**.

Verification harness (not committed): a temp `__import-test.html` module page served by `python -m http.server`, run via `msedge --headless=new --dump-dom --virtual-time-budget` through `cmd` (PowerShell swallows Edge's stdout). Covers: restore into empty set; restore into colliding set (unique ids, preserved recordingId/label/9393-sample raw data); `reprocessFeatures` upgrade to FEATURE_VERSION 3 (45 finite features); re-import dedup; label normalisation; `selectBestModel`+`predictProbability` surviving junk labels; v3 export shape round-trip; ~4 MB localStorage save/load.

## Previous state (2026-06-21)

**What it does:** A PWA for recording iPhone motion data (acceleration + rotation + gravity) on the Victoria Line, classifying which platform the train is heading for (left or right fork at Brixton) using k-NN / logistic regression (auto-selected by CV) with z-score normalization and Fisher-weighted features. Orientation invariance comes from projecting each sample onto the per-sample gravity vector (no integration → no drift) — NOT from trajectory reconstruction (that was tried and removed; see below).

**Data persistence:** All training data (features + full raw motion data) auto-persists to localStorage when you label a trip. Auto-backup to internal localStorage as fallback. Manual backup/restore via JSON download/import.

**UI (streamlined):** Record → Stop → Auto-prompt to label → Done. Data visible in collapsible history panel with delete per-recording. Test Data button for development. Backup/Restore buttons for manual export/import.

**Key implementation details:**
- `features.js`: ~25 features. The orientation-invariant left/right signal is `world_yaw_mean/peak` + `vert_accel_rms`/`horiz_accel_rms`, computed by projecting each sample onto the per-sample gravity vector (no integration → no drift). Plus device-frame time/frequency/statistical features (RMS, peak, skew, jerk, FFT bins, spectral entropy) that Fisher weighting down-weights when phone orientation varies between trips.
- **Fork-localised extraction (`extractForkFeatures`) — the feature window matters more than the feature list.** The fork is a brief (~few-second), gentle (~a few °/s) sustained yaw buried in a recording that can run minutes; averaging `world_yaw_mean` over the whole trip dilutes it ~30× toward zero. Features are extracted from a single 10 s window, located by **ROUTE ANCHORING (v3)**: the journey is a fixed Stockwell→Brixton run that always ends by stopping at the Brixton terminus, and the fork is the last sustained turn on the approach — so the window is the one ENDING where the train comes to rest. The terminus stop is found from the orientation-invariant horizontal-acceleration level (gravity-projected, `< STATIONARY_ACCEL_RMS = 0.2 m/s²` for `≥ MIN_TERMINAL_STOP_SEC = 8 s`), scanning from the end so it locks onto the LAST stop (terminus, not a mid-route hold); `anchoredForkWindow` then walks back to the moment of rest, and requires the pre-stop window to itself contain motion (else it's a stop-after-a-stop, e.g. standing on the platform, and the real approach is earlier). Anchoring by POSITION beats the old amplitude rule because the fork yaw is tiny next to hand jerks and the route's own curve. **Validated on real data:** on the one labelled trip, anchoring moved the window from 1–11 s (boarding fumble, peak 163 °/s hand jerk) to 73–83 s (the actual Brixton approach, peak 32 °/s, train-level). **Fallback (the old v2 selector):** when there is no clean terminal stop (recording cut short, mid-route holds only), pick the 10 s window of largest |mean world-frame yaw|, CLIPPING per-sample yaw to `FORK_YAW_SELECT_CLIP = 30 °/s` so a hand jerk can't outscore the real fork; then whole-recording for sub-window or gravity-less (old) data. **Both** the saved training example **and** the live forecast call `extractForkFeatures`, so their feature distributions match (the synthetic Test Data trips append a stationary tail so they take the same anchored path).
- **Feature versioning + reprocessing.** `features.js` exports `FEATURE_VERSION`; each stored example records the version that produced its `features`. On load (and after Restore), `TrainingSet.reprocessFeatures` re-extracts any stale example from its stored `rawMotionData`, so changing the extractor never leaves a training set mixing two incompatible feature scales. (v3 examples carry full raw data precisely so this is possible.)
- **REMOVED (do not re-add):** a full "inertial navigation / trajectory reconstruction" block (gyro→rotation-matrix integration + double-integrated position, with traj_curvature/range and world-frame jerk features). Its matrix update was mathematically wrong (corrupted R after step 1), and even corrected, doubly-integrated accelerometer position is a drift-dominated random walk — those features were noise. The gravity-projection features above are the correct way to get orientation invariance.
- `classifier.js`: k-NN (k=5) with z-score normalization (stdDev floored at 0.01) + Fisher-style class-separation weighting (only engaged when ≥3 examples per class, else uniform). `predict()` takes an optional `minConfidence`; the live forecast uses 0.6 so a 3/2 split shows "Not sure" instead of a coin-flip.
- Accuracy is estimated honestly via repeated (15×) held-out cross-validation after each label, shown in the save alert once there are ≥5 examples per class.
- `training-set.js`: v3 format stores features + raw motion data + metadata (incl. `featureVersion`) per example; `reprocessFeatures(extractFn, version)` re-extracts stale examples from raw data.
- Service worker cache (v22 as of 2026-07-01): offline support via app-shell pattern, now incl. icons. (Bump on every edit.)
- PWA-ready: installable to home screen, better storage persistence than bookmarked URL.

**ML caveats / open questions:**
- The underlying physical signal (which Brixton fork the train takes) is small and brief — a gentle low-speed switch near the terminus. `world_yaw` is the most likely discriminator. Real-world accuracy is unproven; the CV estimate after labeling is the source of truth. `extractForkFeatures` now route-anchors each example onto the approach just before the terminus stop instead of averaging the trip away, which should be the biggest accuracy lever short of more/better data — but with only one labelled trip so far, the left/right SEPARATION (and the decision threshold) cannot be validated until `right` arrivals are recorded. The `STATIONARY_ACCEL_RMS`/`MIN_TERMINAL_STOP_SEC` thresholds are calibrated from that single trip and may need a small retune as real data accumulates.
- Device-frame features only help if the phone is held consistently across trips; Fisher weighting is what's supposed to suppress them otherwise, but on tiny datasets that weighting is itself noisy. Fewer/better features may beat the current ~25-dim set — worth revisiting once real data exists.
- **Sign ambiguity from carry direction** is not yet handled: world-frame yaw about gravity is invariant to which way the phone faces horizontally, so a left fork should read the same sign regardless of facing — but if a future device/axis convention flips the gravity sign, the left/right labels would swap. The classifier learns whatever is consistent within the user's own labelled set, so this only bites if carry/convention changes mid-dataset. Worth a held-out-session check once real data exists.
- **Possible next step:** a matched-filter / shape feature on the (low-passed) yaw-rate transient through the crossover, which is what published IMU fork-detection methods use — likely stronger than the current aggregate mean/peak, but a bigger build. Deferred until real trips confirm the current approach.

---

## Next Steps: Automatic OneDrive Cloud Sync

**Goal:** Automatic backup to OneDrive folder, but ONLY when app detects it's running on the user's phone (device fingerprinting). If opened on someone else's device, data stays local-only (no OneDrive sync).

**What to implement:**

1. **Device fingerprinting (SHA256-based)**
   - Collect device properties: screen dimensions, CPU cores, GPU info, user agent
   - Hash them with SHA256 (one-way, can't reverse or spoof without having the phone)
   - On first "Link OneDrive": store hash in localStorage
   - Before every sync: verify current device fingerprint matches stored hash
   - If mismatch: refuse OneDrive sync, keep data local

2. **OneDrive OAuth integration**
   - Add "Link OneDrive" button to UI
   - OAuth flow to get access token + refresh token
   - Device fingerprint protects the tokens: only this phone can use them
   - Add "Unlink OneDrive" button to revoke access

3. **Automatic sync on label**
   - After every `labelAndSaveToTrainingSet()` call
   - If device fingerprint matches AND token exists: append to OneDrive file
   - If sync fails (network down, token expired): silently fail, data stays local
   - Next time app syncs successfully, catch up any missed examples

4. **OneDrive folder structure**
   - Create `/Motion Lab Training/` folder on user's OneDrive
   - File: `victoria-training-YYYY-MM-DD.json` (rolling daily file)
   - Append each new example (features + raw motion data + timestamp + label)
   - User can download from OneDrive as backup or restore on another device

**Two architectural approaches:**

**Option A: Vercel backend (RECOMMENDED)**
- User clicks "Link OneDrive" → redirects to Vercel Function
- Function handles OAuth token exchange securely (tokens never in browser)
- Function returns safe session ID to app
- App syncs via Function (tokens stay server-side, safer)
- Cost: ~$0-2/month (Vercel free tier)
- Security: High (tokens hidden)

**Option B: PKCE (browser-based, no backend)**
- User clicks "Link OneDrive" → browser OAuth flow with PKCE
- App gets token directly, stores in localStorage
- App syncs directly to OneDrive using token
- Cost: $0
- Security: Medium (tokens in browser, but device fingerprinting prevents misuse)

**Status:** Not started. Awaiting decision on Option A vs B before implementation.

**Files that will change:**
- `app.js`: add device fingerprinting logic, OneDrive sync on label, link/unlink buttons
- `index.html`: add "Link OneDrive" / "Unlink OneDrive" buttons to controls
- `style.css`: styles for new buttons
- New: `onedrive-sync.js` (OAuth + sync logic)
- New: `device-fingerprint.js` (SHA256 hashing, fingerprint verification)
- (Option A only) New: `vercel/` folder with backend function

---

## Key constraints & notes

- **Device fingerprinting is the security boundary.** Without it, anyone with the phone could sync to OneDrive. With it, even if someone borrows the phone, the app won't sync to the owner's OneDrive (only to local storage).
- **Factory reset changes fingerprint** → requires re-linking OneDrive (acceptable tradeoff)
- **iOS updates might shift fingerprint properties** → rare, but would require re-link
- **Fallback is always local:** if sync fails, data is safe in localStorage; no data loss
- **Manual backup/restore stays:** users can still download JSON and email/share it, independent of cloud sync

---

## How to pick up this work

1. Decide: Option A (Vercel backend) or Option B (PKCE, pure browser)?
2. If Option A: set up a Vercel project and create the backend function skeleton
3. If Option B: use the PKCE library (e.g., `pkce` npm package)
4. Implement device fingerprinting first (simplest, no API deps)
5. Wire in OAuth flow
6. Test on two devices: fingerprinting should block sync on the second one
7. Verify manual backup/restore still works as fallback

---

## Handoff notes for next session

- All current tests should pass; no breaking changes planned
- The user installed the app as a PWA (home screen), so localStorage is very persistent already
- User explicitly wants device fingerprinting for security (no auto-sync to others' OneDrive)
- User doesn't want to run their own server, so either Vercel (minimal cost) or pure PKCE (no cost)
- Backup/restore buttons are the safety net; cloud sync is convenience, not the only persistence layer
