import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

/**
 * The long frame at the start of playback: `node tests/perf/gpu-stall.mjs`
 *
 * Open since v1.99, and since v2.x with its cause half-named: a trace of
 * playback shows one `GPUTask` of about 78 ms, in the GPU process rather than
 * in this app's JavaScript, which is why nothing in the Long Animation Frame
 * data ever pointed at it.
 *
 * This takes a real trace through CDP over the first seconds of playback and
 * prints every GPU task over `GPU_STALL_FLOOR` ms with when it happened,
 * measured from the moment Play was pressed - plus, for each, the renderer's
 * own slices around it, so a task can be tied to what asked for it.
 *
 * GPU_STALL_RUNS=4 repeats the whole thing, alternating the warm-up on and
 * off (SCF_NO_GL_WARMUP), because that is the only way to compare on this
 * machine: run A then B then A then B, never all the A's and then all the
 * B's.
 *
 * Writes only into its own work folder; the window is never shown.
 */

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(root, '.stress-tmp', 'gpu-stall');
const media = join(root, '.stress-tmp', 'gpu-stall-media');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const FLOOR = Number(process.env.GPU_STALL_FLOOR ?? 20);
const RUNS = Number(process.env.GPU_STALL_RUNS ?? 2);
const SECONDS = Number(process.env.GPU_STALL_SECONDS ?? 6);
const SIZE = process.env.GPU_STALL_SIZE ?? '1920x1080';
const RATE = Number(process.env.GPU_STALL_RATE ?? 60);

/** A clip to play: a moving test card, H.264 High, a keyframe a second. */
function clip() {
  mkdirSync(media, { recursive: true });
  const file = join(media, `card-${SIZE}-${RATE}.mp4`);
  if (!existsSync(file)) {
    execFileSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=${SIZE}:r=${RATE}`, '-t', String(SECONDS + 4),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-g', String(RATE), '-b:v', '20M', file]);
  }
  return file;
}

const percentile = (values, share) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * share))];
};

/** One run: play, trace, and report the GPU tasks. */
async function once(file, { warmup, label }) {
  const profile = join(work, `profile-${Date.now()}`);
  const app = await electron.launch({
    args: [`--user-data-dir=${profile}`, join(root, 'dist-electron/main/index.js')],
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ELECTRON_RUN_AS_NODE: undefined,
      SCF_BACKGROUND: '1',
      SCF_SKIP_HOME: '1',
      SCF_NO_CLOSE_PROMPT: '1',
      ...(warmup ? {} : { SCF_NO_GL_WARMUP: '1' }),
    },
  });
  const pid = app.process().pid;
  try {
    const window = await app.firstWindow();
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000));
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    await app.evaluate(({ dialog }, files) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files }); }, [file]);
    await window.getByRole('button', { name: 'Import', exact: true }).click();
    await window.waitForFunction(() => window.__scfStore.getState().assets.length === 1, null, { timeout: 120_000 });
    await window.evaluate(() => {
      const state = window.__scfStore.getState();
      state.addAssetToTimeline(state.assets[0], state.project.tracks.find((one) => one.type === 'video').id, 0);
      state.setCurrentFrame(0);
    });
    await sleep(1500);

    const cdp = await app.context().newCDPSession(window);
    const events = [];
    cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
    const complete = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'gpu'] },
    });
    // Play from the page, so the clock starts with the trace running.
    const began = await window.evaluate(() => {
      window.__scfStore.getState().setPlaying(true);
      return performance.now();
    });
    void began;
    await sleep(SECONDS * 1000);
    await window.evaluate(() => window.__scfStore.getState().setPlaying(false));
    await cdp.send('Tracing.end');
    await complete;

    const slices = events.filter((event) => event.ph === 'X' && typeof event.dur === 'number');
    const gpu = slices.filter((event) => event.name === 'GPUTask');
    const first = Math.min(...slices.map((event) => event.ts));
    const long = gpu
      .filter((event) => event.dur / 1000 >= FLOOR)
      .map((event) => ({ ms: event.dur / 1000, at: (event.ts - first) / 1000 }))
      .sort((a, b) => b.ms - a.ms);
    const all = gpu.map((event) => event.dur / 1000);
    console.log(`   ${label}: ${gpu.length} GPU tasks, p50 ${percentile(all, 0.5).toFixed(2)} ms, p99 ${percentile(all, 0.99).toFixed(2)} ms, worst ${Math.max(0, ...all).toFixed(1)} ms`);
    for (const one of long.slice(0, 5)) console.log(`      ${one.ms.toFixed(1).padStart(7)} ms at ${(one.at / 1000).toFixed(2)} s`);
    return { worst: Math.max(0, ...all), over: long.length, p99: percentile(all, 0.99), count: gpu.length };
  } finally {
    await app.close().catch(() => undefined);
    try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
  }
}

async function main() {
  if (!existsSync(join(root, 'dist-electron/main/index.js'))) throw new Error('No build: run npm run build first.');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const file = clip();
  const results = { warm: [], cold: [] };
  // Interleaved, never all of one and then all of the other: this machine's
  // own load drifts over minutes, and a block of A followed by a block of B
  // measures the drift as much as the change.
  for (let run = 1; run <= RUNS; run += 1) {
    results.cold.push(await once(file, { warmup: false, label: `run ${run} without the warm-up` }));
    results.warm.push(await once(file, { warmup: true, label: `run ${run} with the warm-up   ` }));
  }
  const worst = (list) => Math.max(...list.map((one) => one.worst));
  const over = (list) => list.reduce((sum, one) => sum + one.over, 0);
  console.log(`\n   without the warm-up: worst ${worst(results.cold).toFixed(1)} ms, ${over(results.cold)} tasks over ${FLOOR} ms`);
  console.log(`   with the warm-up:    worst ${worst(results.warm).toFixed(1)} ms, ${over(results.warm)} tasks over ${FLOOR} ms`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
