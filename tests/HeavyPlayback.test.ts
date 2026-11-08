import { describe, expect, it } from 'vitest';
import { HeavyPlaybackWatch } from '@renderer/media/heavyPlayback';
import type { MediaAsset, ProjectState } from '@shared/types';

/**
 * The watch that names the clip behind a stuttering playback.
 *
 * What it must not do is as important as what it must: a stutter on footage
 * a proxy would not help, or on a clip that already has one, is not this -
 * and saying so would send a person off to build something that changes
 * nothing.
 */

const asset = (over: Partial<MediaAsset> = {}): MediaAsset =>
  ({
    id: 'a1',
    name: 'city-4k.mp4',
    kind: 'video',
    uri: 'file:///city-4k.mp4',
    sourcePath: 'C:/city-4k.mp4',
    width: 3840,
    height: 2160,
    durationSeconds: 10,
    hasAudio: false,
    missing: false,
    ...over,
  }) as MediaAsset;

const project = (over: Partial<ProjectState> = {}): ProjectState =>
  ({
    fps: 30,
    currentFrame: 10,
    durationFrames: 300,
    tracks: [
      { id: 't1', type: 'video', order: 0, name: 'Video 1' },
      { id: 't2', type: 'video', order: 1, name: 'Video 2' },
    ],
    clips: {
      c1: { id: 'c1', trackId: 't1', startFrame: 0, durationFrames: 100, sourceUri: 'file:///city-4k.mp4', transform: {} },
    },
    ...over,
  }) as unknown as ProjectState;

/** Enough late frames to count, at `gap` ms each. */
const stutterFor = (watch: HeavyPlaybackWatch, gap: number, state: ProjectState, assets: MediaAsset[], from = 1000) => {
  let last = null;
  for (let index = 0; index < 2; index += 1) last = watch.note(gap, from + index * 500, state, assets);
  return last;
};

describe('the heavy-playback watch', () => {
  it('says nothing while the frames arrive on time', () => {
    const watch = new HeavyPlaybackWatch();
    for (let index = 0; index < 100; index += 1) {
      expect(watch.note(5.6, 1000 + index * 6, project(), [asset()])).toBeNull();
    }
  });

  it('names the clip when frames are missed on heavy footage with no proxy', () => {
    const watch = new HeavyPlaybackWatch();
    const found = stutterFor(watch, 60, project(), [asset()]);
    expect(found?.asset.name).toBe('city-4k.mp4');
  });

  it('waits for more than one bad frame', () => {
    const watch = new HeavyPlaybackWatch();
    expect(watch.note(60, 1000, project(), [asset()])).toBeNull();
  });

  it('forgets a rough patch that was seconds ago, instead of adding it up', () => {
    const watch = new HeavyPlaybackWatch();
    expect(watch.note(60, 1000, project(), [asset()])).toBeNull();
    // Far enough later that the first is forgotten: this is the first again.
    expect(watch.note(60, 60_000, project(), [asset()])).toBeNull();
  });

  it('says nothing about footage a proxy would not help with', () => {
    const watch = new HeavyPlaybackWatch();
    const small = asset({ width: 1280, height: 720 });
    expect(stutterFor(watch, 60, project(), [small])).toBeNull();
  });

  it('says nothing about a clip that already has a proxy', () => {
    const watch = new HeavyPlaybackWatch();
    const done = asset({ proxyUri: 'file:///proxy.mp4' } as Partial<MediaAsset>);
    expect(stutterFor(watch, 60, project(), [done])).toBeNull();
  });

  it('asks once per clip, however long the stutter goes on', () => {
    const watch = new HeavyPlaybackWatch();
    expect(stutterFor(watch, 60, project(), [asset()])).not.toBeNull();
    expect(stutterFor(watch, 60, project(), [asset()], 10_000)).toBeNull();
  });

  it('blames the topmost picture, which is the one being decoded', () => {
    const watch = new HeavyPlaybackWatch();
    const under = asset();
    const over = asset({ id: 'a2', name: 'over-4k.mp4', uri: 'file:///over-4k.mp4' });
    const state = project({
      clips: {
        c1: { id: 'c1', trackId: 't1', startFrame: 0, durationFrames: 100, sourceUri: 'file:///city-4k.mp4' },
        c2: { id: 'c2', trackId: 't2', startFrame: 0, durationFrames: 100, sourceUri: 'file:///over-4k.mp4' },
      },
    } as unknown as Partial<ProjectState>);
    expect(stutterFor(watch, 60, state, [under, over])?.asset.name).toBe('over-4k.mp4');
  });

  it('counts a missed frame by the project’s own frame rate', () => {
    // At 120 fps a frame is 8 ms, but 20 ms is still not a stutter worth a
    // notice - the floor is what stops this crying at every wobble.
    const fast = new HeavyPlaybackWatch();
    expect(stutterFor(fast, 20, project({ fps: 120 } as Partial<ProjectState>), [asset()])).toBeNull();
    const slow = new HeavyPlaybackWatch();
    expect(stutterFor(slow, 50, project({ fps: 120 } as Partial<ProjectState>), [asset()])).not.toBeNull();
  });
});
