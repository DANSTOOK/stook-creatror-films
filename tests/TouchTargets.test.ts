import { describe, expect, it } from 'vitest';
import { TOUCH_GAP_PX, TOUCH_RADIUS_PX, TOUCH_TARGET_PX, edgeGrabPx, pointGrabPx } from '@renderer/layout/pointerTargets';
import { EXPANDED_WINDOW_PX, MEDIUM_WINDOW_PX, panelPlan, windowSizeClass } from '@renderer/layout/layoutSizes';

describe('how big a thing has to be to be hit with a finger', () => {
  it('is the 48dp floor Google asks for, with its 8dp of space', () => {
    expect(TOUCH_TARGET_PX).toBe(48);
    expect(TOUCH_GAP_PX).toBe(8);
    expect(TOUCH_RADIUS_PX).toBe(24);
  });

  it('leaves a mouse exactly the precision it had', () => {
    expect(edgeGrabPx(6, false, 40)).toBe(6);
    expect(edgeGrabPx(5, false)).toBe(5);
    expect(pointGrabPx(6, false)).toBe(6);
  });

  it('gives a finger half a touch target on a clip with room to spare', () => {
    expect(edgeGrabPx(6, true, 600)).toBe(TOUCH_RADIUS_PX);
  });

  it('never takes more than a third of a clip, so its middle stays grabbable', () => {
    // 60px wide: 20px each edge leaves 20px of middle.
    expect(edgeGrabPx(6, true, 60)).toBe(20);
    const span = 60;
    const grab = edgeGrabPx(6, true, span);
    expect(span - grab * 2).toBeGreaterThan(0);
  });

  it('never gives a finger less than the mouse had, however short the clip', () => {
    expect(edgeGrabPx(6, true, 3)).toBe(6);
    expect(edgeGrabPx(6, true, 0)).toBe(TOUCH_RADIUS_PX);
  });

  it('caps nothing around a point, which has no middle to keep clear', () => {
    expect(pointGrabPx(6, true)).toBe(TOUCH_RADIUS_PX);
    expect(pointGrabPx(30, true)).toBe(30);
  });
});

describe('how much editor a window can hold', () => {
  it('uses the cuts Android publishes, not numbers of our own', () => {
    expect(MEDIUM_WINDOW_PX).toBe(600);
    expect(EXPANDED_WINDOW_PX).toBe(840);
  });

  it('reads a phone as compact, a small tablet as medium, a big one as expanded', () => {
    expect(windowSizeClass(360)).toBe('compact');
    expect(windowSizeClass(599)).toBe('compact');
    expect(windowSizeClass(600)).toBe('medium');
    expect(windowSizeClass(839)).toBe('medium');
    expect(windowSizeClass(840)).toBe('expanded');
    expect(windowSizeClass(1280)).toBe('expanded');
  });

  it('reads an unmeasured window as expanded, so nothing folds before it is known', () => {
    expect(windowSizeClass(0)).toBe('expanded');
    expect(windowSizeClass(-1)).toBe('expanded');
  });

  it('leaves every desktop window the editor it has now', () => {
    // The window's own minimum is 1024x640, well inside expanded.
    const plan = panelPlan(1024);
    expect(plan).toEqual({ sidePanelsOverlay: false, onePanelAtATime: false });
  });

  it('puts the side panels over the picture on a tablet, and one panel at a time on a phone', () => {
    expect(panelPlan(700)).toEqual({ sidePanelsOverlay: true, onePanelAtATime: false });
    expect(panelPlan(360)).toEqual({ sidePanelsOverlay: true, onePanelAtATime: true });
  });
});
