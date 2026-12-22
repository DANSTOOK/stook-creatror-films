import { useEffect, useState } from 'react';

export interface ViewportSize {
  width: number;
  height: number;
}

/*
  How big the window is, measured in a way that survives a phone being turned.

  `window.innerWidth` is the obvious answer and it is the one the editor used,
  but on Android the WebView fires its `resize` while the turn is still in
  flight: the event arrives carrying the width it had before and the height it
  has after. Read once, on that one event, the editor latched 780 x 767 - a
  window wider than 600 and taller than 480, which is the desktop's size class.
  So an upright phone drew the three-panel desktop editor inside 384 px and cut
  everything off at the right edge, with no bottom tabs, and stayed that way
  because no second resize ever came.

  Two changes. The measurement is now the <html> box rather than the window:
  with `overflow: hidden` and `height: 100%` on it (see index.css) it is the
  same number on a desktop, but it is the laid-out page rather than a figure
  the WebView reports, so it cannot describe a window the page is not in. And
  it is read again a few times after every event, so a turn that reports
  nonsense mid-flight corrects itself within half a second instead of lasting
  until the next one.
*/

export function measureViewport(): ViewportSize {
  if (typeof window === 'undefined') return { width: 0, height: 0 };
  const page = document.documentElement;
  return {
    width: page?.clientWidth || window.innerWidth,
    height: page?.clientHeight || window.innerHeight,
  };
}

/** When to look again after the window says it changed, in milliseconds. */
export const SETTLE_DELAYS_MS = [0, 120, 400];

export function useViewportSize(): ViewportSize {
  const [size, setSize] = useState<ViewportSize>(measureViewport);
  useEffect(() => {
    let timers: number[] = [];
    const apply = (): void => {
      const next = measureViewport();
      setSize((old) => (old.width === next.width && old.height === next.height ? old : next));
    };
    const settle = (): void => {
      apply();
      timers.forEach((id) => window.clearTimeout(id));
      timers = SETTLE_DELAYS_MS.map((wait) => window.setTimeout(apply, wait));
    };
    settle();
    window.addEventListener('resize', settle);
    window.addEventListener('orientationchange', settle);
    // The page's own box changing is the one signal that cannot be early.
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);
    watcher?.observe(document.documentElement);
    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      window.removeEventListener('resize', settle);
      window.removeEventListener('orientationchange', settle);
      watcher?.disconnect();
    };
  }, []);
  return size;
}
