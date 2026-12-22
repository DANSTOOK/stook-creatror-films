/**
 * The phone's Back button, and what it should close.
 *
 * On the device, Back with a menu open closed the WHOLE APP - the project
 * with it. Not a guess: pressing it on a track's long-press menu put
 * com.danstook.scfeditor out and left the screen on what was behind it.
 *
 * Why it happens: wry routes Back into the WebView's own history - goBack()
 * when there is somewhere to go, and otherwise it lets the activity finish.
 * This is one page that never navigates, so there is never anywhere to go,
 * and every Back is the last one.
 *
 * So the page gives it somewhere to go. A layer that can be dismissed - a
 * menu, a dialog - pushes an entry while it is open, and Back spends that
 * entry instead of the app. The entry is taken back when the layer closes by
 * any other means (Escape, a tap outside, choosing an item), so Back never
 * has a stale one to spend on nothing.
 *
 * The invariant is a count, not an order: one entry of ours per open layer.
 * That way a layer closing out of turn still balances, and the topmost layer
 * is the one Back closes - which is what a stack of a menu under a dialog
 * should do anyway.
 */

/** Open layers, innermost last. */
const layers: { id: number; close: () => void }[] = [];
let nextId = 1;
/** Pops we caused ourselves, by taking an entry back. */
let ours = 0;
let listening = false;

function onPopState(): void {
  if (ours > 0) {
    ours -= 1;
    return;
  }
  const top = layers.pop();
  top?.close();
}

/**
 * Hold an entry while a layer is open. Returns the release - call it from the
 * effect's cleanup, whatever closed the layer.
 */
export function pushBackLayer(close: () => void): () => void {
  if (typeof window === 'undefined' || !window.history) return () => undefined;
  if (!listening) {
    window.addEventListener('popstate', onPopState);
    listening = true;
  }
  const id = nextId;
  nextId += 1;
  layers.push({ id, close });
  window.history.pushState({ scfLayer: id }, '');

  return () => {
    const at = layers.findIndex((layer) => layer.id === id);
    // Already gone means Back took it: the entry went with it.
    if (at === -1) return;
    layers.splice(at, 1);
    ours += 1;
    window.history.back();
  };
}

/** For the tests: how many layers are holding an entry. */
export function openBackLayers(): number {
  return layers.length;
}
