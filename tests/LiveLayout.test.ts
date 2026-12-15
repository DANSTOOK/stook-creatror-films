import { describe, expect, it } from 'vitest';
import {
  MIN_RECT,
  contentBox,
  makeScene,
  makeSource,
  meterShare,
  movedRect,
  peakOf,
  pictureAt,
  placementRect,
  rectOf,
  resizedRect,
  transitionMix,
} from '../src/renderer/live/model';

/**
 * The second pass over the Live workspace, in the part that is arithmetic:
 * fading from one scene to the next, dragging a source where it goes, and
 * what a meter shows.
 *
 * The capturing, the drawing and the sending need a machine and are not
 * here (live/engine.ts). Everything below is what those depend on.
 */

describe('fading from one scene to the next', () => {
  it('is equal power, so the middle of the fade does not dip', () => {
    const middle = transitionMix(150, 300);
    expect(middle.from).toBeCloseTo(Math.SQRT1_2, 5);
    expect(middle.to).toBeCloseTo(Math.SQRT1_2, 5);
    // Equal power: the two weights squared add up to one all the way across.
    for (const at of [0, 50, 120, 200, 299]) {
      const mix = transitionMix(at, 300);
      expect(mix.from ** 2 + mix.to ** 2).toBeCloseTo(1, 5);
    }
  });

  it('starts on the old scene and ends on the new one', () => {
    expect(transitionMix(0, 300)).toEqual({ from: 1, to: 0 });
    expect(transitionMix(300, 300)).toEqual({ from: 0, to: 1 });
    expect(transitionMix(9000, 300)).toEqual({ from: 0, to: 1 });
  });

  it('is a cut when there is no length to it', () => {
    expect(transitionMix(0, 0)).toEqual({ from: 0, to: 1 });
  });
});

describe('dragging a source', () => {
  it('uses the box it was dragged to over the named place', () => {
    const source = makeSource('camera', { placement: 'topLeft' });
    expect(rectOf(source)).toEqual(placementRect('topLeft'));
    const dragged = { ...source, rect: { x: 0.4, y: 0.4, width: 0.2, height: 0.2 } };
    expect(rectOf(dragged)).toEqual(dragged.rect);
  });

  it('cannot be pushed out of the frame', () => {
    const rect = { x: 0.5, y: 0.5, width: 0.3, height: 0.3 };
    expect(movedRect(rect, 5, 5)).toEqual({ x: 0.7, y: 0.7, width: 0.3, height: 0.3 });
    expect(movedRect(rect, -5, -5)).toEqual({ x: 0, y: 0, width: 0.3, height: 0.3 });
    const nudged = movedRect(rect, 0.1, -0.2);
    expect(nudged.x).toBeCloseTo(0.6, 5);
    expect(nudged.y).toBeCloseTo(0.3, 5);
  });

  it('keeps its shape when it is resized, and has a smallest size', () => {
    const wide = { x: 0.1, y: 0.1, width: 0.4, height: 0.2 };
    const bigger = resizedRect(wide, 0.2, 0);
    expect(bigger.width / bigger.height).toBeCloseTo(wide.width / wide.height, 5);
    expect(bigger.width).toBeGreaterThan(wide.width);
    const tiny = resizedRect(wide, -1, -1);
    expect(tiny.height).toBeGreaterThanOrEqual(MIN_RECT);
    expect(tiny.width / tiny.height).toBeCloseTo(wide.width / wide.height, 5);
    // And it cannot grow out past the right edge it starts from.
    expect(resizedRect(wide, 5, 5).x + resizedRect(wide, 5, 5).width).toBeLessThanOrEqual(1.0001);
  });

  it('takes the black bars off before a click means anything', () => {
    // A 16:9 frame in a square panel: bars above and below, none at the sides.
    const box = contentBox(800, 800, 1280, 720);
    expect(box.width).toBe(800);
    expect(box.height).toBe(450);
    expect(box.x).toBe(0);
    expect(box.y).toBe(175);
    // And in a panel wider than it is tall, bars at the sides.
    const wide = contentBox(1600, 450, 1280, 720);
    expect(wide.height).toBe(450);
    expect(wide.width).toBe(800);
    expect(wide.x).toBe(400);
    expect(contentBox(0, 0, 1280, 720)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('picks the topmost picture under the pointer, and no switched-off one', () => {
    const scene = makeScene('one');
    const screen = makeSource('screen', { name: 'screen', placement: 'full' });
    const camera = makeSource('camera', { name: 'camera', placement: 'bottomRight' });
    scene.sources = [screen, camera];
    const corner = placementRect('bottomRight');
    const inCorner = { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 };
    // The camera is drawn last, so in the corner it is the one that is grabbed.
    expect(pictureAt(scene, inCorner.x, inCorner.y)?.id).toBe(camera.id);
    expect(pictureAt(scene, 0.1, 0.1)?.id).toBe(screen.id);
    scene.sources = [screen, { ...camera, enabled: false }];
    expect(pictureAt(scene, inCorner.x, inCorner.y)?.id).toBe(screen.id);
    expect(pictureAt(undefined, 0.5, 0.5)).toBeUndefined();
  });
});

describe('the meters', () => {
  it('reads in decibels, not in amplitude', () => {
    expect(meterShare(1)).toBe(1);
    expect(meterShare(0)).toBe(0);
    // Half the amplitude is -6 dB, which is 90% of the way up a -60 dB meter.
    expect(meterShare(0.5)).toBeCloseTo(0.9, 2);
    // A tenth is -20 dB: two thirds up, not a tenth.
    expect(meterShare(0.1)).toBeCloseTo(2 / 3, 2);
  });

  it('shows nothing below the floor', () => {
    expect(meterShare(0.0009)).toBe(0);
    expect(meterShare(-1)).toBe(0);
  });

  it('takes the loudest sample of a block', () => {
    expect(peakOf(new Float32Array([0.1, -0.7, 0.3]))).toBeCloseTo(0.7, 6);
    expect(peakOf(new Float32Array(0))).toBe(0);
  });
});
