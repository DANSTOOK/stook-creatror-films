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
 *   3. a source dragged across the programme is drawn where it was dropped,
 *      the handle resizes it without stretching it, the sounds are on their
 *      meters, and a fade between scenes really lingers where a cut does not;
 *   4. pressing the button goes on air, and the panel says so;
 *   5. what reaches the server is a real stream: H.264 at the size asked for,
 *      with AAC sound, and as long as it was live;
 *   6. stopping ends it, and the app says it is no longer on air;
 *   7. nothing in the console.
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
  // The microphone, made of a known sound.
  //
  // Chromium's own fake microphone beeps for the first couple of seconds and
  // is silent after that (measured), so a meter read at second ten reads
  // nothing through a mixer that is working perfectly. A looping tone file
  // makes the sound constant, which is what a meter check needs.
  const tone = join(work, 'tone.wav');
  execFileSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=3', '-c:a', 'pcm_s16le', tone]);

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
      `--use-file-for-fake-audio-capture=${tone}`,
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

    console.log('3. dragging a source, fading between scenes, and the meters');
    // What is in a part of the programme, as the engine composited it.
    const region = (x0, y0, x1, y1) =>
      window.evaluate(
        ([ax, ay, bx, by]) => {
          const canvas = document.querySelector('[data-testid="live-preview"] canvas');
          if (!canvas) return null;
          const scratch = document.createElement('canvas');
          scratch.width = canvas.width;
          scratch.height = canvas.height;
          const context = scratch.getContext('2d');
          context.drawImage(canvas, 0, 0);
          const sx = Math.floor(ax * canvas.width);
          const sy = Math.floor(ay * canvas.height);
          const w = Math.max(1, Math.floor((bx - ax) * canvas.width));
          const h = Math.max(1, Math.floor((by - ay) * canvas.height));
          const { data } = context.getImageData(sx, sy, w, h);
          let max = 0;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            const luma = (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
            if (luma > max) max = luma;
            sum += luma;
          }
          return { max, mean: sum / (data.length / 4) };
        },
        [x0, y0, x1, y1],
      );

    // The camera into a corner first: a picture filling the frame has nowhere
    // to be dragged to, which is the right behaviour and a poor test.
    await window.getByTestId('live-place-camera').selectOption('bottomRight');
    await sleep(800);
    const cornerBefore = await region(0.72, 0.72, 0.98, 0.98);
    const middleBefore = await region(0.37, 0.37, 0.63, 0.63);
    const boxBefore = await window.getByTestId('live-box-camera').boundingBox();
    // Dragged from the corner to the middle of the frame.
    await window.mouse.move(boxBefore.x + boxBefore.width / 2, boxBefore.y + boxBefore.height / 2);
    await window.mouse.down();
    await window.mouse.move(boxBefore.x + boxBefore.width / 2 - 260, boxBefore.y + boxBefore.height / 2 - 160, { steps: 12 });
    await window.mouse.up();
    await sleep(800);
    const cornerAfter = await region(0.72, 0.72, 0.98, 0.98);
    const middleAfter = await region(0.37, 0.37, 0.63, 0.63);
    const boxAfter = await window.getByTestId('live-box-camera').boundingBox();
    check(
      'a source dragged across the programme is drawn where it was dropped',
      cornerBefore.max > 40 && middleBefore.max < 20 && middleAfter.max > 40 && cornerAfter.max < 20 && boxAfter.x < boxBefore.x - 100,
      `corner ${cornerBefore.max.toFixed(0)}->${cornerAfter.max.toFixed(0)}, middle ${middleBefore.max.toFixed(0)}->${middleAfter.max.toFixed(0)}`,
    );

    // And the handle makes it bigger without stretching it.
    const handle = await window.getByTestId('live-size-camera').boundingBox();
    await window.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
    await window.mouse.down();
    await window.mouse.move(handle.x + 120, handle.y + 120, { steps: 10 });
    await window.mouse.up();
    await sleep(600);
    const grown = await window.getByTestId('live-box-camera').boundingBox();
    const shapeBefore = boxAfter.width / boxAfter.height;
    const shapeAfter = grown.width / grown.height;
    check(
      'the handle resizes it and keeps its shape',
      grown.width > boxAfter.width + 40 && Math.abs(shapeAfter - shapeBefore) < 0.08,
      `${Math.round(boxAfter.width)}x${Math.round(boxAfter.height)} -> ${Math.round(grown.width)}x${Math.round(grown.height)}`,
    );

    // The meters: Chromium's fake microphone is a tone, so it must read.
    const level = async (testid) => {
      for (let tries = 0; tries < 40; tries += 1) {
        const read = Number((await window.getByTestId(testid).getAttribute('data-level')) ?? 0);
        if (read > 0) return read;
        await sleep(200);
      }
      return 0;
    };
    const mic = await level('live-meter-microphone');
    const master = await level('live-meter-master');
    // When a meter reads nothing, say whether the capture itself failed: a
    // microphone another process is holding is not the same fault as a meter
    // that does not work, and the panel shows the first one.
    const trouble = (await window.locator('[data-testid="live-sources"] p').allInnerTexts()).join(" | ");
    const sound = await window.evaluate(() => window.__scfLive?.audioState());
    check(
      'the microphone and the mix are on their meters',
      mic > 0 && master > 0,
      `mic ${mic}%, mix ${master}%, ${JSON.stringify(sound)}${trouble ? `; sources say: ${trouble}` : ""}`,
    );

    // Fading: the second scene has no picture in it, so the programme goes to
    // black - slowly with a fade, at once with a cut.
    const second = await window.locator('[data-testid="live-scenes"] li button').nth(1);
    await window.getByTestId('live-transition').selectOption('fade');
    await window.getByTestId('live-transition-ms').fill('1000');
    await sleep(300);
    await second.click();
    await sleep(250);
    const during = await region(0, 0, 1, 1);
    await sleep(1500);
    const ended = await region(0, 0, 1, 1);
    check(
      'a fade is still showing the old scene a moment after the change, and gone by the end of it',
      during.max > 15 && ended.max < 8,
      `${during.max.toFixed(0)} a quarter second in, ${ended.max.toFixed(0)} after`,
    );

    // Back to the camera, with a cut this time: nothing lingers.
    await window.getByTestId('live-transition').selectOption('cut');
    await sleep(200);
    await window.locator('[data-testid="live-scenes"] li button').first().click();
    await sleep(600);

    // The programme is composited at the rate it is sent at, not at whatever
    // the screen offers: drawing 60 frames to send 30 is half of them thrown
    // away on a machine that is also encoding.
    const counted = async () => window.evaluate(() => window.__scfLive?.status.frames ?? 0);
    const firstCount = await counted();
    await sleep(2000);
    const rate = ((await counted()) - firstCount) / 2;
    check(`it draws the programme at the rate it sends, not at the screen's`, rate > 26 && rate < 34, `${rate.toFixed(1)} frames a second`);
    await window.locator('[data-testid="live-scenes"] li button').nth(1).click();
    await sleep(120);
    const afterCut = await region(0, 0, 1, 1);
    check('a cut is instant: nothing of the old scene is left', afterCut.max < 10, `${afterCut.max.toFixed(0)} luma`);
    await window.locator('[data-testid="live-scenes"] li button').first().click();
    await sleep(600);

    console.log('4. on air');
    await window.getByTestId('live-url').fill(`rtmp://127.0.0.1:${PORT}/live`);
    await window.getByTestId('live-key').fill('test');
    await window.getByTestId('live-go').click();
    const onAir = await window.getByTestId('live-onair').waitFor({ state: 'visible', timeout: 20_000 }).then(() => true).catch(() => false);
    check('it says it is on air', onAir);
    if (!onAir) throw new Error('never went on air');

    await sleep(SECONDS * 1000);

    console.log('5. stopping');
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

  console.log('6. what actually arrived');
  const there = existsSync(got) ? statSync(got).size : 0;
  check('the server received a file', there > 50_000, `${Math.round(there / 1024)} KB`);
  if (there > 0) {
    const probe = await execFileAsync(ffmpeg, ['-hide_banner', '-i', got], { maxBuffer: 1 << 22 }).catch((error) => ({ stderr: String(error.stderr ?? error) }));
    const text = probe.stderr ?? '';
    const duration = /Duration: (\d+):(\d+):([\d.]+)/.exec(text);
    const seconds = duration ? Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]) : 0;
    check('it is H.264 at the size that was asked for', /Video: h264/.test(text) && /1280x720/.test(text), (text.match(/Stream[^\n]*/g) ?? []).join(' | ').slice(0, 160));
    check('with sound', /Audio: aac/.test(text));
    // And the sound is the microphone, not an empty track.
    const loudness = await execFileAsync(ffmpeg, ['-hide_banner', '-i', got, '-af', 'volumedetect', '-f', 'null', '-'], { maxBuffer: 1 << 22 }).catch((error) => ({ stderr: String(error.stderr ?? error) }));
    const mean = /mean_volume: (-?[\d.]+) dB/.exec(loudness.stderr ?? '');
    check('and the sound is the microphone, not silence', mean !== null && Number(mean[1]) > -50, mean ? `mean ${mean[1]} dB` : 'no reading');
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
