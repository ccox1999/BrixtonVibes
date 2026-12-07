/* ============================================================
   BrixtonVibes — app logic
   ------------------------------------------------------------
   Key fixes vs. the original:
   - Rendering is driven by a self-rescheduling requestAnimationFrame
     loop (max one redraw per display frame), not by every sensor
     event. The old "rAF is unreliable on iPhone" comment was a
     misdiagnosis of a loop that stopped rescheduling itself.
   - Canvas sizing never writes inline styles (the old code pinned
     the canvas at its first width forever) and uses clientWidth/
     clientHeight consistently for both the bitmap and drawing.
   - Timestamps use the monotonic performance.now() clock internally;
     exports still contain epoch milliseconds, so the JSON format is
     backwards-compatible with the original.
   - The devicemotion listener is attached only while recording, so
     iOS can power the sensors down when idle (battery).
   - Window lookups use binary search and the draw path allocates
     nothing per frame (no GC hitches on older iPhones).
   - Native ctx.clip() replaces ~80 lines of hand-rolled
     Cohen–Sutherland clipping and the ctx.__lastPoint hack.
   - Saving uses the iOS share sheet (Web Share API) when available,
     falling back to a classic download elsewhere.

   ML Integration:
   - Phase 1: Post-hoc platform prediction after recording
   - Phase 2: Live streaming prediction during recording (~every 5 seconds)
   ============================================================ */

"use strict";

// Dynamic imports for ML modules (loaded asynchronously to avoid blocking startup)
let mlModules = null;
async function loadMLModules() {
  if (mlModules) return mlModules;
  const [features, classifier, trainingSet, rawStore, forkEngine, position, reference, cloud, nativeSave] = await Promise.all([
    import("./features.js"),
    import("./classifier.js"),
    import("./training-set.js"),
    import("./raw-store.js"),
    import("./fork-engine.js"),
    import("./track-position.js"),
    import("./track-reference.js"),
    import("./onedrive-sync.js"),
    import("./native-save.js"),
  ]);
  mlModules = { features, classifier, trainingSet, rawStore, forkEngine, position, reference, cloud, nativeSave };
  return mlModules;
}

(() => {
  // ---------- Configuration ----------------------------------------------

  const TIME_WINDOW_MS = 8000;     // visible time span of the charts
  const MAX_BUFFER_POINTS = 20000; // raw history retained for export
  const TRIM_CHUNK = 2000;         // trim this many at once (amortised, not per-event)
  const STATS_UPDATE_MS = 150;     // throttle for the text counters
  const SENSOR_WATCHDOG_MS = 2500; // "no data arriving" warning delay
  const COMPASS_MAX_AGE_MS = 1000; // never repeat a stalled compass as fresh evidence
  const GRAVITY = 9.81;            // m/s² per g
  // Normal samples arrive ~16–20 ms apart. A gap far larger than that means
  // the OS stopped delivering samples (e.g. iOS parks the main thread during
  // a scroll). Break the trace across such gaps instead of drawing a
  // misleading straight line through data that was never captured.
  const SENSOR_GAP_MS = 250;

  // Series definitions — colours kept in sync with style.css variables.
  const ACCEL_CHART = {
    // ±1 g: train motion lives well inside ±1 g of linear acceleration, so
    // the old ±4 g range squashed the interesting detail into the middle
    // half of the chart. Values beyond the range simply draw off-canvas.
    yMin: -1, yMax: 1, step: 0.5,
    label: (v) => `${v.toFixed(1)} g`,
    series: [
      { color: "#ff375f", accessor: (e) => e.ax / GRAVITY },
      { color: "#32d74b", accessor: (e) => e.ay / GRAVITY },
      { color: "#64d2ff", accessor: (e) => e.az / GRAVITY },
    ],
  };

  const GYRO_CHART = {
    yMin: -360, yMax: 360, step: 90,
    label: (v) => `${v.toFixed(0)}\u00B0/s`,
    series: [
      { color: "#ffd60a", accessor: (e) => e.rotationAlpha },
      { color: "#ff9f0a", accessor: (e) => e.rotationBeta },
      { color: "#bf5af2", accessor: (e) => e.rotationGamma },
    ],
  };

  // ---------- DOM lookup (fail fast, visibly) -----------------------------

  function requireElement(id) {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Required element #${id} is missing from index.html`);
    return el;
  }

  let ui;
  try {
    ui = {
      sensorBtn: requireElement("sensorBtn"),
      recordBtn: requireElement("recordBtn"),
      clearBtn: requireElement("clearBtn"),
      generateTestDataBtn: requireElement("generateTestDataBtn"),
      backupBtn: requireElement("backupBtn"),
      restoreBtn: requireElement("restoreBtn"),
      historyCard: requireElement("recordingsList").parentElement,
      recordingsList: requireElement("recordingsList"),
      toggleHistoryBtn: requireElement("toggleHistoryBtn"),
      sensorStatus: requireElement("sensorStatus"),
      sessionState: requireElement("sessionState"),
      sampleCount: requireElement("sampleCount"),
      sampleRate: requireElement("sampleRate"),
      duration: requireElement("duration"),
      accelCanvas: requireElement("accelChart"),
      gyroCanvas: requireElement("gyroChart"),
      trainingStatus: requireElement("trainingStatus"),
      checkAccuracyBtn: requireElement("checkAccuracyBtn"),
      accuracyReport: requireElement("accuracyReport"),
      liveForcastCard: requireElement("liveForcastCard"),
      forecastDirection: requireElement("forecastDirection"),
      forecastProbability: requireElement("forecastProbability"),
      forecastNote: requireElement("forecastNote"),
      saveStatus: requireElement("saveStatus"),
      cloudStatus: requireElement("cloudStatus"),
      sensorWarning: requireElement("sensorWarning"),
      recordLabel: requireElement("recordLabel"),
      saveOneDriveBtn: requireElement('saveOneDriveBtn'),
      saveOneDriveHelp: requireElement('saveOneDriveHelp'),
    };
  } catch (err) {
    console.error("[MotionLab] Startup failed:", err);
    const msg = document.createElement("p");
    msg.className = "noscript-message";
    msg.textContent = `App failed to start: ${err.message}`;
    document.body.prepend(msg);
    return; // nothing else can work without the UI
  }

  // alpha:false lets Safari skip compositing an alpha channel for the charts.
  const accelCtx = ui.accelCanvas.getContext("2d", { alpha: false });
  const gyroCtx = ui.gyroCanvas.getContext("2d", { alpha: false });
  if (!accelCtx || !gyroCtx) {
    console.error("[MotionLab] Canvas 2D context unavailable.");
    setSessionState("Charts unavailable: canvas not supported");
    return;
  }

  // ---------- State --------------------------------------------------------

  const state = {
    recording: false,
    data: [],            // { time, ax, ay, az, rotationAlpha, rotationBeta, rotationGamma, gx, gy, gz, heading, headingAccuracy }
    startTime: null,     // performance.now() ms at recording start
    dataTrimmed: false,  // true once the rolling buffer has dropped old samples
    rafId: null,         // current requestAnimationFrame handle
    lastStatsAt: 0,      // last counter-text update (rAF timestamp)
    watchdogId: null,    // "no sensor data" timer
    epochBase: Date.now() - performance.now(),
    // Smallest observed (performance.now() - event.timeStamp). iOS QUEUES
    // devicemotion events when the main thread is busy (e.g. during a scroll)
    // and flushes them in a burst, so timestamping a sample when its handler
    // runs collapses a whole burst onto one instant. event.timeStamp carries
    // the reading's true creation time instead; this min-filtered offset maps
    // that clock onto our performance.now() timeline (the minimum over samples
    // is the pure clock difference, since handler delay is always ≥ 0). See
    // motionTime().
    motionTsOffset: null,
    // Latest compass reading (degrees clockwise from magnetic north) and its
    // accuracy (± degrees; iOS only), from deviceorientation. The early
    // estimate uses changes in fresh headings. Missing readings stay null.
    heading: null,
    headingAccuracy: null,
    lastOrientationAt: null,
    lastOrientationEventTime: null,

    // ML state (Phase 1 & 2)
    trainSet: null,           // TrainingSet instance (loaded on init)
    trainSetLoading: null,
    calibrationRequest: 0,
    accuracyRequest: 0,
    calibrationDeferred: false,
    classifier: null,         // cached KNNClassifier (Phase 2 live predictions)
    classifierBuiltFor: -1,   // trainSet.count() the cached classifier was built from
    lastPredictionAt: 0,      // timestamp of last live prediction (Phase 2)
    lastLivePrediction: null, // { label, confidence, neighbors } from Phase 2
    forkEngine: null,         // ForkEngine instance for this recording
    forkCal: null,            // calibration derived from the user's own trips
    forkFedUpTo: 0,           // samples already pushed through forkEngine
    lastDisplayedLeader: null,// which direction was on top last time (for podium animation)
    selectedModelName: null,  // "knn" | "logreg" — chosen by cross-validation
    sync: null,
    recordingId: null,
    platformLabel: null,
    memoryUnsaved: false,
    journalTimer: null,
    journalPending: Promise.resolve(),
    tracker: null,
    trackReference: null,
    position: null,
    wakeLock: null,
    wakeLockPending: false,
    lastSampleReceivedAt: null,
    predictionPending: false,
    finishing: false,
    nativeSave: null,
    nativeRecordId: null,
    nativePreparation: 0,
    latestRecordingDurable: false,
  };

  // ---------- Small helpers ------------------------------------------------

  function setSessionState(text) {
    ui.sessionState.textContent = text;
  }

  function setPill(kind, text) {
    // kind: "pending" | "granted" | "denied" — styled in style.css
    ui.sensorStatus.textContent = text;
    ui.sensorStatus.className = `status-pill status-pill--${kind}`;
  }

  // Haptic tick. Android browsers vibrate; iOS Safari has no Vibration API,
  // so this is a deliberate no-op there (iOS exposes no web haptics today).
  function hapticTick(ms) {
    try {
      navigator.vibrate?.(ms);
    } catch {
      /* ignore — purely cosmetic */
    }
  }

  // First index whose .time >= t (data is sorted; performance.now is monotonic).
  function firstIndexAtOrAfter(arr, t) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].time < t) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  // Align odd line widths to the pixel grid for crisp 1px rules.
  function crisp(v) {
    return Math.round(v) + 0.5;
  }

  // ---------- Canvas sizing ------------------------------------------------

  function resizeCanvas(canvas, ctx) {
    const dpr = window.devicePixelRatio || 1;

    // clientWidth/Height = CSS content box (excludes the 1px border), which is
    // exactly the area the bitmap is displayed in. The original mixed
    // offsetWidth (resize) with clientWidth (draw), skewing the scale slightly.
    const cssWidth = Math.max(1, canvas.clientWidth);
    const cssHeight = Math.max(1, canvas.clientHeight);

    const pixelWidth = Math.round(cssWidth * dpr);
    const pixelHeight = Math.round(cssHeight * dpr);

    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
      // IMPORTANT: never set canvas.style.width/height here. The original did,
      // which overrode the CSS `width:100%` and froze the layout size forever.
    }

    // Draw in CSS-pixel coordinates over a high-resolution backing store.
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function resizeAllCanvases() {
    resizeCanvas(ui.accelCanvas, accelCtx);
    resizeCanvas(ui.gyroCanvas, gyroCtx);
    scheduleRender();
  }

  function setupResizeHandling() {
    if (typeof ResizeObserver !== "undefined") {
      // Covers rotation, split view, URL-bar changes — anything that resizes
      // the canvases — without the stacked setTimeout hacks of the original.
      const observer = new ResizeObserver(() => resizeAllCanvases());
      observer.observe(ui.accelCanvas);
      observer.observe(ui.gyroCanvas);
    } else {
      // Fallback for very old browsers.
      let pendingResize = null;
      const onResize = () => {
        if (pendingResize !== null) clearTimeout(pendingResize); // no stacking
        pendingResize = setTimeout(() => {
          pendingResize = null;
          resizeAllCanvases();
        }, 120);
      };
      window.addEventListener("resize", onResize);
      window.addEventListener("orientationchange", onResize);
    }
  }

  // ---------- ML Platform Prediction (Phase 1 & 2) -------------------------

  /**
   * Get the (lazily created) training set, loading any persisted examples.
   */
  async function ensureTrainSet() {
    if (state.trainSetLoading) return state.trainSetLoading;
    if (state.trainSet) return state.trainSet;
    state.trainSetLoading = (async () => {
      const ml = await loadMLModules();
      // Best-effort: ask the browser not to evict IndexedDB (raw recordings)
      // under storage pressure. No-op where unsupported.
      ml.rawStore.requestPersistence();
      const trainSet = new ml.trainingSet.TrainingSet();
      await trainSet.load();
      // Bring any examples saved by an older feature extractor up to the
      // current definition (fork-localised windows + approach shape),
      // re-extracting from their stored raw motion data so the whole set is
      // on one consistent scale — and backfill missing approach profiles.
      // recordingComplete=true: every stored example is, by definition, a
      // finished recording (see extractForkFeatures' tier 4).
      const changed = await trainSet.reprocessFeatures(
        (raw, hz) => ml.features.extractForkFeatures(raw, hz, undefined, true),
        ml.features.FEATURE_VERSION,
        60,
        ml.features.computeApproachProfile
      );
      if (changed > 0) {
        console.log(`[ML] Reprocessed ${changed} example(s) to feature v${ml.features.FEATURE_VERSION}`);
      }
      // Publish only the fully loaded set: another caller must not save an
      // empty, partially loaded instance over the existing phone history.
      state.trainSet = trainSet;
      refreshForkCalibration();
      return trainSet;
    })();
    try { return await state.trainSetLoading; }
    finally { state.trainSetLoading = null; }
  }

  /**
   * Build the best classifier for the current training set. selectBestModel
   * cross-validates an adaptive-k k-NN against logistic regression on the
   * user's own data and returns whichever wins (k-NN by default, LR only when
   * clearly better). The chosen model gates low-confidence calls at 60%.
   */
  async function buildClassifier() {
    const ml = await loadMLModules();
    const trainSet = await ensureTrainSet();
    const sel = ml.classifier.selectBestModel(trainSet.examples, 0.6);
    state.selectedModelName = sel.name;
    if (sel.accuracy != null) {
      console.log(
        `[ML] model = ${sel.name}, top ${sel.featureCount} features, ` +
          `CV ${(sel.accuracy * 100).toFixed(0)}% ` +
          `(all-feature k-NN baseline ${(sel.baselineAccuracy * 100).toFixed(0)}%)`
      );
    }
    return sel.model;
  }

  /**
   * Generate fake training data for testing (10 examples: 5 left, 5 right).
   * Useful for validating Phase 1 & 2 without needing real motion data.
   */
  async function generateFakeTrainingData() {
    try {
      ui.generateTestDataBtn.disabled = true;

      const ml = await loadMLModules();
      await ensureTrainSet();

      // Re-tapping the button replaces previous FAKE examples instead of
      // stacking duplicates. Real labeled trips are left untouched.
      for (const ex of [...state.trainSet.examples]) {
        if (ex.notes && ex.notes.startsWith("Fake")) {
          state.trainSet.remove(ex.id);
        }
      }

      // Each fake trip mimics the physics of taking a fork IN THE WORLD
      // FRAME — a sustained yaw rotation about the world's vertical axis
      // plus a sustained lateral push — then expresses it in a RANDOM
      // device orientation per example. That makes the world-frame yaw the
      // only signal consistent within a class, which is exactly the
      // property a real phone (held however) has on a real train. The
      // classifier's Fisher weighting discovers this on its own.

      // Random orthonormal basis; rows map world vectors to device coords.
      const randomOrientation = () => {
        const rand = () => Math.random() * 2 - 1;
        let r1, n1;
        do {
          r1 = [rand(), rand(), rand()];
          n1 = Math.hypot(...r1);
        } while (n1 < 0.1);
        r1 = r1.map((v) => v / n1);

        let r2, n2;
        do {
          const t = [rand(), rand(), rand()];
          const d = t[0] * r1[0] + t[1] * r1[1] + t[2] * r1[2];
          r2 = t.map((v, i) => v - d * r1[i]);
          n2 = Math.hypot(...r2);
        } while (n2 < 0.1);
        r2 = r2.map((v) => v / n2);

        const r3 = [
          r1[1] * r2[2] - r1[2] * r2[1],
          r1[2] * r2[0] - r1[0] * r2[2],
          r1[0] * r2[1] - r1[1] * r2[0],
        ];
        return [r1, r2, r3];
      };
      const toDevice = (R, w) => [
        R[0][0] * w[0] + R[0][1] * w[1] + R[0][2] * w[2],
        R[1][0] * w[0] + R[1][1] * w[1] + R[1][2] * w[2],
        R[2][0] * w[0] + R[2][1] * w[1] + R[2][2] * w[2],
      ];

      const makeFakeTrip = (direction, turnRateDegPerSec) => {
        const sign = direction === "left" ? 1 : -1;
        const R = randomOrientation();
        // World frame: up = +z. Left fork = anticlockwise yaw (positive
        // about up, right-hand rule) + lateral push; gravity reaction +9.81.
        const rotD = toDevice(R, [0, 0, sign * turnRateDegPerSec]); // (ωx, ωy, ωz)
        const accD = toDevice(R, [sign * 0.3, 0, 0]);
        const gD = toDevice(R, [0, 0, 9.81]);
        const noise = (scale) => (Math.random() - 0.5) * 2 * scale;
        // Approach turn: a sustained world-vertical yaw + lateral push.
        const moving = Array.from({ length: 3000 }, () => ({
          ax: accD[0] + noise(1),
          ay: accD[1] + noise(1),
          az: accD[2] + noise(1),
          // rotationRate axis mapping: alpha = about z, beta = x, gamma = y
          rotationAlpha: rotD[2] + noise(15),
          rotationBeta: rotD[0] + noise(15),
          rotationGamma: rotD[1] + noise(15),
          gx: gD[0] + noise(0.05),
          gy: gD[1] + noise(0.05),
          gz: gD[2] + noise(0.05),
        }));
        // Brixton terminus stop: a stationary tail (≈0 accel, ≈0 rotation, same
        // orientation) so extractForkFeatures' route-anchored selector has a
        // final stop to lock onto, exactly like a real trip. Without it, fake
        // trips would have no terminal stop, drop to the yaw-amplitude fallback,
        // and form their own little feature cluster — the train/inference
        // mismatch the shared extractor exists to prevent.
        const stopped = Array.from({ length: 720 }, () => ({
          ax: noise(0.05),
          ay: noise(0.05),
          az: noise(0.05),
          rotationAlpha: noise(1),
          rotationBeta: noise(1),
          rotationGamma: noise(1),
          gx: gD[0] + noise(0.05),
          gy: gD[1] + noise(0.05),
          gz: gD[2] + noise(0.05),
        }));
        return [...moving, ...stopped];
      };

      const fv = ml.features.FEATURE_VERSION;
      for (let i = 0; i < 5; i++) {
        const turnRate = 30 + i * 4; // 30–46 °/s, varied per example
        // Route through the SAME extractor as real trips so fake and real
        // examples share one feature scale (extractFeatures over a 50 s fake
        // trip vs extractForkFeatures over a 10 s window differ in the
        // length-dependent features — energy, FFT — which would otherwise make
        // the fake data its own little cluster).
        const left = ml.features.extractForkFeatures(makeFakeTrip("left", turnRate), 60, undefined, true);
        state.trainSet.add(left, "left", { notes: `Fake left ${i}`, featureVersion: fv });
        const right = ml.features.extractForkFeatures(makeFakeTrip("right", turnRate), 60, undefined, true);
        state.trainSet.add(right, "right", { notes: `Fake right ${i}`, featureVersion: fv });
      }

      await state.trainSet.save();

      console.log("[ML] Generated 10 fake training examples");
      alert(
        "✓ Created 10 fake training examples (5 left, 5 right).\n\n" +
          "To test: record ~10 seconds while steadily turning the phone " +
          "(or yourself, in a swivel chair) in one direction — ANY phone " +
          "orientation works.\n\n" +
          "Turn anticlockwise (seen from above) → LEFT\n" +
          "Turn clockwise → RIGHT\n\n" +
          "(Some devices report mirrored signs — then the labels swap. " +
          "What matters is the two directions give opposite, consistent " +
          "answers.)"
      );

      await updateTrainingStatus();
    } catch (err) {
      console.error("[ML] Failed to generate fake data:", err);
      alert(`Failed: ${err.message}`);
    } finally {
      ui.generateTestDataBtn.disabled = false;
    }
  }

  /**
   * Update the training status text to show current dataset size.
   */
  async function updateTrainingStatus() {
    if (!state.trainSet) return;
    const stats = state.trainSet.getStats();
    const { leftCount, rightCount, isReadyForTraining, totalExamples } = stats;
    const text = `Training data: ${leftCount}L / ${rightCount}R${
      isReadyForTraining ? " ✓ Ready to predict" : " (need 5+ of each)"
    }`;
    ui.trainingStatus.textContent = text;
    ui.trainingStatus.classList.remove("hidden");
    state.accuracyRequest++;
    ui.checkAccuracyBtn.disabled = leftCount < 5 || rightCount < 5;
    ui.accuracyReport.textContent = '';

    // Enable backup button if there's any training data to back up
    ui.backupBtn.disabled = totalExamples === 0;

    // Show/update recordings history if there's training data
    if (totalExamples > 0) {
      ui.historyCard.classList.remove("hidden");
      renderRecordingsList();
    } else {
      ui.historyCard.classList.add("hidden");
    }
  }

  function renderRecordingsList() {
    if (!state.trainSet || state.trainSet.count() === 0) {
      ui.recordingsList.innerHTML = "<p class='history-empty'>No recordings yet</p>";
      return;
    }

    // Sort by timestamp, newest first
    const sorted = [...state.trainSet.examples].sort((a, b) => b.timestamp - a.timestamp);

    ui.recordingsList.replaceChildren();
    for (const ex of sorted) {
      const item=document.createElement('div'); item.className='recording-item';
      const label=document.createElement('strong'); label.textContent=ex.label==='left'?'← LEFT':'RIGHT →';
      const meta=document.createElement('p');
      meta.textContent=`${new Date(ex.timestamp).toLocaleString()} · ${ex.duration || '—'} s`;
      const button=document.createElement('button'); button.className='recording-delete btn';
      button.dataset.id=ex.id; button.title='Delete labelled training journey'; button.textContent='Delete';
      item.append(label,meta,button);ui.recordingsList.appendChild(item);
    }

    // Wire up delete buttons
    ui.recordingsList.querySelectorAll(".recording-delete").forEach(btn => {
      btn.addEventListener("click", async (e) => {
        // currentTarget, not target: a click can land on a child node of the
        // button, which has no data-id.
        const id = e.currentTarget.dataset.id;
        if (window.confirm("Delete this recording?")) {
          state.trainSet.remove(id);
          try {
            await state.trainSet.save();
            await updateTrainingStatus();
            await refreshForkCalibration();
          } catch (error) {
            // A failed metadata write leaves the saved journey intact. Reload
            // that copy so the on-screen list and calibration agree with it.
            await state.trainSet.load();
            await updateTrainingStatus();
            ui.saveStatus.textContent = `Could not delete the journey: ${error.message}. Saved recording retained.`;
          }
        }
      });
    });
  }

  /**
   * Every labelled trip with its raw motion data, read out of IndexedDB.
   * Heavy (tens of MB), so callers that need it twice share one load.
   */
  async function loadLabelledTrips() {
    const trips = [];
    for (const ex of state.trainSet?.examples || []) {
      if (!ex || !ex.label || /^\s*(fake|synthetic)\b/i.test(ex.notes || '')) continue;
      const raw = await state.trainSet.getRawMotionData(ex.id);
      if (raw && raw.length) trips.push({ label: ex.label, rawMotionData: raw, notes: ex.notes });
    }
    return trips;
  }

  /**
   * Derive the fork engine's sign/threshold from the user's OWN labelled
   * trips. gx/gy/gz sign conventions differ between devices (see the comment
   * in handleMotion), so a hard-coded sign fitted on one phone could silently
   * invert every prediction on another. Deriving it from stored labels makes
   * that failure impossible, and lets the engine sharpen as trips accumulate.
   *
   * Runs off the hot path (app init, and after each label) because it reads
   * every raw recording out of IndexedDB. Falls back to shipped defaults.
   */
  async function refreshForkCalibration(trips) {
    if (state.recording) { state.calibrationDeferred = true; return; }
    const request = ++state.calibrationRequest;
    let nextCalibration = null, nextReference = null;
    try {
      if (!state.trainSet || state.trainSet.count() < 6) return;
      const ml = await loadMLModules();
      const examples = trips || (await loadLabelledTrips());
      if (examples.length < 6) return;
      if (state.recording || request !== state.calibrationRequest) return;
      const cal = ml.forkEngine.calibrationForDisplay(ml.forkEngine.calibrate(examples));
      nextReference = ml.position.buildTrackReference(examples);
      // Only adopt a calibration that actually separates the classes; a
      // degenerate one would be worse than the shipped defaults.
      if (cal) {
        nextCalibration = cal;
        console.info("[fork] calibrated from", cal.n, "trips; sign", cal.sign,
                     "separation", cal.separation.toFixed(2));
      }
    } catch (err) {
      console.warn("[fork] calibration skipped:", err);
    } finally {
      // Raw-data reads can finish after Start was tapped or after a newer
      // restore/delete. Keep each live journey on one calibration.
      if (!state.recording && request === state.calibrationRequest) {
        state.forkCal = nextCalibration;
        if (nextReference) state.trackReference = nextReference;
      } else if (state.recording && request === state.calibrationRequest) state.calibrationDeferred = true;
    }
  }

  /**
   * Phase 2: Make a live prediction from the most fork-like window seen so far
   * (see extractForkFeatures). Called every 1 second during recording
   * (throttled by renderFrame).
   */
  async function makeLivePrediction() {
    if (!state.recording || state.predictionPending) return; // Finish freezes the display
    if (state.lastSampleReceivedAt !== null && performance.now() - state.lastSampleReceivedAt > SENSOR_WATCHDOG_MS) {
      state.lastLivePrediction = null;
      clearForecastPodium();
      setForecastStyle('provisional');
      ui.forecastNote.textContent = 'Motion readings paused. Keep the app open.';
      return;
    }
    if (state.data.length < 30) return; // need at least 0.5s of data
    if (state.forkFedUpTo >= state.data.length) return;

    state.predictionPending = true;
    try {
      const ml = await loadMLModules();

      // ---- Fork engine (primary): a physics-derived rule, not a search.
      // Real labelled history calibrates the confidence; a fresh install
      // remains at 50% until enough evidence exists. See fork-engine.js.
      if (!state.forkEngine) {
        // state.forkCal is computed off the hot path by refreshForkCalibration()
        // (raw data lives in IndexedDB; pulling it mid-recording would stall
        // the sensor thread). Null just means "use the shipped defaults".
        state.forkEngine = new ml.forkEngine.ForkEngine(state.forkCal);
        state.forkFedUpTo = 0;
      }
      // Feed only the new samples: the engine is a streaming state machine.
      // Only the last sample computes the (O(window)) verdict — the rest just
      // advance the state machine, so this stays cheap on the sensor thread.
      let forkOut = null;
      const last = state.data.length - 1;
      for (let i = state.forkFedUpTo; i < state.data.length; i++) {
        const out = state.forkEngine.update(state.data[i], state.data, i === last);
        if (state.tracker) state.position = state.tracker.update(state.data[i]);
        if (out) forkOut = out;
      }
      state.forkFedUpTo = state.data.length;

      // Stop was tapped while this update was in flight. The screen is
      // frozen on what it showed at the tap — never repaint it afterwards.
      if (!state.recording) return;
      if (forkOut?.dataQuality && forkOut.dataQuality !== 'good') {
        ui.sensorWarning.textContent = forkOut.dataQuality === 'warming-up' ? '' : 'Sensor gap or missing readings — waiting for clean evidence.';
      } else if (forkOut?.dataQuality === 'good') ui.sensorWarning.textContent = '';

      if (forkOut && forkOut.phase === "cleared") {
        // The train moved off after a wait outside Brixton. The call made
        // during the wait came from before the junction, so withdraw it
        // until the reading has refilled with motion (fork-engine.js v5).
        state.lastLivePrediction = null;
        clearForecastPodium();
        setForecastStyle("provisional");
        ui.forecastNote.textContent = forkOut.dataQuality && forkOut.dataQuality !== 'good'
          ? 'Sensor evidence unavailable — rebuilding a clean reading'
          : 'Moving again — re-reading the approach…';
        return;
      }
      if (forkOut && forkOut.phase !== "waiting") {
        // "firm" is the call frozen as the final braking began; everything
        // before it is the rolling reading, honestly near chance until the
        // junction has been crossed, and styled as provisional.
        // "held" is frozen too, but came too early in the journey to be the
        // platform — most likely a signal wait — so it is not presented as
        // the call (fork-engine.js v5.1).
        const firm = forkOut.phase === "firm";
        state.lastLivePrediction = {
          pLeft: forkOut.pLeft, pRight: forkOut.pRight, prediction: forkOut.prediction, source: "fork-engine", phase: forkOut.phase, firm,
        };
        updateForecastPodium(forkOut);
        setForecastStyle(firm ? "firm" : "provisional");
        ui.forecastNote.textContent = firm
          ? forkOut.probabilityReliable ? "Braking — held estimate from past journeys" : "Braking — limited calibration data"
          : forkOut.phase === "held"
            ? "slowing — could be a signal stop, not the platform"
            : forkOut.phase === "early-heading" ? "Early estimate from the compass turn"
            : "Tentative — little reliable branch evidence yet";
        return;
      }
      // Before the route prior arms (first ~75 s) there is no fork evidence
      // yet; show the waiting state rather than a meaningless number.
      if (forkOut && forkOut.phase === "waiting") {
        state.lastLivePrediction = null;
        clearForecastPodium();
        ui.forecastNote.textContent = forkOut.armed
          ? "approach — locating the junction…"
          : "waiting for the approach…";
        return;
      }

      // Insufficient route evidence stays undecided; the retired classifier must
      // not turn missing sensor data into an apparently confident fallback.
      state.lastLivePrediction = null;
      clearForecastPodium();
      setForecastStyle('provisional');
      ui.forecastNote.textContent = 'No usable route evidence yet';
    } catch (err) {
      console.warn("[ML] Live prediction failed:", err);
      if (state.recording) {
        state.lastLivePrediction = null;
        clearForecastPodium();
        setForecastStyle('provisional');
        ui.forecastNote.textContent = 'Sensor reading unavailable — waiting for clean evidence';
      }
    } finally { state.predictionPending = false; }
  }

  function updateForecastPodium({ pLeft, pRight, prediction }) {
    const probability = prediction === 'left' ? pLeft : pRight;
    const direction = prediction === 'left' ? 'Left platform' : 'Right platform';
    if (ui.forecastDirection.textContent !== direction) ui.forecastDirection.textContent = direction;
    // Five-point steps reflect the small calibration sample; no decimal certainty.
    ui.forecastProbability.textContent = Number.isFinite(probability) ? `${Math.round(probability * 20) * 5}%` : '';
    state.lastDisplayedLeader = prediction;
  }

  function clearForecastPodium() {
    if (ui.forecastDirection.textContent !== 'Awaiting evidence') ui.forecastDirection.textContent = 'Awaiting evidence';
    ui.forecastProbability.textContent = '';
    state.lastDisplayedLeader = null;
  }

  /**
   * "provisional": the rolling reading, drawn dimmed so it never looks like
   * a call. "firm": the call frozen as the final braking began.
   */
  function setForecastStyle(kind) {
    ui.liveForcastCard.classList.toggle("is-firm", kind === "firm");
    ui.liveForcastCard.classList.toggle("is-provisional", kind === "provisional");
  }

  /**
   * Phase 1: Post-hoc prediction after recording stops.
   */
  /**
   * Show a modal to label the current recording.
   */
  async function showLabelingDialog() {
    return new Promise((resolve) => {
      const previousFocus = document.activeElement;
      const modal = document.createElement("div");
      modal.className = "modal-overlay";

      const content = document.createElement("div");
      content.className = "modal-content";
      content.setAttribute('role', 'dialog');
      content.setAttribute('aria-modal', 'true');
      content.setAttribute('aria-labelledby', 'tripLabelTitle');
      content.setAttribute('aria-describedby', 'tripLabelPrompt');

      content.innerHTML = `
        <h2 class="modal-title" id="tripLabelTitle">Which platform?</h2>
        <p class="modal-subtitle" id="tripLabelPrompt">Your recording is saved on this iPhone. Adding the platform helps improve future predictions.</p>
        <div class="modal-buttons">
          <button class="btn btn-primary modal-btn" data-answer="left">← Left platform</button>
          <button class="btn btn-primary modal-btn" data-answer="right">Right platform →</button>
        </div>
        <button class="btn btn-outline modal-btn-full" data-answer="skip">Skip for now</button>
      `;

      modal.appendChild(content);
      document.body.appendChild(modal);
      const shell = document.querySelector('.app-shell');
      const wasInert = shell.inert;
      shell.inert = true;
      const finish = answer => {
        document.removeEventListener('keydown', onKeyDown);
        shell.inert = wasInert;
        modal.remove();
        if (previousFocus?.isConnected && !previousFocus.disabled) previousFocus.focus();
        resolve(answer);
      };
      const buttons = [...content.querySelectorAll('button')];
      const onKeyDown = event => {
        if (event.key === 'Escape') { event.preventDefault(); finish('skip'); }
        else if (event.key === 'Tab') {
          const index = buttons.indexOf(document.activeElement);
          if (index < 0 || (!event.shiftKey && index === buttons.length - 1) || (event.shiftKey && index === 0)) {
            event.preventDefault();
            buttons[event.shiftKey ? buttons.length - 1 : 0].focus();
          }
        }
      };
      document.addEventListener('keydown', onKeyDown);
      content.querySelector('[data-answer="skip"]').focus();
      modal.addEventListener("click", event => {
        if (event.target === modal) content.querySelector('[data-answer="skip"]').focus();
      });

      content.querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          const answer = btn.dataset.answer;
          finish(answer);
        });
      });

    });
  }

  /**
   * Save the current recording to the training set.
   */
  async function labelAndSaveToTrainingSet(label) {
    let addedExampleId;
    try {
      const ml = await loadMLModules();
      await ensureTrainSet();

      // Extract features from the FORK WINDOW of the recording, not the whole
      // trip — the left/right signal is a brief sustained yaw that whole-trip
      // averaging dilutes away (see extractForkFeatures). Same function the
      // live forecast uses, so training and inference features match, EXCEPT
      // recordingComplete=true here: the user has just tapped Stop, so the
      // anchor's tier 4 may trust this recording's own end when no earlier
      // tier finds a clean stop (see extractForkFeatures / anchoredForkWindow).
      const features = ml.features.extractForkFeatures(state.data, 60, undefined, true);

      // Add features + full raw motion data to training set.
      // `.time` is an absolute performance.now() value, so the recording's
      // elapsed length is (last − start), not last on its own (that would be
      // seconds-since-page-load — the bug that put 200s+ durations in history).
      const lastSample = state.data[state.data.length - 1];
      const elapsedMs =
        state.data.length > 0 && state.startTime != null
          ? lastSample.time - state.startTime
          : 0;
      const durationSec = (elapsedMs / 1000).toFixed(1);
      const rawMotionData = state.data.map((s) => ({
        time: Math.round(state.epochBase + s.time),
        ax: s.ax,
        ay: s.ay,
        az: s.az,
        rotationAlpha: s.rotationAlpha,
        rotationBeta: s.rotationBeta,
        rotationGamma: s.rotationGamma,
        gx: s.gx ?? null,
        gy: s.gy ?? null,
        gz: s.gz ?? null,
        // Compass: null, never 0 — 0 would mean "due north".
        heading: s.heading ?? null,
        headingAccuracy: s.headingAccuracy ?? null,
      }));

      addedExampleId = state.trainSet.add(features, label, {
        recordingId: state.recordingId || ml.trainingSet.generateRecordingId(),
        featureVersion: ml.features.FEATURE_VERSION,
        timestamp: Date.now(),
        sampleCount: state.data.length,
        duration: parseFloat(durationSec),
        rawMotionData, // full raw motion data (moved to IndexedDB on save)
        // Per-second yaw/roughness picture of the arrival — tiny, lives in
        // localStorage, and keeps the trip analysable even if raw data is
        // ever lost (the fate of the first 10 real recordings).
        approachProfile: ml.features.computeApproachProfile(rawMotionData, 60),
        notes: `User-labeled ${label} platform`,
      });

      // Save to persistent storage
      await state.trainSet.save();

    } catch (err) {
      if (err.code === 'RAW_STORAGE_UNAVAILABLE') {
        return 'The trip and platform are saved. The training backup has no copy of the sensor readings.';
      }
      // A failed metadata write leaves the new example in memory. Remove
      // only that unpublished example so future saves cannot add it silently.
      if (addedExampleId) state.trainSet.remove(addedExampleId);
      console.warn("[ML] Could not add this trip to training:", err);
      return 'The trip and platform are saved. This journey could not be added to training.';
    }
    await state.trainSet.autoBackup();
    return '';
  }

  // ---------- Local-first preservation and independent position UI --------

  ui.checkAccuracyBtn.addEventListener('click', async () => {
    if (state.recording) return;
    const request = ++state.accuracyRequest;
    ui.checkAccuracyBtn.disabled = true;
    ui.accuracyReport.textContent = 'Replaying your saved journeys…';
    try {
      const trips = await loadLabelledTrips();
      const ml = await loadMLModules();
      if (request !== state.accuracyRequest || state.recording) return;
      const acc = ml.forkEngine.estimateAccuracy(trips);
      ui.accuracyReport.textContent = acc
        ? `With each journey tested against the others, ${acc.atJunctionCorrect}/${acc.n} were correct 15 seconds before Finish, ${acc.stableCorrect}/${acc.n} stayed correct through Finish, and ${acc.atStopCorrect}/${acc.n} were correct at Finish.`
        : 'This check needs five usable recordings for each platform.';
    } catch (error) {
      if (request === state.accuracyRequest) ui.accuracyReport.textContent = 'Could not replay the saved journeys. Try again.';
      console.warn('[fork] accuracy replay failed:', error);
    } finally {
      if (request === state.accuracyRequest) {
        ui.checkAccuracyBtn.disabled = false;
        if (state.recording) ui.accuracyReport.textContent = '';
      }
    }
  });

  function showSaveError(error) {
    ui.saveStatus.textContent = 'Local save failed — keep this page open and save to OneDrive or retry.';
    ui.saveStatus.style.color = '#ffc28a';
    ui.sensorWarning.textContent = String(error?.message || error);
    if (state.recording) {
      ui.saveStatus.textContent = 'Recovery save failed · Finish to retry or download safely';
      ui.sensorWarning.textContent = '';
      return;
    }
    if (!state.data.length || !state.recordingId) {
      ui.saveStatus.textContent = 'Local recording storage is unavailable. Device saves may fail; keep this page open.';
      return;
    }
    const old = document.getElementById('emergencyDownload');
    if (!old) {
      const button = document.createElement('button');
      button.id = 'emergencyDownload'; button.className = 'btn';
      const payload=recordingPayload(true);
      const portable=mlModules?.cloud.recordingExport(payload) || {version:3,examples:[{...payload,id:payload.recordingId,features:{},hasRawData:true}]};
      const blob = new Blob([JSON.stringify(portable)],{type:'application/json'});
      const filename = `victoria-recording-${state.recordingId}.json`;
      state.nativeSave?.prepare(blob,filename);
      const canShare = state.nativeSave?.supported();
      button.textContent = canShare ? 'Save unsaved recording to OneDrive' : 'Download unsaved recording';
      button.addEventListener('click', () => canShare
        ? state.nativeSave.share().catch(showCloudError)
        : downloadBlob(blob,filename));
      ui.saveStatus.after(button);
    }
    if (!document.getElementById('retryLocalSave')) {
      const retry=document.createElement('button'); retry.id='retryLocalSave'; retry.className='btn';
      retry.textContent='Retry local save';
      retry.addEventListener('click', finishTrip);
      ui.saveStatus.after(retry);
    }
  }

  function showCloudError(error) {
    ui.cloudStatus.textContent = `OneDrive: ${error?.message || error}. Local recordings retained.`;
    if (!state.recording) ui.saveStatus.textContent = state.memoryUnsaved
      ? `Device save still needs retry. ${error?.message || error}. Keep this page open.`
      : `OneDrive save unavailable: ${error?.message || error}. Recording retained.`;
  }

  function recordingPayload(complete) {
    return { format: 'brixtonvibes-recording-v1', recordingId: state.recordingId,
      complete, label: state.platformLabel, recordedAt: Math.round(state.epochBase + state.startTime),
      timestamp: Math.round(state.epochBase + state.startTime),
      sampleCount: state.data.length,
      duration: state.data.length ? (state.data.at(-1).time - state.startTime)/1000 : 0,
      rawMotionData: state.data.map(s => ({...s, time:Math.round(state.epochBase + s.time)})),
      livePredictionAtFinish: complete ? state.lastLivePrediction : null,
      positionAtFinish: complete ? state.position : null };
  }

  function protectRecording(complete) {
    if (!state.data.length) return Promise.resolve(false);
    const payload = recordingPayload(complete);
    const work = state.journalPending.catch(() => {}).then(async () => {
      if (!state.sync) throw new Error('Local recording store unavailable');
      await state.sync.saveRecording(payload);
      if (complete) state.latestRecordingDurable = true;
      if (state.memoryUnsaved) ui.sensorWarning.textContent = '';
      state.memoryUnsaved = false;
      document.getElementById('emergencyDownload')?.remove();
      document.getElementById('retryLocalSave')?.remove();
      ui.saveStatus.style.color = '';
      if (complete) ui.saveStatus.textContent = 'Saved on this phone';
      else if (ui.saveStatus.textContent !== 'Recovery copy saved on this phone') ui.saveStatus.textContent = 'Recovery copy saved on this phone';
      return true;
    }).catch(error => {
      if (complete) state.latestRecordingDurable = false;
      state.memoryUnsaved = true;
      showSaveError(error);
      return false;
    });
    state.journalPending = work;
    return work;
  }

  function downloadBlob(blob, filename) {
    const url=URL.createObjectURL(blob), a=document.createElement('a');
    a.href=url; a.download=filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function prepareNativeRecording(id) {
    if (!state.sync || !state.nativeSave || state.recording) return;
    if (state.memoryUnsaved) {
      throw new Error('Retry saving the current recording before selecting an older trip');
    }
    const request=++state.nativePreparation;
    ui.saveOneDriveBtn.disabled=true;
    const file=await state.sync.downloadRecording(id);
    if (request !== state.nativePreparation || state.recording) return;
    state.nativeRecordId=id;
    state.nativeSave.prepare(file.blob,file.filename);
    ui.saveOneDriveBtn.classList.remove('hidden');
    ui.saveOneDriveHelp.classList.remove('hidden');
    ui.saveOneDriveBtn.disabled=state.finishing || !state.nativeSave.supported();
    ui.saveOneDriveHelp.textContent=state.nativeSave.supported()
      ? 'Choose OneDrive in the system sheet, select your folder, then Save.'
      : 'File sharing needs iPhone Safari and the OneDrive app / Files provider.';
  }

  ui.saveOneDriveBtn.addEventListener('click',()=>{
    // File was prepared after Finish/reload. Sharing starts in THIS user tap.
    state.nativeSave?.share().catch(error=>{
      ui.saveStatus.textContent=`Could not open OneDrive save: ${error.message}. Recording retained.`;
      ui.saveOneDriveBtn.disabled=false;
    });
  });

  async function renderLocalRecordings() {
    if (!state.sync || state.recording) return;
    const container=document.getElementById('localRecordings');
    const rows=await state.sync.listRecordings();
    container.replaceChildren();
    for (const row of rows) {
      const div=document.createElement('div'); div.className='local-recording';
      const text=document.createElement('span');
      text.textContent=`${new Date(row.createdAt).toLocaleDateString()} · ${row.complete ? 'Saved trip' : 'Recovered unfinished trip'}`;
      const button=document.createElement('button'); button.className='btn';
      button.textContent=row.id===state.nativeRecordId?'Selected for OneDrive':'Select for OneDrive';
      button.setAttribute('aria-pressed',String(row.id===state.nativeRecordId));
      button.addEventListener('click',async()=>{try{await prepareNativeRecording(row.id);await renderLocalRecordings();ui.saveOneDriveBtn.scrollIntoView({behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth',block:'center'});ui.saveOneDriveBtn.focus();}catch(error){showCloudError(error);}});
      div.append(text,button); container.appendChild(div);
      if (!row.complete) {
        const finish=document.createElement('button'); finish.className='btn'; finish.textContent='Keep trip';
        finish.addEventListener('click',async()=>{try{await state.sync.updateRecording(row.id,{complete:true,recovered:true});await prepareNativeRecording(row.id);await renderLocalRecordings();}catch(error){showCloudError(error);}});
        div.appendChild(finish);
      }
    }
  }

  async function requestWakeLock() {
    if (!state.recording || document.hidden || state.wakeLockPending || (state.wakeLock && !state.wakeLock.released)) return;
    state.wakeLockPending = true;
    try {
      if (navigator.wakeLock) {
        const lock = await navigator.wakeLock.request('screen');
        if (state.recording && !document.hidden) state.wakeLock = lock;
        else await lock.release();
      }
    }
    catch { /* Optional iOS capability; visibility warning remains truthful. */ }
    finally { state.wakeLockPending = false; }
  }

  async function initJourneyTools() {
    try {
      const ml=await loadMLModules();
      state.trackReference=ml.reference.TRACK_REFERENCE;
      state.nativeSave=new ml.nativeSave.NativeRecordingSave({onStatus:status=>{
        if (status.state==='ready') {
          ui.saveStatus.textContent=state.memoryUnsaved?'Device save failed · save to OneDrive or retry local save':'Saved on this phone · ready for OneDrive';
        } else if (status.state==='sharing') {
          ui.saveOneDriveBtn.disabled=true;
          ui.saveStatus.textContent='Choose OneDrive and confirm the save in the system sheet';
        } else if (status.state==='handed-off') {
          ui.saveOneDriveBtn.disabled=false;
          ui.saveStatus.textContent=state.memoryUnsaved?'Handed to the system · device save still needs retry. Check OneDrive.':'Handed to the system · check OneDrive for upload status. Local copy retained.';
        } else if (status.state==='cancelled') {
          ui.saveOneDriveBtn.disabled=false;
          ui.saveStatus.textContent=state.memoryUnsaved
            ? 'Save cancelled. This recording still needs saving. Keep this page open and retry.'
            : 'Save cancelled · recording is still on this phone. Tap to try again.';
        }
      }});
      state.sync=new ml.cloud.OneDriveSync({nativeOnly:true,onStatus:status=>{
        ui.cloudStatus.textContent=status.configured?status.message:'Uses your existing OneDrive on this iPhone. No extra signup, card, hosting or laptop.';
        document.getElementById('cloudAccountControls').classList.toggle('hidden',!status.configured);
        if (!state.recording && status.configured && status.message) ui.saveStatus.textContent=status.message;
        document.getElementById('connectOneDriveBtn').disabled=!status.configured || state.recording;
      }});
      await state.sync.init();
      await renderLocalRecordings();
      const latest=(await state.sync.listRecordings()).find(row=>row.complete);
      if (latest) await prepareNativeRecording(latest.id);
    } catch(error) { showSaveError(error); }
  }

  document.getElementById('connectOneDriveBtn').addEventListener('click',()=>state.sync?.connect().catch(showCloudError));
  document.getElementById('retryUploadBtn').addEventListener('click',()=>state.sync?.retry({force:true}).catch(showCloudError));

  // ---------- Render loop --------------------------------------------------

  // At most one redraw per display frame. While recording, the loop keeps
  // itself alive; when idle it runs once per scheduleRender() call.
  function scheduleRender() {
    if (state.rafId === null && !document.hidden) {
      state.rafId = requestAnimationFrame(renderFrame);
    }
  }

  function renderFrame(now) {
    state.rafId = null;

    try {
      renderChart(accelCtx, ACCEL_CHART);
      renderChart(gyroCtx, GYRO_CHART);
    } catch (err) {
      console.error("[MotionLab] Render error:", err);
    }

    // Text counters are throttled — updating DOM text at sensor rate is
    // pointless work for the layout engine.
    if (now - state.lastStatsAt > STATS_UPDATE_MS) {
      state.lastStatsAt = now;
      updateSessionInfo();
    }

    // Phase 2: Live prediction every ~1 second during recording
    if (state.recording && now - state.lastPredictionAt > 1000) {
      state.lastPredictionAt = now;
      makeLivePrediction(); // async, doesn't block render
    }

    if (state.recording) scheduleRender();
  }

  function renderChart(ctx, chart) {
    const width = ctx.canvas.clientWidth;
    const height = ctx.canvas.clientHeight;
    if (width < 2 || height < 2) return;

    drawAxes(ctx, width, height, chart);

    const data = state.data;
    if (data.length < 2) return;

    const latest = data[data.length - 1].time;
    const windowStart = latest - TIME_WINDOW_MS;

    // While the recording is shorter than the window the trace grows from the
    // left edge; afterwards it scrolls (same behaviour as the original).
    const xOrigin = data[0].time > windowStart ? data[0].time : windowStart;

    // Include one sample before the window so the trace enters from off-screen
    // left; ctx.clip() trims it at the edge (replaces the old interpolation).
    let firstIndex = firstIndexAtOrAfter(data, windowStart);
    if (firstIndex > 0) firstIndex -= 1;

    const plotWidth = Math.max(2, width - 2); // 1px inset on each side
    const range = chart.yMax - chart.yMin;
    const toY = (v) => height - ((v - chart.yMin) / range) * height;
    const toX = (t) => 1 + ((t - xOrigin) / TIME_WINDOW_MS) * (plotWidth - 1);

    ctx.save();

    // Native clipping: segments that leave the plot are cut off correctly,
    // with none of the top/bottom "smearing" the original hand-rolled
    // clipper was written to avoid.
    ctx.beginPath();
    ctx.rect(1, 0, plotWidth, height);
    ctx.clip();

    ctx.lineWidth = 1.5; // a touch bolder than 1px — clearer on 3x displays
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    for (const series of chart.series) {
      strokeSeries(ctx, data, firstIndex, toX, toY, series);
    }

    ctx.restore();
  }

  function strokeSeries(ctx, data, firstIndex, toX, toY, series) {
    ctx.strokeStyle = series.color;
    ctx.beginPath();

    let started = false;
    let lastX = -Infinity;
    let lastTime = null;
    const lastIndex = data.length - 1;

    for (let i = firstIndex; i <= lastIndex; i += 1) {
      const value = series.accessor(data[i]);

      if (!Number.isFinite(value)) {
        // Bad sample: break the line rather than drawing garbage.
        started = false;
        lastTime = null;
        continue;
      }

      // Honest discontinuity: if the OS dropped samples (a big time gap, e.g.
      // during an iOS scroll), break the trace instead of bridging the hole
      // with a flat line that implies data we never recorded.
      if (lastTime !== null && data[i].time - lastTime > SENSOR_GAP_MS) {
        started = false;
      }
      lastTime = data[i].time;

      const x = toX(data[i].time);

      // Thin samples that land on the same horizontal pixel (always keep the
      // newest one) — same effect as the original per-column de-duplication,
      // with no per-frame array allocation.
      if (started && x - lastX < 0.5 && i < lastIndex) continue;

      const y = toY(value);
      if (started) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
        started = true;
      }
      lastX = x;
    }

    ctx.stroke();
  }

  function drawAxes(ctx, width, height, chart) {
    // alpha:false context — the opaque fill is the clear.
    ctx.fillStyle = "#05060a";
    ctx.fillRect(0, 0, width, height);

    const range = chart.yMax - chart.yMin;
    const toY = (v) => height - ((v - chart.yMin) / range) * height;

    ctx.save();
    ctx.strokeStyle = "#242838";
    ctx.fillStyle = "#9aa0b5";
    ctx.lineWidth = 1;
    // Constant CSS-pixel size. The original shrank this by devicePixelRatio
    // (7.5px on every modern iPhone) even though the context is already
    // DPR-scaled — labels were illegibly small on exactly the target devices.
    ctx.font = "10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";

    // Gridline density follows the height the layout actually gave us. The
    // charts now flex to fill the screen, so a short chart would otherwise
    // stack 10px labels on top of each other (the rotation chart's ±360°/s at
    // 90° steps needs 9 rows and only fits when it's tall).
    // 24px per label: 10px text needs real breathing room, and the rotation
    // chart's 9 rows at ±360°/s crowd badly below that.
    let step = chart.step;
    while ((range / step) * 24 > height && range / step > 2) step *= 2;

    for (let value = chart.yMin; value <= chart.yMax + 1e-9; value += step) {
      const y = crisp(toY(value));

      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
      ctx.stroke();

      // Clamp so the top/bottom labels aren't half-cut by the canvas edge.
      const labelY = Math.max(8, Math.min(height - 8, y));
      ctx.fillText(chart.label(value), 6, labelY);
    }

    // Stronger zero line.
    const zeroY = toY(0);
    if (zeroY >= 0 && zeroY <= height) {
      ctx.strokeStyle = "#3a415a";
      ctx.beginPath();
      ctx.moveTo(0, crisp(zeroY));
      ctx.lineTo(width, crisp(zeroY));
      ctx.stroke();
    }

    ctx.restore();
  }

  // ---------- Session info -------------------------------------------------

  function updateSessionInfo() {
    const data = state.data;

    ui.sampleCount.textContent = state.dataTrimmed
      ? `${data.length} (oldest trimmed)`
      : String(data.length);

    // Live sample rate over the most recent second of data.
    let rateText = "\u2014";
    const feedPaused = state.recording && performance.now() - state.lastSampleReceivedAt > SENSOR_WATCHDOG_MS;
    if (data.length >= 2 && !feedPaused) {
      const latest = data[data.length - 1].time;
      const i = firstIndexAtOrAfter(data, latest - 1000);
      const n = data.length - i;
      if (n >= 2) {
        const span = latest - data[i].time;
        if (span > 0) rateText = `${((n - 1) * 1000 / span).toFixed(0)} Hz`;
      }
    }
    ui.sampleRate.textContent = rateText;

    if (!state.startTime || data.length === 0) {
      ui.duration.textContent = "0.0 s";
      return;
    }
    const seconds = (data[data.length - 1].time - state.startTime) / 1000;
    ui.duration.textContent = `${seconds.toFixed(1)} s`;
  }

  // ---------- Custom scroll while recording --------------------------------
  //
  // Native iOS scrolling is run by the compositor and PARKS the main thread,
  // which is the thread that delivers devicemotion events. iOS QUEUES the
  // readings while parked and flushes them in a burst on release — data
  // integrity is guaranteed by timestamping each sample with its reading time
  // (see motionTime), so even a burst lands on the correct timeline.
  //
  // This scroller is the second half: while recording we suppress native
  // scrolling (preventDefault on a non-passive touchmove) and move the page
  // ourselves on the main thread (with inertia, so it still feels native).
  // Because the thread never parks, the live chart doesn't freeze and the
  // event queue never even builds up (it has a finite ~200-sample limit).
  // Drag + inertia state. Velocity is in px/ms of scroll position.
  let scrollTouchLastY = null;
  let scrollTouchLastT = 0;
  let scrollTouchId = null;
  let scrollVel = 0;
  let momentumRAF = null;

  const SCROLL_FRICTION = 0.95;   // velocity retained per 16 ms during inertia
  const SCROLL_MIN_VEL = 0.02;    // px/ms — below this, momentum stops

  function stopMomentum() {
    if (momentumRAF !== null) {
      cancelAnimationFrame(momentumRAF);
      momentumRAF = null;
    }
    scrollVel = 0;
  }

  function recTouchStart(event) {
    const t = event.changedTouches[0];
    if (!t) return;
    stopMomentum();                 // a new touch grabs the page mid-fling
    scrollTouchId = t.identifier;
    scrollTouchLastY = t.clientY;
    scrollTouchLastT = event.timeStamp || performance.now();
  }

  function recTouchMove(event) {
    if (scrollTouchLastY === null) return;
    // Track the same finger that started the drag.
    let t = null;
    for (const touch of event.touches) {
      if (touch.identifier === scrollTouchId) { t = touch; break; }
    }
    if (!t) return;

    const now = event.timeStamp || performance.now();
    const dy = t.clientY - scrollTouchLastY;
    const dt = now - scrollTouchLastT;
    scrollTouchLastY = t.clientY;
    scrollTouchLastT = now;

    // Kill the native scroll (which would park the main thread) and do it
    // ourselves on the main thread so devicemotion keeps firing.
    event.preventDefault();
    window.scrollBy(0, -dy);

    // Track velocity (EMA) so a flick carries momentum on release.
    if (dt > 0) {
      const v = -dy / dt;
      scrollVel = scrollVel * 0.7 + v * 0.3;
    }
  }

  function recTouchEnd(event) {
    let ended = false;
    for (const touch of event.changedTouches) {
      if (touch.identifier === scrollTouchId) { ended = true; break; }
    }
    if (!ended) return;
    scrollTouchLastY = null;
    scrollTouchId = null;
    if (Math.abs(scrollVel) > SCROLL_MIN_VEL) startMomentum();
    else scrollVel = 0;
  }

  function startMomentum() {
    let last = performance.now();
    const step = (now) => {
      const dt = now - last;
      last = now;
      // Exponential friction, frame-rate independent.
      scrollVel *= Math.pow(SCROLL_FRICTION, dt / 16);
      if (Math.abs(scrollVel) < SCROLL_MIN_VEL) { momentumRAF = null; return; }
      const before = window.scrollY;
      window.scrollBy(0, scrollVel * dt);
      // Hit the top/bottom — no rubber-band, just stop.
      if (window.scrollY === before) { momentumRAF = null; scrollVel = 0; return; }
      momentumRAF = requestAnimationFrame(step);
    };
    momentumRAF = requestAnimationFrame(step);
  }

  function enableRecordingScroll() {
    // touchmove must be non-passive so preventDefault() is honoured.
    document.addEventListener("touchstart", recTouchStart, { passive: true });
    document.addEventListener("touchmove", recTouchMove, { passive: false });
    document.addEventListener("touchend", recTouchEnd, { passive: true });
    document.addEventListener("touchcancel", recTouchEnd, { passive: true });
  }

  function disableRecordingScroll() {
    document.removeEventListener("touchstart", recTouchStart, { passive: true });
    document.removeEventListener("touchmove", recTouchMove, { passive: false });
    document.removeEventListener("touchend", recTouchEnd, { passive: true });
    document.removeEventListener("touchcancel", recTouchEnd, { passive: true });
    stopMomentum();
    scrollTouchLastY = null;
    scrollTouchId = null;
  }

  // ---------- Motion capture -----------------------------------------------

  // True reading time for a devicemotion event, on the performance.now()
  // timeline. event.timeStamp is set when the reading is created (not when its
  // handler finally runs), so queued/burst-flushed samples keep their real
  // spacing. We map it onto our clock with a min-filtered offset: the smallest
  // (now - timeStamp) seen is the pure clock difference, because any handler
  // delay only ever adds to that difference. Falls back to performance.now()
  // if a UA doesn't provide a usable timeStamp.
  function motionTime(event) {
    const ets = event.timeStamp;
    if (!Number.isFinite(ets) || ets <= 0) return performance.now();
    const delta = performance.now() - ets;
    if (state.motionTsOffset === null || delta < state.motionTsOffset) {
      state.motionTsOffset = delta;
    }
    return ets + state.motionTsOffset;
  }

  function handleMotion(event) {
    if (!state.recording) return; // safety; listener is removed on stop anyway

    const acc = event.acceleration;
    const rot = event.rotationRate; // iOS reports °/s (per spec)
    const aig = event.accelerationIncludingGravity;
    // iOS may deliver queued motion after a newer compass event. Only attach
    // a heading that had already occurred at this motion sample's timestamp.
    const eventAge = state.lastOrientationEventTime !== null && event.timeStamp > 0
      ? event.timeStamp - state.lastOrientationEventTime : null;
    const freshCompass = state.lastOrientationAt !== null &&
      performance.now() - state.lastOrientationAt <= COMPASS_MAX_AGE_MS &&
      (eventAge === null || (eventAge >= 0 && eventAge <= COMPASS_MAX_AGE_MS));

    // Reading time (not handler-run time) — see motionTime(). Guard monotonic
    // so the buffer stays sorted for the binary-search window lookups.
    let t = motionTime(event);
    const prev = state.data.length ? state.data[state.data.length - 1].time : -Infinity;
    if (t < prev) t = prev;

    state.data.push({
      time: t,
      ax: acc?.x ?? null,
      ay: acc?.y ?? null,
      az: acc?.z ?? null,
      rotationAlpha: rot?.alpha ?? null,
      rotationBeta: rot?.beta ?? null,
      rotationGamma: rot?.gamma ?? null,
      // Gravity estimate in device coordinates: (accel incl. gravity) −
      // (linear accel) is the OS's own sensor-fusion gravity vector. It
      // tells the feature extractor which way is DOWN, which makes the
      // turn-direction features orientation-invariant. The sign convention
      // differs between platforms, but it's consistent per device — which
      // is all the classifier needs.
      gx: Number.isFinite(aig?.x) && Number.isFinite(acc?.x) ? aig.x - acc.x : null,
      gy: Number.isFinite(aig?.y) && Number.isFinite(acc?.y) ? aig.y - acc.y : null,
      gz: Number.isFinite(aig?.z) && Number.isFinite(acc?.z) ? aig.z - acc.z : null,
      // Latest compass reading (see handleOrientation), rounded: compass
      // accuracy is whole degrees at best, so more digits only bloat backups.
      heading: !freshCompass || state.heading === null ? null : Math.round(state.heading * 100) / 100,
      headingAccuracy: !freshCompass || state.headingAccuracy === null ? null : Math.round(state.headingAccuracy * 10) / 10,
    });

    // First sample arrived — cancel the "no data" watchdog.
    if (state.watchdogId !== null) {
      clearTimeout(state.watchdogId);
      state.watchdogId = null;
    }

    // Preserve the WHOLE recording, including long signal waits. The previous
    // 20k ring buffer silently discarded the start after about six minutes.
    const receivedAt = performance.now();
    if (state.lastSampleReceivedAt === null || receivedAt - state.lastSampleReceivedAt > SENSOR_WATCHDOG_MS) {
      setSessionState("Recording…");
      ui.forecastNote.textContent = 'Reading train motion…';
    }
    state.lastSampleReceivedAt = receivedAt;
    scheduleRender(); // idempotent — keeps the loop alive if it ever stopped
  }

  /**
   * Record absolute compass readings so the engine can measure the relative
   * turn over a recent window on the moving approach.
   *
   * iOS gives webkitCompassHeading (degrees clockwise from magnetic north)
   * and webkitCompassAccuracy (± degrees; negative = unreliable). Other
   * browsers give an absolute alpha (counter-clockwise from north) on
   * deviceorientationabsolute. Anything without a true north is ignored.
   */
  function handleOrientation(event) {
    if (!state.recording) return;
    let heading = null;
    if (typeof event.webkitCompassHeading === "number" && Number.isFinite(event.webkitCompassHeading)) {
      heading = event.webkitCompassHeading;
    } else if (event.absolute && typeof event.alpha === "number" && Number.isFinite(event.alpha)) {
      heading = (360 - event.alpha) % 360;
    }
    // An unavailable absolute reading invalidates the previous one. Relative
    // orientation events from another source do not overwrite a valid compass.
    if (heading === null && !event.absolute && !('webkitCompassHeading' in event)) return;
    const time = Number.isFinite(event.timeStamp) && event.timeStamp > 0 ? event.timeStamp : null;
    if (time !== null && state.lastOrientationEventTime !== null && time < state.lastOrientationEventTime) return;
    state.lastOrientationEventTime = time;
    if (Number.isFinite(event.webkitCompassAccuracy) && event.webkitCompassAccuracy < 0) heading = null;
    state.heading = heading === null ? null : ((heading % 360) + 360) % 360;
    state.lastOrientationAt = heading === null ? null : performance.now();
    state.headingAccuracy =
      typeof event.webkitCompassAccuracy === "number" && Number.isFinite(event.webkitCompassAccuracy)
        ? event.webkitCompassAccuracy
        : null;
  }

  // ---------- Permission flow ----------------------------------------------

  ui.sensorBtn.addEventListener("click", async () => {
    try {
      if (typeof DeviceMotionEvent === "undefined") {
        setPill("denied", "Sensors unsupported");
        setSessionState("Open this page on a phone");
        return;
      }

      // iOS 13+ requires an explicit permission request from a user gesture.
      if (typeof DeviceMotionEvent.requestPermission === "function") {
        // Ask for orientation (the compass) in the same tap. Both requests
        // must START synchronously inside the gesture, so neither waits for
        // the other. Motion decides whether recording can go ahead; the
        // compass is optional — without it, recorded headings are just null.
        const motionAsk = DeviceMotionEvent.requestPermission();
        try {
          if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
            Promise.resolve(DeviceOrientationEvent.requestPermission()).catch(() => {});
          }
        } catch { /* Optional compass permission cannot prevent motion recording. */ }
        const response = await motionAsk;
        if (response !== "granted") {
          setPill("denied", "Permission denied");
          setSessionState("Allow motion access to start a recording.");
          return;
        }
      }
      // Browsers without requestPermission (Android, desktop) need no prompt.

      setPill("granted", "Sensors ready");
      setSessionState("Ready");
      ui.recordBtn.disabled = false;
      // Collapse the enable button once granted — it's done its job and the
      // space is better spent on the charts/forecast.
      ui.sensorBtn.classList.add("hidden");
      hapticTick(10);
    } catch (err) {
      console.error("[MotionLab] Motion permission request failed:", err);
      setPill("denied", "Permission error");
      setSessionState(
        err?.name === "NotAllowedError"
          ? "The tap must come directly from you \u2014 try again"
          : "Couldn’t enable motion. Tap Enable sensors to try again."
      );
    }
  });

  // ---------- Recording ----------------------------------------------------

  function finishRecordingControls() {
    ui.recordBtn.disabled = false;
    ui.clearBtn.disabled = state.data.length === 0;
    ui.recordLabel.textContent = 'Start recording';
    // Return focus when the dismissed sheet or disabled Finish button lost it.
    // Leave the user's focus alone if they moved elsewhere during a long save.
    if (document.activeElement !== document.body && document.activeElement !== ui.recordBtn) return;
    const retry = document.getElementById('retryLocalSave');
    const canShare = !ui.saveOneDriveBtn.disabled && !ui.saveOneDriveBtn.classList.contains('hidden');
    (retry || (canShare ? ui.saveOneDriveBtn : ui.recordBtn)).focus({preventScroll:true});
  }

  function startRecording() {
    if (state.finishing) return;
    if (state.nativeSave?.busy) return;
    if (state.memoryUnsaved) { showSaveError(new Error('Download or retry saving the current recording before starting another.')); return; }
    document.body.classList.remove('trip-ended');
    state.recordingId = crypto.randomUUID();
    state.platformLabel = null;
    state.latestRecordingDurable = false;
    state.position = null;
    state.tracker = mlModules ? new mlModules.position.TrackPosition(state.trackReference || mlModules.reference.TRACK_REFERENCE) : null;
    state.lastSampleReceivedAt = null;
    state.sync?.setRecording(true);
    state.nativeSave?.setRecording(true);
    state.nativePreparation++;
    ui.saveOneDriveBtn.disabled=true;
    ui.saveOneDriveBtn.classList.add('hidden');
    ui.saveOneDriveHelp.classList.add('hidden');
    clearInterval(state.journalTimer);
    state.journalTimer = setInterval(() => protectRecording(false), 5000);
    ui.recordLabel.textContent = 'Finish recording';
    ui.saveStatus.textContent = 'Recording · local recovery copy every 5 seconds';
    ui.sensorWarning.textContent = '';
    state.data = [];
    state.dataTrimmed = false;
    state.startTime = performance.now();
    // Re-anchor the perf→epoch mapping per trip. Date.now() keeps ticking
    // while iOS suspends the page but performance.now() does not, so an
    // epochBase captured at page load drifts by the total suspended time —
    // on a long-lived PWA that put exported sample times hours behind
    // reality. Relative spacing was always right; this fixes the absolute
    // wall-clock times in saved rawMotionData.
    state.epochBase = Date.now() - performance.now();
    state.recording = true;
    requestWakeLock();
    state.motionTsOffset = null; // re-estimate the sensor-clock offset per trip
    state.lastPredictionAt = 0;
    state.lastLivePrediction = null;
    // Force a classifier rebuild for this trip. count() alone misses the case
    // where the training set changed but its size didn't (e.g. delete one,
    // add one, or re-seed test data) since the last live forecast.
    state.classifierBuiltFor = -1;
    // Fork engine is per-trip: its state machine (arming, arrival) is causal.
    // forkCal is NOT reset — it is a device-level calibration, refreshed off
    // the hot path by refreshForkCalibration().
    state.forkEngine = null;
    state.forkFedUpTo = 0;

    // Attach only while recording: a permanently-attached devicemotion
    // listener keeps iOS sensors powered and drains the battery even idle.
    window.addEventListener("devicemotion", handleMotion, { passive: true });
    // iOS reports the compass on deviceorientation, other
    // browsers on deviceorientationabsolute; listening to both is harmless.
    state.heading = null;
    state.headingAccuracy = null;
    state.lastOrientationAt = null;
    state.lastOrientationEventTime = null;
    window.addEventListener("deviceorientation", handleOrientation, { passive: true });
    window.addEventListener("deviceorientationabsolute", handleOrientation, { passive: true });

    // If nothing arrives, tell the user instead of recording silence.
    state.watchdogId = setTimeout(() => {
      state.watchdogId = null;
      if (state.recording && state.data.length === 0) {
        setSessionState("Waiting for sensors");
        ui.forecastNote.textContent = 'No motion readings yet. Keep the app open.';
      }
    }, SENSOR_WATCHDOG_MS);

    ui.recordBtn.classList.add("is-recording"); // circle → stop square (CSS)
    ui.sessionState.classList.add("recording"); // pulsing red dot (CSS)
    document.body.classList.add("recording");   // route panning through JS (CSS)
    // Take over scrolling on the main thread so the page still scrolls but the
    // sensors never stall (see enableRecordingScroll).
    // Live controls fit on one screen. No scroll, menus, haptics, or handling.
    document.getElementById("toolsGroup").open = false;
    window.scrollTo(0, 0);
    setSessionState("Recording\u2026");
    ui.clearBtn.disabled = true;

    ui.liveForcastCard.classList.remove('hidden');
    clearForecastPodium();
    ui.forecastNote.textContent = 'Waiting for motion evidence…';
    setForecastStyle("provisional");   // nothing is firm until the braking freeze

    hapticTick(15);
    updateSessionInfo();
    scheduleRender();
  }

  async function stopRecording() {
    if (state.finishing) return;
    state.recording = false;
    state.nativeSave?.setRecording(false);
    clearInterval(state.journalTimer);
    ui.recordBtn.disabled = true;
    ui.recordLabel.textContent = 'Saving…';
    state.wakeLock?.release().catch(() => {});
    state.wakeLock = null;
    window.removeEventListener("devicemotion", handleMotion);
    window.removeEventListener("deviceorientation", handleOrientation);
    window.removeEventListener("deviceorientationabsolute", handleOrientation);
    disableRecordingScroll();                      // restore native scrolling
    document.body.classList.remove("recording");   // restore native touch-action

    if (state.watchdogId !== null) {
      clearTimeout(state.watchdogId);
      state.watchdogId = null;
    }

    ui.recordBtn.classList.remove("is-recording"); // stop square → circle (CSS)
    ui.sessionState.classList.remove("recording");

    const hasData = state.data.length > 0;
    document.body.classList.toggle('trip-ended', hasData);

    // Tapping Finish freezes the live call: whatever was on screen the instant
    // before stays there, untouched. There is deliberately no post-Finish
    // verdict — by now the platform is in view, so a better answer would be
    // worthless; the app exists to call it before anyone can see.
    if (hasData && state.lastLivePrediction) {
      ui.forecastNote.textContent = state.lastLivePrediction.firm
        ? "Frozen when you finished recording"
        : "Frozen when you finished recording; the estimate was still tentative";
    } else {
      ui.liveForcastCard.classList.remove("hidden");
      clearForecastPodium();
      ui.forecastDirection.textContent = hasData ? 'No platform estimate' : 'No motion recorded';
      ui.forecastNote.textContent = hasData
        ? 'Recording finished before a platform estimate was available.'
        : 'Check sensor access, then start a new recording.';
      setForecastStyle('provisional');
    }

    setSessionState(hasData ? "Recorded" : "No data recorded");
    if (!hasData) ui.saveStatus.textContent = 'No motion was recorded. Check sensor access, then try again.';
    ui.clearBtn.disabled = true;

    state.sync?.setRecording(false);
    hapticTick(8);
    updateSessionInfo();
    scheduleRender();
    await finishTrip();
  }

  async function finishTrip() {
    if (state.recording || state.finishing) return;
    state.finishing = true;
    ui.recordBtn.disabled = true;
    ui.recordLabel.textContent = 'Saving…';
    let trainingMessage = '';
    try {
      if (state.data.length) {
        // The platform question can truthfully confirm a saved trip only
        // after the complete recording has reached device storage.
        if (!await protectRecording(true)) return;
        ui.recordLabel.textContent = 'Recorded';
        if (!state.platformLabel) {
          const label = await showLabelingDialog();
          if (label !== 'skip') {
            state.platformLabel = label;
            // Retain the choice in memory if this second write fails.
            // Retry then saves the chosen platform with the same trip.
            if (!await protectRecording(true)) return;
          }
        }
        if (state.platformLabel) trainingMessage = await labelAndSaveToTrainingSet(state.platformLabel);
        await prepareNativeRecording(state.recordingId);
      }
      if (state.calibrationDeferred || state.platformLabel) {
        state.calibrationDeferred = false;
        await refreshForkCalibration();
      }
      await updateTrainingStatus();
      if (trainingMessage) ui.saveStatus.textContent = trainingMessage;
    } catch (error) {
      showCloudError(error);
    } finally {
      state.finishing = false;
      ui.saveOneDriveBtn.disabled = state.memoryUnsaved || !state.nativeSave?.supported();
      finishRecordingControls();
      await renderLocalRecordings().catch(showCloudError);
      window.dispatchEvent(new Event('brixton:idle'));
    }
  }

  ui.recordBtn.addEventListener("click", () => {
    if (state.recording) stopRecording();
    else startRecording();
  });

  ui.generateTestDataBtn.addEventListener("click", () => {
    generateFakeTrainingData();
  });

  // ---------- Training data backup / restore --------------------------------

  ui.backupBtn.addEventListener("click", async () => {
    try {
      await ensureTrainSet();
      // Async: raw recordings are re-inlined from IndexedDB so the backup
      // file is self-contained.
      await state.trainSet.triggerDownload();
      alert("✓ Backup downloaded. You can save it to OneDrive or email to yourself.");
    } catch (err) {
      alert(`Backup failed: ${err.message}`);
    }
  });

  ui.restoreBtn.addEventListener("click", async () => {
    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".json";
    fileInput.onchange = async (event) => {
      const file = event.target.files?.[0];
      if (!file) return;

      try {
        const text = await file.text();
        const json = JSON.parse(text.replace(/^\uFEFF/, ''));

        const ml = await loadMLModules();
        await ensureTrainSet();
        const imported = new ml.trainingSet.TrainingSet();
        imported.fromJSON(json);

        const merged = state.trainSet.mergeFrom(imported);
        await state.trainSet.restoreRawFrom(imported);
        // Restored examples may have been exported by an older feature
        // extractor; bring them onto the current definition immediately (not
        // just on next load) so the merged set is internally consistent —
        // and backfill approach profiles for any example carrying raw data.
        // recordingComplete=true: a restored example is, by definition, a
        // finished recording (see extractForkFeatures' tier 4).
        await state.trainSet.reprocessFeatures(
          (raw, hz) => ml.features.extractForkFeatures(raw, hz, undefined, true),
          ml.features.FEATURE_VERSION,
          60,
          ml.features.computeApproachProfile
        );
        await state.trainSet.save();
        // Restored trips must reach the fork engine now, not at the next app
        // start — otherwise a fresh install restored from a backup predicts
        // with the shipped defaults until it is relaunched.
        await refreshForkCalibration();

        await updateTrainingStatus();

        const stats = state.trainSet.getStats();
        alert(
          `✓ Restored!\n\nMerged ${merged} new examples.\n\nTotal now: ${stats.totalExamples} (${stats.leftCount}L / ${stats.rightCount}R)`
        );
      } catch (err) {
        alert(`Restore failed: ${err.message}`);
      }
    };
    fileInput.click();
  });

  // Toggle history card collapse
  ui.toggleHistoryBtn.addEventListener("click", () => {
    const isCollapsed = ui.recordingsList.classList.contains("hidden");
    if (isCollapsed) {
      ui.recordingsList.classList.remove("hidden");
      ui.toggleHistoryBtn.textContent = "Hide list";
    } else {
      ui.recordingsList.classList.add("hidden");
      ui.toggleHistoryBtn.textContent = "Show list";
    }
    ui.toggleHistoryBtn.setAttribute('aria-expanded', String(isCollapsed));
  });


  // ---------- Clear --------------------------------------------------------

  ui.clearBtn.addEventListener("click", () => {
    if (state.recording || state.finishing || state.nativeSave?.busy) return;
    const message = state.memoryUnsaved
      ? 'This recording has NOT been saved. Discard its only remaining copy?'
      : 'Clear the current screen? Saved recordings will remain on this device.';
    if (state.data.length && !window.confirm(message)) {
      return;
    }

    state.data = [];
    state.memoryUnsaved = false;
    state.platformLabel = null;
    state.lastLivePrediction = null;
    state.position = null;
    clearForecastPodium();
    document.body.classList.remove('trip-ended');
    ui.liveForcastCard.classList.remove('hidden');
    ui.forecastDirection.textContent = 'Ready at Stockwell';
    ui.forecastNote.textContent = 'Start recording before the train leaves.';
    setForecastStyle('provisional');
    document.getElementById('emergencyDownload')?.remove();
    document.getElementById('retryLocalSave')?.remove();
    state.startTime = null;
    state.dataTrimmed = false;
    setSessionState("Idle");
    ui.clearBtn.disabled = true;
    updateSessionInfo();
    scheduleRender();
    window.dispatchEvent(new Event('brixton:idle'));
  });

  // ---------- Lifecycle ----------------------------------------------------

  // Stop rendering while hidden (battery); refresh on return. Note: iOS pauses
  // JS in background tabs, so a recording spanning a backgrounding will simply
  // contain a time gap — the data itself stays valid.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      if (state.recording) protectRecording(false);
      if (state.rafId !== null) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
    } else {
      if (state.recording) requestWakeLock();
      else state.sync?.retry().catch(() => {});
      resizeAllCanvases();
      scheduleRender();
    }
  });

  // ---------- Init ---------------------------------------------------------

  // Ask the browser to make our storage DURABLE. By default iOS Safari treats
  // script-writable storage (localStorage / IndexedDB / caches) as "best
  // effort" and wipes ALL of it after ~7 days of not opening the app. A granted
  // persist() upgrades it to "persistent", exempt from that automatic eviction.
  // It's most reliably granted once the app is added to the Home Screen.
  async function requestPersistentStorage() {
    try {
      if (!navigator.storage || !navigator.storage.persist) {
        console.info("[Storage] Persistent Storage API not available in this browser.");
        return;
      }
      const already = await navigator.storage.persisted();
      const granted = already || (await navigator.storage.persist());
      console.log(
        `[Storage] Persistent storage ${granted ? "GRANTED" : "DENIED"}` +
          `${already ? " (already persisted)" : ""}.` +
          (granted ? "" : " On iOS, add the app to your Home Screen to get it granted.")
      );
      if (navigator.storage.estimate) {
        const { usage, quota } = await navigator.storage.estimate();
        if (Number.isFinite(usage) && Number.isFinite(quota)) {
          console.log(
            `[Storage] Using ${(usage / 1024).toFixed(0)} KB of ~${(quota / 1048576).toFixed(0)} MB.`
          );
        }
      }
    } catch (err) {
      console.warn("[Storage] persist() request failed:", err);
    }
  }

  async function init() {
    if (typeof DeviceMotionEvent === "undefined") {
      setPill("denied", "Sensors unsupported");
      ui.sensorBtn.disabled = true;
      setSessionState("Open this page on a phone");
    } else if (!window.isSecureContext) {
      // The permission API silently fails over plain HTTP — say so up front.
      setPill("denied", "HTTPS required");
      ui.sensorBtn.disabled = true;
      setSessionState("Serve this page over HTTPS");
    }

    await initJourneyTools();
    requestPersistentStorage(); // ask iOS not to evict our recordings
    setupResizeHandling();
    updateSessionInfo();
    resizeAllCanvases(); // also performs the first render

    // Load training set asynchronously (Phase 1 & 2)
    try {
      await ensureTrainSet();
      console.log(
        `[ML] Loaded training set: ${state.trainSet.count()} examples`
      );
      await updateTrainingStatus();
    } catch (err) {
      console.warn("[ML] Failed to load training set:", err);
    }
  }

  // Debug handle: the app runs inside an IIFE, so `state` isn't otherwise
  // reachable from the console. Exposed read-side only for the helpers
  // documented in README.md (e.g. `motionLab.state.trainSet.getStats()`).
  if (typeof window !== "undefined") {
    window.motionLab = { state, makeLivePrediction, protectRecording };
  }

  init();
})();
