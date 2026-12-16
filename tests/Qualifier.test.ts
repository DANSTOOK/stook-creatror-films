import { describe, expect, it } from 'vitest';
import { gradePixel, hueDistance, neutralQualifier, normalizeGrading, normalizeQualifier, qualifierActive, qualifierMask } from '../src/renderer/color/grade';
import type { HslQualifier } from '@shared/types';

/**
 * The HSL qualifier: where a grade lands.
 *
 * This is the reference (color/grade.ts) the GPU is held to; the shader
 * itself is checked against these same numbers in tests/ui/qualifier.mjs,
 * which reads real pixels off the viewer.
 */

const RED: [number, number, number] = [0.8, 0.1, 0.1];
const BLUE: [number, number, number] = [0.1, 0.1, 0.8];
const GREY: [number, number, number] = [0.45, 0.45, 0.45];

/** A qualifier on red: hue 0, a narrow band, anything with colour in it. */
function onRed(over: Partial<HslQualifier> = {}): HslQualifier {
  return { ...neutralQualifier(), enabled: true, hue: 0, hueWidth: 0.08, satLow: 0.2, satHigh: 1, softness: 0.1, ...over };
}

describe('the qualifier matte', () => {
  it('takes the hue it is pointed at and leaves the others', () => {
    const red = onRed();
    expect(qualifierMask(...RED, red)).toBeCloseTo(1, 3);
    expect(qualifierMask(...BLUE, red)).toBe(0);
  });

  it('leaves grey alone, because the hue of a grey is noise', () => {
    expect(qualifierMask(...GREY, onRed())).toBe(0);
    // Unless the hue band is opened all the way, which is how a grey is keyed.
    expect(qualifierMask(...GREY, onRed({ hueWidth: 0.5, satLow: 0 }))).toBeCloseTo(1, 3);
  });

  it('measures hue the short way round the circle', () => {
    expect(hueDistance(0.02, 0.98)).toBeCloseTo(0.04, 6);
    expect(hueDistance(0.98, 0.02)).toBeCloseTo(0.04, 6);
    expect(hueDistance(0.1, 0.6)).toBeCloseTo(0.5, 6);
    // So a band around red takes a red that sits just the other side of 0.
    const justUnder: [number, number, number] = [0.8, 0.1, 0.16];
    expect(qualifierMask(...justUnder, onRed())).toBeGreaterThan(0.9);
  });

  it('fades away outside each edge rather than cutting off', () => {
    // A saturation band of 0.4..1 with a soft edge: 0.4 is in, 0.2 is out,
    // and between them the matte is partial, which is what softness is for.
    const band = onRed({ hueWidth: 0.5, satLow: 0.4, satHigh: 1, softness: 0.3 });
    const half = qualifierMask(0.6, 0.45, 0.45, band);
    expect(half).toBeGreaterThan(0);
    expect(half).toBeLessThan(1);
    const hard = qualifierMask(0.6, 0.45, 0.45, { ...band, softness: 0 });
    expect(hard).toBe(0);
  });

  it('keys brightness alone when the hue is left open', () => {
    const highlights = { ...neutralQualifier(), enabled: true, hueWidth: 0.5, satLow: 0, lumaLow: 0.7, lumaHigh: 1, softness: 0.05 };
    expect(qualifierMask(0.95, 0.95, 0.95, highlights)).toBeCloseTo(1, 3);
    expect(qualifierMask(0.2, 0.2, 0.2, highlights)).toBe(0);
  });

  it('inverts to everything else', () => {
    const red = onRed({ invert: true });
    expect(qualifierMask(...RED, red)).toBeCloseTo(0, 3);
    expect(qualifierMask(...BLUE, red)).toBe(1);
  });
});

describe('what the qualifier does to a graded pixel', () => {
  it('holds the grade back from what it does not take', () => {
    // A grade that takes all the colour out, landing on reds only.
    const graded = normalizeGrading({ enabled: true, saturation: 0, qualifier: onRed() });
    const red = gradePixel(RED, graded);
    const blue = gradePixel(BLUE, graded);
    // The red is grey now: its channels have come together.
    expect(Math.max(...red) - Math.min(...red)).toBeLessThan(0.02);
    // The blue is exactly as it arrived - the grade never reached it.
    expect(blue[0]).toBeCloseTo(BLUE[0], 3);
    expect(blue[2]).toBeCloseTo(BLUE[2], 3);
  });

  it('with the matte shown, puts the matte on screen instead of the picture', () => {
    const graded = normalizeGrading({ enabled: true, saturation: 0, qualifier: onRed({ showMask: true }) });
    const red = gradePixel(RED, graded);
    const blue = gradePixel(BLUE, graded);
    expect(red[0]).toBeCloseTo(1, 2);
    expect(red[0]).toBe(red[1]);
    expect(blue[0]).toBe(0);
  });

  it('is absent from projects saved before it, and reads as off', () => {
    const old = normalizeGrading({ enabled: true, saturation: 0 });
    // Not even added: a grade from before it does not grow a field it never
    // had, so a project saved again is the same shape it was.
    expect('qualifier' in old).toBe(false);
    expect(qualifierActive(old.qualifier)).toBe(false);
    // Which leaves the grade exactly as it was before the qualifier existed.
    const red = gradePixel(RED, old);
    expect(Math.max(...red) - Math.min(...red)).toBeLessThan(0.02);
    expect(normalizeQualifier(undefined)).toEqual(neutralQualifier());
  });

  it('refuses nonsense in a saved file', () => {
    const read = normalizeQualifier({ hue: 3.25, hueWidth: 9, satLow: -2, softness: Number.NaN } as never);
    expect(read.hue).toBeCloseTo(0.25, 6);
    expect(read.hueWidth).toBe(0.5);
    expect(read.satLow).toBe(0);
    expect(read.softness).toBe(0.12);
  });
});
