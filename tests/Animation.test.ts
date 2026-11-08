import { describe, expect, it } from 'vitest';
import type { AnimationCel, AnimationLayer, DrawnAnimation, OnionSkin, Stroke } from '../src/shared/types';
import {
  celAt,
  duplicateCel,
  emptyAnimation,
  exposureAt,
  exposureCount,
  frameOfExposure,
  normalizeAnimation,
  onionAround,
  stepOf,
  strokeCount,
  withStroke,
} from '../src/renderer/animation/model';
import { rasterKey } from '../src/renderer/animation/raster';
import { drawKeyOf, nextDrawing, previousDrawing, SIZE_STEP } from '../src/renderer/animation/keys';
import { chainOf, isMoved, NO_PLACE, placeOf } from '../src/renderer/animation/motion';
import { isRealDrag, MAX_SIDES, MIN_SIDES, shapePoints, shapeStroke } from '../src/renderer/animation/shapes';
import { blendStroke, canTween, nextCelAfter, planTween, resample } from '../src/renderer/animation/tween';
import { fromLottie, fromRgb, hasDrawings, toLottie, toRgb, type LottieImport } from '../src/renderer/animation/lottie';

const stroke = (id: string, points = [0.1, 0.1, 0.5, 0.2, 0.2, 0.5]): Stroke => ({
  id,
  brush: 'pencil',
  color: '#ffffff',
  size: 0.006,
  opacity: 1,
  points,
});

const layer = (cels: { at: number; id?: string; strokes?: Stroke[] }[]): AnimationLayer => ({
  id: 'layer-1',
  name: 'Layer 1',
  visible: true,
  opacity: 1,
  cels: cels.map((cel) => ({ id: cel.id ?? `cel-${cel.at}`, at: cel.at, strokes: cel.strokes ?? [stroke(`s-${cel.at}`)] })),
});

const anim = (layers: AnimationLayer[], step = 2, onion?: OnionSkin): DrawnAnimation => ({ layers, step, onion });

/** A clip stub, declared once so a test may pass a length the arithmetic ignores. */
const clipAt = (startFrame: number, durationFrames: number): { startFrame: number; durationFrames: number } => ({ startFrame, durationFrames });

describe('exposures and timeline frames', () => {
  it('holds each drawing for `step` frames, so twos is two frames a drawing', () => {
    const a = anim([layer([{ at: 0 }])], 2);
    const clip = { startFrame: 0, durationFrames: 48 };
    expect(exposureAt(a, clip, 0)).toBe(0);
    expect(exposureAt(a, clip, 1)).toBe(0);
    expect(exposureAt(a, clip, 2)).toBe(1);
    expect(exposureAt(a, clip, 3)).toBe(1);
    expect(exposureAt(a, clip, 46)).toBe(23);
  });

  it('counts from the clip, not the timeline, so moving a clip shows the same drawings', () => {
    const a = anim([layer([{ at: 0 }])], 2);
    expect(exposureAt(a, clipAt(100, 48), 104)).toBe(2);
    expect(exposureAt(a, clipAt(0, 48), 4)).toBe(2);
  });

  it('shows the first drawing before the clip starts rather than a part of one', () => {
    const a = anim([layer([{ at: 0 }])], 3);
    expect(exposureAt(a, clipAt(10, 30), 4)).toBe(0);
  });

  it('turns an exposure back into the frame it appears on', () => {
    const a = anim([layer([{ at: 0 }])], 3);
    const clip = { startFrame: 12, durationFrames: 60 };
    expect(frameOfExposure(a, clip, 0)).toBe(12);
    expect(frameOfExposure(a, clip, 4)).toBe(24);
    // And back again, which must agree or the sheet and the playhead disagree.
    expect(exposureAt(a, clip, frameOfExposure(a, clip, 4))).toBe(4);
  });

  it('fits the exposures to the clip length, rounding up so the last frames are drawn', () => {
    expect(exposureCount(anim([layer([{ at: 0 }])], 2), { durationFrames: 48 })).toBe(24);
    // 49 frames on twos is 25 drawings: the last one covers a single frame.
    expect(exposureCount(anim([layer([{ at: 0 }])], 2), { durationFrames: 49 })).toBe(25);
    expect(exposureCount(anim([layer([{ at: 0 }])], 1), { durationFrames: 1 })).toBe(1);
  });

  it('refuses a step that is not a whole number of frames', () => {
    expect(stepOf(anim([], 0))).toBe(1);
    expect(stepOf(anim([], -4))).toBe(1);
    expect(stepOf(anim([], 2.4))).toBe(2);
    expect(stepOf(anim([], 999))).toBe(8);
    expect(stepOf(anim([], Number.NaN))).toBe(1);
  });
});

describe('a drawing is held until the next one', () => {
  it('shows the last drawing that has begun', () => {
    const l = layer([{ at: 0 }, { at: 4 }, { at: 10 }]);
    expect(celAt(l, 0)?.at).toBe(0);
    expect(celAt(l, 3)?.at).toBe(0);
    expect(celAt(l, 4)?.at).toBe(4);
    expect(celAt(l, 9)?.at).toBe(4);
    expect(celAt(l, 400)?.at).toBe(10);
  });

  it('shows nothing before a layer’s first drawing, so a character can enter', () => {
    const l = layer([{ at: 6 }]);
    expect(celAt(l, 0)).toBeNull();
    expect(celAt(l, 5)).toBeNull();
    expect(celAt(l, 6)?.at).toBe(6);
  });
});

describe('drawing onto a drawing', () => {
  it('adds to the drawing that is its own', () => {
    const l = withStroke(layer([{ at: 2 }]), 2, stroke('new'));
    expect(l.cels).toHaveLength(1);
    expect(l.cels[0].strokes.map((s) => s.id)).toEqual(['s-2', 'new']);
  });

  it('starts a new, BLANK drawing at an exposure that was only holding one', () => {
    // A new exposure is a new drawing - that is what frame-by-frame animation
    // is. Carrying the held drawing over would make onion skin pointless (the
    // previous drawing would always sit identical underneath) and would make
    // every drawing accumulate every stroke before it.
    const l = withStroke(layer([{ at: 2 }]), 5, stroke('new'));
    expect(l.cels.map((cel) => cel.at)).toEqual([2, 5]);
    expect(l.cels[0].strokes.map((s) => s.id)).toEqual(['s-2']);
    expect(l.cels[1].strokes.map((s) => s.id)).toEqual(['new']);
  });

  it('copies the held drawing only when asked to, to draw on top of it', () => {
    const l = duplicateCel(layer([{ at: 2 }]), 5);
    expect(l.cels.map((cel) => cel.at)).toEqual([2, 5]);
    expect(l.cels[1].strokes.map((s) => s.id)).toEqual(['s-2']);
    // Nothing to copy, or it already has its own: left alone.
    expect(duplicateCel(layer([{ at: 2 }]), 2).cels).toHaveLength(1);
    expect(duplicateCel(layer([{ at: 7 }]), 3).cels).toHaveLength(1);
  });

  it('keeps the drawings ascending however they are put in', () => {
    let l = layer([{ at: 4 }]);
    l = withStroke(l, 9, stroke('a'));
    l = withStroke(l, 1, stroke('b'));
    expect(l.cels.map((cel) => cel.at)).toEqual([1, 4, 9]);
  });

  it('counts what is drawn across every layer', () => {
    const a = anim([layer([{ at: 0 }, { at: 2 }]), { ...layer([{ at: 0 }]), id: 'layer-2' }]);
    expect(strokeCount(a)).toBe(3);
  });
});

describe('onion skin', () => {
  const on = (over: Partial<OnionSkin> = {}): OnionSkin => ({ enabled: true, before: 1, after: 1, opacity: 0.4, by: 'drawings', ...over });

  it('shows nothing when it is off', () => {
    expect(onionAround(layer([{ at: 0 }, { at: 1 }]), 1, on({ enabled: false }))).toEqual([]);
  });

  it('by drawings, steps from one drawing to the next however long each is held', () => {
    // Drawings at 0, 5 and 20. At 5, the neighbours are 0 and 20 - not
    // whatever happens to be four and six exposures away.
    const ghosts = onionAround(layer([{ at: 0 }, { at: 5 }, { at: 20 }]), 5, on());
    expect(ghosts.map((ghost) => ghost.cel.at)).toEqual([0, 20]);
    expect(ghosts.map((ghost) => ghost.side)).toEqual(['before', 'after']);
  });

  it('by frames, looks a fixed distance in time and so shows a held drawing no twice', () => {
    // A drawing held from 0 to 20: one exposure either side of 10 is the SAME
    // drawing, so there is nothing new to show. This is the distinction most
    // programs muddle.
    expect(onionAround(layer([{ at: 0 }, { at: 20 }]), 10, on({ by: 'frames' }))).toEqual([]);
    // One exposure before 20 is the drawing at 0, which is something new.
    const ghosts = onionAround(layer([{ at: 0 }, { at: 20 }]), 20, on({ by: 'frames' }));
    expect(ghosts.map((ghost) => ghost.cel.at)).toEqual([0]);
  });

  it('never shows the drawing that is current', () => {
    for (const by of ['drawings', 'frames'] as const) {
      const ghosts = onionAround(layer([{ at: 0 }, { at: 1 }, { at: 2 }]), 1, on({ before: 4, after: 4, by }));
      expect(ghosts.map((ghost) => ghost.cel.at)).not.toContain(1);
    }
  });

  it('fades with distance, so the drawing just before is clearly the one just before', () => {
    const ghosts = onionAround(layer([{ at: 0 }, { at: 1 }, { at: 2 }, { at: 3 }]), 3, on({ before: 3, after: 0, opacity: 0.6 }));
    expect(ghosts).toHaveLength(3);
    expect(ghosts[0].opacity).toBeCloseTo(0.6);
    expect(ghosts[0].opacity).toBeGreaterThan(ghosts[1].opacity);
    expect(ghosts[1].opacity).toBeGreaterThan(ghosts[2].opacity);
    expect(ghosts[2].opacity).toBeGreaterThan(0);
  });

  it('stops at the ends instead of inventing drawings', () => {
    expect(onionAround(layer([{ at: 0 }]), 0, on({ before: 5, after: 5 }))).toEqual([]);
  });

  it('shows nothing at no opacity, rather than draw an invisible layer', () => {
    expect(onionAround(layer([{ at: 0 }, { at: 1 }]), 1, on({ opacity: 0 }))).toEqual([]);
  });
});

describe('the cache key', () => {
  it('does not change while a drawing is held, which is what makes playback free', () => {
    const a = anim([layer([{ at: 0 }, { at: 8 }])], 2);
    expect(rasterKey(a, 1, 1920, 1080)).toBe(rasterKey(a, 7, 1920, 1080));
    expect(rasterKey(a, 7, 1920, 1080)).not.toBe(rasterKey(a, 8, 1920, 1080));
  });

  it('changes when a stroke is added, so the drawing is drawn again', () => {
    const before = anim([layer([{ at: 0 }])]);
    const after = anim([withStroke(layer([{ at: 0 }]), 0, stroke('new'))]);
    expect(rasterKey(before, 0, 1920, 1080)).not.toBe(rasterKey(after, 0, 1920, 1080));
  });

  it('changes with the size drawn at, and with a layer being hidden', () => {
    const a = anim([layer([{ at: 0 }])]);
    expect(rasterKey(a, 0, 1920, 1080)).not.toBe(rasterKey(a, 0, 960, 540));
    const hidden = anim([{ ...layer([{ at: 0 }]), visible: false }]);
    expect(rasterKey(a, 0, 1920, 1080)).not.toBe(rasterKey(hidden, 0, 1920, 1080));
  });

  it('separates the onion skin, so the export’s picture is not the viewer’s', () => {
    const a = anim([layer([{ at: 0 }, { at: 1 }])]);
    const onion: OnionSkin = { enabled: true, before: 1, after: 1, opacity: 0.4, by: 'drawings' };
    expect(rasterKey(a, 1, 1920, 1080)).not.toBe(rasterKey(a, 1, 1920, 1080, onion));
  });
});

describe('reading an animation from a file', () => {
  it('keeps a sound one and sorts its drawings', () => {
    const read = normalizeAnimation({
      step: 2,
      layers: [{ id: 'l', name: 'A', visible: true, opacity: 1, cels: [{ id: 'c2', at: 5, strokes: [stroke('s')] }, { id: 'c1', at: 0, strokes: [] }] }],
    });
    expect(read?.layers[0].cels.map((cel) => cel.at)).toEqual([0, 5]);
    expect(read?.step).toBe(2);
  });

  it('drops a stroke whose coordinates do not make whole points', () => {
    // Four numbers is not a point and a half: half a stroke would draw wrongly.
    const read = normalizeAnimation({
      step: 1,
      layers: [{ id: 'l', name: 'A', visible: true, opacity: 1, cels: [{ id: 'c', at: 0, strokes: [{ ...stroke('bad'), points: [0, 0, 1, 0.5] }, stroke('good')] }] }],
    });
    expect(read?.layers[0].cels[0].strokes.map((s) => s.id)).toEqual(['good']);
  });

  it('drops a stroke with a coordinate that is not a number', () => {
    const read = normalizeAnimation({
      step: 1,
      layers: [{ id: 'l', name: 'A', visible: true, opacity: 1, cels: [{ id: 'c', at: 0, strokes: [{ ...stroke('bad'), points: [0, 0, 'x' as unknown as number] }] }] }],
    });
    expect(read?.layers[0].cels[0].strokes).toEqual([]);
  });

  it('gives back nothing at all when there is nothing to draw', () => {
    expect(normalizeAnimation(undefined)).toBeUndefined();
    expect(normalizeAnimation({})).toBeUndefined();
    expect(normalizeAnimation({ layers: [] })).toBeUndefined();
    // A layer with no id cannot be addressed, so it is not a layer.
    expect(normalizeAnimation({ layers: [{ name: 'A' }] })).toBeUndefined();
  });

  it('mends what can be mended instead of throwing the drawing away', () => {
    const read = normalizeAnimation({
      step: 40,
      layers: [{ id: 'l', opacity: 5, cels: [{ id: 'c', at: 0, strokes: [{ ...stroke('s'), color: 'red', opacity: 9, size: -1 }] }] }],
    });
    expect(read?.step).toBe(8);
    expect(read?.layers[0].opacity).toBe(1);
    expect(read?.layers[0].name).toBe('Layer');
    const kept = read?.layers[0].cels[0].strokes[0];
    expect(kept?.color).toBe('#ffffff');
    expect(kept?.opacity).toBe(1);
    expect(kept?.size).toBeGreaterThan(0);
  });

  it('keeps only one drawing per exposure, since two could not both be shown', () => {
    const read = normalizeAnimation({
      step: 1,
      layers: [{ id: 'l', cels: [{ id: 'a', at: 3, strokes: [] }, { id: 'b', at: 3, strokes: [] }] }],
    });
    expect(read?.layers[0].cels).toHaveLength(1);
  });

  it('reads back what a new animation starts as', () => {
    const fresh = emptyAnimation();
    const read = normalizeAnimation(JSON.parse(JSON.stringify(fresh)));
    expect(read).toEqual(fresh);
  });
});

describe('moving between drawings', () => {
  it('steps to the next drawing that exists, not the next exposure', () => {
    const a = anim([layer([{ at: 0 }, { at: 6 }])], 2);
    const clip = clipAt(0, 60);
    expect(nextDrawing(a, clip, layer([{ at: 0 }, { at: 6 }]), 0)).toBe(6);
    expect(previousDrawing(layer([{ at: 0 }, { at: 6 }]), 6)).toBe(0);
    void a;
  });

  it('past the last drawing, goes one on so a new one can be started there', () => {
    const a = anim([layer([{ at: 0 }])], 2);
    expect(nextDrawing(a, clipAt(0, 60), layer([{ at: 0 }]), 0)).toBe(1);
  });

  it('stops at the ends of the clip rather than running past them', () => {
    // 8 frames on twos is 4 exposures: 0 to 3.
    const a = anim([layer([{ at: 0 }])], 2);
    expect(nextDrawing(a, clipAt(0, 8), layer([{ at: 0 }]), 3)).toBe(3);
    expect(previousDrawing(layer([{ at: 0 }]), 0)).toBe(0);
  });

  it('works on a layer with nothing drawn on it', () => {
    const a = anim([layer([])], 1);
    expect(nextDrawing(a, clipAt(0, 60), undefined, 4)).toBe(5);
    expect(previousDrawing(undefined, 4)).toBe(3);
  });
});

describe('the brush’s keys', () => {
  const press = (key: string, over: Partial<KeyboardEvent> = {}) =>
    drawKeyOf({ key, ctrlKey: false, metaKey: false, altKey: false, ...over } as KeyboardEvent);

  it('changes the width with the brackets every program uses', () => {
    expect(press(']')).toEqual({ kind: 'size', by: SIZE_STEP });
    expect(press('[')?.kind).toBe('size');
    expect((press('[') as { by: number }).by).toBeLessThan(1);
  });

  it('steps between drawings with the comma and the full stop', () => {
    expect(press('.')).toEqual({ kind: 'step', by: 1 });
    expect(press(',')).toEqual({ kind: 'step', by: -1 });
  });

  it('picks the eraser and the pencil, either case', () => {
    expect(press('e')).toEqual({ kind: 'brush', brush: 'eraser' });
    expect(press('E')).toEqual({ kind: 'brush', brush: 'eraser' });
    expect(press('P')).toEqual({ kind: 'brush', brush: 'pencil' });
  });

  it('leaves the editor’s own keys alone', () => {
    // B splits a clip and C is the razor: a hand reaches for those between
    // strokes, so the brush must not take them.
    expect(press('b')).toBeNull();
    expect(press('c')).toBeNull();
    expect(press('v')).toBeNull();
    expect(press(' ')).toBeNull();
  });

  it('never takes a key with a modifier, so Ctrl+Z still undoes a stroke', () => {
    expect(press('e', { ctrlKey: true })).toBeNull();
    expect(press(']', { altKey: true })).toBeNull();
    expect(press('.', { metaKey: true })).toBeNull();
  });
});

describe('a split or trimmed animation clip', () => {
  it('carries on from where it was cut, instead of going back to drawing one', () => {
    // Split at frame 20 of a clip on twos: the second piece starts at 20 with
    // 20 frames already behind it, which is exposure 10. Without
    // sourceOffsetFrames it would show exposure 0 again.
    const a = anim([layer([{ at: 0 }, { at: 10 }])], 2);
    const second = { startFrame: 20, durationFrames: 28, sourceOffsetFrames: 20 };
    expect(exposureAt(a, second, 20)).toBe(10);
    expect(exposureAt(a, second, 22)).toBe(11);
  });

  it('and the sheet still points at the frame a drawing is on', () => {
    const a = anim([layer([{ at: 0 }])], 2);
    const second = { startFrame: 20, durationFrames: 28, sourceOffsetFrames: 20 };
    expect(frameOfExposure(a, second, 10)).toBe(20);
    expect(exposureAt(a, second, frameOfExposure(a, second, 13))).toBe(13);
  });

  it('is unchanged for a clip that was never cut', () => {
    const a = anim([layer([{ at: 0 }])], 2);
    expect(exposureAt(a, { startFrame: 10, sourceOffsetFrames: 0 }, 14)).toBe(2);
    expect(exposureAt(a, { startFrame: 10 }, 14)).toBe(2);
  });
});

describe('cut-out animation: a layer moved as a whole', () => {
  const key = (frame: number, value: unknown) => ({ id: `k${frame}`, frame, value, easing: 'linear' as const });
  const moving = (id: string, motion: object, parentId?: string): AnimationLayer => ({
    ...layer([{ at: 0 }]),
    id,
    motion: motion as AnimationLayer['motion'],
    ...(parentId ? { parentId } : {}),
  });

  it('sits still when it has no motion at all', () => {
    expect(placeOf(undefined, 10)).toEqual(NO_PLACE);
    expect(isMoved(placeOf(undefined, 10))).toBe(false);
  });

  it('interpolates between keyframes, with the app’s own easings', () => {
    const motion = { position: [key(0, { x: 0, y: 0 }), key(10, { x: 0.5, y: 0.25 })] };
    expect(placeOf(motion as never, 0).x).toBeCloseTo(0);
    expect(placeOf(motion as never, 5).x).toBeCloseTo(0.25);
    expect(placeOf(motion as never, 10).x).toBeCloseTo(0.5);
    expect(placeOf(motion as never, 5).y).toBeCloseTo(0.125);
  });

  it('holds the first and last values outside the keyframes, as every other track does', () => {
    const motion = { rotation: [key(10, 0), key(20, 90)] };
    expect(placeOf(motion as never, 0).rotation).toBe(0);
    expect(placeOf(motion as never, 999).rotation).toBe(90);
  });

  it('takes the middle as the pivot unless one is given', () => {
    expect(placeOf({ rotation: [key(0, 45)] } as never, 0).pivotX).toBe(0.5);
    expect(placeOf({ rotation: [key(0, 45)], pivot: { x: 0.2, y: 0.8 } } as never, 0).pivotY).toBe(0.8);
  });

  it('builds the chain furthest ancestor first, so a hand follows its arm', () => {
    const hand = moving('hand', {}, 'arm');
    const arm = moving('arm', {}, 'body');
    const body = moving('body', {});
    const layers = [body, arm, hand];
    expect(chainOf(layers, hand).map((link) => link.id)).toEqual(['body', 'arm', 'hand']);
    expect(chainOf(layers, body).map((link) => link.id)).toEqual(['body']);
  });

  it('refuses a loop rather than hang, and ignores a parent that is not there', () => {
    const a = moving('a', {}, 'b');
    const b = moving('b', {}, 'a');
    expect(chainOf([a, b], a).map((link) => link.id)).toEqual(['b', 'a']);
    // Its own parent, and a parent that does not exist: neither is a chain.
    const lonely = moving('lonely', {}, 'ghost');
    expect(chainOf([lonely], lonely).map((link) => link.id)).toEqual(['lonely']);
  });

  it('the cache key changes as a layer moves, so a held drawing is drawn again', () => {
    // A drawing held across the whole clip, but the layer moving: without the
    // motion in the key the picture would freeze on the first frame.
    const l = moving('arm', { position: [key(0, { x: 0, y: 0 }), key(10, { x: 0.5, y: 0 })] });
    const a = anim([l], 2);
    expect(rasterKey(a, 0, 1920, 1080, undefined, 0)).not.toBe(rasterKey(a, 0, 1920, 1080, undefined, 5));
  });

  it('and does not change for a layer that never moves', () => {
    const a = anim([layer([{ at: 0 }])], 2);
    expect(rasterKey(a, 0, 1920, 1080, undefined, 0)).toBe(rasterKey(a, 0, 1920, 1080, undefined, 5));
  });

  it('reads a rig back from a file, and drops what it cannot play', () => {
    const read = normalizeAnimation({
      step: 2,
      layers: [
        {
          id: 'arm',
          cels: [{ id: 'c', at: 0, strokes: [] }],
          parentId: 'body',
          motion: {
            position: [
              { id: 'a', frame: 10, value: { x: 0.2, y: 0.1 }, easing: 'bounce' },
              { id: 'b', frame: 0, value: { x: 0, y: 0 }, easing: 'linear' },
              // Not playable: dropped rather than jumped to.
              { id: 'c', frame: 5, value: { x: Number.NaN, y: 0 } },
              { id: 'd', frame: 'soon', value: { x: 1, y: 1 } },
            ],
            rotation: [{ id: 'r', frame: 0, value: 45, easing: 'nonsense' }],
          },
        },
      ],
    });
    const arm = read?.layers[0];
    expect(arm?.parentId).toBe('body');
    expect(arm?.motion?.position?.map((k) => k.frame)).toEqual([0, 10]);
    expect(arm?.motion?.position?.[1].easing).toBe('bounce');
    // An easing this build does not know becomes the plainest one.
    expect(arm?.motion?.rotation?.[0].easing).toBe('linear');
  });

  it('a layer with nothing playable carries no motion at all', () => {
    const read = normalizeAnimation({
      step: 1,
      layers: [{ id: 'l', cels: [{ id: 'c', at: 0, strokes: [] }], motion: { position: [], rotation: 'none' } }],
    });
    expect(read?.layers[0].motion).toBeUndefined();
    // And a layer cannot be its own parent.
    const self = normalizeAnimation({ step: 1, layers: [{ id: 'l', parentId: 'l', cels: [] }] });
    expect(self?.layers[0].parentId).toBeUndefined();
  });
});

describe('shapes dragged out', () => {
  const pt = (points: number[], index: number) => ({ x: points[index * 3], y: points[index * 3 + 1], p: points[index * 3 + 2] });
  const from = { x: 0.2, y: 0.3 };
  const to = { x: 0.6, y: 0.7 };

  it('a line is its two ends, at full pressure so it draws evenly', () => {
    const points = shapePoints({ kind: 'line', from, to });
    expect(points).toHaveLength(6);
    expect(pt(points, 0)).toEqual({ x: 0.2, y: 0.3, p: 1 });
    expect(pt(points, 1)).toEqual({ x: 0.6, y: 0.7, p: 1 });
  });

  it('a rectangle closes, or its last side would be missing', () => {
    const points = shapePoints({ kind: 'rectangle', from, to });
    expect(points).toHaveLength(15);
    expect(pt(points, 0)).toEqual(pt(points, 4));
    // Every corner, whichever way the drag went.
    const corners = [0, 1, 2, 3].map((index) => pt(points, index));
    expect(new Set(corners.map((c) => `${c.x},${c.y}`)).size).toBe(4);
  });

  it('a rectangle is the same however the drag runs', () => {
    const forwards = shapePoints({ kind: 'rectangle', from, to });
    const backwards = shapePoints({ kind: 'rectangle', from: to, to: from });
    expect(new Set(forwards).size).toBe(new Set(backwards).size);
    expect(Math.min(...forwards.filter((_, i) => i % 3 === 0))).toBeCloseTo(0.2);
  });

  it('an ellipse is round the middle of the drag and closes on itself', () => {
    const points = shapePoints({ kind: 'ellipse', from, to });
    expect(pt(points, 0).x).toBeCloseTo(pt(points, points.length / 3 - 1).x);
    expect(pt(points, 0).y).toBeCloseTo(pt(points, points.length / 3 - 1).y);
    const xs = points.filter((_, i) => i % 3 === 0);
    const ys = points.filter((_, i) => i % 3 === 1);
    // It fills the drag exactly: left to right, top to bottom.
    expect(Math.min(...xs)).toBeCloseTo(0.2);
    expect(Math.max(...xs)).toBeCloseTo(0.6);
    expect(Math.min(...ys)).toBeCloseTo(0.3);
    expect(Math.max(...ys)).toBeCloseTo(0.7);
  });

  it('a polygon has the sides asked for, and points upwards', () => {
    for (const sides of [3, 5, 8]) {
      const points = shapePoints({ kind: 'polygon', from, to, sides });
      // One point per side, plus the first again to close it.
      expect(points.length / 3).toBe(sides + 1);
      expect(pt(points, 0).x).toBeCloseTo(0.4);
      expect(pt(points, 0).y).toBeCloseTo(0.3);
    }
  });

  it('a polygon refuses a side count that is not a polygon', () => {
    expect(shapePoints({ kind: 'polygon', from, to, sides: 1 }).length / 3).toBe(MIN_SIDES + 1);
    expect(shapePoints({ kind: 'polygon', from, to, sides: 99 }).length / 3).toBe(MAX_SIDES + 1);
  });

  it('Shift squares a rectangle and circles an ellipse', () => {
    const points = shapePoints({ kind: 'rectangle', from: { x: 0.2, y: 0.2 }, to: { x: 0.8, y: 0.3 }, even: true });
    const xs = points.filter((_, i) => i % 3 === 0);
    const ys = points.filter((_, i) => i % 3 === 1);
    // Measured from the LONGER side, so the shape follows the hand.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(0.6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(0.6);
  });

  it('Shift holds a line to a right angle, along whichever way it went further', () => {
    const across = shapePoints({ kind: 'line', from: { x: 0.2, y: 0.2 }, to: { x: 0.8, y: 0.25 }, even: true });
    expect(pt(across, 1).y).toBeCloseTo(0.2);
    const down = shapePoints({ kind: 'line', from: { x: 0.2, y: 0.2 }, to: { x: 0.25, y: 0.8 }, even: true });
    expect(pt(down, 1).x).toBeCloseTo(0.2);
  });

  it('a shape becomes an ordinary stroke, which is what makes everything else work on it', () => {
    const stroke = shapeStroke({ kind: 'ellipse', from, to }, { brush: 'pencil', color: '#ff0000', size: 0.01, opacity: 1 });
    expect(stroke.id).toBeTruthy();
    expect(stroke.color).toBe('#ff0000');
    // And it survives a save and a load like any other stroke.
    const read = normalizeAnimation({
      step: 1,
      layers: [{ id: 'l', cels: [{ id: 'c', at: 0, strokes: [JSON.parse(JSON.stringify(stroke))] }] }],
    });
    expect(read?.layers[0].cels[0].strokes[0].points).toEqual(stroke.points);
  });

  it('ignores a slip of the hand that is not really a drag', () => {
    expect(isRealDrag({ x: 0.5, y: 0.5 }, { x: 0.5006, y: 0.5 })).toBe(false);
    expect(isRealDrag({ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.5 })).toBe(true);
  });
});

describe('in-betweens', () => {
  const line = (id: string, x1: number, y1: number, x2: number, y2: number): Stroke => ({
    ...stroke(id),
    points: [x1, y1, 1, x2, y2, 1],
  });
  const withCels = (cels: { at: number; strokes: Stroke[] }[]): AnimationLayer => ({
    id: 'l',
    name: 'L',
    visible: true,
    opacity: 1,
    cels: cels.map((cel) => ({ id: `c${cel.at}`, at: cel.at, strokes: cel.strokes })),
  });

  it('fills the gap with one drawing per exposure', () => {
    const l = withCels([
      { at: 0, strokes: [line('a', 0.1, 0.5, 0.3, 0.5)] },
      { at: 5, strokes: [line('b', 0.7, 0.5, 0.9, 0.5)] },
    ]);
    const plan = planTween(l, 0, 5);
    expect(typeof plan).not.toBe('string');
    const cels = (plan as { cels: AnimationCel[] }).cels;
    expect(cels.map((cel) => cel.at)).toEqual([1, 2, 3, 4]);
    expect(cels.every((cel) => cel.strokes.length === 1)).toBe(true);
  });

  it('puts the halfway drawing halfway', () => {
    const l = withCels([
      { at: 0, strokes: [line('a', 0, 0.5, 0.2, 0.5)] },
      { at: 2, strokes: [line('b', 0.8, 0.5, 1, 0.5)] },
    ]);
    const cels = (planTween(l, 0, 2) as { cels: AnimationCel[] }).cels;
    expect(cels).toHaveLength(1);
    const points = cels[0].strokes[0].points;
    // The first end goes 0 -> 0.8, so halfway is 0.4.
    expect(points[0]).toBeCloseTo(0.4, 2);
    expect(points[points.length - 3]).toBeCloseTo(0.6, 2);
  });

  it('eases with the app’s own curves, so a run can start and stop gently', () => {
    const l = withCels([
      { at: 0, strokes: [line('a', 0, 0.5, 0.1, 0.5)] },
      { at: 4, strokes: [line('b', 0.9, 0.5, 1, 0.5)] },
    ]);
    const straight = (planTween(l, 0, 4, 'linear') as { cels: AnimationCel[] }).cels;
    const eased = (planTween(l, 0, 4, 'easeInOut') as { cels: AnimationCel[] }).cels;
    // The first in-between of an eased run has moved LESS than a straight one.
    expect(eased[0].strokes[0].points[0]).toBeLessThan(straight[0].strokes[0].points[0]);
    // And they meet in the middle.
    expect(eased[1].strokes[0].points[0]).toBeCloseTo(straight[1].strokes[0].points[0], 2);
  });

  it('refuses two drawings that do not correspond, rather than smear them', () => {
    const l = withCels([
      { at: 0, strokes: [line('a', 0, 0, 0.2, 0.2)] },
      { at: 4, strokes: [line('b', 0.5, 0.5, 0.7, 0.7), line('c', 0.1, 0.1, 0.3, 0.3)] },
    ]);
    expect(planTween(l, 0, 4)).toBe('differentStrokes');
  });

  it('refuses when there is nothing to tween between', () => {
    const l = withCels([{ at: 0, strokes: [line('a', 0, 0, 1, 1)] }]);
    expect(planTween(l, 0, 4)).toBe('noEnd');
    expect(planTween(l, 3, 9)).toBe('noStart');
    const touching = withCels([
      { at: 0, strokes: [line('a', 0, 0, 1, 1)] },
      { at: 1, strokes: [line('b', 0, 0, 1, 1)] },
    ]);
    // Nothing between two drawings that are side by side.
    expect(planTween(touching, 0, 1)).toBe('noGap');
  });

  it('refuses a gap so long it is a flip-book, not a tween', () => {
    const l = withCels([
      { at: 0, strokes: [line('a', 0, 0, 1, 1)] },
      { at: 200, strokes: [line('b', 0, 0, 1, 1)] },
    ]);
    expect(planTween(l, 0, 200)).toBe('tooMany');
  });

  it('refuses two empty drawings instead of making empty ones', () => {
    const l = withCels([{ at: 0, strokes: [] }, { at: 4, strokes: [] }]);
    expect(planTween(l, 0, 4)).toBe('differentStrokes');
  });

  it('pairs strokes by where they sit, not by the order they were drawn', () => {
    // Drawn body-then-arm in one, arm-then-body in the other. Pairing by index
    // would cross them over and the tween would be a mess.
    const l = withCels([
      { at: 0, strokes: [line('body', 0.1, 0.1, 0.2, 0.1), line('arm', 0.8, 0.8, 0.9, 0.8)] },
      { at: 2, strokes: [line('arm2', 0.82, 0.82, 0.92, 0.82), line('body2', 0.12, 0.12, 0.22, 0.12)] },
    ]);
    const cels = (planTween(l, 0, 2) as { cels: AnimationCel[] }).cels;
    const xs = cels[0].strokes.map((s) => s.points[0]).sort((a, b) => a - b);
    // Each stroke moved a little way, not across the frame to the other one.
    expect(xs[0]).toBeGreaterThan(0.09);
    expect(xs[0]).toBeLessThan(0.14);
    expect(xs[1]).toBeGreaterThan(0.79);
    expect(xs[1]).toBeLessThan(0.84);
  });

  it('resamples two strokes of different lengths onto the same count', () => {
    const short = line('s', 0, 0, 1, 0);
    const long: Stroke = { ...stroke('l'), points: [0, 0, 1, 0.25, 0, 1, 0.5, 0, 1, 0.75, 0, 1, 1, 0, 1] };
    expect(resample(short).length).toBe(resample(long).length);
    // Evenly along: the middle sample of a straight line is its middle.
    const mid = resample(short);
    expect(mid[Math.floor(mid.length / 6) * 3]).toBeCloseTo(0.5, 1);
  });

  it('handles a dot and a stroke that went nowhere without dividing by zero', () => {
    const dot: Stroke = { ...stroke('d'), points: [0.5, 0.5, 1] };
    const still: Stroke = { ...stroke('n'), points: [0.3, 0.3, 1, 0.3, 0.3, 1] };
    expect(resample(dot).every((value) => Number.isFinite(value))).toBe(true);
    expect(resample(still).every((value) => Number.isFinite(value))).toBe(true);
    const blended = blendStroke(dot, still, 0.5);
    expect(blended.points.every((value) => Number.isFinite(value))).toBe(true);
    expect(blended.points[0]).toBeCloseTo(0.4, 2);
  });

  it('keeps the colour it started in rather than inventing a muddy third', () => {
    const from: Stroke = { ...line('a', 0, 0, 1, 1), color: '#ff0000' };
    const to: Stroke = { ...line('b', 0, 0, 1, 1), color: '#0000ff' };
    expect(blendStroke(from, to, 0.5).color).toBe('#ff0000');
  });

  it('says whether a tween is possible from here, for the button', () => {
    const good = withCels([
      { at: 0, strokes: [line('a', 0, 0, 1, 1)] },
      { at: 4, strokes: [line('b', 0.5, 0.5, 1, 1)] },
    ]);
    expect(canTween(good, 0)).toBe(true);
    // From the last drawing there is nowhere to tween to.
    expect(canTween(good, 4)).toBe(false);
    expect(canTween(undefined, 0)).toBe(false);
    expect(nextCelAfter(good, 0)).toBe(4);
    expect(nextCelAfter(good, 4)).toBeNull();
  });
});

describe('Lottie out', () => {
  const line = (id: string, x: number, colour = '#ff8800'): Stroke => ({
    ...stroke(id),
    color: colour,
    size: 0.01,
    points: [x, 0.4, 1, x + 0.1, 0.4, 1, x + 0.1, 0.6, 1],
  });
  const withCels = (cels: { at: number; strokes: Stroke[] }[], over: Partial<AnimationLayer> = {}): AnimationLayer => ({
    id: 'l',
    name: 'Layer 1',
    visible: true,
    opacity: 1,
    cels: cels.map((cel) => ({ id: `c${cel.at}`, at: cel.at, strokes: cel.strokes })),
    ...over,
  });
  const clipOf = (durationFrames = 24) => ({ durationFrames, name: 'Anim' });
  const parse = (anim: DrawnAnimation, duration = 24) => JSON.parse(toLottie(anim, clipOf(duration), 1920, 1080, 24).json);

  it('writes a document a player can read: rate, length, size, layers', () => {
    const doc = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }])], 2));
    expect(doc.fr).toBe(24);
    expect(doc.ip).toBe(0);
    expect(doc.op).toBe(24);
    expect(doc.w).toBe(1920);
    expect(doc.h).toBe(1080);
    expect(doc.v).toMatch(/^\d+\./);
    expect(Array.isArray(doc.layers)).toBe(true);
  });

  it('turns every drawing into a shape layer shown for exactly its hold', () => {
    // On twos: the drawing at exposure 0 runs to exposure 3, which is frame 6.
    const doc = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }, { at: 3, strokes: [line('b', 0.5)] }])], 2));
    expect(doc.layers).toHaveLength(2);
    const [first, second] = [...doc.layers].sort((a: { ip: number }, b: { ip: number }) => a.ip - b.ip);
    expect(first.ty).toBe(4);
    expect(first.ip).toBe(0);
    expect(first.op).toBe(6);
    expect(second.ip).toBe(6);
  });

  it('never runs a drawing past the end of the clip', () => {
    const doc = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }])], 2), 5);
    expect(Math.max(...doc.layers.map((l: { op: number }) => l.op))).toBeLessThanOrEqual(5);
  });

  it('writes the points as pixels, keeping the drawing where it was', () => {
    const doc = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }])], 1));
    const path = doc.layers[0].shapes[0].it[0].ks.k;
    expect(path.v[0]).toEqual([0.1 * 1920, 0.4 * 1080]);
    expect(path.v).toHaveLength(3);
  });

  it('closes a shape that ends where it began, and leaves an open line open', () => {
    const square: Stroke = { ...stroke('sq'), points: shapePoints({ kind: 'rectangle', from: { x: 0.2, y: 0.2 }, to: { x: 0.6, y: 0.6 } }) };
    const closed = parse(anim([withCels([{ at: 0, strokes: [square] }])], 1));
    expect(closed.layers[0].shapes[0].it[0].ks.k.c).toBe(true);
    const open = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }])], 1));
    expect(open.layers[0].shapes[0].it[0].ks.k.c).toBe(false);
  });

  it('puts the style after the path, because Lottie paints what comes before it', () => {
    const doc = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }])], 1));
    const group = doc.layers[0].shapes[0].it;
    expect(group[0].ty).toBe('sh');
    expect(group[1].ty).toBe('st');
    // #ff8800 as a 0..1 triple, with full alpha.
    expect(group[1].c.k[0]).toBeCloseTo(1, 2);
    expect(group[1].c.k[1]).toBeCloseTo(0.533, 2);
    expect(group[1].c.k[2]).toBeCloseTo(0, 2);
    expect(group[1].c.k[3]).toBe(1);
    // Width in pixels of the shorter side, which is how a stroke stores it.
    expect(group[1].w.k).toBeCloseTo(0.01 * 1080, 1);
  });

  it('reverses the shapes, since Lottie draws a group back to front', () => {
    const doc = parse(anim([withCels([{ at: 0, strokes: [line('first', 0.1), line('second', 0.5)] }])], 1));
    const names = doc.layers[0].shapes.map((shape: { nm: string }) => shape.nm);
    // Drawn first must end up LAST, or the export comes out inside out.
    expect(names).toEqual(['second', 'first']);
  });

  it('leaves out the eraser and says how many it dropped', () => {
    const eraser: Stroke = { ...line('rub', 0.3), brush: 'eraser' };
    const made = toLottie(anim([withCels([{ at: 0, strokes: [line('a', 0.1), eraser] }])], 1), clipOf(), 1920, 1080, 24);
    expect(made.dropped).toBe(1);
    const doc = JSON.parse(made.json);
    expect(doc.layers[0].shapes).toHaveLength(1);
  });

  it('leaves out a hidden layer and a drawing with nothing on it', () => {
    const hidden = parse(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }], { visible: false })], 1));
    expect(hidden.layers).toHaveLength(0);
    const blank = parse(anim([withCels([{ at: 0, strokes: [] }])], 1));
    expect(blank.layers).toHaveLength(0);
  });

  it('carries a moved layer’s place onto the layer it writes', () => {
    const moved = withCels([{ at: 0, strokes: [line('a', 0.1)] }], {
      motion: { position: [{ id: 'k', frame: 0, value: { x: 0.25, y: 0 }, easing: 'linear' }], rotation: [{ id: 'r', frame: 0, value: 30, easing: 'linear' }] },
    });
    const doc = parse(anim([moved], 1));
    expect(doc.layers[0].ks.p.k[0]).toBeCloseTo(0.25 * 1920 + 960, 1);
    expect(doc.layers[0].ks.r.k).toBe(30);
  });

  it('says when there is nothing worth exporting', () => {
    expect(hasDrawings(undefined)).toBe(false);
    expect(hasDrawings(anim([withCels([{ at: 0, strokes: [] }])], 1))).toBe(false);
    const onlyEraser: Stroke = { ...line('rub', 0.3), brush: 'eraser' };
    expect(hasDrawings(anim([withCels([{ at: 0, strokes: [onlyEraser] }])], 1))).toBe(false);
    expect(hasDrawings(anim([withCels([{ at: 0, strokes: [line('a', 0.1)] }])], 1))).toBe(true);
  });

  it('reads a colour, and falls back to white on one it cannot', () => {
    expect(toRgb('#ffffff')).toEqual([1, 1, 1]);
    expect(toRgb('#000000')).toEqual([0, 0, 0]);
    const orange = toRgb('#ff8800');
    expect(orange[0]).toBeCloseTo(1, 2);
    expect(orange[1]).toBeCloseTo(0.533, 2);
    expect(toRgb('rubbish')).toEqual([1, 1, 1]);
  });

  it('reads back as valid JSON whatever is in a drawing', () => {
    const odd: Stroke = { ...line('odd', 0.1), color: 'not a colour' as string };
    const made = toLottie(anim([withCels([{ at: 0, strokes: [odd] }])], 1), clipOf(), 1920, 1080, 24);
    expect(() => JSON.parse(made.json)).not.toThrow();
    // A colour it cannot read becomes white rather than breaking the file.
    expect(JSON.parse(made.json).layers[0].shapes[0].it[1].c.k.slice(0, 3)).toEqual([1, 1, 1]);
  });
});

describe('Lottie in, and the round trip', () => {
  const line = (id: string, x: number, colour = '#ff8800'): Stroke => ({
    ...stroke(id),
    color: colour,
    size: 0.01,
    points: [x, 0.4, 1, x + 0.1, 0.4, 1, x + 0.1, 0.6, 1],
  });
  const layerOf = (cels: { at: number; strokes: Stroke[] }[], over: Partial<AnimationLayer> = {}): AnimationLayer => ({
    id: 'l',
    name: 'Arm',
    visible: true,
    opacity: 1,
    cels: cels.map((cel) => ({ id: `c${cel.at}`, at: cel.at, strokes: cel.strokes })),
    ...over,
  });
  const exported = (layers: AnimationLayer[], duration = 24) =>
    toLottie(anim(layers, 1), { durationFrames: duration, name: 'Anim' }, 1920, 1080, 24);

  it('refuses what is not a Lottie file, and says which', () => {
    expect(fromLottie('not json at all')).toBe('notJson');
    expect(fromLottie('{"hello":1}')).toBe('notLottie');
    // Every layer an image or some text: nothing this can draw.
    expect(fromLottie(JSON.stringify({ w: 100, h: 100, fr: 24, op: 10, layers: [{ ty: 2 }, { ty: 5 }] }))).toBe('nothingDrawable');
  });

  it('counts the layers it had to leave behind', () => {
    const doc = JSON.parse(exported([layerOf([{ at: 0, strokes: [line('a', 0.1)] }])], 12).json);
    doc.layers.push({ ty: 2, nm: 'a picture' }, { ty: 5, nm: 'some type' });
    const read = fromLottie(JSON.stringify(doc));
    expect(typeof read).not.toBe('string');
    expect((read as LottieImport).skipped).toBe(2);
  });

  it('names what it left behind, by kind', () => {
    const doc = JSON.parse(exported([layerOf([{ at: 0, strokes: [line('a', 0.1)] }])], 12).json);
    doc.layers.push({ ty: 2, nm: 'a picture' }, { ty: 2, nm: 'another' }, { ty: 5, nm: 'some type' }, { ty: 3, nm: 'a null' });
    const read = fromLottie(JSON.stringify(doc)) as LottieImport;
    // A null layer holds nothing by design, so it is not a loss.
    expect(read.skipped).toBe(3);
    expect(read.left).toEqual({ images: 2, text: 1, other: 0 });
  });

  /* The primitives, the transforms and the precomps ---------------------- */

  /** A Lottie document around one shape layer. */
  const withShapes = (shapes: unknown[], over: Record<string, unknown> = {}) =>
    JSON.stringify({ w: 200, h: 100, fr: 24, op: 48, layers: [{ ty: 4, nm: 'Shapes', ip: 0, shapes, ...over }] });
  const read = (json: string): LottieImport => {
    const out = fromLottie(json);
    if (typeof out === 'string') throw new Error(`refused: ${out}`);
    return out;
  };
  /** One stroke's points as x,y pairs in fractions of the frame. */
  const pairs = (stroke: Stroke): Array<[number, number]> => {
    const out: Array<[number, number]> = [];
    for (let index = 0; index < stroke.points.length; index += 3) out.push([stroke.points[index], stroke.points[index + 1]]);
    return out;
  };
  const only = (json: string): Stroke => read(json).anim.layers[0].cels[0].strokes[0];

  it('reads a rectangle primitive as the closed rectangle it is, around its centre', () => {
    // Lottie's `rc` is a CENTRE and a size, not two corners: read as corners
    // it would land half a shape away from where the file puts it.
    const stroke = only(withShapes([{ ty: 'rc', p: { a: 0, k: [100, 50] }, s: { a: 0, k: [40, 20] } }]));
    const corners = pairs(stroke);
    expect(corners).toHaveLength(5);
    // 200x100 frame: x 80..120 is 0.4..0.6, y 40..60 is 0.4..0.6.
    expect(corners[0]).toEqual([0.4, 0.4]);
    expect(corners[2]).toEqual([0.6, 0.6]);
    // Closed: back where it began, or the last side is missing.
    expect(corners[4]).toEqual(corners[0]);
  });

  it('reads an ellipse primitive as a closed curve of its radii', () => {
    const stroke = only(withShapes([{ ty: 'el', p: { a: 0, k: [100, 50] }, s: { a: 0, k: [100, 50] } }]));
    const points = pairs(stroke);
    expect(points.length).toBeGreaterThan(32);
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    // Radii 50 and 25 of a 200x100 frame: a quarter of the width either side
    // of the middle, a quarter of the height.
    expect(Math.min(...xs)).toBeCloseTo(0.25, 2);
    expect(Math.max(...xs)).toBeCloseTo(0.75, 2);
    expect(Math.min(...ys)).toBeCloseTo(0.25, 2);
    expect(Math.max(...ys)).toBeCloseTo(0.75, 2);
    expect(points[points.length - 1][0]).toBeCloseTo(points[0][0], 5);
  });

  it('reads a polygon and a star, with the right number of corners', () => {
    const polygon = only(withShapes([{ ty: 'sr', sy: 2, p: { a: 0, k: [100, 50] }, pt: { a: 0, k: 6 }, or: { a: 0, k: 20 }, r: { a: 0, k: 0 } }]));
    // Six corners, and back to the first.
    expect(pairs(polygon)).toHaveLength(7);
    const star = only(withShapes([{ ty: 'sr', sy: 1, p: { a: 0, k: [100, 50] }, pt: { a: 0, k: 5 }, or: { a: 0, k: 20 }, ir: { a: 0, k: 8 }, r: { a: 0, k: 0 } }]));
    // A five-pointed star alternates out and in: ten corners.
    expect(pairs(star)).toHaveLength(11);
  });

  it('puts a shape where the layer transform puts it, not at the origin', () => {
    const shapes = [{ ty: 'rc', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [40, 20] } }];
    // The same rectangle, drawn around the origin, moved to the frame's middle
    // by its layer. Ignoring this is what used to pile every shape into the
    // top-left corner.
    const stroke = only(withShapes(shapes, { ks: { p: { a: 0, k: [100, 50] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 } } }));
    const corners = pairs(stroke);
    expect(corners[0]).toEqual([0.4, 0.4]);
    expect(corners[2]).toEqual([0.6, 0.6]);
  });

  it('applies a group transform under the layer transform, and scales the line with it', () => {
    const inner = [
      { ty: 'rc', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 20] } },
      { ty: 'st', c: { a: 0, k: [1, 0, 0] }, w: { a: 0, k: 10 }, o: { a: 0, k: 100 } },
      { ty: 'tr', p: { a: 0, k: [100, 50] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [200, 200] }, r: { a: 0, k: 0 } },
    ];
    const stroke = only(withShapes([{ ty: 'gr', it: inner }]));
    const corners = pairs(stroke);
    // 20 wide, doubled by the group, around the middle: x 80..120 of 200.
    expect(corners[0][0]).toBeCloseTo(0.4, 5);
    expect(corners[2][0]).toBeCloseTo(0.6, 5);
    // A doubled group doubles the line's weight too: 20 px of a 100-px side.
    expect(stroke.size).toBeCloseTo(20 / 100, 5);
    expect(stroke.color).toBe('#ff0000');
  });

  it('rotates a shape by the layer transform', () => {
    const shapes = [{ ty: 'sh', ks: { a: 0, k: { v: [[20, 0]], c: false } } }];
    const stroke = only(
      withShapes(shapes, { ks: { p: { a: 0, k: [100, 50] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 90 } } }),
    );
    // A point 20 to the right, turned a quarter turn, is 20 BELOW the middle:
    // 100,70 of a 200x100 frame.
    const [point] = pairs(stroke);
    expect(point[0]).toBeCloseTo(0.5, 5);
    expect(point[1]).toBeCloseTo(0.7, 5);
  });

  it('takes a shape with only a fill, in the fill’s own colour', () => {
    const stroke = only(
      withShapes([
        { ty: 'el', p: { a: 0, k: [100, 50] }, s: { a: 0, k: [40, 40] } },
        { ty: 'fl', c: { a: 0, k: [0, 0.5019607843, 1] }, o: { a: 0, k: 80 } },
      ]),
    );
    // A filled circle used to come in as a white ring: the shape was there and
    // the colour was invented.
    expect(stroke.color).toBe('#0080ff');
    expect(stroke.opacity).toBeCloseTo(0.8, 2);
  });

  it('walks into a precomposition and keeps the layer that holds it in place', () => {
    const json = JSON.stringify({
      w: 200,
      h: 100,
      fr: 24,
      op: 48,
      assets: [{ id: 'comp-1', layers: [{ ty: 4, nm: 'Inside', ip: 0, shapes: [{ ty: 'rc', p: { a: 0, k: [0, 0] }, s: { a: 0, k: [40, 20] } }] }] }],
      layers: [{ ty: 0, nm: 'Holder', refId: 'comp-1', ip: 0, ks: { p: { a: 0, k: [100, 50] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 } } }],
    });
    const out = read(json);
    expect(out.skipped).toBe(0);
    expect(out.anim.layers).toHaveLength(1);
    // Named for where it came from, so the structure of the file is not lost.
    expect(out.anim.layers[0].name).toBe('Holder / Inside');
    const corners = pairs(out.anim.layers[0].cels[0].strokes[0]);
    expect(corners[0]).toEqual([0.4, 0.4]);
    expect(corners[2]).toEqual([0.6, 0.6]);
  });

  it('does not loop for ever on a composition that holds itself', () => {
    const json = JSON.stringify({
      w: 200,
      h: 100,
      fr: 24,
      op: 48,
      assets: [{ id: 'loop', layers: [{ ty: 0, nm: 'again', refId: 'loop', ip: 0 }, { ty: 4, nm: 'Inside', ip: 0, shapes: [{ ty: 'rc', p: { a: 0, k: [100, 50] }, s: { a: 0, k: [40, 20] } }] }] }],
      layers: [{ ty: 0, nm: 'Holder', refId: 'loop', ip: 0 }],
    });
    const out = read(json);
    // It stops, and says that something was left: the ring itself.
    expect(out.anim.layers.length).toBeGreaterThan(0);
    expect(out.left.other).toBeGreaterThan(0);
  });

  it('reads a solid layer as a rectangle in its own colour', () => {
    const json = JSON.stringify({
      w: 200,
      h: 100,
      fr: 24,
      op: 48,
      layers: [{ ty: 1, nm: 'Background', ip: 0, sw: 200, sh: 100, sc: '#112233', ks: { p: { a: 0, k: [0, 0] }, a: { a: 0, k: [0, 0] }, s: { a: 0, k: [100, 100] }, r: { a: 0, k: 0 } } }],
    });
    const out = read(json);
    const stroke = out.anim.layers[0].cels[0].strokes[0];
    expect(stroke.color).toBe('#112233');
    // The whole frame.
    expect(pairs(stroke)[2]).toEqual([1, 1]);
  });

  it('comes back from its own export with the drawing in the same place', () => {
    const original = anim([layerOf([{ at: 0, strokes: [line('a', 0.15)] }])], 1);
    const made = toLottie(original, { durationFrames: 24, name: 'Anim' }, 1920, 1080, 24);
    const read = fromLottie(made.json) as LottieImport;
    expect(typeof read).not.toBe('string');
    expect(read.frames).toBe(24);
    expect(read.fps).toBe(24);

    const before = original.layers[0].cels[0].strokes[0];
    const after = read.anim.layers[0].cels[0].strokes[0];
    expect(after.points).toHaveLength(before.points.length);
    // Out through pixels and back: the same place, to the pixel.
    for (let index = 0; index < before.points.length; index += 3) {
      expect(after.points[index]).toBeCloseTo(before.points[index], 3);
      expect(after.points[index + 1]).toBeCloseTo(before.points[index + 1], 3);
    }
    expect(after.color).toBe('#ff8800');
    expect(after.size).toBeCloseTo(before.size, 3);
  });

  it('keeps the order the strokes were drawn in, both ways', () => {
    // The export reverses a group, because Lottie draws back to front; the
    // import reverses it back. Had either forgotten, a drawing would return
    // inside out - which is the usual way a Lottie round trip goes wrong.
    const original = [layerOf([{ at: 0, strokes: [line('under', 0.1, '#ff0000'), line('over', 0.5, '#0000ff')] }])];
    const read = fromLottie(exported(original, 12).json) as LottieImport;
    expect(read.anim.layers[0].cels[0].strokes.map((one) => one.color)).toEqual(['#ff0000', '#0000ff']);
  });

  it('keeps the bottom layer at the bottom through the round trip', () => {
    const bottom = layerOf([{ at: 0, strokes: [line('b', 0.1, '#ff0000')] }], { id: 'bottom', name: 'Bottom' });
    const top = layerOf([{ at: 0, strokes: [line('t', 0.5, '#00ff00')] }], { id: 'top', name: 'Top' });
    const read = fromLottie(exported([bottom, top], 12).json) as LottieImport;
    // The export names each exposure separately - "Bottom 1" - because every
    // drawing becomes a Lottie layer of its own and they cannot share a name.
    // The import leaves the name alone: a foreign layer may genuinely be
    // called "Walk 1", and stripping a number off it would be a guess.
    expect(read.anim.layers.map((one) => one.name)).toEqual(['Bottom 1', 'Top 1']);
    // What matters is the ORDER: bottom still at the bottom.
    expect(read.anim.layers[0].cels[0].strokes[0].color).toBe('#ff0000');
    expect(read.anim.layers[1].cels[0].strokes[0].color).toBe('#00ff00');
  });

  it('reads a closed shape back as closed', () => {
    const square: Stroke = { ...stroke('sq'), points: shapePoints({ kind: 'rectangle', from: { x: 0.2, y: 0.2 }, to: { x: 0.6, y: 0.6 } }) };
    const read = fromLottie(exported([layerOf([{ at: 0, strokes: [square] }])], 12).json) as LottieImport;
    const points = read.anim.layers[0].cels[0].strokes[0].points;
    expect(points[0]).toBeCloseTo(points[points.length - 3], 3);
    expect(points[1]).toBeCloseTo(points[points.length - 2], 3);
  });

  it('reads a file from somewhere else: a bare path with no style', () => {
    const foreign = {
      v: '5.5.0',
      fr: 30,
      ip: 0,
      op: 60,
      w: 800,
      h: 600,
      layers: [
        {
          ty: 4,
          nm: 'Another tool',
          ip: 0,
          op: 60,
          shapes: [{ ty: 'sh', ks: { a: 0, k: { v: [[0, 0], [400, 300], [800, 600]], c: false } } }],
        },
      ],
    };
    const read = fromLottie(JSON.stringify(foreign)) as LottieImport;
    expect(typeof read).not.toBe('string');
    expect(read.fps).toBe(30);
    const points = read.anim.layers[0].cels[0].strokes[0].points;
    // Pixels into fractions of that file's own frame, not of ours.
    expect(points[0]).toBeCloseTo(0, 3);
    expect(points[3]).toBeCloseTo(0.5, 3);
    expect(points[4]).toBeCloseTo(0.5, 3);
    // No style on it: drawn plainly rather than invisibly.
    expect(read.anim.layers[0].cels[0].strokes[0].color).toBe('#ffffff');
  });

  it('takes the first value of an animated path rather than dropping it', () => {
    const animated = {
      fr: 24,
      op: 24,
      w: 100,
      h: 100,
      layers: [
        {
          ty: 4,
          ip: 0,
          shapes: [{ ty: 'sh', ks: { a: 1, k: [{ t: 0, s: { v: [[0, 0], [50, 50]], c: false } }, { t: 12, s: { v: [[100, 100], [50, 50]], c: false } }] } }],
        },
      ],
    };
    const read = fromLottie(JSON.stringify(animated)) as LottieImport;
    expect(typeof read).not.toBe('string');
    expect(read.anim.layers[0].cels[0].strokes[0].points[0]).toBeCloseTo(0, 3);
  });

  it('reads a colour back from Lottie’s triple', () => {
    expect(fromRgb([1, 1, 1])).toBe('#ffffff');
    expect(fromRgb([0, 0, 0])).toBe('#000000');
    expect(fromRgb([1, 0.533, 0])).toBe('#ff8800');
    // Nonsense in, something drawable out.
    expect(fromRgb([Number.NaN, 2, -1])).toBe('#ffff00');
  });

  it('what comes back is an ordinary animation, editable like any other', () => {
    const read = fromLottie(exported([layerOf([{ at: 0, strokes: [line('a', 0.1)] }])], 12).json) as LottieImport;
    // It survives being saved and loaded as a project, which is the real test
    // of whether it is a first-class animation or a special case.
    const normalized = normalizeAnimation(JSON.parse(JSON.stringify(read.anim)));
    expect(normalized?.layers[0].cels[0].strokes).toHaveLength(1);
    expect(strokeCount(normalized as DrawnAnimation)).toBe(1);
  });
});
