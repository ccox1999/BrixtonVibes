import test from 'node:test';
import assert from 'node:assert/strict';
import { replayCadence, atFinishLead, scoreTimeline, summarizeRows } from '../tools/evaluate-early.mjs';

const call = (prediction, pLeft, phase = 'provisional') => ({ prediction, pLeft, phase });
const trip = { id: 'fixture', label: 'right', rawMotionData: [{ time: 0 }, { time: 20000 }] };

test('replay exposes only received samples and Finish keeps the most recent normal tick', () => {
  const samples = [0, 1100, 1300, 2270, 2800].map((time, i) => ({ time, i }));
  class RecordingEngine {
    update(current, received, tick) {
      assert.equal(received.length, current.i + 1);
      assert.equal(received.at(-1), current);
      return tick ? call(current.i === 4 ? 'left' : 'right', 0.35) : null;
    }
  }
  const timeline = replayCadence(samples, {}, RecordingEngine, 250);
  assert.deepEqual(timeline.map(row => row.t), [1300, 2270]);
  assert.equal(atFinishLead(timeline, 2800, 0).prediction, 'right');
  assert.equal(atFinishLead(timeline, 2800, 2), null);
});

test('15-second continuity requires the correct visible direction at the deadline and every subsequent update', () => {
  const correct = call('right', null, 'early-heading');
  const firm = call('right', 0.15, 'firm');
  const base = [{ t: 4800, shown: correct }, { t: 19000, shown: firm }];
  assert.equal(scoreTimeline(trip, base).stable[15], true);
  for (const shown of [null, call('left', 0.7)]) {
    const timeline = [base[0], { t: 5100, shown }, base[1]];
    const result = scoreTimeline(trip, timeline);
    assert.equal(result.at[15].prediction, 'right');
    assert.equal(result.stable[15], false);
    assert.equal(result.at[0].phase, 'firm');
  }
  assert.equal(scoreTimeline(trip, [{ t: 5001, shown: correct }]).stable[15], false);
});

test('an early direction without a probability contributes to accuracy but never to confidence or Brier', () => {
  const score = shown => scoreTimeline(trip, [{ t: 5000, shown }]);
  const rows = [score(call('right', null, 'early-heading')), score(call('right', 0.1)), score(null)];
  const checkpoint = summarizeRows(rows).checkpoints[15];
  assert.equal(checkpoint.correct, 2);
  assert.equal(checkpoint.blank, 1);
  assert.equal(checkpoint.stableCorrectThroughFinish, 2);
  assert.equal(checkpoint.quantifiedCalls, 1);
  assert.equal(checkpoint.unquantifiedCalls, 1);
  assert.equal(checkpoint.confidence80Calls, 1);
  assert.equal(checkpoint.meanShownConfidence, 0.9);
  assert.ok(Math.abs(checkpoint.brierOnShown - 0.01) < 1e-12);
  const earlyOnly = summarizeRows([rows[0]]).checkpoints[15];
  assert.equal(earlyOnly.brierOnShown, null);
  assert.equal(earlyOnly.meanShownConfidence, null);
  assert.equal(earlyOnly.confidence80Calls, 0);
});
