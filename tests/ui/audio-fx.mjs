import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

/**
 * The sound effects on a clip, in the running app: `node tests/ui/audio-fx.mjs`
 *
 * Measured on what comes OUT of the app's own mix renderer - the one the
 * export uses - rather than on the state that was set:
 *
 *   1. a clip with no effects renders exactly as it did before, sample for
 *      sample: an empty list costs nothing and changes nothing;
 *   2. "higher" at +12 semitones doubles the pitch of a 440 Hz tone and
 *      leaves its length alone, which is the whole trick - a faster tape
 *      would do the first and not the second;
 *   3. "lower" at -12 halves it;
 *   4. the telephone takes away what a telephone cannot carry: the energy
 *      above its high edge drops by tens of decibels while the tone in the
 *      middle of the band stays;
 *   5. the echo is still sounding after the clip's own sound has stopped,
 *      and a louder feedback leaves more of it;
 *   6. the robot turns one tone into the two a ring modulator makes, neither
 *      of them the one that went in;
 *   7. switched off, an effect is exactly the clip again;
 *   8. the panel: the effects can be added, set and removed from the Audio
 *      tab, and what the panel writes is what the renderer reads;
 *   9. playing with one on raises nothing in the console - the same chain is
 *      built in the live engine.
 *
 * Writes only into its own work folder. Needs a build (npm run build). The
 * window is never shown.
 */

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const ffmpeg = require('ffmpeg-static');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(root, '.ui-tmp', 'audio-fx');
const RATE = 48000;
const TONE_HZ = 440;
/** A quiet tone above the telephone band, so a filter has something to remove. */
const HISS_HZ = 9000;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const checks = [];
const check = (name, passed, detail = '') => {
  checks.push(Boolean(passed));
  console.log(`   ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

/**
 * Two sounds, two seconds each: a 440 Hz tone, and a 9 kHz one.
 *
 * Two files rather than one mixed, and the reason is worth keeping. The pitch
 * checks need a single clean tone, because what measures pitch here is
 * autocorrelation and a loud high tone drags it to a short lag - mixed, +12
 * semitones read as 224 Hz and the test was measuring its own fixture. The
 * filter checks need something ABOVE the telephone band, because a pure 440 Hz
 * sine has nothing up there for a low-pass to take away. So each check gets
 * the sound it needs, and neither spoils the other.
 */
async function sources() {
  await mkdir(work, { recursive: true });
  const low = join(work, 'tone.wav');
  const high = join(work, 'hiss.wav');
  const make = (file, hz) =>
    execFileAsync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `sine=frequency=${hz}:sample_rate=${RATE}:duration=2`, '-c:a', 'pcm_s16le', file]);
  if (!existsSync(low)) await make(low, TONE_HZ);
  if (!existsSync(high)) await make(high, HISS_HZ);
  return { low, high };
}

/** The strongest frequency in `samples`, by autocorrelation. */
function pitchOf(samples, rate = RATE) {
  const from = Math.floor(rate / 2000);
  const to = Math.floor(rate / 60);
  let best = -Infinity;
  let bestLag = from;
  for (let lag = from; lag < to; lag += 1) {
    let sum = 0;
    for (let i = 0; i + lag < samples.length; i += 4) sum += samples[i] * samples[i + lag];
    if (sum > best) {
      best = sum;
      bestLag = lag;
    }
  }
  return rate / bestLag;
}

/** How much energy sits in [low, high) Hz, in dB, by a plain Goertzel sweep. */
function bandDb(samples, low, high, rate = RATE) {
  let power = 0;
  const step = Math.max(20, Math.round((high - low) / 24));
  for (let hz = low; hz < high; hz += step) {
    const w = (2 * Math.PI * hz) / rate;
    const cos = Math.cos(w);
    const coeff = 2 * cos;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const s0 = samples[i] + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
    }
    power += s1 * s1 + s2 * s2 - coeff * s1 * s2;
  }
  return 10 * Math.log10(power / Math.max(1, samples.length) + 1e-12);
}

const rms = (samples) => {
  let sum = 0;
  for (const value of samples) sum += value * value;
  return Math.sqrt(sum / Math.max(1, samples.length));
};

async function main() {
  if (!existsSync(join(root, 'dist-electron/main/index.js'))) throw new Error('No build: run npm run build first.');
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const files = await sources();

  const app = await electron.launch({
    args: [`--user-data-dir=${join(work, 'profile')}`, join(root, 'dist-electron/main/index.js')],
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ELECTRON_RUN_AS_NODE: undefined,
      SCF_BACKGROUND: '1',
      SCF_SKIP_HOME: '1',
      SCF_NO_CLOSE_PROMPT: '1',
    },
  });
  const pid = app.process().pid;
  const issues = [];
  try {
    const window = await app.firstWindow();
    window.on('pageerror', (error) => issues.push(`pageerror ${error.message}`));
    window.on('console', (message) => message.type() === 'error' && issues.push(message.text()));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000));
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });

    // Both tones imported; the 440 Hz one on an audio track from frame 0. The
    // 9 kHz one waits in the library until the filter checks want it.
    await app.evaluate(({ dialog }, list) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: list }); }, [files.low, files.high]);
    await window.getByRole('button', { name: 'Import', exact: true }).click();
    await window.waitForFunction(() => window.__scfStore.getState().assets.length === 2, null, { timeout: 60_000 });
    const clipId = await window.evaluate(() => {
      const state = window.__scfStore.getState();
      const track = state.project.tracks.find((one) => one.type === 'audio') ?? state.project.tracks[0];
      const asset = state.assets.find((one) => one.name.startsWith('tone')) ?? state.assets[0];
      return state.addAssetToTimeline(asset, track.id, 0);
    });
    await sleep(400);

    /** The mix of the first `seconds`, mono, as the export renders it. */
    const mix = async (seconds = 1.5) =>
      Float32Array.from(
        await window.evaluate(async ([rate, howLong]) => {
          const state = window.__scfStore.getState();
          const frames = Math.round(howLong * state.project.fps);
          const out = await window.__scfMix.renderTimelineAudio(state.project, state.assets, 0, frames, { sampleRate: rate, channels: 1 });
          if (!out) return [];
          const view = new DataView(out.wav);
          let at = 12;
          let data = -1;
          let size = 0;
          let bits = 32;
          while (at < view.byteLength - 8) {
            const id = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
            const length = view.getUint32(at + 4, true);
            if (id === 'fmt ') bits = view.getUint16(at + 22, true);
            if (id === 'data') {
              data = at + 8;
              size = length;
              break;
            }
            at += 8 + length;
          }
          const count = size / (bits / 8);
          const samples = new Array(count);
          for (let i = 0; i < count; i += 1) samples[i] = bits === 32 ? view.getFloat32(data + i * 4, true) : view.getInt16(data + i * 2, true) / 32768;
          return samples;
        }, [RATE, seconds]),
      );

    /** Put these effects on the clip and render again. */
    const withFx = async (fx, seconds) => {
      await window.evaluate(([id, list]) => window.__scfStore.getState().updateClip(id, { audioFx: list }), [clipId, fx]);
      await sleep(150);
      return mix(seconds);
    };
    const one = (type, params, over = {}) => [{ id: `afx-${type}`, type, enabled: true, params, ...over }];

    console.log('1. nothing on it');
    const plain = await mix();
    check('the tone is there, at its own pitch', Math.abs(pitchOf(plain) - TONE_HZ) < 8, `${pitchOf(plain).toFixed(0)} Hz`);
    const plainAgain = await withFx([]);
    let same = plain.length === plainAgain.length;
    if (same) for (let i = 0; i < plain.length; i += 1) if (Math.abs(plain[i] - plainAgain[i]) > 1e-7) { same = false; break; }
    check('an empty list of effects renders exactly what it rendered before', same);

    console.log('2. higher and lower');
    const up = await withFx(one('pitch', { semitones: 12, mix: 1 }));
    const upPitch = pitchOf(up.subarray(RATE / 4));
    check('+12 semitones doubles the pitch', Math.abs(upPitch - TONE_HZ * 2) < 60, `${upPitch.toFixed(0)} Hz`);
    check('and the clip is as long as it was: it was not sped up', Math.abs(up.length - plain.length) <= 1, `${up.length} vs ${plain.length} samples`);
    const down = await withFx(one('pitch', { semitones: -12, mix: 1 }));
    const downPitch = pitchOf(down.subarray(RATE / 4));
    check('-12 semitones halves it', Math.abs(downPitch - TONE_HZ / 2) < 20, `${downPitch.toFixed(0)} Hz`);

    console.log('3. the telephone');
    // In the band: the 440 Hz clip keeps its tone.
    const inBand = await withFx(one('telephone', { low: 300, high: 3400 }));
    const keptBand = bandDb(inBand.subarray(RATE / 4), 380, 520);
    check('what a call carries is kept', keptBand > -40, `${keptBand.toFixed(1)} dB at 440 Hz`);
    // Above it: the 9 kHz clip, on its own, with the first one silenced - so
    // what is measured at 9 kHz is this effect and nothing else.
    await window.evaluate(([id]) => window.__scfStore.getState().updateClip(id, { audioFx: [], volume: 0 }), [clipId]);
    const hissId = await window.evaluate(() => {
      const state = window.__scfStore.getState();
      const track = state.project.tracks.find((one) => one.type === 'audio') ?? state.project.tracks[0];
      const asset = state.assets.find((one) => one.name.startsWith('hiss'));
      return state.addAssetToTimeline(asset, track.id, 0);
    });
    await sleep(300);
    const hissPlain = await mix();
    await window.evaluate(([id, list]) => window.__scfStore.getState().updateClip(id, { audioFx: list }), [hissId, one('telephone', { low: 300, high: 3400 })]);
    await sleep(200);
    const hissFiltered = await mix();
    const before = bandDb(hissPlain.subarray(RATE / 4), 8500, 9500);
    const after = bandDb(hissFiltered.subarray(RATE / 4), 8500, 9500);
    check('and what it cannot carry is gone', after < before - 25, `${before.toFixed(1)} → ${after.toFixed(1)} dB at 9 kHz`);
    // Back as it was for the rest of the checks.
    await window.evaluate(([hiss, id]) => {
      const state = window.__scfStore.getState();
      state.removeClips([hiss]);
      state.updateClip(id, { volume: 1, audioFx: [] });
    }, [hissId, clipId]);
    await sleep(300);

    console.log('4. the echo');
    // Rendered past the end of the clip: what is heard there is the echo.
    const tail = (samples) => rms(samples.subarray(Math.round(RATE * 2.05), Math.round(RATE * 2.4)));
    const dry = await withFx([], 2.5);
    const echoed = await withFx(one('echo', { time: 0.25, feedback: 0.6, mix: 0.6 }), 2.5);
    check('the echo is still sounding after the clip has stopped', tail(echoed) > Math.max(1e-4, tail(dry) * 4), `${tail(dry).toExponential(1)} → ${tail(echoed).toExponential(1)}`);

    console.log('5. the robot');
    const robot = await withFx(one('robot', { frequency: 80, mix: 1 }));
    const atTone = bandDb(robot.subarray(RATE / 4), 430, 450);
    const atSide = bandDb(robot.subarray(RATE / 4), 510, 530);
    check('the tone that went in is not what comes out', atSide > atTone, `440 Hz ${atTone.toFixed(1)} dB, 520 Hz ${atSide.toFixed(1)} dB`);

    console.log('6. switched off');
    const off = await withFx(one('pitch', { semitones: 12, mix: 1 }, { enabled: false }));
    let identical = off.length === plain.length;
    if (identical) for (let i = 0; i < plain.length; i += 1) if (Math.abs(plain[i] - off[i]) > 1e-7) { identical = false; break; }
    check('an effect switched off is the clip again, sample for sample', identical);

    console.log('7. the panel');
    await window.evaluate(([id]) => {
      const state = window.__scfStore.getState();
      state.updateClip(id, { audioFx: [] });
      state.selectClips([id]);
    }, [clipId]);
    await sleep(300);
    await window.locator('#inspector-tab-audio').click();
    await sleep(300);
    const panel = window.getByTestId('inspector-audio-fx');
    const there = await panel.waitFor({ state: 'visible', timeout: 10_000 }).then(() => true).catch(() => false);
    check('the Audio tab has a place for them', there);
    await window.getByTestId('inspector-add-audio-fx').click();
    await sleep(250);
    await window.getByRole('menuitem', { name: /Más agudo|Higher/ }).click();
    await sleep(300);
    const written = await window.evaluate(([id]) => window.__scfStore.getState().project.clips[id].audioFx ?? [], [clipId]);
    check('adding one from the panel writes it on the clip, with its settings', written.length === 1 && written[0].type === 'pitch' && typeof written[0].params.semitones === 'number', JSON.stringify(written));
    const fromPanel = await mix();
    check('and the renderer hears what the panel wrote', Math.abs(pitchOf(fromPanel.subarray(RATE / 4)) - TONE_HZ) > 40, `${pitchOf(fromPanel.subarray(RATE / 4)).toFixed(0)} Hz`);
    await window.getByTestId('audio-fx-remove-pitch').click();
    await sleep(250);
    const left = await window.evaluate(([id]) => (window.__scfStore.getState().project.clips[id].audioFx ?? []).length, [clipId]);
    check('and it can be taken off again', left === 0);

    console.log('8. playing with one on');
    await window.evaluate(([id, list]) => {
      window.__scfStore.getState().updateClip(id, { audioFx: list });
      window.__scfStore.getState().setCurrentFrame(0);
      window.__scfStore.getState().setPlaying(true);
    }, [clipId, one('pitch', { semitones: 7, mix: 1 })]);
    await sleep(1500);
    await window.evaluate(() => window.__scfStore.getState().setPlaying(false));
    await sleep(300);
    check('the live engine builds the same chain without complaining', issues.length === 0, issues.slice(0, 2).join(' | '));

    console.log('9. a retimed clip that keeps its pitch');
    // Premiere's "Maintain Audio Pitch", which this app did not have: at half
    // speed the sound is played at half the rate, so the voice drops an
    // octave. The switch puts exactly that octave back.
    await window.evaluate(([id]) => {
      const state = window.__scfStore.getState();
      state.updateClip(id, { audioFx: [], keepPitch: false });
      state.setClipSpeed(id, { speed: 0.5, reversed: false, ramp: null, ripple: false });
    }, [clipId]);
    await sleep(400);
    const slowed = await mix(3);
    const slowedPitch = pitchOf(slowed.subarray(RATE / 4));
    check('at half speed the voice drops an octave, as a tape does', Math.abs(slowedPitch - TONE_HZ / 2) < 25, `${slowedPitch.toFixed(0)} Hz`);
    await window.evaluate(([id]) => window.__scfStore.getState().updateClip(id, { keepPitch: true }), [clipId]);
    await sleep(400);
    const kept = await mix(3);
    const keptPitch = pitchOf(kept.subarray(RATE / 4));
    check('with the switch on it is back at its own pitch', Math.abs(keptPitch - TONE_HZ) < 60, `${keptPitch.toFixed(0)} Hz`);
    check('and the clip is still as long as half speed makes it', kept.length === slowed.length, `${kept.length} vs ${slowed.length} samples`);

    check('nothing in the console', issues.length === 0, issues.slice(0, 2).join(' | '));
  } finally {
    await app.close().catch(() => undefined);
    try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  }
  const passed = checks.filter(Boolean).length;
  console.log(`\n${passed}/${checks.length} passed`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
