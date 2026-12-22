/**
 * What the system's own bars take from the window, in CSS pixels.
 *
 * The status bar and the navigation bar on Android are drawn OVER the page -
 * the window is edge to edge - so `innerHeight` counts the strip behind them
 * as if it were usable. CSS is told the truth through `env(safe-area-inset-*)`
 * and the whole interface is laid out from the four variables in index.css,
 * but anything placed from a script - a menu, a popover - only has
 * `innerWidth`/`innerHeight` to go by, and lands under a bar.
 *
 * There is no way to ask for a custom property as a length: one holding an
 * `env()` is handed back as the text `env(safe-area-inset-top, 0px)`. So this
 * measures it instead - a hidden box whose padding is the four variables,
 * read back as used pixels. One style recalculation, when a menu opens.
 *
 * Through the variables, not through `env()` itself, for the same reason the
 * interface uses them: `env()` cannot be faked from the page, so a test has
 * no way to put a 48 px navigation bar there and see what moves.
 */

export interface SafeInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const NO_INSETS: SafeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export function safeInsets(view: Window = window): SafeInsets {
  try {
    const doc = view.document;
    if (!doc.body) return NO_INSETS;
    const probe = doc.createElement('div');
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = [
      'position:fixed',
      'top:0',
      'left:0',
      'width:0',
      'height:0',
      'visibility:hidden',
      'pointer-events:none',
      'padding-top:var(--safe-top, 0px)',
      'padding-right:var(--safe-right, 0px)',
      'padding-bottom:var(--safe-bottom, 0px)',
      'padding-left:var(--safe-left, 0px)',
    ].join(';');
    doc.body.appendChild(probe);
    const style = view.getComputedStyle(probe);
    const px = (value: string): number => Math.max(0, Math.round(Number.parseFloat(value) || 0));
    const insets = {
      top: px(style.paddingTop),
      right: px(style.paddingRight),
      bottom: px(style.paddingBottom),
      left: px(style.paddingLeft),
    };
    probe.remove();
    return insets;
  } catch {
    return NO_INSETS;
  }
}
