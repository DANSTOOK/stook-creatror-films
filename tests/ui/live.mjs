import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

/**
 * Going live, against a real RTMP server: `node tests/ui/live.mjs`
 *
 * The server is ffmpeg itself, listening on this machine, so the whole chain
 * is exercised with nothing outside the room: the app captures its fake
 * camera and microphone, draws them onto the programme canvas, records that,
 * sends the pieces to the main process, and ffmpeg there encodes them and
 * pushes them over RTMP to the listener - which writes down what arrived.
 *
 *   1. the Live workspace opens with its scenes and the sources of the one
 *      chosen;
 *   2. the programme is being drawn - the canvas is not a black rectangle;
 *   3. pressing the button goes on air, and the panel says so;
 *   4. what reaches the server is a real stream: H.264 at the size asked for,
 *      with AAC sound, and as long as it was live;
 *   5. stopping ends it, and the app says it is no longer on air;
 *   6. nothing in the console.
 *
 * Chromium's fake devices stand in for the camera and the microphone
 * (--use-fake-device-for-media-stream), so this runs with no hardware and no
 * permission prompt. Writes only into its own work folder; the window is
 * never shown.
 */

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const ffmpeg = require('ffmpeg-static');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(root, '.ui-tmp', 'live');
const PORT = Number(process.env.LIVE_PORT ?? 1947);
const SECONDS = Number(process.env.LIVE_SECONDS ?? 8);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const checks = [];
const check = (name, passed, detail = '') => {
  checks.push(Boolean(passed));
  console.log(`   ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function main() {
  if (!existsSync(join(root, 'dist-electron/main/index.js'))) throw new Error('No build: run npm run build first.');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const got = join(work, 'received.flv');

  // The service, for the length of this test: one ffmpeg listening for one
  // stream and writing down exactly what it is sent.
  const server = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'warning', '-listen', '1', '-i', `rtmp://127.0.0.1:${PORT}/live/test`, '-c', 'copy', '-y', got], { windowsHide: true });
  let serverLog = '';
  server.stderr.on('data', (chunk) => {
    serverLog = (serverLog + chunk.toString('utf8')).slice(-4000);
  });
  await sleep(1500);

  const app = await electron.launch({
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--user-data-dir=${join(work, `profile-${process.pid}`)}`,
      join(root, 'dist-electron/main/index.js'),
    ],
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
    window.on('console', (message) => message.type() === 'error' && issues.push(message.text()));
    window.on('pageerror', (error) => issues.push(`pageerror ${error.message}`));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000));
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });

    console.log('1. the workspace');
    await window.getByTestId('media-add-menu').click();
    await window.getByRole('menuitem', { name: /Directo|Live/ }).click();
    await window.getByTestId('live-workspace').waitFor({ state: 'visible', timeout: 15_000 });
    const scenes = await window.locator('[data-testid="live-scenes"] li').count();
    const sources = await window.locator('[data-testid="live-sources"] li').count();
    check('it opens with scenes, and the chosen scene has its sources', scenes >= 2 && sources >= 1, `${scenes} scenes, ${sources} sources`);

    console.log('2. the programme is being drawn');
    // The fake camera is a moving pattern, so a canvas that is drawing is not
    // one flat colour. Read from the canvas the engine actually composites.
    await sleep(2500);
    const picture = await window.evaluate(() => {
      const canvas = document.querySelector('[data-testid="live-preview"] canvas');
      if (!canvas) return null;
      const scratch = document.createElement('canvas');
      scratch.width = 64;
      scratch.height = 36;
      const context = scratch.getContext('2d');
      context.drawImage(canvas, 0, 0, 64, 36);
      const { data } = context.getImageData(0, 0, 64, 36);
      let min = 255;
      let max = 0;
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) {
        const luma = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
        min = Math.min(min, luma);
        max = Math.max(max, luma);
        sum += luma;
      }
      return { min, max, mean: sum / (data.length / 4), width: canvas.width, height: canvas.height };
    });
    check('the canvas is a picture, not a black rectangle', picture !== null && picture.max - picture.min > 20, picture ? `luma ${picture.min.toFixed(0)}-${picture.max.toFixed(0)}, ${picture.width}x${picture.height}` : 'no canvas');

    console.log('3. on air');
    await window.getByTestId('live-url').fill(`rtmp://127.0.0.1:${PORT}/live`);
    await window.getByTestId('live-key').fill('test');
    await window.getByTestId('live-go').click();
    const onAir = await window.getByTestId('live-onair').waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false);
    check('it says it is on air', onAir);
    if (!onAir) throw new Error('never went on air');

    await sleep(SECONDS * 1000);

    console.log('4. stopping');
    await window.getByTestId('live-go').click();
    await sleep(2500);
    const stillOn = await window.getByTestId('live-onair').isVisible().catch(() => false);
    check('and it stops when asked', !stillOn);

    check('nothing in the console', issues.length === 0, issues.slice(0, 2).join(' | '));
  } finally {
    await app.close().catch(() => undefined);
    try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); } catch {}
    // Let the listener finish writing what it was sent.
    await sleep(2000);
    server.kill('SIGINT');
    await sleep(1500);
    if (!server.killed) server.kill();
  }

  console.log('5. what actually arrived');
  const there = existsSync(got) ? statSync(got).size : 0;
  check('the server received a file', there > 50_000, `${Math.round(there / 1024)} KB`);
  if (there > 0) {
    const probe = await execFileAsync(ffmpeg, ['-hide_banner', '-i', got], { maxBuffer: 1 << 22 }).catch((error) => ({ stderr: String(error.stderr ?? error) }));
    const text = probe.stderr ?? '';
    const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
    const seconds = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0;
    check('it is H.264 at the size that was asked for', /Video: h264/.test(text) && /1280x720/.test(text), (text.match(/Stream[^\n]*/g) ?? []).join(' | ').slice(0, 160));
    check('with sound', /Audio: aac/.test(text));
    // Allowing for the moment it takes to connect and the piece still being
    // written when it was stopped.
    check('and it lasted about as long as it was live', seconds > SECONDS * 0.5, `${seconds.toFixed(1)} s of ${SECONDS} s live`);
  }

  const passed = checks.filter(Boolean).length;
  console.log(`\n${passed}/${checks.length} passed`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
