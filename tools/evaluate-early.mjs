/** Compare causal live displays with the immutable v7 release.
 * Private input and per-journey diagnostics stay local. Public output contains
 * aggregate counts only; Finish never requests an extra prediction.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadRecordings } from '../lib/recordings.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EARLY_LEADS = [20, 18, 15, 12, 10, 0];
export const CADENCE_OFFSETS = [0, 250, 500, 750];
const visible = verdict => verdict && !['waiting', 'cleared'].includes(verdict.phase) &&
  ['left', 'right'].includes(verdict.prediction)
  ? { prediction: verdict.prediction, pLeft: verdict.pLeft, phase: verdict.phase,
      score: verdict.score, confidenceKind: verdict.confidenceKind }
  : null;

/** Same sample-by-sample state machine as the app, with a fixed 1 Hz UI.
 * The last raw sample is processed, but computes a verdict only if its normal
 * cadence tick is due. A Finish tap preserves the previous displayed value.
 */
export function replayCadence(samples, calibration, Engine, offsetMs = 0) {
  if (!samples?.length) return [];
  if (!Number.isFinite(offsetMs) || offsetMs < 0 || offsetMs >= 1000) throw new Error('Cadence offset must be in [0, 1000) milliseconds.');
  const engine = new Engine(calibration), timeline = [], observed = [];
  let next = samples[0].time + 1000 + offsetMs;
  for (const sample of samples) {
    // The live app has received only this prefix. Giving a competing engine
    // access to a future sample or the final buffer length invalidates a replay.
    observed.push(sample);
    const tick = sample.time >= next;
    const verdict = engine.update(sample, observed, tick);
    if (!tick) continue;
    next += (Math.floor((sample.time - next) / 1000) + 1) * 1000;
    if (verdict) timeline.push({ t: sample.time, shown: visible(verdict) });
  }
  return timeline;
}

export function atFinishLead(timeline, finish, lead) {
  let shown = null;
  for (const row of timeline) {
    if (row.t > finish - lead * 1000) break;
    shown = row.shown;
  }
  return shown;
}

export function scoreTimeline(trip, timeline) {
  const finish = trip.rawMotionData.at(-1).time;
  const at = Object.fromEntries(EARLY_LEADS.map(lead => [lead, atFinishLead(timeline, finish, lead)]));
  const stable = Object.fromEntries(EARLY_LEADS.map(lead => [lead,
    at[lead]?.prediction === trip.label && timeline
      .filter(row => row.t >= finish - lead * 1000)
      .every(row => row.shown?.prediction === trip.label)]));
  let firstFirmLead = null, previous = null, allFlips = 0, postFirmFlips = 0;
  let firmSeen = false, farWrongTicks = 0, farFirmWrongTicks = 0;
  for (const row of timeline) {
    const shown = row.shown;
    if (!shown) continue;
    if (previous && previous !== shown.prediction) {
      allFlips++;
      if (firmSeen) postFirmFlips++;
    }
    if (shown.phase === 'firm' && !firmSeen) {
      firstFirmLead = (finish - row.t) / 1000;
      firmSeen = true;
    }
    previous = shown.prediction;
    if (row.t < finish - 20000 && shown.prediction !== trip.label) {
      farWrongTicks++;
      if (shown.phase === 'firm') farFirmWrongTicks++;
    }
  }
  return { id: trip.id, fingerprint: trip.fingerprint, label: trip.label, at, stable,
    firstFirmLead, allFlips, postFirmFlips, farWrongTicks, farFirmWrongTicks,
    finishHoldAgeMs: timeline.length ? finish - timeline.at(-1).t : null };
}

function checkpoint(rows, lead) {
  const shown = rows.filter(row => row.at[lead]);
  const correct = shown.filter(row => row.at[lead].prediction === row.label).length;
  const firm = shown.filter(row => row.at[lead].phase === 'firm');
  const quantified = shown.filter(row => {
    const p = row.at[lead].pLeft;
    return Number.isFinite(p) && p >= 0 && p <= 1;
  });
  const confidence = row => row.at[lead].prediction === 'left' ? row.at[lead].pLeft : 1 - row.at[lead].pLeft;
  const high = quantified.filter(row => confidence(row) >= .8);
  return { correct, wrong: shown.length - correct, blank: rows.length - shown.length,
    firm: firm.length, firmCorrect: firm.filter(row => row.at[lead].prediction === row.label).length,
    firmWrong: firm.filter(row => row.at[lead].prediction !== row.label).length,
    stableCorrectThroughFinish: rows.filter(row => row.stable[lead]).length,
    quantifiedCalls: quantified.length, unquantifiedCalls: shown.length - quantified.length,
    brierOnShown: quantified.length ? quantified.reduce((sum, row) => sum +
      (row.at[lead].pLeft - (row.label === 'left' ? 1 : 0)) ** 2, 0) / quantified.length : null,
    meanShownConfidence: quantified.length ? quantified.reduce((sum, row) => sum +
      confidence(row), 0) / quantified.length : null,
    confidence80Calls: high.length, confidence80Wrong: high.filter(row => row.at[lead].prediction !== row.label).length };
}

export function summarizeRows(rows) {
  const side = label => {
    const group = rows.filter(row => row.label === label);
    return { n: group.length, checkpoints: Object.fromEntries(EARLY_LEADS.map(lead => [lead, checkpoint(group, lead)])) };
  };
  return { n: rows.length, checkpoints: Object.fromEntries(EARLY_LEADS.map(lead => [lead, checkpoint(rows, lead)])),
    byActualSide: { left: side('left'), right: side('right') },
    allFlips: rows.reduce((sum, row) => sum + row.allFlips, 0),
    postFirmFlips: rows.reduce((sum, row) => sum + row.postFirmFlips, 0),
    wrongMoreThan20sBeforeFinish: { ticks: rows.reduce((sum, row) => sum + row.farWrongTicks, 0),
      journeys: rows.filter(row => row.farWrongTicks > 0).length,
      firmTicks: rows.reduce((sum, row) => sum + row.farFirmWrongTicks, 0),
      firmJourneys: rows.filter(row => row.farFirmWrongTicks > 0).length } };
}

function compareRows(baseline, current) {
  return { checkpoints: Object.fromEntries(EARLY_LEADS.map(lead => {
    let newlyCorrect = 0, lostCorrect = 0, newlyStable = 0, lostStable = 0;
    for (let i = 0; i < baseline.length; i++) {
      const old = baseline[i], now = current[i];
      const oldCorrect = old.at[lead]?.prediction === old.label, nowCorrect = now.at[lead]?.prediction === now.label;
      if (!oldCorrect && nowCorrect) newlyCorrect++;
      if (oldCorrect && !nowCorrect) lostCorrect++;
      if (!old.stable[lead] && now.stable[lead]) newlyStable++;
      if (old.stable[lead] && !now.stable[lead]) lostStable++;
    }
    return [lead, { newlyCorrect, lostCorrect, newlyStable, lostStable }];
  })) };
}

function parseArgs(args) {
  const options = { inputs: [], baselineRef: 'e9c9527', prior: null, blocked: null, out: null, details: null };
  const flags = new Map([['--prior', 'prior'], ['--blocked-from', 'blocked'],
    ['--baseline-ref', 'baselineRef'], ['--out', 'out'], ['--details', 'details']]);
  for (let i = 0; i < args.length; i++) {
    if (flags.has(args[i])) {
      const flag = args[i], value = args[++i];
      if (!value || value.startsWith('--')) throw new Error(`${flag} requires a value.`);
      options[flags.get(flag)] = value;
    } else if (args[i].startsWith('--')) throw new Error(`Unknown option ${args[i]}`);
    else options.inputs.push(args[i]);
  }
  if (!options.inputs.length || !options.prior || !options.blocked) {
    throw new Error('Usage: node tools/evaluate-early.mjs <latest-export.json> --prior <earlier-export.json> --blocked-from <older-export.json> [--baseline-ref e9c9527] [--out docs/early-prediction-results.json] [--details test-results/early-details.json]');
  }
  if (!/^[0-9a-f]{7,40}$/i.test(options.baselineRef)) throw new Error('--baseline-ref must be a Git commit hash.');
  if (options.details) {
    const directory = path.join(root, 'test-results'), target = path.resolve(options.details);
    const relative = path.relative(directory, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Per-journey diagnostics must stay inside ignored test-results/.');
    options.details = target;
  }
  return options;
}

export async function evaluateEarly(args) {
  const options = parseArgs(args);
  const { examples, duplicates } = loadRecordings(options.inputs);
  const labels = new Map(examples.map(trip => [trip.fingerprint, trip.label]));
  const membership = file => {
    const keys = new Set();
    for (const trip of loadRecordings([file]).examples) {
      if (labels.has(trip.fingerprint) && labels.get(trip.fingerprint) !== trip.label) {
        throw new Error('Conflicting labels between the evaluation and earlier training exports.');
      }
      keys.add(trip.fingerprint);
    }
    return keys;
  };
  const priorKeys = membership(options.prior), blockedKeys = membership(options.blocked);
  const allKeys = new Set(examples.map(example => example.fingerprint));
  if ([...priorKeys].some(key => !allKeys.has(key)) || [...blockedKeys].some(key => !priorKeys.has(key))) {
    throw new Error('Earlier-export membership must be a subset of the prior export, which must be a subset of the supplied evaluation exports.');
  }
  const prior = examples.filter(example => priorKeys.has(example.fingerprint));
  const fresh = examples.filter(example => !priorKeys.has(example.fingerprint));
  const blocked = examples.filter(example => blockedKeys.has(example.fingerprint));
  const blockedTest = prior.filter(example => !blockedKeys.has(example.fingerprint));
  if (!fresh.length || !blockedTest.length) throw new Error('Both export-membership holdouts need unseen journeys.');

  const commit = execFileSync('git', ['rev-parse', `${options.baselineRef}^{commit}`], { cwd: root, encoding: 'utf8' }).trim();
  const oldSource = execFileSync('git', ['show', `${commit}:fork-engine.js`], { cwd: root, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 });
  const currentFile = path.join(root, 'fork-engine.js'), currentSource = fs.readFileSync(currentFile, 'utf8');
  const hash = source => crypto.createHash('sha256').update(source).digest('hex');
  const oldModule = await import(`data:text/javascript;base64,${Buffer.from(oldSource).toString('base64')}`);
  const currentModule = hash(oldSource) === hash(currentSource) ? oldModule
    : await import(`${pathToFileURL(currentFile).href}?early-evaluator=${hash(currentSource)}`);
  const engines = { baseline: oldModule, current: currentModule };
  const cohorts = {
    priorLOJO: { test: prior, trainFor: trip => prior.filter(other => other !== trip) },
    newFrozenPrior: { test: fresh, trainFor: () => prior },
    allLOJO: { test: examples, trainFor: trip => examples.filter(other => other !== trip) },
    blockedPriorHoldout: { test: blockedTest, trainFor: () => blocked },
  };
  const output = { generated: new Date().toISOString(), samplesRemainPrivate: true,
    baseline: { commit, engineVersion: oldModule.FORK_ENGINE_VERSION, sourceSha256: hash(oldSource) },
    current: { engineVersion: currentModule.FORK_ENGINE_VERSION, sourceSha256: hash(currentSource) },
    data: { distinctJourneys: examples.length, duplicateCopiesExcluded: duplicates,
      prior: prior.length, new: fresh.length, blockedTraining: blocked.length, blockedTest: blockedTest.length },
    method: { cadenceHz: 1, offsetsMs: CADENCE_OFFSETS, checkpointsSecondsBeforeFinish: EARLY_LEADS,
      finish: 'Actual last raw timestamp; Finish retains the last normal UI tick without recomputing.',
      stable: 'Correct and nonblank at the checkpoint and every later display update through Finish.',
      blankCountsWrong: true, farWrong: 'A wrong displayed side more than 20 seconds before Finish; not a measured junction-crossing label.',
      probability: 'Brier and confidence use only finite probabilities before five-point display rounding. Unquantified directions still count for accuracy and continuity.',
      holdouts: 'Whole raw-content identities from earlier exports. Validation refits each model and confidence using training journeys only.' },
    cohorts: {} };
  const details = { method: output.method, baseline: output.baseline, current: output.current, cohorts: {} };
  const calibrationCache = new Map();
  function calibration(module, training) {
    let moduleCache = calibrationCache.get(module);
    if (!moduleCache) { moduleCache = new Map(); calibrationCache.set(module, moduleCache); }
    const key = training.map(trip => trip.fingerprint).sort().join(',');
    if (!moduleCache.has(key)) {
      const fitted = module.calibrate(training);
      const selected = module.calibrationForDisplay
        ? module.calibrationForDisplay(fitted)
        : fitted?.separation > 0.5 ? fitted : null; // v43 app adoption rule
      moduleCache.set(key, selected);
    }
    return moduleCache.get(key);
  }
  for (const [name, cohort] of Object.entries(cohorts)) {
    console.error(`Evaluating ${name}: ${cohort.test.length} journeys, four UI offsets, baseline and current`);
    const rows = { baseline: {}, current: {} };
    for (const offset of CADENCE_OFFSETS) { rows.baseline[offset] = []; rows.current[offset] = []; }
    for (const trip of cohort.test) {
      const training = cohort.trainFor(trip);
      for (const [engineName, module] of Object.entries(engines)) {
        if (engineName === 'current' && currentModule === oldModule) {
          for (const offset of CADENCE_OFFSETS) rows.current[offset].push(rows.baseline[offset].at(-1));
          continue;
        }
        const cal = calibration(module, training);
        for (const offset of CADENCE_OFFSETS) rows[engineName][offset].push(scoreTimeline(trip,
          replayCadence(trip.rawMotionData, cal, module.ForkEngine, offset)));
      }
    }
    output.cohorts[name] = { n: cohort.test.length,
      trainingCount: cohort.trainFor(cohort.test[0]).length,
      offsets: Object.fromEntries(CADENCE_OFFSETS.map(offset => [offset, {
        baseline: summarizeRows(rows.baseline[offset]), current: summarizeRows(rows.current[offset]),
        paired: compareRows(rows.baseline[offset], rows.current[offset]),
      }])) };
    details.cohorts[name] = rows;
  }
  if (options.out) { fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true }); fs.writeFileSync(options.out, JSON.stringify(output, null, 2) + '\n'); }
  if (options.details) { fs.mkdirSync(path.dirname(options.details), { recursive: true }); fs.writeFileSync(options.details, JSON.stringify(details, null, 2) + '\n'); }
  console.log(JSON.stringify(output, null, 2));
  return output;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  evaluateEarly(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}
