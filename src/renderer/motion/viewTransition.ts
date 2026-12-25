import { flushSync } from 'react-dom';
import { motionReduced } from './environment';

/**
 * Swapping whole screens with the browser's own View Transition.
 *
 * Going from the start screen to the editor replaces everything on screen:
 * panels, a WebGL viewport and a timeline canvas. Cross-fading that in
 * JavaScript would mean keeping both trees alive and animating them frame by
 * frame on the main thread - the same thread that is decoding video. The
 * browser instead snapshots the old and new states and cross-fades them on the
 * compositor, which costs nothing per frame here and cannot stutter because
 * the editor is busy waking up.
 *
 * The animation itself lives in index.css (::view-transition-old/new).
 */

/** Windows asks for less motion (see motion/environment.ts). */
export function prefersReducedMotion(): boolean {
  return motionReduced();
}

/**
 * Whether the pointer is a finger.
 *
 * A view transition takes the whole page out of reach while it runs: the
 * browser shows a snapshot, and `elementFromPoint` answers `html` because
 * nothing in the page is hit-testable. With a mouse that is free - the hand
 * travels, and by the time it clicks the transition is long over. A finger
 * does not travel: it is already on the glass and taps the moment the thing
 * appears.
 *
 * And the window is not the 480 ms of the animation. The transition captures,
 * runs the update - which for a project load is mounting the whole editor,
 * viewer and timeline included - and only then animates. Measured on the
 * Android build at 390x844: **the interface answered nothing for 600 to 1000
 * ms** after opening a project, and the first tap on the Media tab was simply
 * lost. On a slower phone it is longer.
 *
 * So on a touch screen the change is applied without the transition, which is
 * the same path reduced motion already took. The cross-fade is not worth a
 * second of an interface that ignores you.
 */
function coarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(pointer: coarse)').matches;
  } catch {
    return false;
  }
}

/**
 * Apply `update` inside a view transition, when the browser has one.
 *
 * `flushSync` is what makes this work with React: the transition captures the
 * DOM the moment the callback returns, so the state change has to have been
 * painted by then rather than scheduled for later.
 *
 * Falls back to applying the change directly - no transition, same result -
 * when the API is missing or the user asked for less motion. Errors from the
 * transition itself are swallowed on purpose: a failed animation must never
 * cost the user the action they asked for.
 */
export async function withViewTransition(update: () => void): Promise<void> {
  // Typed as always present by the DOM library, but this also runs in a plain
  // browser during development, where it may not be.
  if (typeof document.startViewTransition !== 'function' || prefersReducedMotion() || coarsePointer()) {
    update();
    return;
  }

  try {
    const transition = document.startViewTransition(() => {
      flushSync(update);
    });
    await transition.finished;
  } catch {
    // The DOM has been updated either way; only the animation was lost.
  }
}
