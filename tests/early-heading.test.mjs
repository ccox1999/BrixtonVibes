import test from 'node:test';
import assert from 'node:assert/strict';
import { earlyHeadingScore, fitEarlyHeading } from '../early-heading.js';

const moving = { elapsed: 85, movingSec: 65, phase: 'provisional', score: 0,
  frozen: false, lowSince: null, releasedAt: null };

function trip(label, start = 0) {
  const direction = label === 'left' ? -1 : 1;
  const rawMotionData = Array.from({ length: 4001 }, (_, i) => ({
    time: i * 25, heading: (start + direction * i * 0.0125 + 360) % 360,
    gx: 0, gy: 0, gz: 9.81, rotationAlpha: 0.5, rotationBeta: 0, rotationGamma: 0,
  }));
  return { label, rawMotionData };
}

test('relative compass turn fits past journeys across north and needs usable data on both sides', () => {
  const left = trip('left', 35), right = trip('right', 325);
  assert.equal(fitEarlyHeading([left, right]), null);
  const fit = fitEarlyHeading([left, trip('left', 150), right, trip('right', 200)]);
  assert.deepEqual(fit.counts, { left: 2, right: 2 });
  assert.ok(Math.abs(fit.threshold) < 1e-10);
  assert.ok(Math.abs(fit.scale - 8) < 1e-10);
  assert.ok(earlyHeadingScore(left.rawMotionData, 85000, fit, moving) > 0);
  assert.ok(earlyHeadingScore(right.rawMotionData, 85000, fit, moving) < 0);
});

test('early heading ignores future readings, loses coverage after compass dropout and rejects handling', () => {
  const fit = { threshold: 0, scale: 8, sign: -1 };
  const prefix = trip('left').rawMotionData.filter(s => s.time <= 85000);
  const future = Array.from({ length: 500 }, (_, i) => ({ ...prefix.at(-1), time: 85001 + i * 25, heading: 100 }));
  const expected = earlyHeadingScore(prefix, 85000, fit, moving);
  assert.ok(expected > 0);
  assert.equal(earlyHeadingScore([...prefix, ...future], 85000, fit, moving), expected);
  assert.equal(earlyHeadingScore(prefix.map(s => s.time > 80000 && s.time < 80500 ? { ...s, heading: null } : s), 85000, fit, moving), null);
  assert.equal(earlyHeadingScore(prefix.map(s => ({ ...s, headingAccuracy: -1 })), 85000, fit, moving), null);
  assert.equal(earlyHeadingScore(prefix.map(s => ({ ...s, rotationBeta: 15 })), 85000, fit, moving), null);
  assert.equal(earlyHeadingScore(prefix.map(s => s.time > 82000 ? { ...s, gx: 9.81, gz: 0 } : s), 85000, fit, moving), null);
});

test('heading yields to stop, release, recovery and insufficient movement', () => {
  const raw = trip('left').rawMotionData, fit = { threshold: 0, scale: 8, sign: -1 };
  for (const change of [{ phase: 'held' }, { phase: 'firm' }, { phase: 'cleared' }, { frozen: true },
    { lowSince: 84800 }, { movingSec: 59 }, { elapsed: 59 }, { releasedAt: 80000 }]) {
    assert.equal(earlyHeadingScore(raw, 85000, fit, { ...moving, ...change }), null);
  }
});

test('the 20-degree maximum tilt depends only on angles between gravity samples', () => {
  const fit = { threshold: 0, scale: 8, sign: -1 };
  const prefix = trip('left').rawMotionData.filter(s => s.time >= 69000 && s.time <= 85000);
  const score = earlyHeadingScore(prefix, 85000, fit, moving);
  assert.ok(score > 0);
  // Three points 120 degrees apart on a cone. Their pairwise separation is
  // the given angle, even when coordinate extrema belong to different pairs.
  for (const separation of [19.99, 20, 20.01]) {
    const polar = Math.asin(Math.sin(separation * Math.PI / 360) / Math.sin(Math.PI / 3));
    for (const rotation of [0, .3, 1.2]) {
      const oriented = prefix.map((sample, index) => {
        const azimuth = (index % 3) * 2 * Math.PI / 3 + rotation;
        const x = Math.sin(polar) * Math.cos(azimuth);
        const y = Math.sin(polar) * Math.sin(azimuth);
        const z = Math.cos(polar);
        return { ...sample, gx: 9.81 * (x * Math.cos(rotation) + z * Math.sin(rotation)),
          gy: 9.81 * y, gz: 9.81 * (z * Math.cos(rotation) - x * Math.sin(rotation)) };
      });
      assert.equal(earlyHeadingScore(oriented, 85000, fit, moving), separation <= 20 ? score : null);
    }
  }
});

test('late events cannot replace an earlier accepted reading during replay or fitting', () => {
  const fit = { threshold: 0, scale: 8, sign: -1 };
  const prefix = trip('left').rawMotionData.filter(s => s.time <= 85000);
  const original = earlyHeadingScore(prefix, 85000, fit, moving);
  assert.ok(original > 0);
  const last = prefix.at(-1);
  const corrupt = { ...last, heading: 180, gz: 0 };
  prefix.push(corrupt, { ...corrupt, time: last.time - 750 });
  assert.equal(earlyHeadingScore(prefix, 85000, fit, moving), original);
  // A later, good duplicate cannot rescue an invalid first reading either.
  const invalidFirst = [...prefix.slice(0, -3), corrupt, last];
  assert.equal(earlyHeadingScore(invalidFirst, 85000, fit, moving), null);

  const left = trip('left'), others = [trip('left', 90), trip('right'), trip('right', 90)];
  const expectedFit = fitEarlyHeading([left, ...others]);
  const staleTail = { ...left, rawMotionData: [...left.rawMotionData, left.rawMotionData[50]] };
  assert.deepEqual(fitEarlyHeading([staleTail, ...others]), expectedFit);
});
