import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

/**
 * How editing feels on a heavy project: `node tests/perf/editing.mjs`
 *
 * A project of the size people really make - 40 clips of 1080p and 4K on the
 * main track, a dozen with effects, ten transitions, a dozen titles, six
 * animated stickers on tracks of their own, a picture in picture, a music
 * bed and sixty captions - and then the things an editor does all day,
 * with the real mouse and keyboard: scrolling and zooming the timeline,
 * scrubbing, dragging and trimming clips, a rubber band, moving and sizing a
 * sticker in the viewer, a slider in the inspector, the library's rail and
 * its animated tiles, playing, a storm of undos and redos, typing into a
 * title, a burst of notices.
 *
 * Each is measured as motion.mjs measures it - every animation frame and the
 * browser's Long Animation Frames - and the long frames say what held them
 * up (their scripts: who called, from where), which is what is needed to
 * make them faster. The JS heap is read at the start and the end.
 *
 * The undo storm is measured twice: once with the driver pressing the keys,
 * and once with the key REPEATING inside the page, a keydown every 16 ms, which
 * is what holding Ctrl+Z does and which no round trip over CDP paces.
 * PERF_UNDO_AB=3 runs three interleaved rounds of both, with the coalescing off
 * and then on (window.__scfNoHistoryBurst), since on this machine the rounds
 * differ by more than most changes do.
 *
 * PERF_GPU picks the GPU (high-performance by default); PERF_ONLY="zoom|scrub"
 * runs only the scenarios whose names match it; PERF_PROXIES=1 builds the
 * footage's proxies first (Media > Proxies), as an editor of 4K would. Results go to
 * .stress-tmp/perf-editing/report.json; nothing is exported, nowhere is
 * written outside the work folder.
 */

const run = promisify(execFile);
const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(projectRoot, '.stress-tmp', 'perf-editing');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const percentile = (values, p) => {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

const report = { gpu: '', refreshMs: 16.7, heap: {}, scenarios: {}, flagged: [] };

async function media() {
  await mkdir(work, { recursive: true });
  const files = {
    hd: join(work, 'talk-1080.mp4'),
    uhd: join(work, 'city-4k.mp4'),
    music: join(work, 'music.wav'),
    logo: join(work, 'logo.png'),
  };
  const make = (args) => run(ffmpeg, ['-y', '-v', 'error', ...args], { maxBuffer: 1 << 24 });
  await make(['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30:d=60', '-f', 'lavfi', '-i', 'sine=f=220:d=60:sample_rate=48000', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', files.hd]);
  await make(['-f', 'lavfi', '-i', 'testsrc2=s=3840x2160:r=30:d=20', '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '32', '-pix_fmt', 'yuv420p', files.uhd]);
  await make(['-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*110*t)*abs(sin(2*PI*t/2))+0.2*sin(2*PI*330*t)':s=48000:d=130", files.music]);
  await make(['-f', 'lavfi', '-i', 'color=c=0x22d3ee:s=640x360:d=1', '-frames:v', '1', files.logo]);
  return files;
}

async function main() {
  await rm(work, { recursive: true, force: true });
  const files = await media();
  const app = await electron.launch({
    args: [`--user-data-dir=${join(work, 'profile')}`, join(projectRoot, 'dist-electron/main/index.js')],
    cwd: projectRoot,
    env: {
      ...process.env,
      ELECTRON_DISABLE_SECURITY_WARNINGS: '1',
      ELECTRON_RUN_AS_NODE: undefined,
      SCF_BACKGROUND: process.env.SCF_BACKGROUND ?? '1',
      SCF_NO_CLOSE_PROMPT: '1',
      FILMORA_GPU: process.env.PERF_GPU ?? 'high-performance',
      SCF_TTS_DIR: join(projectRoot, 'build', 'piper'),
      SCF_TTS_BUNDLED_DIR: join(projectRoot, 'build', 'tts-voices'),
    },
  });
  const pid = app.process().pid;
  const issues = [];
  try {
    const window = await app.firstWindow();
    window.on('pageerror', (error) => issues.push(`pageerror ${error.message}`));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000));
    await window.getByRole('button', { name: 'Blank project' }).click({ force: true, timeout: 30_000 });
    // Shown windows (SCF_BACKGROUND=0) get the welcome tour, which takes the
    // clicks meant for the editor. Closed if it is there.
    if (await window.getByTestId('welcome-tour').isVisible().catch(() => false)) {
      await window.keyboard.press('Escape');
      await sleep(300);
    }
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    const gpu = await window.evaluate(() => window.filmora.gpuReport?.().catch(() => null));
    report.gpu = gpu?.devices?.find((device) => device.active)?.name ?? '?';
    console.log(`GPU: ${report.gpu}`);

    /* The heavy project ----------------------------------------------------- */
    await app.evaluate(({ dialog }, list) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: list }); }, [files.hd, files.uhd, files.music, files.logo]);
    await window.getByRole('button', { name: 'Import', exact: true }).click();
    await window.waitForFunction(() => window.__scfStore.getState().assets.length === 4, null, { timeout: 120_000 });
    if (process.env.PERF_PROXIES === '1') {
      await window.getByTestId('proxy-indicator').click();
      await window.getByTestId('build-proxies').click();
      await window.waitForFunction(() => window.__scfStore.getState().assets.filter((a) => a.kind === 'video').every((a) => a.proxyUri), null, { timeout: 300_000 });
      await window.keyboard.press('Escape');
      console.log('proxies built');
    }
    const built = await window.evaluate(() => {
      const s = window.__scfStore.getState();
      s.setProjectSettings({ width: 1920, height: 1080, fps: 30 });
      const asset = (name) => window.__scfStore.getState().assets.find((a) => a.name.startsWith(name));
      const main = window.__scfStore.getState().project.tracks.find((t) => t.type === 'video' && t.order === 0);
      const ids = [];
      for (let index = 0; index < 40; index += 1) {
        const source = index % 3 === 2 ? asset('city-4k') : asset('talk-1080');
        const id = window.__scfStore.getState().addAssetToTimeline(source, main.id, index * 90);
        window.__scfStore.getState().updateClip(id, { sourceOffsetFrames: (index * 37) % 300, durationFrames: 90 });
        ids.push(id);
      }
      const looks = ['gaussianBlur', 'vignette', 'filmGrain', 'glow', 'chromaticAberration', 'brightnessContrast'];
      ids.slice(0, 12).forEach((id, index) => window.__scfStore.getState().updateClip(id, { effects: [{ id: `fx-${index}`, type: looks[index % looks.length], enabled: true, params: {} }] }));
      const pairs = [];
      for (let index = 1; index < 40; index += 4) pairs.push({ fromId: ids[index - 1], toId: ids[index] });
      window.__scfStore.getState().addTransitions('crossDissolve', pairs.slice(0, 10));
      const firstTitle = window.__scfStore.getState().addTitle('title', { trackId: null, startFrame: 30 });
      const titleTrack = window.__scfStore.getState().project.clips[firstTitle].trackId;
      for (let index = 1; index < 12; index += 1) window.__scfStore.getState().addTitle(index % 2 ? 'lowerThird' : 'title', { trackId: titleTrack, startFrame: 30 + index * 300 });
      const audio = window.__scfStore.getState().project.tracks.find((t) => t.type === 'audio');
      window.__scfStore.getState().addAssetToTimeline(asset('music'), audio.id, 0);
      const before = new Set(window.__scfStore.getState().project.tracks.map((t) => t.id));
      window.__scfStore.getState().addTrack('video');
      const pip = window.__scfStore.getState().project.tracks.find((t) => !before.has(t.id));
      const logo = window.__scfStore.getState().addAssetToTimeline(asset('logo'), pip.id, 0);
      window.__scfStore.getState().updateClip(logo, { durationFrames: 1200 });
      window.__scfStore.getState().setTransformAt(logo, 0, { scale: { x: 0.25, y: 0.25 }, position: { x: 600, y: -320 } });
      window.__scfStore.getState().addCaptionTrack({ subtitles: Array.from({ length: 60 }, (_, index) => ({ startMs: index * 2000, endMs: index * 2000 + 1800, text: `Subtítulo número ${index + 1}, con algo de texto para leer.` })) }, { preset: 'classic', language: 'es' });
      return { ids, titleTrack };
    });
    // Six animated stickers, through the library, at six places.
    await window.getByTestId('library-tab-stickers').click();
    const stickerTiles = window.locator('[data-testid^="library-sticker-"]');
    for (let index = 0; index < 6; index += 1) {
      await window.evaluate((frame) => window.__scfStore.getState().setCurrentFrame(frame), 60 + index * 500);
      await stickerTiles.nth(index).click();
      await sleep(250);
    }
    const counts = await window.evaluate(() => ({ clips: Object.keys(window.__scfStore.getState().project.clips).length, tracks: window.__scfStore.getState().project.tracks.length }));
    console.log(`project: ${counts.clips} clips on ${counts.tracks} tracks`);
    report.project = counts;
    await window.evaluate(() => { window.__scfStore.getState().setCurrentFrame(150); window.__scfStore.getState().selectClips([]); });
    await sleep(2500);

    /* The sampler ----------------------------------------------------------- */
    await window.evaluate(() => {
      window.__perfFrames = [];
      window.__perfLoaf = [];
      const tick = (time) => {
        window.__perfFrames.push(time);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__perfLoaf.push({
            start: entry.startTime,
            duration: entry.duration,
            blocking: entry.blockingDuration,
            // Where in the frame the time went: before rendering began, and rendering.
            render: entry.renderStart ? entry.startTime + entry.duration - entry.renderStart : 0,
            waited: entry.renderStart ? entry.renderStart - entry.startTime : entry.duration,
            scripts: (entry.scripts ?? []).map((script) => ({
              duration: script.duration,
              invoker: script.invoker,
              fn: script.sourceFunctionName,
              at: `${(script.sourceURL ?? '').split('/').pop()}:${script.sourceCharPosition ?? ''}`,
            })),
          });
        }
      }).observe({ type: 'long-animation-frame', buffered: false });
    });
    const heap = () => window.evaluate(() => Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576));
    report.heap.start = await heap();
    {
      await window.evaluate(() => { window.__perfFrames.length = 0; });
      await sleep(1000);
      const times = await window.evaluate(() => window.__perfFrames.slice());
      const gaps = times.slice(1).map((time, index) => time - times[index]);
      report.refreshMs = Number(percentile(gaps, 50).toFixed(2));
      console.log(`refresh ${report.refreshMs} ms`);
    }

    const only = process.env.PERF_ONLY;

    /*
     * PERF_TRACE="undos": a real trace around the scenarios whose names match,
     * because Long Animation Frames only names scripts of 5 ms and more and the
     * frames that hurt here have none - their time is in something that is not
     * a JS callback at all. The trace is read back for the longest top-level
     * slices on the renderer's main thread and for what the collector spent,
     * which is where the rest of the time has to be.
     */
    const tracing = process.env.PERF_TRACE;
    const cdp = tracing ? await app.context().newCDPSession(window) : null;
    const traceOf = async (action) => {
      const events = [];
      cdp.on('Tracing.dataCollected', ({ value }) => events.push(...value));
      const done = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.start', {
        transferMode: 'ReportEvents',
        traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'v8', 'disabled-by-default-v8.gc', 'toplevel', 'toplevel.flow'] },
      });
      await action();
      await cdp.send('Tracing.end');
      await done;
      cdp.removeAllListeners('Tracing.dataCollected');
      return events;
    };
    const reportTrace = (events) => {
      const main = events.filter((event) => event.ph === 'X' && typeof event.dur === 'number');
      const byName = new Map();
      for (const event of main) byName.set(event.name, (byName.get(event.name) ?? 0) + event.dur / 1000);
      const slices = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
      console.log('        trace, time by slice:');
      for (const [name, ms] of slices) console.log(`          ${ms.toFixed(1).padStart(8)} ms  ${name}`);
      const longest = main.sort((a, b) => b.dur - a.dur).slice(0, 6);
      console.log('        trace, the longest single slices:');
      for (const event of longest) console.log(`          ${(event.dur / 1000).toFixed(1).padStart(8)} ms  ${event.name}`);
      /*
       * The GPU process on its own line.
       *
       * The long playback frames were traced to a single `GPUTask` of 78 ms,
       * and that is a slice this summary used to bury: it sums every name, so
       * one long GPU task among thousands of short ones disappears into a
       * total. The worst one is what the open issue is about, so it is
       * printed whether or not it is among the longest slices overall.
       */
      /*
       * The longest stretch in which the main thread did NOTHING.
       *
       * A long frame with no script in it is the hard kind to chase: the
       * summaries above sum work, and this frame's trouble is the absence of
       * it. So the main thread's own slices are laid end to end and the
       * biggest hole between them is printed, with what ran on either side -
       * which says what the thread was waiting for, rather than what it did.
       */
      const threads = new Map();
      for (const event of main) {
        const key = `${event.pid}:${event.tid}`;
        threads.set(key, (threads.get(key) ?? 0) + (event.name === 'FireAnimationFrame' ? 1 : 0));
      }
      const mainThread = [...threads.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      const onMain = main.filter((event) => `${event.pid}:${event.tid}` === mainThread && event.dur > 0).sort((a, b) => a.ts - b.ts);
      // Only the top-level slices: a nested one is inside its parent's time.
      const top = [];
      for (const event of onMain) {
        const last = top[top.length - 1];
        if (last && event.ts < last.ts + last.dur) continue;
        top.push(event);
      }
      let hole = { ms: 0, after: '', before: '' };
      for (let index = 1; index < top.length; index += 1) {
        const gap = (top[index].ts - (top[index - 1].ts + top[index - 1].dur)) / 1000;
        if (gap > hole.ms) hole = { ms: gap, after: top[index - 1].name, before: top[index].name };
      }
      if (hole.ms > 5) {
        console.log(`        trace, the longest hole on the main thread: ${hole.ms.toFixed(1)} ms, after ${hole.after}, before ${hole.before}`);
      }

      /*
       * The busiest 100 ms the main thread had, broken down.
       *
       * A frame can be late without any one task being long: eighty
       * milliseconds of small tasks delay it just as well, and every summary
       * that sorts by slice length hides exactly that. This finds the window
       * where the thread was busiest and says what filled it, which is the
       * only view that names the cause of a long frame with no long script.
       */
      const WINDOW_US = 100_000;
      if (top.length > 0) {
        let best = { busy: 0, from: 0 };
        for (let index = 0; index < top.length; index += 1) {
          const from = top[index].ts;
          let busy = 0;
          for (let other = index; other < top.length && top[other].ts < from + WINDOW_US; other += 1) {
            busy += Math.min(top[other].dur, from + WINDOW_US - top[other].ts);
          }
          if (busy > best.busy) best = { busy, from };
        }
        const inside = top.filter((event) => event.ts >= best.from && event.ts < best.from + WINDOW_US);
        const byName = new Map();
        for (const event of inside) {
          const entry = byName.get(event.name) ?? { ms: 0, count: 0 };
          entry.ms += event.dur / 1000;
          entry.count += 1;
          byName.set(event.name, entry);
        }
        console.log(`        trace, the busiest 100 ms: ${(best.busy / 1000).toFixed(1)} ms of work in ${inside.length} tasks`);
        for (const [name, entry] of [...byName.entries()].sort((a, b) => b[1].ms - a[1].ms).slice(0, 6)) {
          console.log(`          ${entry.ms.toFixed(1).padStart(8)} ms  ${String(entry.count).padStart(4)} ×  ${name}`);
        }
        // What was INSIDE those tasks: `RunTask` is only a wrapper, and a
        // storm of them says how many, not of what.
        const within = main.filter(
          (event) => `${event.pid}:${event.tid}` === mainThread && event.name !== 'RunTask' && event.ts >= best.from && event.ts < best.from + WINDOW_US,
        );
        const inner = new Map();
        for (const event of within) {
          const entry = inner.get(event.name) ?? { ms: 0, count: 0 };
          entry.ms += event.dur / 1000;
          entry.count += 1;
          inner.set(event.name, entry);
        }
        for (const [name, entry] of [...inner.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 8)) {
          console.log(`            inside: ${String(entry.count).padStart(5)} ×  ${entry.ms.toFixed(1).padStart(7)} ms  ${name}`);
        }
        // And WHICH functions: a FunctionCall slice carries the name and the
        // place it was defined, which is the difference between "a thousand
        // callbacks" and a line of code to go and look at.
        const named = new Map();
        for (const event of within) {
          const data = event.args?.data;
          if (!data || typeof data.functionName !== 'string') continue;
          const key = `${data.functionName || '(anonymous)'} @ ${String(data.url ?? '').split('/').pop()}:${data.lineNumber ?? '?'}:${data.columnNumber ?? '?'}`;
          const entry = named.get(key) ?? { ms: 0, count: 0 };
          entry.ms += event.dur / 1000;
          entry.count += 1;
          named.set(key, entry);
        }
        for (const [name, entry] of [...named.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 8)) {
          console.log(`              ${String(entry.count).padStart(5)} ×  ${entry.ms.toFixed(1).padStart(7)} ms  ${name}`);
        }
        // Where a task came from, when it holds no JS at all: the 'toplevel'
        // category names the C++ that posted it, which is how a storm of
        // empty tasks gets a culprit instead of a count.
        const posted = new Map();
        for (const event of inside) {
          const data = event.args ?? {};
          const where = data.src_func ? `${data.src_func} (${String(data.src_file ?? '').split('/').pop()})` : null;
          if (!where) continue;
          const entry = posted.get(where) ?? { ms: 0, count: 0 };
          entry.ms += event.dur / 1000;
          entry.count += 1;
          posted.set(where, entry);
        }
        for (const [where, entry] of [...posted.entries()].sort((a, b) => b[1].count - a[1].count).slice(0, 8)) {
          console.log(`             posted by ${String(entry.count).padStart(5)} ×  ${entry.ms.toFixed(1).padStart(7)} ms  ${where}`);
        }
      }

      const gpu = main.filter((event) => event.name === 'GPUTask').map((event) => event.dur / 1000);
      if (gpu.length > 0) {
        const sorted = [...gpu].sort((a, b) => a - b);
        const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * share))];
        console.log(`        trace, the GPU process: ${gpu.length} tasks, p50 ${at(0.5).toFixed(2)} ms, p99 ${at(0.99).toFixed(2)} ms, worst ${sorted[sorted.length - 1].toFixed(1)} ms, ${gpu.filter((one) => one >= 20).length} over 20 ms`);
      }
    };

    const scenario = async (name, action, settleMs = 300) => {
      if (only && !new RegExp(only).test(name)) return null;
      const traced = tracing && new RegExp(tracing).test(name);
      const act = traced ? async () => reportTrace(await traceOf(action)) : action;
      await sleep(150);
      await window.evaluate(() => {
        window.__perfFrames.length = 0;
        window.__perfLoaf.length = 0;
      });
      const began = Date.now();
      await act();
      await sleep(settleMs);
      const { times, loaf } = await window.evaluate(() => ({ times: window.__perfFrames.slice(), loaf: window.__perfLoaf.slice() }));
      const gaps = times.slice(1).map((time, index) => time - times[index]);
      const refresh = report.refreshMs || 16.7;
      const dropped = gaps.reduce((sum, gap) => sum + (gap > refresh * 1.5 ? Math.round(gap / refresh) - 1 : 0), 0);
      // What held the long frames up: the scripts, summed by function.
      const blame = new Map();
      for (const entry of loaf) {
        for (const script of entry.scripts) {
          const key = `${script.fn || '(anonymous)'} <- ${script.invoker || '?'} @ ${script.at}`;
          blame.set(key, (blame.get(key) ?? 0) + script.duration);
        }
      }
      const result = {
        ms: Date.now() - began,
        frames: times.length,
        p50: Number(percentile(gaps, 50).toFixed(1)),
        p95: Number(percentile(gaps, 95).toFixed(1)),
        p99: Number(percentile(gaps, 99).toFixed(1)),
        worst: Number((gaps.length ? Math.max(...gaps) : 0).toFixed(1)),
        droppedPct: Number(((dropped / Math.max(1, gaps.length + dropped)) * 100).toFixed(1)),
        loaf: loaf.length,
        loafWorst: Number((loaf.length ? Math.max(...loaf.map((entry) => entry.duration)) : 0).toFixed(1)),
        blocking: Number(loaf.reduce((sum, entry) => sum + (entry.blocking || 0), 0).toFixed(1)),
        blame: [...blame.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([key, ms]) => `${ms.toFixed(0)} ms ${key}`),
      };
      report.scenarios[name] = result;
      const bad = result.p95 > refresh * 2.2 || result.worst > 120 || result.blocking > 250;
      if (bad) report.flagged.push(name);
      console.log(`${bad ? 'SLOW' : 'ok  '} ${name.padEnd(22)} p50 ${result.p50} p95 ${result.p95} p99 ${result.p99} worst ${result.worst} ms, dropped ${result.droppedPct}%, ${result.loaf} long frames (worst ${result.loafWorst}, blocking ${result.blocking} ms)`);
      for (const line of result.blame) console.log(`        ${line}`);
      if (only) for (const entry of loaf) console.log(`        long frame ${entry.duration.toFixed(0)} ms: ${entry.waited.toFixed(0)} before rendering, ${entry.render.toFixed(0)} rendering, ${entry.scripts.length} scripts`);
      return result;
    };

    const canvas = await window.getByTestId('timeline-canvas').boundingBox();
    const scroller = window.locator('[data-panel="timeline"] .overflow-x-auto').first();
    const clipCentre = async (id) => window.evaluate((clipId) => {
      const { project, ui } = window.__scfStore.getState();
      const clip = project.clips[clipId];
      // The clip's row as the timeline laid it out: picture rows are taller than the rest.
      // (A build from before that has rows of 56 px, 2 apart, under a 24 px ruler.)
      const rows = [...project.tracks.filter((t) => t.type !== 'audio').sort((a, b) => b.order - a.order), ...project.tracks.filter((t) => t.type === 'audio').sort((a, b) => a.order - b.order)];
      const lane = window.__scfTimelineRow?.(clip.trackId) ?? { top: 24 + rows.findIndex((t) => t.id === clip.trackId) * 58, height: 56 };
      return { x: (clip.startFrame + clip.durationFrames / 2) * ui.pixelsPerFrame - ui.scrollLeftPx, y: lane.top + lane.height / 2, end: (clip.startFrame + clip.durationFrames) * ui.pixelsPerFrame - ui.scrollLeftPx };
    }, id);
    void scroller;
    // The view the timeline opened with: put back before a scenario that depends on what is on screen.
    const openingView = await window.evaluate(() => ({ pixelsPerFrame: window.__scfStore.getState().ui.pixelsPerFrame, scrollLeftPx: 0 }));
    const viewAt = async (view) => {
      await window.evaluate((ui) => window.__scfStore.getState().setUi(ui), view);
      await sleep(400);
    };

    /* 1-3. the timeline: scroll, zoom, scrub -------------------------------- */
    await window.mouse.move(canvas.x + canvas.width / 2, canvas.y + 120);
    await scenario('timeline scroll', async () => {
      for (let index = 0; index < 40; index += 1) {
        await window.mouse.wheel(index < 20 ? 160 : -160, 0);
        await sleep(16);
      }
    });
    await scenario('timeline zoom', async () => {
      await window.keyboard.down('Control');
      for (let index = 0; index < 24; index += 1) {
        await window.mouse.wheel(0, index < 12 ? -120 : 120);
        await sleep(24);
      }
      await window.keyboard.up('Control');
    }, 600);
    await scenario('scrub the playhead', async () => {
      await window.mouse.move(canvas.x + 120, canvas.y + 14);
      await window.mouse.down();
      for (let step = 0; step <= 60; step += 1) {
        await window.mouse.move(canvas.x + 120 + (step / 60) * (canvas.width - 240), canvas.y + 14);
        await sleep(16);
      }
      await window.mouse.up();
    });

    /* 4-6. clips: drag, trim, rubber band ---------------------------------- */
    await window.evaluate(() => window.__scfStore.getState().setCurrentFrame(10));
    await sleep(300);
    const target = built.ids[2];
    const centre = await clipCentre(target);
    await scenario('drag a clip', async () => {
      await window.mouse.move(canvas.x + centre.x, canvas.y + centre.y);
      await window.mouse.down();
      for (let step = 1; step <= 40; step += 1) {
        await window.mouse.move(canvas.x + centre.x + step * 5, canvas.y + centre.y);
        await sleep(16);
      }
      for (let step = 40; step >= 0; step -= 1) {
        await window.mouse.move(canvas.x + centre.x + step * 5, canvas.y + centre.y);
        await sleep(16);
      }
      await window.mouse.up();
    });
    const edge = await clipCentre(built.ids[4]);
    await scenario('trim a clip end', async () => {
      await window.mouse.move(canvas.x + edge.end - 2, canvas.y + edge.y);
      await window.mouse.down();
      for (let step = 1; step <= 30; step += 1) {
        await window.mouse.move(canvas.x + edge.end - 2 - step * 3, canvas.y + edge.y);
        await sleep(16);
      }
      await window.mouse.up();
    });
    await window.keyboard.press('Control+z');
    /**
     * A band from the bottom right of the rows in view to near the top left.
     * The canvas is the size of the view - the rows scroll under it - so its
     * own box is the part of the timeline on screen. How many clips it chose
     * goes in the report: the same band over more clips is more work, and a
     * run that chose more is not comparable.
     */
    const band = async (name) => {
      const view = await window.evaluate(() => {
        const box = document.querySelector('[data-testid="timeline-canvas"]').getBoundingClientRect();
        return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
      });
      // Above the horizontal scrollbar, which takes the last few pixels.
      const from = { x: Math.min(canvas.x + canvas.width, view.right) - 30, y: view.bottom - 24 };
      const to = { x: canvas.x + 40, y: view.top + 30 };
      // Started anywhere but on the canvas, the drag is not a band at all, and what is measured means nothing.
      const startsOn = await window.evaluate(([x, y]) => {
        const element = document.elementFromPoint(x, y);
        return element?.dataset.testid || element?.tagName || 'nothing';
      }, [from.x, from.y]);
      if (startsOn !== 'timeline-canvas') issues.push(`the rubber band started on ${startsOn}, not on the timeline`);
      await window.mouse.move(from.x, from.y);
      await window.mouse.down();
      for (let step = 1; step <= 30; step += 1) {
        await window.mouse.move(from.x + ((to.x - from.x) * step) / 30, from.y + ((to.y - from.y) * step) / 30);
        await sleep(16);
      }
      await window.mouse.up();
      return window.evaluate(() => window.__scfStore.getState().ui.selectedClipIds.length);
    };
    // The same view every run: the zoom before has its own easing to finish.
    await viewAt(openingView);
    let chosen = 0;
    await scenario('rubber band select', async () => {
      chosen = await band('rubber band select');
    });
    if (report.scenarios['rubber band select']) {
      report.scenarios['rubber band select'].chosen = chosen;
      console.log(`        the band chose ${chosen} clips`);
    }
    // The whole edit in view, and a band over all of it: a selection of many clips at once.
    await window.evaluate(() => window.__scfStore.getState().selectClips([]));
    await window.evaluate(() => window.__scfStore.getState().zoomToFit());
    await sleep(800);
    await scenario('rubber band over the whole edit', async () => {
      chosen = await band('rubber band over the whole edit');
    });
    if (report.scenarios['rubber band over the whole edit']) {
      report.scenarios['rubber band over the whole edit'].chosen = chosen;
      console.log(`        the band chose ${chosen} clips`);
    }
    await window.evaluate(() => window.__scfStore.getState().selectClips([]));
    await viewAt(openingView);

    /* 7-8. the viewer: a sticker moved and sized ---------------------------- */
    const sticker = await window.evaluate(() => {
      const s = window.__scfStore.getState();
      const clip = Object.values(s.project.clips).filter((c) => c.fx?.loop).sort((a, b) => a.startFrame - b.startFrame)[0];
      s.setCurrentFrame(clip.startFrame + 30);
      s.selectClips([clip.id]);
      return clip.id;
    });
    await sleep(600);
    const box = async () => {
      const tl = await window.getByTestId('viewport-handle-topLeft').boundingBox();
      const br = await window.getByTestId('viewport-handle-bottomRight').boundingBox();
      return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y, br };
    };
    const grip = await box();
    await scenario('move a sticker in the viewer', async () => {
      await window.mouse.move(grip.x + grip.w / 2, grip.y + grip.h / 2);
      await window.mouse.down();
      for (let step = 1; step <= 40; step += 1) {
        await window.mouse.move(grip.x + grip.w / 2 + Math.sin(step / 6) * 80, grip.y + grip.h / 2 + step * 2);
        await sleep(16);
      }
      await window.mouse.up();
    });
    const grip2 = await box();
    await scenario('size a sticker in the viewer', async () => {
      await window.mouse.move(grip2.br.x + 4, grip2.br.y + 4);
      await window.mouse.down();
      for (let step = 1; step <= 40; step += 1) {
        await window.mouse.move(grip2.br.x + 4 + step * 2, grip2.br.y + 4 + step * 1.5);
        await sleep(16);
      }
      await window.mouse.up();
    });
    void sticker;

    /* 9. the inspector: a slider --------------------------------------------- */
    await window.evaluate((id) => window.__scfStore.getState().selectClips([id]), built.ids[0]);
    await window.evaluate(() => window.__scfStore.getState().setCurrentFrame(20));
    // The grade's tab: Adjust, as CapCut names it (Color in builds before v1.85).
    const gradeTab = window.getByTestId('inspector-panel').getByRole('tab', { name: /^(Adjust|Color)$/ });
    await gradeTab.click().catch(() => undefined);
    await sleep(500);
    const slider = window.locator('[data-panel="inspector"] input[type="range"]:visible').first();
    const sliderBox = await slider.boundingBox().catch(() => null);
    // A scenario that cannot run says so: skipped in silence, it read as a pass.
    if (!sliderBox && (!only || new RegExp(only).test('drag an inspector slider'))) issues.push('no inspector slider on screen to drag');
    if (sliderBox) {
      await scenario('drag an inspector slider', async () => {
        await window.mouse.move(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2);
        await window.mouse.down();
        for (let step = 1; step <= 40; step += 1) {
          await window.mouse.move(sliderBox.x + sliderBox.width / 2 + Math.sin(step / 5) * sliderBox.width * 0.4, sliderBox.y + sliderBox.height / 2);
          await sleep(16);
        }
        await window.mouse.up();
      });
    }

    /* 10-11. the library's rail, and the effects' tiles ---------------------- */
    await scenario('switch the library rail', async () => {
      for (const id of ['media', 'titles', 'transitions', 'effects', 'stickers', 'sounds', 'voice', 'captions', 'media']) {
        await window.getByTestId(`library-tab-${id}`).click();
        await sleep(220);
      }
    }, 500);
    // The same switching, clicked from INSIDE the page. The driver’s own click
    // runs an injected script to find and hit-test the element, and on a DOM
    // this size that is itself tens of milliseconds - measured: a 77 ms task of
    // which 76.7 ms was v8.callFunction, which is CDP calling in. This variant
    // has no driver in the frame at all, so the two together say which side the
    // stall is on.
    await scenario('switch the rail, from the page', async () => {
      await window.evaluate(async (ids) => {
        const wait = (ms) => new Promise((done) => setTimeout(done, ms));
        for (const id of ids) {
          document.querySelector(`[data-testid="library-tab-${id}"]`)?.click();
          await wait(220);
        }
      }, ['media', 'titles', 'transitions', 'effects', 'stickers', 'sounds', 'voice', 'captions', 'media']);
    }, 500);
    await window.getByTestId('library-tab-effects').click();
    await sleep(800);
    await scenario('browse the effects tiles', async () => {
      const tiles = window.locator('[data-testid="library-effects"] button, [data-testid^="library-effect-"]');
      const count = Math.min(14, await tiles.count());
      for (let index = 0; index < count; index += 1) {
        await tiles.nth(index).hover({ force: true }).catch(() => undefined);
        await sleep(180);
      }
      await window.mouse.wheel(0, 400);
      await sleep(300);
      await window.mouse.wheel(0, -400);
    }, 500);

    /* 12. play the busy project ----------------------------------------------- */
    // PERF_PLAY_FROM: which frame playing starts at. The default is 240 (8 s
    // at 30 fps), which is inside the first ten seconds of the files - where
    // a sound stream winds from the head of the file to the playhead.
    const playFrom = Number(process.env.PERF_PLAY_FROM ?? 240);
    await window.evaluate((frame) => window.__scfStore.getState().setCurrentFrame(frame), playFrom);
    await window.locator('[data-testid="viewer-timecode"]').click();
    await sleep(500);
    if (process.env.PERF_NO_PLAYBACK_DECODER === '1') {
      await window.evaluate(() => { window.__scfNoPlaybackDecoder = true; });
    }
    const audioBefore = await window.evaluate(() => ({ ...(window.__scfAudioStats ?? {}) }));
    /*
     * Where the long frames fall, in the project rather than on the clock.
     * A hitch that lands on a clip boundary every time is a different fault
     * from one that lands anywhere, and the gap on its own cannot tell them
     * apart.
     */
    await window.evaluate(() => {
      window.__perfWhere = [];
      let last = performance.now();
      const step = () => {
        const now = performance.now();
        const gap = now - last;
        last = now;
        const frame = window.__scfStore.getState().project.currentFrame;
        // Only while it is playing: an idle page draws when it likes, and
        // those gaps are not hitches in anything.
        if (gap > 25 && window.__scfStore.getState().ui.isPlaying) window.__perfWhere.push({ gap: Math.round(gap), frame });
        window.__perfWhereHandle = requestAnimationFrame(step);
      };
      window.__perfWhereHandle = requestAnimationFrame(step);
    });
    /*
     * PERF_PLAY_FULLSCREEN=1 plays with the viewer full screen (Shift+F),
     * where the timeline is not drawn at all. Same project, same sound, same
     * decoding - so the difference between the two is what drawing the
     * timeline costs while the playhead moves.
     */
    if (process.env.PERF_PLAY_FULLSCREEN === '1') {
      await window.keyboard.press('Shift+F');
      await sleep(600);
    }
    await scenario('play 6 s', async () => {
      await window.keyboard.press('Space');
      await sleep(6000);
      await window.keyboard.press('Space');
    }, 500);
    {
      // What the sound cost: frames decoded, frames fed, and decoders started
      // again - over six seconds of playing, so the numbers are per six
      // seconds of sound and can be compared with what the sound needs.
      const after = await window.evaluate(() => ({ ...(window.__scfAudioStats ?? {}) }));
      const diff = (key) => (after[key] ?? 0) - (audioBefore[key] ?? 0);
      console.log(`        the sound: ${diff('decoded')} frames decoded, ${diff('fed')} fed, ${diff('restarts')} decoder restarts`);
      const said = await window.evaluate(() =>
        [...document.querySelectorAll('[role="alert"], [role="status"]')].map((one) => (one.textContent ?? '').trim()).filter(Boolean),
      );
      if (said.length > 0) console.log(`        it said: ${said.join(' | ').slice(0, 200)}`);
      const where = await window.evaluate(() => {
        cancelAnimationFrame(window.__perfWhereHandle);
        return window.__perfWhere ?? [];
      });
      // The clips in this project are 90 frames long, so a boundary is a
      // multiple of 90: printed beside each hitch rather than left to be
      // worked out by hand.
      if (where.length > 0) {
        console.log(`        the hitches: ${where.map((one) => `${one.gap} ms at frame ${one.frame} (${one.frame % 90} into its clip)`).join("; ")}`);
      }
    }

    /* 13. a storm of undos and redos ----------------------------------------- */
    await window.locator('[data-testid="viewer-timecode"]').click();
    // Interleaved A/B, both paths in this one build: PERF_UNDO_AB=3 runs three
    // rounds of off-then-on, which is the only honest way to compare on a
    // machine whose rounds differ more than the change does.
    const burst = async () => {
      for (let index = 0; index < 25; index += 1) await window.keyboard.press('Control+z');
      for (let index = 0; index < 25; index += 1) await window.keyboard.press('Control+y');
    };
    // A key REPEATING, dispatched from inside the page: one keydown every 16 ms,
    // each in its own task, which is what holding Ctrl+Z actually does. The
    // presses above go through the driver, so each one is a round trip over
    // CDP and what is measured is partly the driver's pacing, not the app's.
    const heldKey = (count, interval) => window.evaluate(async ({ presses, every }) => {
      const key = (ctrlKey, shiftKey) => new KeyboardEvent('keydown', { key: 'z', code: 'KeyZ', ctrlKey, shiftKey, bubbles: true, cancelable: true });
      const tick = () => new Promise((done) => setTimeout(done, every));
      for (let index = 0; index < presses; index += 1) { window.dispatchEvent(key(true, false)); await tick(); }
      for (let index = 0; index < presses; index += 1) { window.dispatchEvent(key(true, true)); await tick(); }
    }, { presses: count, every: interval });

    const rounds = Number(process.env.PERF_UNDO_AB ?? 0);
    if (rounds > 0) {
      for (let round = 1; round <= rounds; round += 1) {
        for (const on of [false, true]) {
          await window.evaluate((value) => { window.__scfNoHistoryBurst = !value; }, on);
          await scenario(`25 undos and 25 redos ${on ? 'burst' : 'each '} #${round}`, burst, 600);
          await scenario(`Ctrl+Z held, 25 and 25 ${on ? 'burst' : 'each '} #${round}`, () => heldKey(25, 16), 600);
        }
      }
      await window.evaluate(() => { delete window.__scfNoHistoryBurst; });
    } else {
      await scenario('25 undos and 25 redos', burst, 600);
      await scenario('Ctrl+Z held, 25 and 25', () => heldKey(25, 16), 600);
    }

    /* 14. typing into a title -------------------------------------------------- */
    await window.evaluate((trackId) => {
      const s = window.__scfStore.getState();
      const title = Object.values(s.project.clips).find((c) => c.title && c.trackId === trackId);
      s.setCurrentFrame(title.startFrame + 20);
      s.selectClips([title.id]);
      s.setUi({ editingTitleId: title.id });
    }, built.titleTrack);
    await sleep(600);
    await scenario('type into a title', async () => {
      await window.keyboard.type(' Bienvenidos al canal de video', { delay: 35 });
    }, 500);
    await window.keyboard.press('Escape');

    /* 15. a burst of notices ---------------------------------------------------- */
    await scenario('a burst of notices', async () => {
      for (let index = 0; index < 6; index += 1) {
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('app:menu-command', 'copyDiagnostics'));
        await sleep(120);
      }
    }, 900);

    report.heap.end = await heap();
    console.log(`\nJS heap: ${report.heap.start} MB at the start, ${report.heap.end} MB at the end`);
    console.log(report.flagged.length ? `slow: ${report.flagged.join(', ')}` : 'nothing slow');
    if (issues.length) console.log(`issues: ${issues.slice(0, 5).join(' | ')}`);
    report.issues = issues;
  } finally {
    await writeFile(join(work, 'report.json'), JSON.stringify(report, null, 2)).catch(() => undefined);
    await app.close().catch(() => undefined);
    try {
      await run('taskkill', ['/pid', String(pid), '/T', '/F']);
    } catch {
      // Already gone.
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
