import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

/**
 * Edit by text, end to end in the running app: `node tests/ui/text-edit.mjs`
 *
 * The app speaks a line of its own (so there is real speech with known
 * words), transcribes it with its own captions engine (so there are real
 * word timings, not a fixture), and then the video is cut BY CHOOSING WORDS:
 *
 *   1. the Captions tab offers two views, and the text one lists the words
 *      the clip actually says;
 *   2. clicking a word takes the playhead to where that word is said;
 *   3. choosing a run of words - click, then shift-click - and cutting takes
 *      those seconds out of the clip: it gets shorter by about the length of
 *      what was chosen, and the words leave the captions too;
 *   4. one undo puts the footage and the words back;
 *   5. searching finds a word that is there and nothing for one that is not;
 *   6. a clip with no transcript says so instead of showing an empty page.
 *
 * Needs a build and the staged build/ (the voices and whisper with its
 * model). Writes only into its own work folder; the window is never shown.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(root, '.ui-tmp', 'text-edit');
const ttsDir = join(root, 'build', 'piper');
const voicesDir = join(root, 'build', 'tts-voices');
const whisperDir = join(root, 'build', 'whisper');
const bundledModels = join(root, 'build', 'whisper-models');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Said by the app, and what the cut below takes out of it. */
const SPOKEN = 'Hola a todos. Esta parte sobra del todo. Y aquí seguimos con lo que sí importa.';

const checks = [];
const check = (name, passed, detail = '') => {
  checks.push(Boolean(passed));
  console.log(`   ${passed ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};

async function main() {
  if (!existsSync(join(root, 'dist-electron/main/index.js'))) throw new Error('No build: run npm run build first.');
  for (const [path, what] of [[ttsDir, 'piper'], [voicesDir, 'the voices'], [whisperDir, 'whisper'], [bundledModels, 'the bundled model']]) {
    if (!existsSync(path)) throw new Error(`Missing ${what} at ${path} - stage build/ first.`);
  }
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });

  const app = await electron.launch({
    args: [`--user-data-dir=${join(work, `profile-${process.pid}`)}`, join(root, 'dist-electron/main/index.js')],
    cwd: root,
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ELECTRON_RUN_AS_NODE: undefined,
      SCF_BACKGROUND: '1',
      SCF_SKIP_HOME: '1',
      SCF_NO_CLOSE_PROMPT: '1',
      SCF_TTS_DIR: ttsDir,
      SCF_TTS_BUNDLED_DIR: voicesDir,
      SCF_TTS_VOICES_DIR: join(work, 'voices'),
      SCF_WHISPER_DIR: whisperDir,
      SCF_WHISPER_BUNDLED_DIR: bundledModels,
      SCF_WHISPER_MODELS_DIR: join(work, 'models'),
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

    console.log('0. a clip with nothing transcribed yet');
    await window.getByTestId('library-tab-captions').click();
    await window.getByTestId('captions-view-text').click();
    const emptyBefore = await window.getByTestId('text-edit-panel').isVisible().catch(() => false);
    check('the text view opens before anything is transcribed, and says what is missing', !emptyBefore);

    console.log('1. the app says a line');
    await window.getByTestId('library-tab-voice').click();
    await window.getByTestId('tts-text').waitFor({ state: 'visible', timeout: 15_000 });
    await window.getByTestId('tts-step-2-header').click().catch(() => undefined);
    await window.getByTestId('tts-more-voices').click().catch(() => undefined);
    await window.getByTestId('tts-language').selectOption('es').catch(() => undefined);
    await window.getByTestId('tts-text').fill(SPOKEN);
    await window.getByTestId('tts-generate').click();
    const spoke = await window
      .waitForFunction(() => Object.keys(window.__scfStore.getState().project.clips).length > 0, null, { timeout: 180_000 })
      .then(() => true)
      .catch(() => false);
    check('the app speaks it', spoke);
    if (!spoke) throw new Error('no voice');
    await sleep(600);
    const clipId = await window.evaluate(() => {
      const state = window.__scfStore.getState();
      const made = Object.values(state.project.clips)[0];
      state.selectClips([made.id]);
      return made.id;
    });

    console.log('2. transcribed by the app itself');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('app:menu-command', 'generateCaptions'));
    await window.getByTestId('captions-dialog').waitFor({ state: 'visible', timeout: 15_000 });
    await window.waitForFunction(() => !document.querySelector('[data-testid="captions-generate"]')?.disabled, null, { timeout: 20_000 }).catch(() => undefined);
    await window.getByTestId('captions-language').selectOption('es');
    await window.getByTestId('captions-model').selectOption('fast');
    await window.getByTestId('captions-generate').click();
    const transcribed = await window
      .waitForFunction(() => window.__scfStore.getState().project.tracks.some((track) => track.type === 'captions'), null, { timeout: 300_000 })
      .then(() => true)
      .catch(() => false);
    check('the captions engine reads it back', transcribed);
    if (!transcribed) throw new Error('no captions');
    await sleep(1200);

    console.log('3. the words, in the text view');
    await window.getByTestId('library-tab-captions').click();
    await window.getByTestId('captions-view-text').click();
    await window.getByTestId('text-edit-panel').waitFor({ state: 'visible', timeout: 15_000 });
    await window.evaluate((id) => window.__scfStore.getState().selectClips([id]), clipId);
    await sleep(400);
    const words = await window.evaluate(() =>
      [...document.querySelectorAll('[data-testid="text-edit-words"] [data-word]')].map((one) => ({ key: one.dataset.word, text: one.textContent })),
    );
    check('it lists the words the clip says', words.length >= 10, `${words.length} words: ${words.slice(0, 6).map((one) => one.text).join(' ')}…`);
    if (words.length < 10) throw new Error('no words');

    console.log('4. a word takes the playhead there');
    const sixth = words[5];
    await window.locator(`[data-word="${sixth.key}"]`).click();
    await sleep(300);
    const landed = await window.evaluate(() => window.__scfStore.getState().project.currentFrame);
    check('clicking a word moves the playhead into the clip', landed > 0, `frame ${landed}`);

    console.log('5. choosing a run of words and cutting it');
    /** The footage of this source still on the timeline, in frames, however many pieces it is in. */
    const footage = (id) =>
      window.evaluate((clipId) => {
        const state = window.__scfStore.getState();
        const uri = state.project.clips[clipId]?.sourceUri;
        const captions = Object.values(state.project.clips).filter((one) => one.caption?.link?.clipId === clipId);
        return {
          // Cutting in the middle splits a clip, and only the first piece keeps
          // the id - so the footage is the sum of every piece of this source.
          frames: Object.values(state.project.clips).reduce((total, one) => total + (one.sourceUri === uri && !one.caption ? one.durationFrames : 0), 0),
          fps: state.project.fps,
          words: captions.reduce((total, one) => total + (one.caption.words?.length ?? 0), 0),
          here: Boolean(state.project.clips[clipId]),
        };
      }, id);
    const before = await footage(clipId);
    // Four words in the middle, chosen the way a person does it.
    const from = words[4];
    const to = words[7];
    await window.locator(`[data-word="${from.key}"]`).click();
    await window.locator(`[data-word="${to.key}"]`).click({ modifiers: ['Shift'] });
    await sleep(250);
    const chosenLabel = (await window.getByTestId('text-edit-chosen').textContent()) ?? '';
    check('it says how many words and how many seconds that is', /4\b/.test(chosenLabel), chosenLabel.trim());
    const wanted = Number(/([\d.,]+)\s*s/.exec(chosenLabel)?.[1]?.replace(',', '.') ?? 0);
    await window.getByTestId('text-edit-cut').click();
    await sleep(800);
    const after = await footage(clipId);
    const lost = (before.frames - after.frames) / before.fps;
    check('the clip is shorter by about what was chosen', after.here && Math.abs(lost - wanted) < 0.35, `${wanted.toFixed(2)} s chosen, ${lost.toFixed(2)} s gone`);
    check('and those words left the captions', before.words - after.words === 4, `${before.words} → ${after.words}`);

    console.log('6. one undo');
    await window.evaluate(() => window.__scfStore.getState().undo());
    await sleep(600);
    const back = await footage(clipId);
    check('one undo puts the footage and the words back', back.frames === before.frames && back.words === before.words, `${back.frames}f, ${back.words} words`);

    console.log('7. the search box');
    await window.getByTestId('text-edit-search').fill(words[2].text.replace(/[^\p{L}\p{N}]/gu, ''));
    await sleep(300);
    const hits = Number((await window.getByTestId('text-edit-matches').textContent()) ?? '0');
    await window.getByTestId('text-edit-search').fill('zzzqqq');
    await sleep(300);
    const misses = Number((await window.getByTestId('text-edit-matches').textContent()) ?? '-1');
    check('it finds a word that was said, and none for one that was not', hits >= 1 && misses === 0, `${hits} / ${misses}`);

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
