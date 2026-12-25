import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright';

/**
 * The editor under a finger: `node tests/ui/touch.mjs`
 *
 * For a touch laptop. Touch is emulated through the browser's own input, so
 * what happens here is what happens under a real finger:
 *
 *   1. a tap on a clip selects it, and a tap on the ruler moves the playhead;
 *   2. a finger dragging a clip moves it, by the frames it was dragged - the
 *      browser used to take that gesture for a scroll halfway through, so the
 *      clip moved 8 of the 142 frames dragged;
 *   3. a finger on an empty stretch slides the timeline, sideways and down;
 *   4. two fingers spreading zoom in around the time between them, and closing
 *      zoom out;
 *   5. a finger held still on a clip opens its menu, where a mouse right-clicks;
 *   6. in the viewer, a finger drags a title about;
 *   7. the "+" that puts a clip on the timeline can be seen by a finger, which
 *      is the only way in: a drag from the media panel never fires for touch;
 *   8. the phone's tab row and the title bar keep clear of Android's own
 *      status and navigation bars, instead of sitting under them;
 *   9. nothing in the page's errors or the app's log.
 *
 * Writes only into its own work folder. Needs a build (npm run build). The window is never shown.
 */

const require = createRequire(import.meta.url);
const ffmpeg = require('ffmpeg-static');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const work = join(root, '.ui-tmp', 'touch');
const logs = join(work, 'logs');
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
  const media = join(work, 'clip.mp4');
  execFileSync(ffmpeg, ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-t', '10', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', media]);

  const app = await electron.launch({
    args: [`--user-data-dir=${join(work, 'profile')}`, join(root, 'dist-electron/main/index.js')],
    cwd: root,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1', ELECTRON_RUN_AS_NODE: undefined, SCF_BACKGROUND: '1', SCF_NO_CLOSE_PROMPT: '1', SCF_LOG_DIR: logs },
  });
  const pid = app.process().pid;
  const issues = [];
  try {
    const window = await app.firstWindow();
    window.on('pageerror', (error) => issues.push(`pageerror ${error.message}`));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1600, 1000));
    await window.getByRole('button', { name: /Blank project|Proyecto en blanco/ }).click({ force: true, timeout: 30_000 });
    await window.waitForSelector('[data-testid="preview-panel"]', { timeout: 30_000 });
    await app.evaluate(({ dialog }, paths) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: paths }); }, [media]);
    await window.getByRole('button', { name: /^(Import|Importar)$/ }).click();
    await window.waitForFunction(() => window.__scfStore.getState().assets.length === 1, null, { timeout: 60_000 });

    const store = (fn, arg) => window.evaluate(fn, arg);
    const clipId = await store(() => {
      const s = window.__scfStore.getState();
      const main = s.project.tracks.find((track) => track.type === 'video' && track.order === 0);
      const id = s.addAssetToTimeline(s.assets[0], main.id, 30);
      // Tracks enough that the timeline has somewhere to slide down to.
      for (let index = 0; index < 8; index += 1) window.__scfStore.getState().addTrack('audio');
      window.__scfStore.getState().selectClips([]);
      return id;
    });
    await sleep(900);

    /* A finger, as a touch laptop has one ------------------------------------------------------- */
    const shotsDir = process.env.TOUCH_SHOTS ?? '';
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });
    const shot = async (win, name) => { if (shotsDir) await win.screenshot({ path: join(shotsDir, name) }).catch(() => undefined); };
    const cdp = await app.context().newCDPSession(window);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const at = (points) => points.map((point, index) => ({ x: Math.round(point.x), y: Math.round(point.y), id: point.id ?? index + 1 }));
    const send = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at(points) });
    /** One finger from `from` to `to`, lifted at the end. */
    const drag = async (from, to, { steps = 14, hold = 0 } = {}) => {
      await send('touchStart', [from]);
      if (hold) await sleep(hold);
      for (let step = 1; step <= steps; step += 1) {
        await send('touchMove', [{ x: from.x + ((to.x - from.x) * step) / steps, y: from.y + ((to.y - from.y) * step) / steps }]);
        await sleep(16);
      }
      await send('touchEnd', []);
      await sleep(300);
    };
    const tap = async (point, hold = 70) => {
      await send('touchStart', [point]);
      await sleep(hold);
      await send('touchEnd', []);
      await sleep(350);
    };

    const place = () => window.evaluate((id) => {
      const state = window.__scfStore.getState();
      const clip = state.project.clips[id];
      const row = window.__scfTimelineRow(clip.trackId);
      const canvas = document.querySelector('[data-testid="timeline-canvas"]').getBoundingClientRect();
      const scroller = (() => { let e = document.querySelector('[data-testid="timeline-canvas"]').parentElement; while (e && !/auto|scroll/.test(getComputedStyle(e).overflowY)) e = e.parentElement; return e; })();
      return {
        clip: { x: canvas.x + (clip.startFrame + clip.durationFrames / 2) * state.ui.pixelsPerFrame - state.ui.scrollLeftPx, y: canvas.top + row.top + row.height / 2 },
        // Inside the canvas, well past the clip's end: whatever row is there has
        // nothing on it at that time.
        empty: { x: canvas.right - 120, y: canvas.top + canvas.height / 2 },
        ruler: { x: canvas.x + 320, y: canvas.top + 10 },
        canvas: { left: canvas.x, right: canvas.right, top: canvas.top },
        startFrame: clip.startFrame,
        pixelsPerFrame: state.ui.pixelsPerFrame,
        scroll: { top: scroller?.scrollTop ?? 0, left: scroller?.scrollLeft ?? 0 },
        range: { down: (scroller?.scrollHeight ?? 0) - (scroller?.clientHeight ?? 0), across: (scroller?.scrollWidth ?? 0) - (scroller?.clientWidth ?? 0) },
        emptyUnder: (() => { const el = document.elementFromPoint(canvas.right - 120, canvas.top + canvas.height / 2); return el?.dataset?.testid ?? el?.tagName ?? "nada"; })(),
      };
    }, clipId);

    /* 1. Taps ----------------------------------------------------------------------------------- */
    let where = await place();
    await tap(where.clip);
    const selected = await store(() => window.__scfStore.getState().ui.selectedClipIds);
    check('a tap on a clip selects it', selected.includes(clipId), `${selected.length} seleccionado(s)`);
    const frameBefore = await store(() => window.__scfStore.getState().project.currentFrame);
    await tap(where.ruler);
    const frameAfter = await store(() => window.__scfStore.getState().project.currentFrame);
    check('a tap on the ruler moves the playhead', frameAfter !== frameBefore, `${frameBefore} -> ${frameAfter}`);

    /* 2. Dragging a clip ------------------------------------------------------------------------ */
    where = await place();
    const pixels = 224;
    await drag(where.clip, { x: where.clip.x + pixels, y: where.clip.y });
    const moved = await store((id) => window.__scfStore.getState().project.clips[id].startFrame, clipId);
    const expected = where.startFrame + Math.round(pixels / where.pixelsPerFrame);
    check('a finger drags a clip, by the frames it was dragged', Math.abs(moved - expected) <= 1, `del ${where.startFrame} al ${moved}, esperado ${expected}`);

    /* 3. One finger on an empty stretch slides the view ----------------------------------------- */
    where = await place();
    await drag(where.empty, { x: where.empty.x - 200, y: where.empty.y - 120 });
    const after = (await place()).scroll;
    check('a finger on an empty stretch slides the timeline sideways and down',
      after.left > where.scroll.left + 20 && after.top > where.scroll.top + 20,
      `de (${where.scroll.left}, ${where.scroll.top}) a (${after.left}, ${after.top}); sitio para deslizar: ${where.range.across} a lo ancho y ${where.range.down} a lo alto; bajo el dedo: ${where.emptyUnder}`);

    /* 4. Two fingers zoom ------------------------------------------------------------------------ */
    const zoomBefore = await store(() => window.__scfStore.getState().ui.pixelsPerFrame);
    const middle = { x: where.canvas.left + 500, y: where.canvas.top + 120 };
    await send('touchStart', [{ x: middle.x - 80, y: middle.y, id: 1 }, { x: middle.x + 80, y: middle.y, id: 2 }]);
    for (let step = 1; step <= 10; step += 1) {
      await send('touchMove', [{ x: middle.x - 80 - step * 12, y: middle.y, id: 1 }, { x: middle.x + 80 + step * 12, y: middle.y, id: 2 }]);
      await sleep(16);
    }
    await send('touchEnd', []);
    await sleep(350);
    const zoomOut = await store(() => window.__scfStore.getState().ui.pixelsPerFrame);
    check('two fingers spreading zoom in', zoomOut > zoomBefore * 1.5, `${zoomBefore.toFixed(2)} -> ${zoomOut.toFixed(2)} px por fotograma`);
    await send('touchStart', [{ x: middle.x - 200, y: middle.y, id: 1 }, { x: middle.x + 200, y: middle.y, id: 2 }]);
    for (let step = 1; step <= 10; step += 1) {
      await send('touchMove', [{ x: middle.x - 200 + step * 16, y: middle.y, id: 1 }, { x: middle.x + 200 - step * 16, y: middle.y, id: 2 }]);
      await sleep(16);
    }
    await send('touchEnd', []);
    await sleep(350);
    const zoomIn = await store(() => window.__scfStore.getState().ui.pixelsPerFrame);
    check('and closing them zooms out again', zoomIn < zoomOut * 0.8, `${zoomOut.toFixed(2)} -> ${zoomIn.toFixed(2)} px por fotograma`);

    /* 5. A long press opens the menu -------------------------------------------------------------- */
    // Back where we started: the steps above left the view zoomed and slid along.
    await window.evaluate(() => {
      let element = document.querySelector('[data-testid="timeline-canvas"]').parentElement;
      while (element && !/auto|scroll/.test(getComputedStyle(element).overflowY)) element = element.parentElement;
      if (element) { element.scrollTop = 0; element.scrollLeft = 0; }
      window.__scfStore.getState().setUi({ pixelsPerFrame: 2, scrollLeftPx: 0 });
    });
    await sleep(500);
    where = await place();
    await send('touchStart', [where.clip]);
    await sleep(800);
    const menuUp = await window.getByRole('menuitem').first().isVisible({ timeout: 3000 }).catch(() => false);
    const items = menuUp ? await window.getByRole('menuitem').count() : 0;
    await send('touchEnd', []);
    await window.keyboard.press('Escape');
    await sleep(250);
    check('a finger held on a clip opens its menu', menuUp && items > 5, `${items} opciones`);

    /* 6. The viewer ------------------------------------------------------------------------------- */
    const titleId = await store(() => window.__scfStore.getState().addTitle('title'));
    await sleep(700);
    const viewer = await window.evaluate((id) => {
      const state = window.__scfStore.getState();
      const clip = state.project.clips[id];
      window.__scfStore.getState().selectClips([id]);
      window.__scfStore.getState().setCurrentFrame(clip.startFrame + 5);
      const canvas = document.querySelector('[data-testid="preview-panel"] canvas').getBoundingClientRect();
      return { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2, position: { ...(clip.transform.position[0]?.value ?? { x: 0, y: 0 }) }, touchAction: getComputedStyle(document.querySelector('[data-testid="preview-panel"] canvas')).touchAction };
    }, titleId);
    await sleep(500);
    await drag({ x: viewer.x, y: viewer.y }, { x: viewer.x + 120, y: viewer.y - 60 });
    const titleNow = await store((id) => {
      const clip = window.__scfStore.getState().project.clips[id];
      const key = clip.transform.position[clip.transform.position.length - 1];
      return key ? { ...key.value } : null;
    }, titleId);
    check('in the viewer, a finger drags a title about',
      viewer.touchAction === 'none' && titleNow !== null && (Math.abs(titleNow.x - viewer.position.x) > 10 || Math.abs(titleNow.y - viewer.position.y) > 10),
      `de (${Math.round(viewer.position.x)}, ${Math.round(viewer.position.y)}) a ${titleNow ? `(${Math.round(titleNow.x)}, ${Math.round(titleNow.y)})` : 'ninguna'}; touch-action ${viewer.touchAction}`);

    /* 7. The 48dp floor: a trim handle a finger can actually find ------------------------------- */
    console.log('7. grabbing a clip edge with a finger');
    // The handle is drawn 6px wide. A mouse 20px inside the end would be
    // grabbing the clip's body (a move); a finger there must get the edge.
    const coarse = await window.evaluate(() => window.matchMedia('(pointer: coarse)').matches);
    const edge = await window.evaluate((id) => {
      const state = window.__scfStore.getState();
      const clip = state.project.clips[id];
      const row = window.__scfTimelineRow(clip.trackId);
      const canvas = document.querySelector('[data-testid="timeline-canvas"]').getBoundingClientRect();
      const endX = canvas.x + (clip.startFrame + clip.durationFrames) * state.ui.pixelsPerFrame - state.ui.scrollLeftPx;
      return { x: endX - 20, y: canvas.top + row.top + row.height / 2, start: clip.startFrame, length: clip.durationFrames };
    }, clipId);
    await window.evaluate((id) => window.__scfStore.getState().selectClips([id]), clipId);
    await sleep(200);
    await drag({ x: edge.x, y: edge.y }, { x: edge.x - 120, y: edge.y });
    const trimmed = await store((id) => {
      const clip = window.__scfStore.getState().project.clips[id];
      return clip ? { start: clip.startFrame, length: clip.durationFrames } : null;
    }, clipId);
    // A trim leaves the start alone and shortens the clip; a move would have
    // slid the start instead and kept the length.
    const didTrim = trimmed && trimmed.start === edge.start && trimmed.length < edge.length;
    check('20px inside the end, a finger trims the clip instead of moving it',
      coarse && Boolean(didTrim),
      `pointer:coarse ${coarse}; ${edge.start}+${edge.length} -> ${trimmed ? `${trimmed.start}+${trimmed.length}` : 'se fue'}`);

    /* 8. A phone's width: the picture and one panel ---------------------------------------------- */
    console.log('8. at a phone\'s width');
    // The window's own minimum is 1024x640, so it has to be lifted first.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(320, 480);
      win.setContentSize(390, 844);
    });
    await sleep(900);
    const phone = await window.evaluate(() => {
      const box = (id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect() ?? null;
      const tab = (id) => { const el = document.querySelector(`[data-testid="phone-tab-${id}"]`); return el ? { h: el.getBoundingClientRect().height, selected: el.getAttribute('aria-selected') } : null; };
      return {
        width: window.innerWidth,
        viewer: box('phone-viewer'),
        panel: box('phone-panel'),
        tabs: box('phone-tabs'),
        shows: document.querySelector('[data-testid="phone-panel"]')?.dataset.panel ?? null,
        timeline: Boolean(document.querySelector('[data-testid="timeline-canvas"]')),
        tabHeights: ['timeline', 'media', 'inspector'].map(tab),
      };
    });
    const stacked = phone.viewer && phone.panel && phone.tabs
      && phone.panel.top >= phone.viewer.bottom - 1
      && phone.tabs.top >= phone.panel.bottom - 1;
    check('the picture sits above one panel, with the chooser under both',
      phone.width < 600 && stacked && phone.shows === 'timeline' && phone.timeline,
      `${phone.width}px; imagen ${phone.viewer ? Math.round(phone.viewer.height) : '-'}px, panel ${phone.panel ? Math.round(phone.panel.height) : '-'}px, pestañas ${phone.tabs ? Math.round(phone.tabs.height) : '-'}px; muestra ${phone.shows}`);
    check('every tab is a full 48dp target',
      phone.tabHeights.every((one) => one && one.h >= 48),
      phone.tabHeights.map((one) => (one ? `${Math.round(one.h)}px` : 'falta')).join(', '));
    await shot(window, 'phone-timeline.png');

    await window.getByTestId('phone-tab-inspector').click();
    await sleep(500);
    const swapped = await window.evaluate(() => ({
      shows: document.querySelector('[data-testid="phone-panel"]')?.dataset.panel ?? null,
      inspector: Boolean(document.querySelector('[data-testid="inspector-panel"], [data-testid="inspector"]')),
      timeline: Boolean(document.querySelector('[data-testid="timeline-canvas"]')),
      picture: Boolean(document.querySelector('[data-testid="phone-viewer"] canvas')),
    }));
    check('the chooser swaps the panel and leaves the picture where it is',
      swapped.shows === 'inspector' && !swapped.timeline && swapped.picture,
      `muestra ${swapped.shows}; línea de tiempo ${swapped.timeline}, imagen ${swapped.picture}`);
    await shot(window, 'phone-inspector.png');

    // Back to a desktop window: the four panels have to come back as they were.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setMinimumSize(1024, 640);
      win.setContentSize(1600, 1000);
    });
    await sleep(900);
    const back = await window.evaluate(() => ({
      phone: Boolean(document.querySelector('[data-testid="phone-tabs"]')),
      timeline: Boolean(document.querySelector('[data-testid="timeline-canvas"]')),
      width: window.innerWidth,
    }));
    check('widening the window puts the editor back as it was', !back.phone && back.timeline && back.width > 1024, `${back.width}px; pestañas ${back.phone}`);

    /* 9. Every control grown under a finger ----------------------------------------------------- */
    console.log('9. the controls under a finger');
    const sizes = await window.evaluate(() => {
      const read = (name) => parseInt(getComputedStyle(document.documentElement).getPropertyValue(name), 10);
      const heights = [...document.querySelectorAll('.tool-button')].map((el) => el.getBoundingClientRect().height).filter((h) => h > 0);
      const splitter = document.querySelector('.scf-splitter');
      const grip = splitter?.querySelector('span');
      const box = splitter?.getBoundingClientRect();
      return {
        dense: read('--control-h-dense'),
        normal: read('--control-h'),
        primary: read('--control-h-primary'),
        smallest: heights.length ? Math.round(Math.min(...heights)) : 0,
        counted: heights.length,
        splitter: box ? Math.round(Math.min(box.width, box.height)) : 0,
        gripVisible: grip ? getComputedStyle(grip).backgroundColor : 'no hay',
      };
    });
    check('the design system grows every control at once',
      sizes.dense === 40 && sizes.normal === 44 && sizes.primary === 48 && sizes.smallest >= 40,
      `denso ${sizes.dense}, normal ${sizes.normal}, principal ${sizes.primary}; el más pequeño de ${sizes.counted} botones: ${sizes.smallest}px`);
    check('the panel border can be found without hovering, which a finger cannot do',
      sizes.splitter >= 16 && !/rgba?\(0, 0, 0, 0\)|transparent/.test(sizes.gripVisible),
      `borde ${sizes.splitter}px, agarradera ${sizes.gripVisible}`);

    /* 10. A long menu in a short window ------------------------------------------------------- */
    console.log('10. the application menu in a window a phone\'s height');
    // Sideways on a phone: the window is short and the biggest menu is not.
    await window.setViewportSize({ width: 740, height: 380 });
    await window.waitForTimeout(250);
    await window.click('[data-testid="app-menu-button"]').catch(() => undefined);
    await window.waitForTimeout(350);
    const menu = await window.evaluate(() => {
      const el = document.querySelector('.scf-menu');
      if (!el) return { found: false };
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const items = [...el.querySelectorAll('[role^="menuitem"]')];
      const last = items[items.length - 1]?.getBoundingClientRect();
      return {
        found: true,
        top: Math.round(box.top),
        bottom: Math.round(box.bottom),
        viewport: window.innerHeight,
        overflowY: style.overflowY,
        scrollable: el.scrollHeight > el.clientHeight + 1,
        items: items.length,
        // Every item must be reachable: either on screen, or scrollable to.
        lastReachable: last ? last.bottom <= box.bottom + 1 || el.scrollHeight > el.clientHeight : false,
      };
    });
    check('the menu stays inside a short window instead of running off it',
      menu.found && menu.top >= 0 && menu.bottom <= menu.viewport,
      menu.found ? `de ${menu.top} a ${menu.bottom} en ${menu.viewport}px, ${menu.items} ítems` : 'no se abrió el menú');
    // The root menu is only the six headings and fits anywhere. The long one
    // is a submenu, so each is opened and the tallest is the one that counts -
    // otherwise this step passes without touching what it is here to check.
    const deepest = await (async () => {
      const count = await window.evaluate(() => document.querySelectorAll('.scf-menu [aria-haspopup="menu"]').length);
      let worst = { items: 0, roots: count };
      for (let i = 0; i < count; i += 1) {
        // Clicked from inside the page: a handle taken beforehand goes stale as
        // soon as the first submenu re-renders the tree.
        await window.evaluate((n) => {
          const el = document.querySelectorAll('.scf-menu [aria-haspopup="menu"]')[n];
          if (el instanceof HTMLElement) el.click();
        }, i);
        await window.waitForTimeout(220);
        const seen = await window.evaluate(() => {
          const panels = [...document.querySelectorAll('.scf-menu')];
          const el = panels[panels.length - 1];
          if (!el || panels.length < 2) return null;
          const box = el.getBoundingClientRect();
          const items = [...el.querySelectorAll('[role^="menuitem"]')];
          const last = items[items.length - 1]?.getBoundingClientRect();
          return {
            items: items.length,
            top: Math.round(box.top),
            bottom: Math.round(box.bottom),
            viewport: window.innerHeight,
            clipped: el.scrollHeight > el.clientHeight + 1,
            overflowY: getComputedStyle(el).overflowY,
            lastOnScreen: last ? last.bottom <= box.bottom + 1 : false,
          };
        });
        if (seen && seen.items > worst.items) worst = { ...seen, roots: count };
      }
      return worst;
    })();
    check('the tallest submenu is held inside the window too',
      deepest.items > 0 && deepest.top >= 0 && deepest.bottom <= deepest.viewport,
      deepest.items === 0
        ? `ningún submenú se abrió de ${deepest.roots} cabeceras`
        : `${deepest.items} ítems, de ${deepest.top} a ${deepest.bottom} en ${deepest.viewport}px`);
    check('and when it does not fit, it scrolls rather than hiding its end',
      deepest.items > 0 && deepest.overflowY === 'auto' && (deepest.clipped || deepest.lastOnScreen),
      deepest.items === 0
        ? '-'
        : `recortado ${deepest.clipped}, overflow-y ${deepest.overflowY}, último visible ${deepest.lastOnScreen}`);
    await window.keyboard.press('Escape').catch(() => undefined);

    /* 11. A tablet held upright ---------------------------------------------------------------- */
    console.log('11. a tablet in portrait, which Android calls medium');
    // 700px is inside Android's medium class (600-839dp) and well under this
    // app's own 1280px fold, so the side panels should already be drawers over
    // the picture rather than columns beside it. If they were columns, the
    // narrow widths would take 220 + 264 of the 700 and leave the viewer 216.
    await window.setViewportSize({ width: 700, height: 900 });
    await window.waitForTimeout(300);
    const tablet = await window.evaluate(() => {
      const main = document.querySelector('main');
      const canvas = main?.querySelector('canvas');
      const box = canvas?.getBoundingClientRect() ?? main?.getBoundingClientRect();
      // Only the two side panels: [data-panel] on its own also catches the
      // timeline, which is full width by design and is not a column.
      const columns = [...document.querySelectorAll('[data-panel="media"][data-state="open"], [data-panel="inspector"][data-state="open"]')]
        .filter((el) => el.getAttribute('data-drawer') !== 'true')
        .map((el) => Math.round(el.getBoundingClientRect().width))
        .filter((w) => w > 0);
      return {
        viewerWidth: box ? Math.round(box.width) : 0,
        mainWidth: main ? Math.round(main.getBoundingClientRect().width) : 0,
        window: window.innerWidth,
        columns,
      };
    });
    check('the picture keeps the width on a tablet held upright',
      tablet.mainWidth > tablet.window * 0.9 && tablet.columns.length === 0,
      `main ${tablet.mainWidth} y lienzo ${tablet.viewerWidth} de ${tablet.window}px; columnas laterales ${tablet.columns.length ? tablet.columns.join(' + ') : 'ninguna'}`);

    /* 12. The only way in, for a finger ------------------------------------------------------- */
    console.log('12. putting a clip on the timeline with a finger');
    // Back to a desktop width: the media panel is a drawer below 1280.
    await window.setViewportSize({ width: 1600, height: 1000 });
    await window.waitForTimeout(350);
    const clipsBefore = await window.evaluate(() => Object.keys(window.__scfStore.getState().project.clips).length);
    const corner = await window.evaluate(() => {
      const add = document.querySelector('[data-testid="asset-add"]');
      const remove = document.querySelector('[data-testid="asset-remove"]');
      const group = add?.closest('.media-actions');
      const box = add?.getBoundingClientRect();
      return {
        found: Boolean(add),
        opacity: group ? Number(getComputedStyle(group).opacity) : -1,
        height: box ? Math.round(box.height) : 0,
        width: box ? Math.round(box.width) : 0,
        at: box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : null,
        removeShown: remove ? getComputedStyle(remove).display !== 'none' : false,
        // What is actually under that point: a button covered by something else
        // is no better than an invisible one.
        under: box ? (document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('[data-testid]')?.dataset.testid ?? 'nada') : 'nada',
      };
    });
    check('the one way a finger has of adding a clip is in view, with no hover',
      corner.found && corner.opacity === 1 && corner.height >= 40 && corner.under === 'asset-add',
      `+ de ${corner.width}x${corner.height}px, opacidad ${corner.opacity}, debajo del punto: ${corner.under}`);
    check('and the delete next to it, which nothing undoes, is gone from the corner',
      corner.found && !corner.removeShown,
      `papelera a la vista: ${corner.removeShown}`);
    if (corner.at) await tap(corner.at);
    const clipsAfter = await window.evaluate(() => Object.keys(window.__scfStore.getState().project.clips).length);
    check('and a finger on it does put the clip on the timeline', clipsAfter === clipsBefore + 1, `${clipsBefore} -> ${clipsAfter} clips`);


    /* 13. Donde Android pone sus barras ------------------------------------------------------- */
    console.log('13. the room Android\'s own bars take');
    // Las medidas son las del aparato real (SM-S948B): 40 arriba, 48 abajo.
    // Aquí se dan a mano porque env(safe-area-inset-*) no se puede fingir
    // desde la página, y por eso la interfaz las lee a través de variables.
    await window.setViewportSize({ width: 390, height: 844 });
    await window.waitForTimeout(350);
    const barras = await window.evaluate(() => {
      const mide = () => {
        const tabs = document.querySelector('[data-testid="phone-tabs"]');
        const bar = document.querySelector('[data-testid="title-bar"]');
        const botones = [...document.querySelectorAll('[data-testid^="phone-tab-"]')];
        const menu = document.querySelector('[data-testid="app-menu-button"]');
        return {
          altoBarra: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
          menuDesdeArriba: menu ? Math.round(menu.getBoundingClientRect().top) : -1,
          huecoAbajo: tabs ? Math.round(parseFloat(getComputedStyle(tabs).paddingBottom)) : -1,
          ultimoBoton: botones.length ? Math.round(botones[botones.length - 1].getBoundingClientRect().bottom) : -1,
          altoBoton: botones.length ? Math.round(Math.min(...botones.map((b) => b.getBoundingClientRect().height))) : 0,
          cuantos: botones.length,
          ventana: window.innerHeight,
        };
      };
      const sin = mide();
      const raiz = document.documentElement;
      raiz.style.setProperty('--safe-top', '40px');
      raiz.style.setProperty('--safe-bottom', '48px');
      const con = mide();
      raiz.style.removeProperty('--safe-top');
      raiz.style.removeProperty('--safe-bottom');
      return { sin, con, vuelta: mide() };
    });
    check('the tab row carries the navigation bar underneath it, not behind it',
      barras.con.huecoAbajo === 48 && barras.con.ultimoBoton <= barras.con.ventana - 48 && barras.con.cuantos === 3,
      `hueco ${barras.con.huecoAbajo}px, los botones acaban en ${barras.con.ultimoBoton} de ${barras.con.ventana}`);
    check('and the 48dp target survives the room given to the bar',
      barras.con.altoBoton >= 48,
      `el más bajo de ${barras.con.cuantos}: ${barras.con.altoBoton}px`);
    check('the title bar grows by the status bar instead of hiding under it',
      barras.con.altoBarra === barras.sin.altoBarra + 40 && barras.con.menuDesdeArriba >= 40,
      `barra ${barras.sin.altoBarra} -> ${barras.con.altoBarra}px, el menú empieza en ${barras.con.menuDesdeArriba}`);
    check('and with no bars - every desktop window - nothing moved at all',
      barras.sin.altoBarra === 44 && barras.sin.huecoAbajo === 0 && barras.vuelta.altoBarra === 44 && barras.vuelta.huecoAbajo === 0,
      `sin barras: barra ${barras.sin.altoBarra}px, hueco ${barras.sin.huecoAbajo}px; al quitarlas ${barras.vuelta.altoBarra}/${barras.vuelta.huecoAbajo}`);


    /* 14. Un menú largo con las barras puestas ------------------------------------------------ */
    console.log('14. a long-press menu with the bars in place');
    // El menú de una pista -donde vive "Eliminar pista", que un dedo no tiene
    // otra forma de alcanzar- se coloca desde un script, con innerHeight por
    // todo límite. Y innerHeight cuenta la franja de detrás de las barras.
    const menuAbajo = await window.evaluate(async () => {
      const raiz = document.documentElement;
      raiz.style.setProperty('--safe-top', '40px');
      raiz.style.setProperty('--safe-bottom', '48px');
      // La línea de tiempo, que es donde viven las pistas: en el teléfono
      // sólo hay un panel a la vista y puede no ser este.
      document.querySelector('[data-testid="phone-tab-timeline"]')?.click();
      await new Promise((listo) => setTimeout(listo, 400));
      const cabecera = document.querySelector('[data-testid^="track-header-"]');
      if (!cabecera) return { error: 'sin cabecera de pista' };
      // Abierto a un dedo del borde de abajo, que es donde se pierde.
      cabecera.dispatchEvent(new MouseEvent('contextmenu', {
        bubbles: true,
        clientX: 12,
        clientY: window.innerHeight - 10,
      }));
      await new Promise((listo) => setTimeout(listo, 400));
      const menu = document.querySelector('.scf-menu');
      const caja = menu ? menu.getBoundingClientRect() : null;
      const salida = caja
        ? {
            arriba: Math.round(caja.top),
            abajo: Math.round(caja.bottom),
            ventana: window.innerHeight,
            entradas: menu.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"]').length,
          }
        : { error: 'no se abrió el menú' };
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await new Promise((listo) => setTimeout(listo, 250));
      raiz.style.removeProperty('--safe-top');
      raiz.style.removeProperty('--safe-bottom');
      return salida;
    });
    check('a menu opened at the bottom edge stops above the navigation bar, and below the status bar',
      !menuAbajo.error && menuAbajo.abajo <= menuAbajo.ventana - 48 && menuAbajo.arriba >= 40,
      menuAbajo.error ?? `${menuAbajo.entradas} entradas de ${menuAbajo.arriba} a ${menuAbajo.abajo}, ventana ${menuAbajo.ventana}`);


    /* 15. La agarradera de girar, con un clip que llena el cuadro ---------------------------- */
    console.log('15. the rotate grip on a clip that fills the frame');
    // Encontrado en el teléfono: el brazo de girar sale 38px del borde de
    // arriba y el lienzo del gizmo sólo llega a 20, así que un SVG lo
    // recortaba ENTERO. Con un vídeo a escala 1 -lo normal- no había manera
    // de girar la imagen con el dedo: la zona medía 1px por 1px mientras las
    // otras ocho medían de 37 a 48.
    const girar = await window.evaluate(async () => {
      const tienda = window.__scfStore.getState();
      const clips = Object.values(tienda.project.clips);
      // Uno de vídeo, que es el que llena el cuadro.
      const lleno = clips.find((clip) => {
        const activo = tienda.assets.find((a) => a.uri === clip.sourceUri);
        return activo && activo.kind === 'video';
      }) ?? clips[0];
      if (!lleno) return { error: 'no hay clips' };
      tienda.setCurrentFrame(lleno.startFrame + Math.floor(lleno.durationFrames / 2));
      tienda.selectClips([lleno.id]);
      await new Promise((listo) => setTimeout(listo, 500));

      const rotar = document.querySelector('[data-testid="viewport-handle-rotate"]');
      if (!rotar) {
        return {
          error: `el gizmo no está dibujado (clip ${lleno.id}, fotograma ${window.__scfStore.getState().project.currentFrame},`
            + ` seleccionados ${window.__scfStore.getState().ui.selectedClipIds.length})`,
        };
      }
      const caja = rotar.getBoundingClientRect();
      const cx = Math.round(caja.left + caja.width / 2);
      const cy = Math.round(caja.top + caja.height / 2);
      const lienzo = rotar.ownerSVGElement.getBoundingClientRect();
      // Quién contesta en su centro, y cuánto a su alrededor.
      const suyo = (elemento) => {
        for (let nodo = elemento; nodo; nodo = nodo.parentElement) {
          if (nodo === rotar) return true;
          if (nodo.tagName === 'g' && nodo.contains(rotar)) return true;
        }
        return false;
      };
      const mide = (dx, dy) => {
        let pasos = 0;
        for (let i = 1; i <= 40; i += 1) {
          const x = cx + dx * i;
          const y = cy + dy * i;
          if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) break;
          if (!suyo(document.elementFromPoint(x, y))) break;
          pasos = i;
        }
        return pasos;
      };
      return {
        contestaEnSuCentro: suyo(document.elementFromPoint(cx, cy)),
        zona: { ancho: mide(-1, 0) + mide(1, 0) + 1, alto: mide(0, -1) + mide(0, 1) + 1 },
        dentroDelLienzo: caja.top >= lienzo.top && caja.bottom <= lienzo.bottom
          && caja.left >= lienzo.left && caja.right <= lienzo.right,
      };
    });
    check('the rotate grip is inside the overlay that draws it, not cut off by its edge',
      !girar.error && girar.dentroDelLienzo,
      girar.error ?? `dentro: ${girar.dentroDelLienzo}`);
    check('and a finger landing on it reaches the grip, not what is behind',
      !girar.error && girar.contestaEnSuCentro && girar.zona.ancho >= 24 && girar.zona.alto >= 24,
      girar.error ?? `centro: ${girar.contestaEnSuCentro}, zona ${girar.zona.ancho}x${girar.zona.alto}px`);

    /* 16. Todo el diálogo de exportación, mando por mando -------------------------------- */
    console.log('16. every control in the export dialog, under a finger');
    /*
      El botón que despliega los ajustes medía 33 px.

      Lo encontró una sonda a mano en el teléfono, no esta batería: la
      comprobación 9 mide los `.tool-button`, y ése no lo es - es un
      desplegable con su propio `py-2`. O sea que la regla «44 px con un dedo»
      estaba escrita en el sistema de diseño y había mandos que no la cumplían
      porque nadie los medía. Esto los mide todos, los del diálogo más largo
      que tiene la aplicación, y así el siguiente que se escriba corto sale
      aquí y no en una sonda de madrugada.
    */
    await window.setViewportSize({ width: 390, height: 844 });
    await window.waitForTimeout(250);
    await window.getByRole('button', { name: 'Export', exact: true }).click({ timeout: 30_000 }).catch(() => undefined);
    const dialogoExport = window.getByRole('dialog', { name: 'Export' });
    const abierto = await dialogoExport.waitFor({ timeout: 20_000 }).then(() => true, () => false);
    // Desplegado: los ajustes de dentro son la mitad de los mandos.
    await window.getByTestId('export-more').click({ timeout: 10_000 }).catch(() => undefined);
    await window.waitForTimeout(400);
    const mandos = await window.evaluate(() => {
      const dialogo = document.querySelector('[role="dialog"]');
      if (!dialogo) return { error: 'el diálogo no está' };
      const cortos = [];
      let contados = 0;
      for (const el of dialogo.querySelectorAll('button, select, input, [role="radio"], [role="tab"], summary')) {
        const caja = el.getBoundingClientRect();
        // Lo que no se ve no se toca: ni lo oculto ni las casillas que llevan
        // su propia etiqueta grande alrededor.
        if (caja.width < 1 || caja.height < 1) continue;
        if (el.type === 'checkbox' || el.type === 'radio' || el.type === 'range') continue;
        contados += 1;
        if (caja.height < 40) {
          cortos.push(`${el.dataset.testid ?? el.getAttribute('aria-label') ?? el.tagName.toLowerCase()}:${Math.round(caja.height)}`);
        }
      }
      return { contados, cortos };
    });
    check('every control in the export dialog is tall enough for a finger',
      abierto && !mandos.error && (mandos.cortos?.length ?? 1) === 0,
      mandos.error ?? `${mandos.contados} mandos medidos${mandos.cortos.length ? `; cortos: ${mandos.cortos.slice(0, 8).join(', ')}` : ''}`);
    await window.keyboard.press('Escape').catch(() => undefined);
    await window.waitForTimeout(250);

    check('no errors on the page', issues.length === 0, issues.slice(0, 3).join(' | '));
  } finally {
    await app.close().catch(() => undefined);
    try {
      execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    } catch {
      // Already gone.
    }
  }
  const errors = existsSync(logs)
    ? readdirSync(logs).flatMap((name) => readFileSync(join(logs, name), 'utf8').split('\n')).filter((line) => / ERROR /.test(line))
    : [];
  check('nothing in the app\'s log', errors.length === 0, errors.slice(0, 2).join(' | ').slice(0, 300));
  const passed = checks.filter(Boolean).length;
  console.log(`\n${passed}/${checks.length} passed`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
