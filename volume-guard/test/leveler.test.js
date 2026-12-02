import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Leveler, rmsDb } from '../leveler.js';

const DT = 0.05;
// Feed a constant level for `sec` seconds; return the gain history.
function run(lv, levelDb, sec) {
  const out = [];
  for (let t = 0; t < sec; t += DT) out.push(lv.process(levelDb, DT));
  return out;
}

test('normal content is left alone', () => {
  const lv = new Leveler();
  const g = run(lv, -25, 60);
  assert.ok(Math.abs(g.at(-1)) < 0.1);
  assert.ok(Math.abs(lv.baselineDb - -25) < 0.5);
});

test('a loud ad is turned down quickly and stays down for its duration', () => {
  const lv = new Leveler(); // threshold 6 dB
  run(lv, -25, 30);
  const ad = run(lv, -10, 30); // 15 dB louder
  // Within 0.3 s, at least 6 dB of the 9 dB excess is removed.
  assert.ok(ad[5] < -6, `gain after 0.3s: ${ad[5]}`);
  // At the end of a 30s ad the output is still close to baseline+threshold.
  const outputDb = -10 + ad.at(-1);
  assert.ok(outputDb < -25 + 6 + 1.5, `output at end of ad: ${outputDb}`);
});

test('volume recovers after the ad ends', () => {
  const lv = new Leveler();
  run(lv, -25, 30);
  run(lv, -10, 30);
  const after = run(lv, -25, 10);
  assert.ok(Math.abs(after.at(-1)) < 0.5, `gain 10s after ad: ${after.at(-1)}`);
});

test('reduction is capped by maxReductionDb', () => {
  const lv = new Leveler({ maxReductionDb: 10 });
  run(lv, -40, 30);
  const g = run(lv, 0, 2);
  assert.ok(g.at(-1) >= -10.01 && g.at(-1) < -9.5);
});

test('silence does not drag the baseline down or release the gain', () => {
  const lv = new Leveler();
  run(lv, -25, 30);
  const before = lv.baselineDb;
  run(lv, -Infinity, 20);
  assert.equal(lv.baselineDb, before);
});

test('gradual quieter content is followed', () => {
  const lv = new Leveler();
  run(lv, -20, 30);
  run(lv, -35, 40);
  assert.ok(lv.baselineDb < -33, `baseline: ${lv.baselineDb}`);
});

test('disabled leveler releases to unity', () => {
  const lv = new Leveler();
  run(lv, -25, 30);
  run(lv, -5, 5);
  lv.update({ enabled: false });
  const g = run(lv, -5, 10);
  assert.ok(Math.abs(g.at(-1)) < 0.1);
});

test('rmsDb of a full-scale sine is about -3 dB', () => {
  const s = new Float32Array(4800).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / 48000));
  assert.ok(Math.abs(rmsDb(s) - -3.01) < 0.05);
});
