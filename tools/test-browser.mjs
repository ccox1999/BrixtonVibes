// Real Edge, temporary profile, local app; no personal browser session touched.
import {chromium} from 'playwright';
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {loadRecordings} from '../lib/recordings.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const recordingExports=(await fs.readdir(root)).filter(name=>/^victoria-training-\d{4}-\d{2}-\d{2}-\d+L\d+R\.json$/.test(name)).sort();
// The eight-journey release regression has known outcomes. A later export
// belongs in the evaluator before becoming a new regression fixture.
const releaseTraining='victoria-training-2026-11-08-23L23R.json';
const releaseTest='victoria-training-2026-11-27-26L28R.json';
const hasReleasePair=recordingExports.includes(releaseTraining)&&recordingExports.includes(releaseTest);
const recordingName = process.argv[2] || (hasReleasePair ? releaseTest : recordingExports.at(-1));
if (!recordingName || path.basename(recordingName)!==recordingName) throw new Error('A local training export filename is required');
const trainingName=process.argv[3] || (recordingName===releaseTest&&hasReleasePair ? releaseTraining : recordingExports.filter(name=>name<recordingName).at(-1)) || recordingName;
const releasePair=recordingName===releaseTest&&trainingName===releaseTraining;
if (path.basename(trainingName)!==trainingName) throw new Error('A local earlier training export filename is required');
const out=path.join(root,'test-results'); await fs.mkdir(out,{recursive:true});
const iphone15Pro = {width:393, height:852};
const types={'.svg':'image/svg+xml','.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.woff2':'font/woff2'};
const server=http.createServer(async(req,res)=>{try{
  const name=decodeURIComponent(new URL(req.url,'http://local').pathname);
  const target=path.resolve(root,'.'+(name==='/'?'/index.html':name));
  if(!target.startsWith(root+path.sep)) {res.writeHead(403);res.end();return;}
  const body=await fs.readFile(target);res.writeHead(200,{'Content-Type':types[path.extname(target)]||'text/plain'});res.end(body);
}catch{res.writeHead(404);res.end();}});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const url=`http://127.0.0.1:${server.address().port}/`;
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--disable-extensions','--disable-sync']});
const checks=[],errors=[],apiRequests=[];
const check=(name,value)=>{assert.ok(value,name);checks.push(name);console.log('PASS',name);};
async function replayJourney(page,raw){
  return page.evaluate(async raw=>{
    const s=motionLab.state;
    cancelAnimationFrame(s.rafId);s.rafId=null;clearInterval(s.journalTimer);s.lastPredictionAt=Infinity;
    const base=performance.now(),first=raw[0].time;
    s.data=[];s.startTime=base;s.epochBase=Date.now()-base;
    const snapshots=[];let next=1000;
    for(const sample of raw){
      const elapsed=sample.time-first;
      s.data.push({...sample,time:base+elapsed});
      if(elapsed>=next){
        while(next<=elapsed)next+=1000;
        s.lastSampleReceivedAt=performance.now();await motionLab.makeLivePrediction();
        snapshots.push({t:elapsed,prediction:s.lastLivePrediction?.prediction||null,phase:s.lastLivePrediction?.phase||null,
          direction:document.querySelector('#forecastDirection').textContent,probability:document.querySelector('#forecastProbability').textContent,
          note:document.querySelector('#forecastNote').textContent,firm:document.querySelector('#liveForcastCard').classList.contains('is-firm')});
      }
    }
    return {snapshots,duration:raw.at(-1).time-first,trainingCount:s.trainSet.count(),calibrationCount:s.forkCal?.n};
  },raw);
}
async function finishWithoutLabel(page){
  await page.locator('#recordBtn').click();
  await page.waitForFunction(()=>!motionLab.state.finishing||document.querySelector('[data-answer="skip"]'));
  if(await page.locator('[data-answer="skip"]').count())await page.locator('[data-answer="skip"]').click();
  await page.waitForFunction(()=>!motionLab.state.finishing);
}
try{
  const page=await browser.newPage({viewport:iphone15Pro,deviceScaleFactor:3,hasTouch:true,isMobile:true});
  // Mock OS prompts and share target; actual IndexedDB, app, click and File
  // bytes remain real. Desktop automation cannot open iOS's OneDrive provider.
  await page.addInitScript(()=>{
    window.shareCalls=[];window.shareMode='success';
    Object.defineProperty(DeviceMotionEvent,'requestPermission',{configurable:true,value:()=>Promise.resolve('granted')});
    Object.defineProperty(DeviceOrientationEvent,'requestPermission',{configurable:true,value:()=>new Promise(()=>{})});
    window.testCanShare=({files})=>Array.isArray(files)&&files[0] instanceof File;
    window.testShare=data=>{
      window.shareCalls.push({file:data.files[0],active:navigator.userActivation.isActive});
      return window.shareMode==='cancel'?Promise.reject(new DOMException('Cancelled','AbortError')):Promise.resolve();
    };
    Object.defineProperty(navigator,'canShare',{configurable:true,value:window.testCanShare});
    Object.defineProperty(navigator,'share',{configurable:true,value:window.testShare});
  });
  page.on('pageerror',e=>{errors.push(e.message);console.error('BROWSER',e.message);});
  page.on('request',request=>{if(request.url().includes('/api/onedrive/'))apiRequests.push(request.url());});
  console.log('Loading app');
  await page.goto(url);await page.waitForFunction(()=>window.motionLab?.state.sync);
  const seed=loadRecordings([path.join(root,trainingName)]).examples;
  const evaluation=trainingName===recordingName?seed:loadRecordings([path.join(root,recordingName)]).examples;
  const trainingFingerprints=new Set(seed.map(e=>e.fingerprint));
  const holdout=evaluation.filter(e=>!trainingFingerprints.has(e.fingerprint));
  const holdoutReplays=[];
  console.log('Seeding history through same-origin local fixture');
  await page.waitForFunction(()=>window.motionLab?.state.trainSet);
  await page.evaluate(async name=>{
    const {examples}=await (await fetch('./'+name)).json();
    const {TrainingSet}=await import('./training-set.js');
    const set=new TrainingSet();set.fromJSON({version:3,examples});await set.save();
  },trainingName);
  console.log('Reloading and calibrating');
  await page.reload();await page.waitForFunction(()=>window.motionLab?.state.forkCal?.liveYaw,null,{timeout:60000});
  await page.locator('#openTools').click();
  await page.locator('button[aria-controls="settings"]').click();
  check('Saved-journey accuracy is checked on demand',await page.locator('#accuracyReport').textContent()==='');
  await page.locator('#checkAccuracyBtn').click();
  await page.waitForFunction(()=>!document.querySelector('#checkAccuracyBtn').disabled,null,{timeout:120000});
  const accuracyReport=await page.locator('#accuracyReport').textContent();
  check('Saved-journey report distinguishes 15-second correctness, sustained correctness and Finish',releasePair
    ? accuracyReport.includes('34/46 were correct 15 seconds before Finish, 24/46 stayed correct through Finish, and 40/46 were correct at Finish')
    : /were correct 15 seconds before Finish, .*stayed correct through Finish, and .*were correct at Finish/.test(accuracyReport));
  await page.locator('#closeTools').click();

  check('The bundled Cabin typeface loads',await page.evaluate(async()=>{
    const faces = await document.fonts.load('16px Cabin');
    return faces.some(face => face.family === 'Cabin' && face.status === 'loaded');
  }));
  check('The map is removed and direction remains the primary display',await page.evaluate(()=>!document.querySelector('#trackView')&&!document.querySelector('#trackProgress')&&getComputedStyle(document.querySelector('#forecastDirection')).fontSize!=='13px'));
  await page.screenshot({path:path.join(out,'iphone-home.png')});
  await page.locator('#recordBtn').click();
  check('One tap starts recording even with no response to optional compass permission',await page.evaluate(()=>motionLab.state.recording && motionLab.state.motionAllowed));
  const start=await page.evaluate(()=>{const s=motionLab.state;cancelAnimationFrame(s.rafId);s.rafId=null;clearInterval(s.journalTimer);s.lastPredictionAt=Infinity;return {recording:s.recording,oneProbability:document.querySelectorAll('#forecastProbability').length,toolsVisible:!!document.querySelector('#toolsGroup').getClientRects().length};});
  check('Recording starts and hides settings',start.recording&&!start.toolsVisible);
  check('The in-progress button says Finish consistently to touch and screen readers',
    await page.locator('#recordLabel').textContent()==='Finish recording' &&
    await page.getByRole('button',{name:'Finish recording',exact:true}).isVisible());
  check('Exactly one direction probability element',start.oneProbability===1);
  const raw=(holdout.at(-1)||seed.at(-1)).rawMotionData;
  const replay=await page.evaluate(async raw=>{
    const s=motionLab.state, base=performance.now(), first=raw[0].time;
    s.data=[];s.startTime=base;s.epochBase=Date.now()-base;
    const snapshots=[];let next=1000;
    for(const sample of raw){s.data.push({...sample,time:base+sample.time-first});
      if(sample.time-first>=next){s.lastSampleReceivedAt=performance.now();await motionLab.makeLivePrediction();next+=1000;snapshots.push({t:sample.time-first,p:s.position?.progress,direction:document.querySelector('#forecastDirection').textContent,probability:document.querySelector('#forecastProbability').textContent,firm:s.lastLivePrediction?.firm});}}
    return {snapshots,position:s.position,mapRemoved:!document.querySelector('#trackView'),prediction:s.lastLivePrediction};
  },raw);
  check('Historical live replay still updates journey progress without showing a map',replay.position.progress>0&&replay.mapRemoved);
  check('Live replay produces one platform prediction',/^(Left|Right)$/.test(replay.snapshots.at(-1).direction)&&/\d+%/.test(replay.snapshots.at(-1).probability));
  check('Position has broad bounds and no invented junction',replay.position.lower<replay.position.progress&&replay.position.upper>replay.position.progress&&replay.position.junction.progress===null);
  check('Confidence is visibly secondary to the direction',await page.evaluate(()=>{const direction=getComputedStyle(document.querySelector('#forecastDirection'));const confidence=getComputedStyle(document.querySelector('#forecastProbability'));return Number.parseFloat(confidence.fontSize)<=14&&Number.parseFloat(confidence.fontSize)<Number.parseFloat(direction.fontSize)&&confidence.color==='rgb(162, 181, 201)';}));
  for(const size of [{width:320,height:568},{width:375,height:667},{width:390,height:664},{width:390,height:844},iphone15Pro,{width:430,height:932}]){
    await page.setViewportSize(size);
    const box=await page.evaluate(()=>{const button=document.querySelector('#recordBtn').getBoundingClientRect();return {bottom:button.bottom,width:document.documentElement.scrollWidth,height:innerHeight,warning:document.querySelector('#saveStatus').getBoundingClientRect().bottom};});
    check(`Finish and save status visible at ${size.width}x${size.height}`,box.bottom<=size.height&&box.warning<=size.height&&box.width<=size.width);
    await page.screenshot({path:path.join(out,`iphone-${size.width}x${size.height}.png`)});
  }
  await page.setViewportSize(iphone15Pro);
  check('The direction and its confidence fit side by side on iPhone 15 Pro',await page.evaluate(()=>{
    const side=document.querySelector('#forecastDirection').getBoundingClientRect();
    const percent=document.querySelector('#forecastProbability').getBoundingClientRect();
    return percent.left>=side.right && percent.top<side.bottom && percent.bottom>side.top && percent.right<=innerWidth;
  }));
  check('The graphic points in the displayed direction',await page.evaluate(()=>{
    const direction=document.querySelector('#forecastDirection').textContent.toLowerCase();
    const arrow=document.querySelector('.arrow');
    const x=new DOMMatrix(getComputedStyle(arrow).transform).a;
    return arrow.clientHeight > 0 && (direction==='left' ? x===-1 : x===1);
  }));
  await page.screenshot({path:path.join(out,'direction.png'),scale:'css',animations:'disabled'});
  const before=await page.locator('#forecastDirection').textContent(),prob=await page.locator('#forecastProbability').textContent();
  await page.locator('#recordBtn').click();await page.locator('[data-answer="skip"]').waitFor();
  check('Finish saves before asking for a label',await page.evaluate(async()=>{const row=await motionLab.state.sync.getRecording(motionLab.state.recordingId);return row?.complete&&row.payload.rawMotionData.length>1000;}));
  check('The main control finishes saving before the platform question opens',await page.locator('#recordLabel').textContent()==='Recorded'&&await page.locator('#recordBtn').isDisabled());
  check('The end sheet confirms the trip is already saved and makes labeling optional',
    /saved/i.test(await page.locator('#tripLabelPrompt').textContent()) && await page.locator('[data-answer="skip"]').isVisible());
  await page.locator('.modal-overlay').click({position:{x:5,y:5}});
  check('A stray tap outside the end sheet cannot accidentally skip the label',await page.locator('[role="dialog"]').isVisible());
  await page.screenshot({path:path.join(out,'iphone-finish-label-sheet.png'),animations:'disabled'});
  check('Finish preserves exact live direction and probability',before===await page.locator('#forecastDirection').textContent()&&prob===await page.locator('#forecastProbability').textContent());
  check('Label sheet exposes a named dialog and contains background interaction',await page.evaluate(()=>document.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby')==='tripLabelTitle'&&document.querySelector('.app-shell').inert&&document.activeElement.dataset.answer==='skip'));
  await page.keyboard.press('Tab');
  check('Label sheet traps keyboard focus inside its choices',await page.locator('[data-answer="left"]').evaluate(el=>el===document.activeElement));
  await page.keyboard.press('Escape');await page.waitForFunction(()=>!motionLab.state.finishing);
  check('Escape skips the label and restores the app controls',await page.evaluate(()=>!document.querySelector('[role="dialog"]')&&!document.querySelector('.app-shell').inert));
  check('The next trip button is reachable by its visible name after Skip',
    await page.getByRole('button',{name:await page.locator('#recordLabel').textContent(),exact:true}).isEnabled());
  check('Finished recording offers a visible OneDrive save button',await page.locator('#saveOneDriveBtn').isVisible()&&await page.locator('#saveOneDriveBtn').isEnabled());
  await page.screenshot({path:path.join(out,'iphone-finished-onedrive.png')});
  await page.locator('#saveOneDriveBtn').click();
  const shared=await page.evaluate(async()=>{const call=shareCalls.at(-1);return {count:shareCalls.length,active:call.active,name:call.file.name,data:JSON.parse(await call.file.text())};});
  check('OneDrive button shares the actual full recording inside the user tap',shared.count===1&&shared.active&&shared.name.endsWith('.json')&&shared.data.examples[0].rawMotionData.length===raw.length);
  check('Native handoff never claims confirmed OneDrive upload',/Check OneDrive/.test(await page.locator('#saveStatus').textContent()));
  await page.evaluate(()=>{window.shareMode='cancel';});await page.locator('#saveOneDriveBtn').click();
  check('Cancelled OneDrive save keeps a durable copy and allows retry',await page.evaluate(async()=>!!(await motionLab.state.sync.getRecording(motionLab.state.recordingId))&&!document.querySelector('#saveOneDriveBtn').disabled&&document.querySelector('#saveStatus').textContent.includes('cancelled')));
  await page.reload();await page.waitForFunction(()=>motionLab?.state.sync);
  await page.locator('#openTools').click();
  await page.locator('.local-recording button').first().click();
  await page.locator('.local-recording .btn-primary').click();
  check('After reopen, the library shares the same trip directly from a tap',await page.evaluate(name=>shareCalls[0]?.active && shareCalls[0].file.name===name,shared.name));
  await page.locator('#closeTools').click();
  check('Skipped label recording survives reload',await page.evaluate(async()=>(await motionLab.state.sync.listRecordings()).some(x=>x.complete)));
  if(releasePair){
    await page.waitForFunction(()=>motionLab.state.forkCal?.earlyHeading,null,{timeout:60000});
    check('Early display calibration uses only the earlier export',await page.evaluate(n=>motionLab.state.trainSet.count()===n&&motionLab.state.forkCal.n===n,seed.length));
    check('November browser study trains on 46 and evaluates 8 unseen journeys',seed.length===46&&holdout.length===8);

    for(const trip of holdout){
      await page.locator('#recordBtn').click();
      const played=await replayJourney(page,trip.rawMotionData);
      const at15=played.snapshots.filter(s=>s.t<=played.duration-15000).at(-1);
      const stable=at15&&played.snapshots.filter(s=>s.t>=at15.t).every(s=>s.prediction===trip.label);
      check(`Unseen ${trip.id} is correct at15seconds and stays correct through Finish`,at15?.prediction===trip.label&&stable);
      check(`Unseen ${trip.id} never trains on its own recording`,played.trainingCount===seed.length&&played.calibrationCount===seed.length);
      const beforeFinish=played.snapshots.at(-1);
      await finishWithoutLabel(page);
      check(`Finish preserves unseen ${trip.id}'s exact last live display`,beforeFinish.direction===await page.locator('#forecastDirection').textContent()&&beforeFinish.probability===await page.locator('#forecastProbability').textContent());
      holdoutReplays.push({id:trip.id,label:trip.label,...played});
    }
    const early=holdoutReplays.flatMap(r=>r.snapshots.filter(s=>s.phase==='early-heading'));
    check('Unseen journey prefixes genuinely activate the new early compass display',early.length>0);
    check('Every early compass display marks the estimate as tentative without a percentage or firm styling',early.every(s=>s.probability===''&&!s.firm&&s.note==='Early estimate'&&/^(Left|Right)$/.test(s.direction)));
    const earlyJourney=holdoutReplays.find(r=>r.snapshots.filter(s=>s.t<=r.duration-15000).at(-1)?.phase==='early-heading')||holdoutReplays.find(r=>r.snapshots.some(s=>s.phase==='early-heading'));
    const earlyFrame=earlyJourney.snapshots.filter(s=>s.phase==='early-heading'&&s.t<=earlyJourney.duration-15000).at(-1)||earlyJourney.snapshots.find(s=>s.phase==='early-heading');
    const earlyRaw=holdout.find(e=>e.id===earlyJourney.id).rawMotionData;
    await page.locator('#recordBtn').click();
    const earlyPrefix=await replayJourney(page,earlyRaw.filter(s=>s.time-earlyRaw[0].time<=earlyFrame.t));
    check('A real in-progress journey displays the early compass estimate before Finish',earlyPrefix.snapshots.at(-1).phase==='early-heading'&&earlyPrefix.snapshots.at(-1).probability==='');
    // The accelerated replay pauses animation while feeding the prefix. Use
    // the app's normal visible-page path to resume counters before capture.
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(()=>document.querySelector('#duration').textContent!=='00:00');
    for(const size of [iphone15Pro,{width:320,height:568}]){
      await page.setViewportSize(size);
      await page.screenshot({path:path.join(out,`iphone-early-${size.width}x${size.height}.png`)});
    }
    await page.setViewportSize(iphone15Pro);
    await finishWithoutLabel(page);
    check('Finish also preserves a tentative early direction without inventing a probability',await page.locator('#forecastDirection').textContent()===earlyPrefix.snapshots.at(-1).direction&&await page.locator('#forecastProbability').textContent()==='');
    // Remove only compass data from a real unseen journey. The browser must
    // retain the original motion-based path instead of inventing an early cue.
    await page.locator('#recordBtn').click();
    const fallback=await replayJourney(page,holdout.at(-1).rawMotionData.map(s=>({...s,heading:null,headingAccuracy:null})));
    check('A real journey without compass readings never enters the early compass display',fallback.snapshots.every(s=>s.phase!=='early-heading'));
    check('Motion-only fallback still produces the final platform estimate',fallback.snapshots.at(-1).prediction===holdout.at(-1).label&&/\d+%/.test(fallback.snapshots.at(-1).probability));
    await finishWithoutLabel(page);
    await page.reload();await page.waitForFunction(()=>motionLab?.state.sync);
  }
  // Draft recovery survives reload, and incomplete recordings never upload.

  await page.locator('#recordBtn').click();
  check('OneDrive control is hidden during recording',!await page.locator('#saveOneDriveBtn').isVisible());
  await page.evaluate(async()=>{const s=motionLab.state;s.data=[{time:performance.now(),ax:0,ay:0,az:.1,rotationAlpha:0,rotationBeta:0,rotationGamma:0,gx:0,gy:0,gz:9.81}];await motionLab.protectRecording(false);});
  await page.reload();await page.waitForFunction(()=>motionLab?.state.sync);
  check('Interrupted recording draft survives reload',await page.evaluate(async()=>(await motionLab.state.sync.listRecordings()).some(x=>!x.complete)));
  // Real devicemotion with absent fields must be preserved as missing.

  await page.locator('#recordBtn').click();
  const missing=await page.evaluate(()=>{dispatchEvent(new DeviceMotionEvent('devicemotion'));return motionLab.state.data.at(-1);});
  check('Missing sensors remain null instead of fake zero readings',missing.ax===null&&missing.gx===null&&missing.rotationAlpha===null);
  const compass = await page.evaluate(()=>{
    const orientation = values=>dispatchEvent(Object.assign(new Event('deviceorientation'),values));
    const sample = ()=>{dispatchEvent(new DeviceMotionEvent('devicemotion'));return motionLab.state.data.at(-1);};
    orientation({webkitCompassHeading:-10,webkitCompassAccuracy:8});
    const fresh=sample();motionLab.state.lastOrientationAt-=1001;
    const stale=sample();
    orientation({webkitCompassHeading:30,webkitCompassAccuracy:8});
    orientation({webkitCompassHeading:null});
    return {fresh,stale,unavailable:sample()};
  });
  check('Compass normalizes bearings and never repeats stale or unavailable readings',compass.fresh.heading===350&&compass.fresh.headingAccuracy===8&&compass.stale.heading===null&&compass.stale.headingAccuracy===null&&compass.unavailable.heading===null);
  const queuedCompass=await page.evaluate(()=>{
    const time=performance.now()+1000;
    const stamped=(event,stamp)=>{Object.defineProperty(event,'timeStamp',{value:stamp});return event;};
    const orient=(stamp,heading,accuracy)=>dispatchEvent(stamped(Object.assign(new Event('deviceorientation'),{webkitCompassHeading:heading,webkitCompassAccuracy:accuracy}),stamp));
    const motion=stamp=>{dispatchEvent(stamped(new DeviceMotionEvent('devicemotion'),stamp));return motionLab.state.data.at(-1);};
    const queued=stamped(new DeviceMotionEvent('devicemotion'),time);
    orient(time+10,45,8);
    dispatchEvent(queued);const olderMotion=motionLab.state.data.at(-1);
    const freshMotion=motion(time+15);
    orient(time+5,180,8);const olderOrientation=motion(time+16);
    orient(time+20,90,-1);const unreliable=motion(time+21);
    return {olderMotion,freshMotion,olderOrientation,unreliable};
  });
  check('Queued motion never receives a compass reading from its future',queuedCompass.olderMotion.heading===null&&queuedCompass.freshMotion.heading===45&&queuedCompass.olderOrientation.heading===45);
  check('A compass explicitly reporting invalid accuracy clears its old bearing',queuedCompass.unreliable.heading===null&&queuedCompass.unreliable.headingAccuracy===null);
  await page.evaluate(async()=>{const store=motionLab.state.sync.store;window.originalPut=store.put;store.put=async()=>{throw new Error('Simulated full storage');};await motionLab.protectRecording(false);});
  await page.setViewportSize({width:320,height:568});
  check('Storage failure during capture needs no extra touch controls',await page.evaluate(()=>!document.querySelector('#emergencyDownload')&&!document.querySelector('#retryLocalSave')&&document.querySelector('#saveStatus').getBoundingClientRect().bottom<=innerHeight));
  const unsavedId=await page.evaluate(()=>motionLab.state.recordingId);
  await page.locator('#recordBtn').click();
  await page.waitForFunction(()=>!motionLab.state.finishing);
  check('Failed Finish opens recovery controls and never announces a saved trip',
    !await page.locator('[role="dialog"]').count() && await page.locator('#retryLocalSave').isVisible() &&
    await page.evaluate(()=>motionLab.state.memoryUnsaved && !motionLab.state.latestRecordingDurable));
  await page.evaluate(()=>{ window.shareMode='cancel'; });
  await page.locator('#emergencyDownload').click();
  await page.waitForFunction(()=>!motionLab.state.nativeSave.busy);
  check('Cancelling an emergency share leaves the warning and the original trip intact',await page.evaluate(id=>{
    const status=document.querySelector('#saveStatus').textContent;
    return motionLab.state.memoryUnsaved && motionLab.state.recordingId===id && /cancel/i.test(status) &&
      /not saved|unsaved|needs sav|retry|keep this page open/i.test(status);
  },unsavedId));
  await page.locator('#recordBtn').evaluate(button=>button.click());
  check('Unsaved recording cannot be overwritten by a new Start',await page.evaluate(id=>motionLab.state.memoryUnsaved&&!motionLab.state.recording&&motionLab.state.recordingId===id,unsavedId));
  const rescueFile=await page.evaluate(()=>motionLab.state.nativeSave.file.name);
  await page.locator('#openTools').click();
  await page.getByRole('button',{name:'Share',exact:true}).first().click();
  check('Selecting history cannot replace the rescue file of an unsaved recording',await page.evaluate(name=>motionLab.state.nativeSave.file.name===name&&document.querySelector('#cloudStatus').textContent.includes('Retry saving the current recording'),rescueFile));
  await page.locator('#closeTools').click();
  const rawCount=await page.evaluate(()=>motionLab.state.data.length);
  await page.evaluate(()=>{motionLab.state.sync.store.put=window.originalPut;});
  await page.locator('#retryLocalSave').click();
  await page.locator('[data-answer="skip"]').waitFor();
  check('Retry durably saves every sample before asking for the platform',await page.evaluate(async({id,rawCount})=>{
    const row=await motionLab.state.sync.getRecording(id);
    return row.complete && row.payload.rawMotionData.length===rawCount && !motionLab.state.memoryUnsaved;
  },{id:unsavedId,rawCount}));
  await page.locator('[data-answer="skip"]').click();
  await page.waitForFunction(()=>!motionLab.state.finishing);

  // Exercise the download fallback from a new recording with native sharing
  // unavailable from the start, just as on a phone without a share target.
  await page.evaluate(()=>{Object.defineProperty(navigator,'canShare',{configurable:true,value:()=>false});});
  await page.locator('#recordBtn').click();
  const unsupportedId=await page.evaluate(()=>{
    motionLab.state.sync.store.put=async()=>{throw new Error('Simulated full storage');};
    dispatchEvent(new DeviceMotionEvent('devicemotion'));
    return motionLab.state.recordingId;
  });
  await page.locator('#recordBtn').click();
  await page.waitForFunction(()=>!motionLab.state.finishing);
  const downloadButton=page.getByRole('button',{name:'Download unsaved recording',exact:true});
  const [download]=await Promise.all([page.waitForEvent('download'),downloadButton.click()]);
  check('Emergency download contains this trip when native sharing is unavailable',download.suggestedFilename()===`victoria-recording-${unsupportedId}.json`);
  await page.evaluate(()=>{motionLab.state.sync.store.put=window.originalPut;});
  await page.locator('#retryLocalSave').click();
  await page.locator('[data-answer="skip"]').click();
  await page.waitForFunction(()=>!motionLab.state.finishing);
  // Delay the real history reads used by recalibration, then begin a journey.
  // Its confidence and position reference must remain fixed until Finish.
  await page.reload();
  await page.waitForFunction(()=>motionLab.state.forkCal?.liveYaw && motionLab.state.sync);

  await page.locator('#openTools').click();
  await page.locator('button[aria-controls="settings"]').click();
  await page.locator('#toggleHistoryBtn').click();
  await page.evaluate(()=>{
    const s=motionLab.state;
    window.beforeCalibration=s.forkCal;window.beforeReference=s.trackReference;
    window.originalRawRead=s.trainSet.getRawMotionData;
    const gate=new Promise(resolve=>{window.releaseCalibration=resolve;});
    s.trainSet.getRawMotionData=async function(id){window.calibrationBlocked=true;await gate;return originalRawRead.call(this,id);};
    Object.defineProperty(navigator,'wakeLock',{configurable:true,value:{request:()=>new Promise(resolve=>{window.resolveWakeLock=resolve;})}});
  });
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('.recording-delete').first().click();
  await page.waitForFunction(()=>window.calibrationBlocked);
  await page.locator('#closeTools').click();
  await page.locator('#recordBtn').click();
  await page.evaluate(()=>window.releaseCalibration());
  await page.waitForFunction(()=>motionLab.state.calibrationDeferred);
  check('A calibration finishing after Start cannot change the active journey',await page.evaluate(()=>{
    const state=motionLab.state;
    return state.recording && state.forkCal===beforeCalibration && state.trackReference===beforeReference;
  }));
  await page.evaluate(()=>{motionLab.state.trainSet.getRawMotionData=originalRawRead;});
  await page.locator('#recordBtn').click();
  await page.waitForFunction(()=>!motionLab.state.finishing||document.querySelector('[data-answer="skip"]'));
  if (await page.locator('[data-answer="skip"]').count()) await page.locator('[data-answer="skip"]').click();
  await page.waitForFunction(()=>!motionLab.state.finishing);
  check('Deferred calibration is applied after Finish for the next journey',await page.evaluate(()=>!motionLab.state.calibrationDeferred&&motionLab.state.forkCal!==beforeCalibration));
  await page.evaluate(()=>{
    window.lateWakeLock={released:false,release:async function(){this.released=true;}};
    window.resolveWakeLock(lateWakeLock);
  });
  await page.waitForFunction(()=>window.lateWakeLock.released);
  check('A screen wake lock granted after Finish is released immediately',await page.evaluate(()=>!motionLab.state.wakeLock&&lateWakeLock.released));
  const labelCountBefore = await page.evaluate(()=>motionLab.state.trainSet.count());
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'canShare',{configurable:true,value:window.testCanShare});
    Object.defineProperty(navigator,'share',{configurable:true,value:window.testShare});
    window.shareMode='success';
  });
  await page.setViewportSize(iphone15Pro);
  await page.locator('#recordBtn').click();
  await replayJourney(page,raw);
  await page.locator('#recordBtn').click();
  await page.locator('[data-answer="left"]').waitFor();
  const labelDialogs=[];
  const dismissUnexpectedDialog=async dialog=>{labelDialogs.push(dialog.message());await dialog.dismiss();};
  page.on('dialog',dismissUnexpectedDialog);
  await page.locator('[data-answer="left"]').click();
  await page.waitForFunction(previous=>!motionLab.state.finishing&&motionLab.state.trainSet.count()===previous+1,labelCountBefore,{timeout:30000});
  page.off('dialog',dismissUnexpectedDialog);
  check('Choosing a platform saves its label and full trip without an alert',labelDialogs.length===0&&await page.evaluate(async()=>{const row=await motionLab.state.sync.getRecording(motionLab.state.recordingId);return row?.complete&&row.payload.label==='left'&&row.payload.rawMotionData.length>0&&!document.querySelector('[role="dialog"]');}));
  check('A successfully labeled trip is ready for the next deliberate OneDrive tap',await page.locator('#saveOneDriveBtn').isVisible()&&await page.locator('#saveOneDriveBtn').isEnabled());
  await page.screenshot({path:path.join(out,'iphone-finished-labeled.png')});
  const currentId = await page.evaluate(()=>motionLab.state.recordingId);
  await page.locator('#openTools').click();
  await page.getByRole('button',{name:'Share',exact:true}).last().click();
  await page.locator('.local-recording .btn-primary').click();
  const olderFile = await page.evaluate(()=>shareCalls.at(-1).file.name);
  await page.locator('#closeTools').click();
  await page.locator('#saveOneDriveBtn').click();
  check('Sharing an older trip never substitutes that file on the finish screen',
    !olderFile.includes(currentId) && await page.evaluate(id=>shareCalls.at(-1).file.name.includes(id),currentId));
  check('No uncaught browser errors',errors.length===0);
  check('Native-only recording and saving never contact an extra backend',apiRequests.length===0);
  // Cache installed shell, then prove full offline reload initializes modules.
  await page.evaluate(async()=>{await Promise.race([navigator.serviceWorker.ready,new Promise((_,reject)=>setTimeout(()=>reject(new Error('Offline shell did not install')),15000))]);});
  await page.context().setOffline(true);await page.reload();await page.waitForFunction(()=>motionLab?.state.sync);
  check('The illustrated poster reopens offline',await page.locator('.poster').evaluate(el=>el.naturalWidth>0));
  check('Offline app-shell reload initializes local recording store',await page.evaluate(()=>!!motionLab.state.sync));
  await fs.writeFile(path.join(out,'browser-results.json'),JSON.stringify({checks,errors,replay,
    cohort:{trainingExport:trainingName,evaluationExport:recordingName,trainingCount:seed.length,unseenCount:holdout.length},accuracyReport,holdoutReplays},null,2));
  console.log(`${checks.length} browser checks passed; screenshots in test-results/`);
}finally{await browser.close();server.close();}
