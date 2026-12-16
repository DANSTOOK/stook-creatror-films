import { execFile } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

/**
 * The HSL qualifier on the real GPU: `node tests/ui/qualifier.mjs`
 *
 * A picture of two halves - a strong red on the left, a strong blue on the
 * right - with a grade that takes every bit of colour out. With the qualifier
 * pointed at red:
 *
 *   1. the red half goes grey and the blue half is untouched - the grade
 *      lands only where the matte says;
 *   2. "show the matte" puts white where it lands and black where it does
 *      not;
 *   3. inverted, it is the blue half that goes grey instead;
 *   4. opening the hue band all the way takes both halves, because then hue
 *      is not a condition at all;
 *   5. switched off, the grade is back over the whole frame - exactly what a
 *      project saved before the qualifier existed does;
 *   6. and the switch in the inspector shows the matte, so the panel is wired
 *      to the same thing the test has been driving;
 *
 * That the shader itself agrees with the reference arithmetic in
 * color/grade.ts is checked colour by colour on the GPU by npm run
 * test:grade (tests/e2e/gradeCheck.ts); this is the app around it.
 *
 * Needs a build (npm run build). The window is never shown.
 */

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const ffmpeg = require('ffmpeg-static');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(root, '.ui-tmp', 'qualifier');
const W = 640;
const H = 360;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const checks = [];
const check = (name, passed, detail = '') => {
  checks.push(Boolean(passed));
  console.log(`   ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

/** How far apart a pixel's channels are: 0 is a grey, high is a colour. */
const spread = (pixel) => Math.max(...pixel) - Math.min(...pixel);

async function main() {
  await rm(work, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const still = join(work, 'halves.png');
  // Left half 0xCC1A1A (red), right half 0x1A1ACC (blue).
  await execFileAsync(ffmpeg, [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=0xCC1A1A:s=${W / 2}x${H}`,
    '-f', 'lavfi', '-i', `color=c=0x1A1ACC:s=${W / 2}x${H}`,
    '-filter_complex', 'hstack=inputs=2',
    '-frames:v', '1', still,
  ]);

  const app = await electron.launch({
    args: [`--user-data-dir=${join(work, 'profile')}`, join(root, 'dist-electron/main/index.js')],
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ELECTRON_RUN_AS_NODE: undefined,
      SCF_BACKGROUND: process.env.SCF_BACKGROUND ?? '1',
      SCF_SKIP_HOME: '1',
      SCF_NO_CLOSE_PROMPT: '1',
    },
  });
  const issues = [];
  try {
    const window = await app.firstWindow();
    window.on('console', (message) => message.type() === 'error' && issues.push(message.text()));
    window.on('pageerror', (error) => issues.push(`pageerror ${error.message}`));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 950));
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    await window.evaluate(({ w, h }) => window.__scfStore.getState().setProjectSettings({ width: w, height: h }), { w: W, h: H });
    await app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      dialog.showMessageBox = async () => ({ response: 1 });
    }, still);
    await window.getByRole('button', { name: 'Import', exact: true }).click();
    await window.waitForFunction(() => window.__scfStore.getState().assets.length === 1, null, { timeout: 30_000 });

    const clipId = await window.evaluate(() => {
      const store = window.__scfStore.getState();
      const track = store.project.tracks.find((candidate) => candidate.type === 'video' && candidate.order === 0);
      const made = window.__scfStore.getState().addAssetToTimeline(store.assets[0], track.id, 0);
      window.__scfStore.getState().selectClips([made]);
      window.__scfStore.getState().setCurrentFrame(5);
      return made;
    });

    /** A pixel of the viewer, a fraction across and halfway down. */
    const pixel = (at) =>
      window.evaluate((fraction) => {
        const canvas = document.querySelector('[data-testid="preview-panel"] canvas');
        const copy = document.createElement('canvas');
        copy.width = canvas.width;
        copy.height = canvas.height;
        const context = copy.getContext('2d');
        context.drawImage(canvas, 0, 0);
        return [...context.getImageData(Math.floor(canvas.width * fraction), Math.floor(canvas.height / 2), 1, 1).data].slice(0, 3);
      }, at);

    /** The grade, and the qualifier over it. */
    const setQualifier = async (over) => {
      await window.evaluate(
        ({ id, patch }) => {
          const store = window.__scfStore.getState();
          const grading = store.project.clips[id].colorGrading;
          store.updateClip(id, {
            colorGrading: {
              ...grading,
              enabled: true,
              saturation: 0,
              qualifier: { ...(grading.qualifier ?? {}), ...patch },
            },
          });
        },
        { id: clipId, patch: over },
      );
      await sleep(450);
    };

    const left = 0.25;
    const right = 0.75;
    const plain = { hue: 0, hueWidth: 0.08, satLow: 0.2, satHigh: 1, lumaLow: 0, lumaHigh: 1, softness: 0.1, invert: false, showMask: false };

    console.log('1. the grade lands only where the matte says');
    await setQualifier({ ...plain, enabled: true });
    const redHalf = await pixel(left);
    const blueHalf = await pixel(right);
    check(
      'the red half is grey and the blue half is untouched',
      spread(redHalf) < 12 && blueHalf[2] - blueHalf[0] > 100,
      `red ${redHalf.join(',')} blue ${blueHalf.join(',')}`,
    );

    console.log('2. the matte itself');
    await setQualifier({ ...plain, enabled: true, showMask: true });
    const whiteSide = await pixel(left);
    const blackSide = await pixel(right);
    check(
      'white where it lands, black where it does not',
      Math.min(...whiteSide) > 240 && Math.max(...blackSide) < 12,
      `${whiteSide.join(',')} / ${blackSide.join(',')}`,
    );

    console.log('3. inverted');
    await setQualifier({ ...plain, enabled: true, invert: true });
    const redKept = await pixel(left);
    const blueGrey = await pixel(right);
    check(
      'it is the blue half that goes grey instead',
      spread(blueGrey) < 12 && redKept[0] - redKept[2] > 100,
      `red ${redKept.join(',')} blue ${blueGrey.join(',')}`,
    );

    console.log('4. the hue band opened all the way');
    await setQualifier({ ...plain, enabled: true, hueWidth: 0.5, satLow: 0 });
    const bothLeft = await pixel(left);
    const bothRight = await pixel(right);
    check('both halves are taken: hue is no longer a condition', spread(bothLeft) < 12 && spread(bothRight) < 12, `${bothLeft.join(',')} / ${bothRight.join(',')}`);

    console.log('5. switched off');
    await setQualifier({ ...plain, enabled: false });
    const offLeft = await pixel(left);
    const offRight = await pixel(right);
    check('the grade is back over the whole frame', spread(offLeft) < 12 && spread(offRight) < 12, `${offLeft.join(',')} / ${offRight.join(',')}`);

    console.log('6. the panel');
    await setQualifier({ ...plain, enabled: true });
    await window.getByRole('tab', { name: 'Adjust' }).click();
    // The sections come open; the switch only needs bringing into view.
    await window.getByTestId('qualifier-show-mask').scrollIntoViewIfNeeded();
    await window.getByTestId('qualifier-show-mask').click();
    await sleep(400);
    const shown = await window.evaluate((id) => window.__scfStore.getState().project.clips[id].colorGrading.qualifier?.showMask === true, clipId);
    const matte = await pixel(left);
    check('the switch in the panel puts the matte on screen', shown && Math.min(...matte) > 240, `showMask ${shown}, ${matte.join(',')}`);

    check('nothing in the console', issues.length === 0, issues.slice(0, 2).join(' | '));
  } finally {
    await app.close().catch(() => undefined);
  }

  const passed = checks.filter(Boolean).length;
  console.log(`\n${passed}/${checks.length} passed`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
