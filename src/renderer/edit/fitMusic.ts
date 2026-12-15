import type { Clip, ProjectState } from '@shared/types';
import { createId } from '@shared/utils/id';
import { speedOf } from '@renderer/timing/clipSpeed';
import { clipEndFrame, moveClip, splitClip, trimClipEnd } from '@renderer/components/Timeline/timelineOps';

/**
 * "Fit the music to the video" - Resolve 20's Music Editor, done with what
 * this app already has: the beats of the song (main/media/beats.ts) give the
 * bar lines, and the song is shortened by taking whole bars out of the middle,
 * or lengthened by playing bars of the middle again, so it ends where the
 * picture ends.
 *
 * Whole bars are the point: a song cut anywhere else stumbles. Bars land the
 * music within half a bar of the target, so the last of it is trimmed to the
 * exact length and faded out - the fade covers the note that was cut, and the
 * song's own ending is kept untouched whenever the bars came out even.
 *
 * Pure. The store runs the plan as one undo step (useProjectStore.fitMusic).
 */

/** The longest bar span the plan will take out or play again in one go, so a whole verse is not lost silently. */
const MAX_SPAN_BARS = 64;
/** A join between two pieces of the song gets this much fade at each side, to kill the click. */
const JOIN_SECONDS = 0.08;
/** The fade that covers the trimmed end, when the bars did not come out even. */
const FADE_SECONDS = 1;
/** Closer than this to the target and nothing is changed: a frame or two is not worth an edit. */
const CLOSE_ENOUGH = 2;

export interface MusicFit {
  /** Bars taken out of the middle ('shorten'), bars played again ('lengthen'), or only the end trimmed ('trim'). */
  kind: 'shorten' | 'lengthen' | 'trim';
  /** The timeline frames of the span taken out, or of the span played again. Equal when nothing is moved. */
  from: number;
  to: number;
  /** How many times the span is laid down again ('lengthen'); 0 otherwise. */
  repeats: number;
  /** Bars in that span. */
  bars: number;
  /** Frames trimmed off the end afterwards to land exactly on the target (0 when the bars came out even). */
  trimFrames: number;
  /** What the music lasts when it is done: the target, always. */
  lengthFrames: number;
}

/** The bar lines of `clip` as timeline frames, the clip's own ends left out. */
export function barFrames(clip: Clip, downbeats: readonly number[], fps: number): number[] {
  const speed = speedOf(clip);
  const end = clipEndFrame(clip);
  const frames = downbeats
    .map((at) => Math.round(clip.startFrame + (at * fps) / speed))
    .filter((frame) => frame > clip.startFrame && frame < end);
  return [...new Set(frames)].sort((a, b) => a - b);
}

/**
 * How long the picture runs, for the music to be fitted to it: the furthest
 * any clip off `exceptTrackId` reaches. 0 when the music is all there is.
 */
export function pictureLength(project: ProjectState, exceptTrackId: string): number {
  let longest = 0;
  for (const clip of Object.values(project.clips)) {
    if (clip.trackId === exceptTrackId) continue;
    longest = Math.max(longest, clipEndFrame(clip));
  }
  return longest;
}

/**
 * The plan that makes `clip` last `targetFrames`: the bars to take out, or
 * the bars to play again, and the trim that lands it exactly. Null when the
 * clip is already that long, when the target is not a usable length, or when
 * the song has no bar lines to cut on.
 */
export function fitMusicPlan(clip: Clip, downbeats: readonly number[], fps: number, targetFrames: number): MusicFit | null {
  const target = Math.round(targetFrames);
  if (target < fps) return null;
  const length = clip.durationFrames;
  const difference = target - length;
  const bars = barFrames(clip, downbeats, fps);
  if (Math.abs(difference) <= CLOSE_ENOUGH) return null;

  // Longer than the picture: whole bars out of the middle, the most that still
  // leaves the music at or past the target, so only the trim finishes the job.
  if (difference < 0) {
    const excess = -difference;
    let best: { from: number; to: number; bars: number; span: number } | null = null;
    for (let i = 0; i < bars.length; i += 1) {
      for (let j = i + 1; j < bars.length && j - i <= MAX_SPAN_BARS; j += 1) {
        const span = bars[j] - bars[i];
        if (span > excess) break;
        if (!best || span > best.span) best = { from: bars[i], to: bars[j], bars: j - i, span };
      }
    }
    if (!best) {
      // No run of bars is short enough to come out: only the end is trimmed.
      return { kind: 'trim', from: bars[0] ?? clip.startFrame, to: bars[0] ?? clip.startFrame, repeats: 0, bars: 0, trimFrames: excess, lengthFrames: target };
    }
    return { kind: 'shorten', from: best.from, to: best.to, repeats: 0, bars: best.bars, trimFrames: excess - best.span, lengthFrames: target };
  }

  // Shorter than the picture: bars of the middle played again, as few times
  // over as gets the music past the target; the overshoot is trimmed.
  if (bars.length < 2) return null;
  const shortfall = difference;
  let best: { from: number; to: number; bars: number; repeats: number; over: number } | null = null;
  for (let i = 0; i < bars.length; i += 1) {
    for (let j = i + 1; j < bars.length && j - i <= MAX_SPAN_BARS; j += 1) {
      const span = bars[j] - bars[i];
      if (span <= 0) continue;
      const repeats = Math.ceil(shortfall / span);
      const over = repeats * span - shortfall;
      // The fewest repeats, and among those the smallest overshoot: one long
      // run played twice reads better than a bar hammered twenty times.
      if (!best || repeats < best.repeats || (repeats === best.repeats && over < best.over)) {
        best = { from: bars[i], to: bars[j], bars: j - i, repeats, over };
      }
    }
  }
  if (!best) return null;
  return { kind: 'lengthen', from: best.from, to: best.to, repeats: best.repeats, bars: best.bars, trimFrames: best.over, lengthFrames: target };
}

/** `clips` with `clipId` fitted as `plan` says. Null when the plan does not apply to it. */
export function withFittedMusic(clips: Record<string, Clip>, clipId: string, plan: MusicFit, fps: number): Record<string, Clip> | null {
  const clip = clips[clipId];
  if (!clip) return null;
  const join = Math.max(1, Math.round(fps * JOIN_SECONDS));
  const fade = Math.max(1, Math.round(fps * FADE_SECONDS));
  const next = { ...clips };
  const end = clip.startFrame + plan.lengthFrames;
  const pieces: Clip[] = [];

  if (plan.kind === 'trim' || plan.from >= plan.to) {
    pieces.push(clip);
  } else {
    const first = splitClip(clip, plan.from);
    const second = first ? splitClip(first[1], plan.to) : null;
    if (!first || !second) return null;
    const [head] = first;
    const [middle, tail] = second;
    if (plan.kind === 'shorten') {
      // The middle goes; the tail closes up behind the head.
      pieces.push(head, moveClip(tail, plan.from));
    } else {
      pieces.push(head, middle);
      const span = plan.to - plan.from;
      for (let copy = 0; copy < plan.repeats; copy += 1) {
        pieces.push({ ...structuredClone(middle), id: createId('clip'), startFrame: plan.to + copy * span, linkGroup: undefined });
      }
      pieces.push(moveClip(tail, plan.to + plan.repeats * span));
    }
  }

  // The last piece ends on the target; anything past it is gone. A trimmed
  // end gets a fade, because the song was cut mid-note there.
  const kept: Clip[] = [];
  for (const piece of pieces) {
    if (piece.startFrame >= end) continue;
    kept.push(clipEndFrame(piece) > end ? trimClipEnd(piece, end) : piece);
  }
  if (kept.length === 0) return null;
  for (const [index, piece] of kept.entries()) {
    const fades: Partial<Clip> = {};
    if (index > 0) fades.fadeInFrames = Math.max(piece.fadeInFrames ?? 0, Math.min(join, Math.floor(piece.durationFrames / 2)));
    if (index < kept.length - 1) fades.fadeOutFrames = Math.max(piece.fadeOutFrames ?? 0, Math.min(join, Math.floor(piece.durationFrames / 2)));
    kept[index] = { ...piece, ...fades };
  }
  if (plan.trimFrames > 0) {
    const last = kept[kept.length - 1];
    kept[kept.length - 1] = { ...last, fadeOutFrames: Math.max(last.fadeOutFrames ?? 0, Math.min(fade, Math.floor(last.durationFrames / 2))) };
  }

  // Only the pieces that came from this clip change: the id it had stays on the head.
  delete next[clipId];
  for (const piece of kept) next[piece.id] = piece;
  return next;
}
