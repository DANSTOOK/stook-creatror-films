import type { Clip, Track } from '@shared/types';
import { clipEndFrame } from '@renderer/components/Timeline/timelineOps';
import type { FrameRange } from './silences';

/**
 * "Remove silences from the whole timeline" (Resolve calls it Ripple Delete
 * Silence): the stretches where NOTHING is making a sound taken out of every
 * track at once, and everything after each one closed up.
 *
 * The single-clip pass (edit/silences.ts) looks at one clip's file. Across a
 * timeline that is not enough: a pause in the speaker is not a silence if the
 * music under it is playing, and cutting it there would take a bar out of the
 * music and leave the two tracks out of step forever after. So a frame comes
 * out only when every clip that could be heard over it is quiet there - and a
 * stretch with no sounding clip at all is quiet by definition.
 *
 * Pure: the store runs it as one undo step.
 */

/** A clip that can be heard, and the frames of it its file is quiet for. */
export interface SoundingClip {
  clip: Clip;
  /** Quiet frames of the timeline, from edit/silences.ts. Empty means it sounds all the way through. */
  quiet: readonly FrameRange[];
}

/** Ranges in order, any that touch or overlap made one. */
export function mergeRanges(ranges: readonly FrameRange[]): FrameRange[] {
  const sorted = [...ranges].filter((range) => range.to > range.from).sort((a, b) => a.from - b.from);
  const merged: FrameRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  return merged;
}

/** The frames of the timeline `clip` is heard over, minus the quiet ones. */
export function soundingRanges({ clip, quiet }: SoundingClip): FrameRange[] {
  const end = clipEndFrame(clip);
  const loud: FrameRange[] = [];
  let at = clip.startFrame;
  for (const range of mergeRanges(quiet)) {
    const from = Math.max(clip.startFrame, range.from);
    const to = Math.min(end, range.to);
    if (to <= at) continue;
    if (from > at) loud.push({ from: at, to: from });
    at = to;
  }
  if (at < end) loud.push({ from: at, to: end });
  return loud;
}

/** From the first clip to the last: what the timeline covers, in frames. Null when it is empty. */
export function timelineSpan(clips: Record<string, Clip>): FrameRange | null {
  const all = Object.values(clips);
  if (all.length === 0) return null;
  let from = Infinity;
  let to = -Infinity;
  for (const clip of all) {
    from = Math.min(from, clip.startFrame);
    to = Math.max(to, clipEndFrame(clip));
  }
  return to > from ? { from, to } : null;
}

/**
 * The frames of the timeline nothing is heard over, each at least `minFrames`
 * long. Anything not covered by a sounding range is quiet, so the gaps
 * between clips come out too - which is what makes this a ripple delete and
 * not just a silence trim.
 */
export function quietTimelineRanges(sounding: readonly SoundingClip[], span: FrameRange, minFrames: number): FrameRange[] {
  const loud = mergeRanges(sounding.flatMap(soundingRanges));
  const quiet: FrameRange[] = [];
  let at = span.from;
  for (const range of loud) {
    if (range.to <= at) continue;
    if (range.from >= span.to) break;
    if (range.from > at) quiet.push({ from: at, to: Math.min(range.from, span.to) });
    at = Math.max(at, range.to);
  }
  if (at < span.to) quiet.push({ from: at, to: span.to });
  return quiet.filter((range) => range.to - range.from >= Math.max(1, minFrames));
}

/**
 * The locked tracks this cut would have to move, by name.
 *
 * A ripple across the timeline moves everything after the first cut. A locked
 * track means "leave my clips where they are", and the two cannot both be
 * honoured: shifting it breaks the lock, leaving it behind breaks the sync
 * with every other track. So when one is in the way the pass does not run,
 * and says which tracks to unlock.
 */
export function lockedTracksInWay(clips: Record<string, Clip>, tracks: readonly Track[], ranges: readonly FrameRange[]): string[] {
  if (ranges.length === 0) return [];
  const first = ranges[0].from;
  const locked = new Map(tracks.filter((track) => track.locked).map((track) => [track.id, track.name]));
  if (locked.size === 0) return [];
  const names = new Set<string>();
  for (const clip of Object.values(clips)) {
    const name = locked.get(clip.trackId);
    if (name !== undefined && clipEndFrame(clip) > first) names.add(name);
  }
  return [...names];
}
