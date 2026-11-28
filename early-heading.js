// Relative compass turn over the latest 16 seconds. Only fitting uses past
// journeys' Finish times. The live reading depends exclusively on the prefix
// observed by the current display update.
const WINDOW_MS = 16000;
const TRAINING_LEADS = [18, 15, 12];
const historicalTurns = new WeakMap();
const orderedBuffers = new WeakMap();
// Allow rounding at exactly 20 degrees when rotating or normalizing vectors.
const MAX_TILT_CHORD_SQ = 4 * Math.sin(10 * Math.PI / 180) ** 2 + 8 * Number.EPSILON;

// Record the first event at each advancing timestamp, just as ForkEngine
// does before validating sensor values. Buffers grow by appending events.
function orderedThrough(raw, time) {
  let buffer = orderedBuffers.get(raw);
  if (!buffer || buffer.read > raw.length) {
    buffer = { read: 0, samples: [] };
    orderedBuffers.set(raw, buffer);
  }
  let last = buffer.samples.at(-1)?.time ?? -Infinity;
  while (buffer.read < raw.length) {
    const sample = raw[buffer.read];
    const timestamp = sample?.time;
    if (Number.isFinite(timestamp) && timestamp > time) break;
    buffer.read++;
    if (Number.isFinite(timestamp) && timestamp > last) {
      buffer.samples.push(sample);
      last = timestamp;
    }
  }
  return buffer.samples;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Locate the most recent sample the display can have seen. The fast path
// handles normal live recording; replay can pass the entire recording.
function endIndex(raw, time) {
  if (raw.at(-1)?.time <= time) return raw.length - 1;
  let lo = 0, hi = raw.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (raw[mid].time <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function distanceSquared(a, b) {
  return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
}

function exceedsTiltLimit(vectors, minUp, maxUp) {
  // The bounding-box diagonal is an upper bound. A small diagonal accepts
  // the window immediately, while a single coordinate spanning more than
  // the limit proves that at least one actual pair is too far apart.
  if (distanceSquared(minUp, maxUp) <= MAX_TILT_CHORD_SQ) return false;
  if (maxUp.some((value, axis) => (value - minUp[axis]) ** 2 > MAX_TILT_CHORD_SQ)) return true;
  // Only a borderline window requires the actual pair distances. A large
  // diagonal alone can come from extremes on different pairs of vectors.
  for (let i = 1; i < vectors.length; i++) {
    for (let j = 0; j < i; j++) {
      if (distanceSquared(vectors[i], vectors[j]) > MAX_TILT_CHORD_SQ) return true;
    }
  }
  return false;
}

function observe(raw, time, checkHandling = false) {
  const start = time - WINDOW_MS;
  let lastTime = null, previousTime = null, previousHeading = null;
  let totalTurn = 0, angularTravel = 0;
  const ordered = orderedThrough(raw, time), vectors = [];
  const minUp = [Infinity, Infinity, Infinity], maxUp = [-Infinity, -Infinity, -Infinity];
  for (let i = endIndex(ordered, time); i >= 0; i--) {
    const sample = ordered[i];
    if (sample.time < start) break;
    if (!Number.isFinite(sample.heading) ||
        (Number.isFinite(sample.headingAccuracy) && sample.headingAccuracy < 0)) continue;
    const { gx, gy, gz, rotationAlpha, rotationBeta, rotationGamma } = sample;
    if (![gx, gy, gz, rotationAlpha, rotationBeta, rotationGamma].every(Number.isFinite)) return null;
    const gravity = Math.hypot(gx, gy, gz);
    if (gravity <= 6 || gravity >= 13) return null;
    if (lastTime === null) {
      lastTime = sample.time;
      if (time - lastTime > 200) return null;
    } else {
      const dt = previousTime - sample.time;
      if (dt > 250) return null;
      totalTurn += (previousHeading - sample.heading + 540) % 360 - 180;
      if (checkHandling) {
        angularTravel += Math.hypot(rotationAlpha, rotationBeta, rotationGamma) * dt / 1000;
        if (angularTravel > 100) return null;
      }
    }
    if (checkHandling) {
      const up = [gx / gravity, gy / gravity, gz / gravity];
      vectors.push(up);
      for (let axis = 0; axis < 3; axis++) {
        minUp[axis] = Math.min(minUp[axis], up[axis]);
        maxUp[axis] = Math.max(maxUp[axis], up[axis]);
      }
    }
    previousTime = sample.time;
    previousHeading = sample.heading;
  }
  if (lastTime === null || lastTime - previousTime < WINDOW_MS - 200) return null;
  if (checkHandling && exceedsTiltLimit(vectors, minUp, maxUp)) return null;
  return { turn: totalTurn };
}

function historicalTurn(raw) {
  if (historicalTurns.has(raw)) return historicalTurns.get(raw);
  const ordered = orderedThrough(raw, Infinity);
  if (!ordered.length) return null;
  const finish = ordered.at(-1).time;
  const turns = [];
  const cutoffs = TRAINING_LEADS.map(lead => finish - lead * 1000);
  // Match the normal one-second display cadence. Keep the last emitted tick
  // at or before each scoring cutoff; do not pretend a fresh reading appeared
  // in between display updates.
  const indexes = [-1, -1, -1];
  let nextTick = ordered[0].time + 1000;
  for (let i = 0; i < ordered.length; i++) {
    const time = ordered[i].time;
    if (time > cutoffs.at(-1)) break;
    if (time < nextTick) continue;
    for (let j = 0; j < cutoffs.length; j++) if (time <= cutoffs[j]) indexes[j] = i;
    nextTick += (Math.floor((time - nextTick) / 1000) + 1) * 1000;
  }
  for (const i of indexes) {
    if (i < 0) continue;
    const feature = observe(raw, ordered[i].time);
    if (feature) turns.push(feature.turn);
  }
  const value = turns.length ? median(turns) : null;
  historicalTurns.set(raw, value);
  return value;
}

export function fitEarlyHeading(examples) {
  const sides = { left: [], right: [] };
  for (const example of examples || []) {
    if (!['left', 'right'].includes(example.label) || /^\s*(fake|synthetic)\b/i.test(example.notes || '')) continue;
    const raw = example.rawMotionData;
    if (!Array.isArray(raw) || !raw.length) continue;
    const turn = historicalTurn(raw);
    if (turn !== null) sides[example.label].push(turn);
  }
  if (sides.left.length < 2 || sides.right.length < 2) return null;
  const left = median(sides.left), right = median(sides.right);
  if (left === right) return null;
  return {
    threshold: (left + right) / 2, sign: Math.sign(left - right),
    scale: Math.max(1, Math.abs(left - right) / 2),
    counts: { left: sides.left.length, right: sides.right.length },
  };
}

export function earlyHeadingScore(raw, time, calibration, state) {
  if (!calibration || !Array.isArray(raw) || !raw.length || !Number.isFinite(time)) return null;
  if (state.phase !== 'waiting' && state.phase !== 'provisional') return null;
  if (state.elapsed < 60 || state.movingSec < 60 || state.frozen || state.lowSince != null) return null;
  if (state.releasedAt != null && time - state.releasedAt <= 8000) return null;
  // Field heading is unreliable underground; use a change only when the
  // phone's tilt span and total gyro travel are within the studied limits.
  const feature = observe(raw, time, true);
  if (!feature) return null;
  const compass = calibration.sign * (feature.turn - calibration.threshold) / calibration.scale;
  const motion = state.phase === 'provisional' ? state.score : 0;
  const score = (compass + motion) / 2;
  return Number.isFinite(score) ? score : null;
}
