import { describe, expect, it } from 'vitest';
import { menuMaxHeight } from '@renderer/components/ContextMenu/ContextMenu';
import { TOUCH_TARGET_PX } from '@renderer/layout/pointerTargets';

/**
 * A menu never taller than the window it opens in.
 *
 * This was a real bug, and one this project's own touch work created: the
 * menu panel is `overflow` hidden and the placing code only flips a menu
 * above the cursor, which moves which end is cut off rather than fixing it.
 * At the old 28px item height the biggest menu in the app - 16 items and 4
 * separators, the one `appMenu.ts` builds - came to about 492px and fitted
 * inside the window's 640px minimum. Growing every control to 44px under a
 * finger took it to roughly 748px, so on a phone held sideways two thirds of
 * it had no way of being reached.
 */
describe('a menu is never taller than its window', () => {
  it('leaves a margin at each end', () => {
    expect(menuMaxHeight(800)).toBe(784);
  });

  it('fits the biggest menu the app builds on a phone held upright', () => {
    // 16 items at the touch height, 4 separators (1px and 8px of margin), and
    // the panel's own padding.
    const biggest = 16 * 44 + 4 * 9 + 8;
    expect(biggest).toBeGreaterThan(700);
    expect(biggest).toBeLessThan(menuMaxHeight(800));
  });

  it('clamps that same menu on a phone held sideways, instead of cutting it', () => {
    const biggest = 16 * 44 + 4 * 9 + 8;
    const sideways = menuMaxHeight(360);
    expect(sideways).toBe(344);
    // It does not fit, which is the whole point: it has to scroll.
    expect(biggest).toBeGreaterThan(sideways);
  });

  it('never returns a height too small to show anything', () => {
    // A window shorter than the margins themselves is not a real window, but
    // the menu must still be openable rather than zero pixels tall.
    expect(menuMaxHeight(10)).toBe(TOUCH_TARGET_PX * 2);
    expect(menuMaxHeight(0)).toBe(TOUCH_TARGET_PX * 2);
  });

  it('grows with the window on a desktop', () => {
    expect(menuMaxHeight(1440)).toBe(1424);
    expect(menuMaxHeight(1440)).toBeGreaterThan(menuMaxHeight(900));
  });
});
