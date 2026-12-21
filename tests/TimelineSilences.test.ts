import { describe, expect, it } from 'vitest';
import type { Clip, Track } from '@shared/types';
import { removeRanges } from '@renderer/edit/silences';
import { lockedTracksInWay, mergeRanges, quietTimelineRanges, soundingRanges, timelineSpan } from '@renderer/edit/timelineSilences';

function clip(id: string, trackId: string, startFrame: number, durationFrames: number, extra: Partial<Clip> = {}): Clip {
  return {
    id,
    trackId,
    name: id,
    sourceUri: 'blob:x',
    startFrame,
    durationFrames,
    sourceOffsetFrames: 0,
    transform: { position: [], scale: [], rotation: [], opacity: [], anchorPoint: { x: 0.5, y: 0.5 } },
    volume: 1,
    pan: 0,
    ...extra,
  } as Clip;
}

function track(id: string, locked = false): Track {
  return { id, name: id.toUpperCase(), type: 'video', muted: false, locked, visible: true, order: 0, volume: 1, pan: 0, solo: false } as Track;
}

const index = (clips: Clip[]): Record<string, Clip> => Object.fromEntries(clips.map((one) => [one.id, one]));

describe('what is heard over a clip', () => {
  it('is all of it when nothing is quiet', () => {
    expect(soundingRanges({ clip: clip('a', 'v1', 10, 50), quiet: [] })).toEqual([{ from: 10, to: 60 }]);
  });

  it('is what is left either side of the quiet parts', () => {
    const heard = soundingRanges({ clip: clip('a', 'v1', 0, 100), quiet: [{ from: 20, to: 30 }, { from: 60, to: 70 }] });
    expect(heard).toEqual([{ from: 0, to: 20 }, { from: 30, to: 60 }, { from: 70, to: 100 }]);
  });

  it('is nothing at all when the whole clip is quiet', () => {
    expect(soundingRanges({ clip: clip('a', 'v1', 0, 40), quiet: [{ from: 0, to: 40 }] })).toEqual([]);
  });

  it('does not run past the clip, however far the quiet range reaches', () => {
    expect(soundingRanges({ clip: clip('a', 'v1', 10, 20), quiet: [{ from: -50, to: 15 }] })).toEqual([{ from: 15, to: 30 }]);
  });

  it('merges quiet ranges that touch instead of reporting a sliver between them', () => {
    expect(mergeRanges([{ from: 10, to: 20 }, { from: 20, to: 30 }, { from: 5, to: 8 }])).toEqual([
      { from: 5, to: 8 },
      { from: 10, to: 30 },
    ]);
  });
});

describe('the quiet stretches of a whole timeline', () => {
  const span = { from: 0, to: 100 };

  it('is a pause only where every clip that can be heard is quiet', () => {
    // The speaker pauses from 40 to 60; the music under it plays all through.
    const ranges = quietTimelineRanges(
      [
        { clip: clip('voice', 'a1', 0, 100), quiet: [{ from: 40, to: 60 }] },
        { clip: clip('music', 'a2', 0, 100), quiet: [] },
      ],
      span,
      2,
    );
    expect(ranges).toEqual([]);
  });

  it('takes the pause out once the music stops too', () => {
    const ranges = quietTimelineRanges(
      [
        { clip: clip('voice', 'a1', 0, 100), quiet: [{ from: 40, to: 60 }] },
        { clip: clip('music', 'a2', 0, 100), quiet: [{ from: 45, to: 80 }] },
      ],
      span,
      2,
    );
    // Only the overlap of the two: 45 to 60.
    expect(ranges).toEqual([{ from: 45, to: 60 }]);
  });

  it('counts a gap with no clip in it as quiet, which is what makes this a ripple', () => {
    const ranges = quietTimelineRanges([{ clip: clip('a', 'a1', 0, 30), quiet: [] }, { clip: clip('b', 'a1', 70, 30), quiet: [] }], span, 2);
    expect(ranges).toEqual([{ from: 30, to: 70 }]);
  });

  it('leaves a pause shorter than the minimum alone', () => {
    const ranges = quietTimelineRanges([{ clip: clip('a', 'a1', 0, 100), quiet: [{ from: 50, to: 53 }] }], span, 5);
    expect(ranges).toEqual([]);
  });

  it('stays inside the span it was given', () => {
    const ranges = quietTimelineRanges([{ clip: clip('a', 'a1', 0, 20), quiet: [] }], { from: 10, to: 50 }, 2);
    expect(ranges).toEqual([{ from: 20, to: 50 }]);
  });

  it('reads the whole timeline, first clip to last', () => {
    expect(timelineSpan(index([clip('a', 'v1', 30, 20), clip('b', 'a1', 5, 10)]))).toEqual({ from: 5, to: 50 });
    expect(timelineSpan({})).toBeNull();
  });
});

describe('a locked track in the way', () => {
  const clips = index([clip('a', 'v1', 0, 100), clip('b', 'a1', 0, 100)]);
  const tracks = [track('v1'), track('a1', true)];

  it('is named, so the message can say what to unlock', () => {
    expect(lockedTracksInWay(clips, tracks, [{ from: 40, to: 60 }])).toEqual(['A1']);
  });

  it('is not in the way when its clips all end before the first cut', () => {
    const early = index([clip('a', 'v1', 0, 100), clip('b', 'a1', 0, 20)]);
    expect(lockedTracksInWay(early, tracks, [{ from: 40, to: 60 }])).toEqual([]);
  });

  it('is nothing to report when no track is locked, or nothing would be cut', () => {
    expect(lockedTracksInWay(clips, [track('v1'), track('a1')], [{ from: 40, to: 60 }])).toEqual([]);
    expect(lockedTracksInWay(clips, tracks, [])).toEqual([]);
  });
});

describe('taking the quiet out of every track at once', () => {
  it('cuts each track where the range falls and closes everything up by the same amount', () => {
    const clips = index([clip('v', 'v1', 0, 100), clip('m', 'a1', 0, 100), clip('tail', 'v1', 100, 20)]);
    const result = removeRanges(clips, Object.keys(clips), [{ from: 40, to: 60 }]);
    expect(result.removed).toBe(20);
    const left = Object.values(result.clips).sort((a, b) => a.trackId.localeCompare(b.trackId) || a.startFrame - b.startFrame);
    // Both tracks keep 0-40 and 60-100 (moved back to 40-80), and the tail follows.
    expect(left.map((one) => [one.trackId, one.startFrame, one.durationFrames])).toEqual([
      ['a1', 0, 40],
      ['a1', 40, 40],
      ['v1', 0, 40],
      ['v1', 40, 40],
      ['v1', 80, 20],
    ]);
  });

  it('keeps the tracks in step across several cuts', () => {
    const clips = index([clip('v', 'v1', 0, 120), clip('m', 'a1', 0, 120)]);
    const result = removeRanges(clips, Object.keys(clips), [{ from: 20, to: 30 }, { from: 80, to: 100 }]);
    expect(result.removed).toBe(30);
    const ends = Object.values(result.clips).map((one) => one.startFrame + one.durationFrames);
    expect(Math.max(...ends)).toBe(90);
    // The same pieces on both tracks, at the same frames.
    const by = (id: string): string =>
      Object.values(result.clips)
        .filter((one) => one.trackId === id)
        .sort((a, b) => a.startFrame - b.startFrame)
        .map((one) => `${one.startFrame}+${one.durationFrames}`)
        .join(' ');
    expect(by('v1')).toBe(by('a1'));
  });

  it('leaves a clip that is entirely after the cut whole, only moved', () => {
    const clips = index([clip('a', 'v1', 0, 20), clip('b', 'v1', 50, 20)]);
    const result = removeRanges(clips, Object.keys(clips), [{ from: 20, to: 50 }]);
    expect(result.clips.b.startFrame).toBe(20);
    expect(result.clips.b.durationFrames).toBe(20);
    expect(result.clips.a).toEqual(clips.a);
  });
});
