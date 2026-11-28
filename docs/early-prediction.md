# Calling the Brixton platform 15 seconds before Finish

The 27 November 2026 export contains 54 journeys, 26 left and 28 right.
It retains all 46 earlier recordings and adds three left and five right.
Release 44 uses a recent change in compass heading to help call the platform
on the moving approach. The eight new journeys were withheld from calibration
and from the initial choice of the compass rule.

## What a passenger would have seen

Each pair of numbers below gives the old release followed by the new one.
A blank display counts as a miss. Staying correct requires the right platform
to be visible at the 15-second mark and on every later display update. Finish
preserves the most recent display. The clock ends with the last recorded motion
sample, so the deadline refers to the recording and may differ from the moment
a passenger can see the platform.

| Journeys and calibration | Correct at 20 s | Correct at 18 s | Correct at 15 s | Stayed correct from 15 s | Correct at Finish |
| --- | ---: | ---: | ---: | ---: | ---: |
| Earlier 46, train on the other 45 | 9 → 8 | 18 → 19 | 31 → 34 | 22 → 24 | 40 → 40 |
| New eight, train on the earlier 46 | 0 → 1 | 1 → 2 | 8 → 8 | 8 → 8 | 8 → 8 |
| All 54, train on the other 53 | 9 → 9 | 19 → 21 | 39 → 41 | 30 → 31 | 48 → 48 |
| Chronological check, train on first 35 and predict next 11 | 1 → 1 | 3 → 3 | 5 → 5 | 5 → 5 | 10 → 10 |

In the full 54, the new version was correct on 19 of 26 left journeys and
22 of 28 right journeys at 15 seconds. Eight displays were wrong and five
were blank. Fourteen left and 17 right journeys stayed correct. None had a
firm braking call at that point. These are development results, including the
journeys used to compare candidate methods.

The display refreshes about once a second. Repeating the eight-journey test
with updates shifted by 250, 500 and 750 milliseconds gave 7/8 correct and
stable for both releases at each offset. The eighth journey was still blank
at the cutoff and was correct by 12 seconds before Finish. Both releases finished
8/8 at every offset. Across all 54, the stable count improved from 30 to 31
at each offset.

At more than 20 seconds before Finish, the new version also spent longer
showing a wrong side on the eight new journeys. Across the eight replays,
wrong one-second updates rose from 49 to 71 and side changes from five to
seven. Two of eight journeys were correct at 18 seconds. The strongest
evidence for an improvement at the requested deadline is on the older
journeys. Another set of future journeys is needed to measure the gain on
unseen trips.

## How the early call works

When the train has accumulated at least 60 seconds of movement, the app can
compare the last 16 seconds of compass turn with turns from previous labelled
journeys. It learns the usual left and right turns from at least two usable
recordings per platform. Historical Finish times locate training examples.
During a live journey the engine sees only motion and compass samples that
have already arrived.

The engine uses relative heading, so north crossing and a constant change of
bearing do not reverse the prediction. It checks for missing readings, changes
in phone tilt and excessive rotation. When the existing motion reading is
available it combines the two scores in equal proportions. A slowing train,
a detected stop or a recent restart returns control to the motion rule.
The compass estimate shows the side without a percentage because its
probability has yet to be established.

## App and recording checks

The settings check replays saved journeys on demand. It reports being correct
at 15 seconds, staying correct, and the side visible at Finish. The browser
test restored the earlier export, streamed all eight later journeys through
the app and used Skip after each one to keep training history fixed. It also
checked the early display on 320- and 390-pixel-wide screens, offline startup,
and preservation of saved journeys when upgrading an older installation.

Compass capture rejects a heading taken after its associated motion sample
and an iOS reading marked unreliable. The recording store now aborts a save
if it cannot write both the recording and its entry in history, and reopens
after an unexpected database closure. These paths were checked in Edge.
Physical iPhone sensor capture and actual OneDrive delivery remain unverified.

## Alternatives checked

- Matching recent motion against past approaches improved older journeys but
  reduced the newest eight to six correct at 15 seconds and four continuously
  correct. A separate turn-rate rule gained earlier calls with more reversals.
- Starting the ordinary motion reading sooner added wrong early calls and
  did not improve the older journeys' 15-second score.
- Requiring two consecutive readings before changing sides reduced changes of
  mind on the earlier journeys from 69 to 55, but reduced the number correct
  at 15 seconds from 34 to 31. The chronological 11-journey check showed
  no improvement in sustained accuracy.

## Reproducing the comparison

The evaluator streams each recording into the released engine and the
comparison engine, one sample at a time. It uses the Git object for release
43, verifies historical export membership by raw content and refits each
model on its training journeys. Local detailed output records individual
calls. The repository contains aggregate results only.

```powershell
node tools/evaluate-early.mjs victoria-training-2026-11-27-26L28R.json --prior victoria-training-2026-11-08-23L23R.json --blocked-from victoria-training-2026-09-27-19L16R.json --out test-results/early-comparison.json
```
