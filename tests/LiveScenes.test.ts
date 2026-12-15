import { describe, expect, it } from 'vitest';
import { CORNER_SHARE, drawOrder, fitted, makeScene, makeSource, neededCaptures, placementRect, soundsOf } from '../src/renderer/live/model';

/**
 * Scenes and sources for streaming: where each picture goes and what has to
 * be opened to show it.
 *
 * The capturing, the drawing and the sending need a machine with a camera
 * and a network, and they are checked in tests/ui/live.mjs against a real
 * RTMP server. What is checked here is the arithmetic they rest on.
 */

describe('where a picture goes', () => {
  it('fills the frame unless it is put somewhere', () => {
    expect(placementRect('full')).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    expect(placementRect()).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it('puts a corner picture inside the frame, away from the edges', () => {
    for (const place of ['topLeft', 'topRight', 'bottomLeft', 'bottomRight'] as const) {
      const rect = placementRect(place);
      expect(rect.width, place).toBeCloseTo(CORNER_SHARE, 5);
      expect(rect.x, place).toBeGreaterThan(0);
      expect(rect.y, place).toBeGreaterThan(0);
      expect(rect.x + rect.width, place).toBeLessThanOrEqual(1);
      expect(rect.y + rect.height, place).toBeLessThanOrEqual(1);
    }
  });

  it('splits the frame down the middle for the halves', () => {
    expect(placementRect('leftHalf').x).toBe(0);
    expect(placementRect('leftHalf').width).toBe(0.5);
    expect(placementRect('rightHalf').x).toBe(0.5);
  });
});

describe('fitting a picture into its place', () => {
  it('keeps its shape and centres it, rather than stretching it', () => {
    // A 16:9 camera into a square corner of a 1280x720 frame.
    const place = placementRect('topLeft');
    const box = fitted({ width: 1280, height: 720 }, place, 1280, 720);
    expect(box.width / box.height).toBeCloseTo(16 / 9, 2);
    // Inside its place, and centred in it.
    expect(box.x).toBeGreaterThanOrEqual(place.x * 1280 - 0.001);
    expect(box.width).toBeLessThanOrEqual(place.width * 1280 + 0.001);
    const spare = place.height * 720 - box.height;
    expect(box.y - place.y * 720).toBeCloseTo(spare / 2, 5);
  });

  it('fills the frame exactly when the shapes agree', () => {
    const box = fitted({ width: 1920, height: 1080 }, placementRect('full'), 1280, 720);
    expect(box).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  });

  it('gives back the plain box for a picture that has no size yet', () => {
    const box = fitted({ width: 0, height: 0 }, placementRect('full'), 1280, 720);
    expect(box.width).toBe(1280);
  });
});

describe('what a scene draws and hears', () => {
  const scene = () => {
    const made = makeScene('one');
    made.sources = [
      makeSource('screen', { name: 'screen', captureId: 'screen:0' }),
      makeSource('camera', { name: 'cam', placement: 'bottomRight' }),
      makeSource('microphone', { name: 'mic' }),
      makeSource('desktopAudio', { name: 'system' }),
    ];
    return made;
  };

  it('draws the pictures in the order they were added, so the last is on top', () => {
    expect(drawOrder(scene()).map((source) => source.name)).toEqual(['screen', 'cam']);
  });

  it('leaves out what is switched off', () => {
    const one = scene();
    one.sources[1].enabled = false;
    expect(drawOrder(one).map((source) => source.name)).toEqual(['screen']);
    expect(drawOrder(undefined)).toEqual([]);
  });

  it('hears the sounds that are on and not muted', () => {
    const one = scene();
    expect(soundsOf(one).map((source) => source.name)).toEqual(['mic', 'system']);
    one.sources[2].muted = true;
    expect(soundsOf(one).map((source) => source.name)).toEqual(['system']);
  });
});

describe('what has to be opened', () => {
  it('opens one capture for a screen used in two scenes, not two', () => {
    const first = makeScene('a');
    first.sources = [makeSource('screen', { captureId: 'screen:0' }), makeSource('microphone')];
    const second = makeScene('b');
    second.sources = [makeSource('screen', { captureId: 'screen:0' }), makeSource('camera')];
    const needed = neededCaptures([first, second]);
    expect(needed).toHaveLength(3);
    expect(needed.filter((source) => source.kind === 'screen')).toHaveLength(1);
  });

  it('does not open what is switched off', () => {
    const scene = makeScene('a');
    scene.sources = [makeSource('camera', { enabled: false }), makeSource('microphone')];
    expect(neededCaptures([scene]).map((source) => source.kind)).toEqual(['microphone']);
  });
});

describe('a new source', () => {
  it('starts switched on, a picture filling the frame and a sound at full volume', () => {
    const picture = makeSource('camera');
    expect(picture.enabled).toBe(true);
    expect(picture.placement).toBe('full');
    const sound = makeSource('microphone');
    expect(sound.volume).toBe(1);
    expect(sound.placement).toBeUndefined();
  });
});
