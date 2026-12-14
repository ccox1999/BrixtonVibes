// Safari engine checks with real local storage and simulated phone sensors.
import { webkit, devices } from 'playwright';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contentTypes = {
  '.svg': 'image/svg+xml', '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png',
};
const server = http.createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://local').pathname);
    const target = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!target.startsWith(root + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    const body = await fs.readFile(target);
    response.writeHead(200, { 'Content-Type': contentTypes[path.extname(target)] || 'application/octet-stream' });
    response.end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await webkit.launch();
const context = await browser.newContext({
  ...devices['iPhone 15 Pro'], viewport: { width: 393, height: 852 },
});
const page = await context.newPage();
const checks = [];
const errors = [];
const check = (name, success) => {
  assert.ok(success, name);
  checks.push(name);
  console.log('PASS', name);
};
page.on('pageerror', error => errors.push(error.message));
await page.addInitScript(() => {
  window.shareCalls = [];
  window.shareMode = 'success';
  window.DeviceMotionEvent ??= class extends Event {};
  window.DeviceOrientationEvent ??= class extends Event {};
  DeviceMotionEvent.requestPermission = async () => 'granted';
  DeviceOrientationEvent.requestPermission = async () => 'granted';
  Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => true });
  Object.defineProperty(navigator, 'share', { configurable: true, value: data => {
    shareCalls.push(data.files[0]);
    return shareMode === 'cancel'
      ? Promise.reject(new DOMException('Cancelled', 'AbortError'))
      : Promise.resolve();
  }});
});
async function startTrip() {
  await page.getByRole('button', { name: 'Start recording', exact: true }).click();
  await page.evaluate(async () => {
    for (let i = 0; i < 35; i++) {
      const event = Object.assign(new Event('devicemotion'), {
        acceleration: { x: .01, y: .02, z: .01 },
        accelerationIncludingGravity: { x: .01, y: .02, z: 9.82 },
        rotationRate: { alpha: .01, beta: .01, gamma: .01 },
      });
      dispatchEvent(event);
      await new Promise(resolve => setTimeout(resolve, 17));
    }
  });
}
async function waitUntilFinished() {
  await page.waitForFunction(() => !motionLab.state.finishing);
}
try {
  await page.goto(process.argv[2] || `http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.motionLab?.state.trainSet && window.motionLab?.state.sync);
  await page.evaluate(() => document.fonts.ready);
  check('Safari loads the bundled Cabin font', await page.evaluate(() => document.fonts.check('16px Cabin')));
  await fs.mkdir(path.join(root, 'test-results'), {recursive:true});
  const capture = name => page.screenshot({path:path.join(root,'test-results',name+'.png'), scale:'css'});
  check('There is no train artwork', await page.locator('.poster').count() === 0);
  check('The landing screen has no artwork', !await page.locator('.art').isVisible());
  await capture('home');
  await page.evaluate(()=>Object.assign(document.querySelector('.app-shell').style,{paddingTop:'69px',paddingBottom:'50px'}));
  const fits = () => page.evaluate(() => {
    const bounds = selector => document.querySelector(selector).getBoundingClientRect();
    return bounds('.app-header').top >= 69 && bounds('.actions').bottom <= innerHeight-49 &&
      bounds('.actions').top >= bounds('.art').bottom && document.documentElement.scrollWidth <= innerWidth;
  });
  check('Start fits between simulated iPhone camera and home indicator insets', await fits());
  await page.locator('#openTools').click();
  await page.locator('button[aria-controls="settings"]').click();
  check('Settings open separately from the trip list',await page.locator('#backupBtn').isVisible() &&
    !await page.locator('#localRecordings').isVisible());
  await page.locator('#closeTools').click();
  await page.evaluate(() => {DeviceMotionEvent.requestPermission = async () => 'denied';});
  await page.locator('#recordBtn').click();
  check('Denied motion access leaves Start available and explains why',await page.evaluate(()=>
    !motionLab.state.recording && !document.querySelector('#recordBtn').disabled && document.querySelector('#sensorWarning').textContent.includes('motion access')));
  await page.evaluate(() => {DeviceMotionEvent.requestPermission = async () => 'granted';});
  await startTrip();
  check('Motion visualisation displays real sensor readings', await page.evaluate(() => {
    const canvas = document.querySelector('#motionVisual');
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((v,i) => i % 4 === 3 && v > 0);
  }));
  check('Finish fits between the same simulated iPhone insets', await fits());
  await capture('recording');
  check('Safari receives motion and exposes Finish', await page.evaluate(() => motionLab.state.data.length >= 35) &&
    await page.getByRole('button', { name: 'Finish recording', exact: true }).isVisible());
  await page.waitForFunction(() => document.querySelector('#forecastNote').textContent.includes('paused'), null, { timeout: 7000 });
  check('An interrupted feed clears the stale reading and sample rate', await page.evaluate(() =>
    document.querySelector('#forecastProbability').textContent === '' &&
    document.querySelector('#sampleRate').textContent === '—' &&
    !document.querySelector('#motionVisual').getContext('2d').getImageData(0, 0, document.querySelector('#motionVisual').width, document.querySelector('#motionVisual').height).data.some((v,i) => i % 4 === 3 && v > 0)));
  await page.getByRole('button', { name: 'Finish recording', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.locator('.modal-content').evaluate(el => Promise.all(el.getAnimations().map(a=>a.finished)));
  await capture('ask');
  await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
  await waitUntilFinished();
  check('Saved trip actions fit between the same simulated iPhone insets', await fits());
  await capture('saved');
  check('Safari restores the accessible Start name after Finish',
    await page.getByRole('button', { name: 'Start recording', exact: true }).isEnabled());
  check('The finished iPhone layout shows Save and Start without scrolling', await page.evaluate(() =>
    document.querySelector('#recordBtn').getBoundingClientRect().bottom <= innerHeight &&
    document.querySelector('#saveOneDriveBtn').getBoundingClientRect().bottom <= innerHeight));
  await page.getByRole('button', { name: 'Save to OneDrive', exact: true }).click();
  check('Safari hands over the full recorded file', await page.evaluate(async () =>
    JSON.parse(await shareCalls.at(-1).text()).examples[0].rawMotionData.length >= 35));
  await startTrip();
  await page.evaluate(() => {
    window.originalPut = motionLab.state.sync.store.put;
    motionLab.state.sync.store.put = async () => { throw new Error('Storage full'); };
  });
  await page.getByRole('button', { name: 'Finish recording', exact: true }).click();
  await waitUntilFinished();
  check('Full storage never opens a misleading saved-trip question', await page.getByRole('dialog').count() === 0 &&
    await page.getByRole('button', { name: 'Retry local save', exact: true }).isVisible());
  await page.evaluate(() => { window.shareMode = 'cancel'; });
  await page.locator('#emergencyDownload').click();
  await page.waitForFunction(() => !motionLab.state.nativeSave.busy);
  check('Cancelling rescue sharing keeps the unsaved warning', await page.evaluate(() =>
    motionLab.state.memoryUnsaved && document.querySelector('#saveStatus').textContent.includes('needs saving')));
  await page.evaluate(() => { motionLab.state.sync.store.put = originalPut; });
  await page.getByRole('button', { name: 'Retry local save', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.evaluate(() => {
    motionLab.state.sync.store.put = async function (row) {
      if (row.payload.label) throw new Error('Platform label write failed');
      return originalPut.call(this, row);
    };
  });
  await page.getByRole('button', { name: 'Left platform', exact: false }).click();
  await waitUntilFinished();
  check('A failed platform save keeps the chosen platform for Retry', await page.evaluate(() =>
    motionLab.state.memoryUnsaved && motionLab.state.platformLabel === 'left'));
  await page.evaluate(() => { motionLab.state.sync.store.put = originalPut; });
  await page.getByRole('button', { name: 'Retry local save', exact: true }).click();
  await waitUntilFinished();
  check('Retry preserves the platform and recording together', await page.evaluate(async () => {
    const row = await motionLab.state.sync.getRecording(motionLab.state.recordingId);
    return row.complete && row.payload.label === 'left' &&
      row.payload.rawMotionData.length >= 35 && !motionLab.state.memoryUnsaved;
  }));
  await startTrip();
  const trainingCount = await page.evaluate(() => {
    window.originalTrainingSave = motionLab.state.trainSet.save;
    motionLab.state.trainSet.save = async () => { throw new Error('Training labels storage full'); };
    return motionLab.state.trainSet.count();
  });
  await page.getByRole('button', { name: 'Finish recording', exact: true }).click();
  await page.getByRole('dialog').waitFor();
  await page.getByRole('button', { name: 'Right platform', exact: false }).click();
  await waitUntilFinished();
  check('Training storage failure still retains the trip and its chosen platform', await page.evaluate(async () => {
    const row = await motionLab.state.sync.getRecording(motionLab.state.recordingId);
    return row.payload.label === 'right' && row.complete &&
      document.querySelector('#saveStatus').textContent.includes('could not be added to training');
  }));
  check('Failed training labels cannot silently appear on the next save',
    await page.evaluate(count => motionLab.state.trainSet.count() === count, trainingCount));
  await page.evaluate(() => {
    motionLab.state.trainSet.save = originalTrainingSave;
    window.shareMode = 'success';
  });
  await page.getByRole('button', { name: 'Save to OneDrive', exact: true }).click();
  check('The shared file retains the platform even when training storage fails',
    await page.evaluate(async () => JSON.parse(await shareCalls.at(-1).text()).examples[0].label === 'right'));
  await fs.mkdir(path.join(root, 'test-results'), { recursive: true });
  await page.screenshot({ path: path.join(root, 'test-results', 'safari-finished.png') });
  check('Safari has no uncaught app errors', errors.length === 0);
  await fs.writeFile(path.join(root, 'test-results', 'safari-results.json'), JSON.stringify({ checks, errors }, null, 2));
  console.log(`${checks.length} Safari checks passed.`);
} finally {
  await context.close();
  await browser.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
