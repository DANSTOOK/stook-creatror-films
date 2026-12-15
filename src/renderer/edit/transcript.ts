import type { CaptionContent, CaptionWord, Clip, ProjectState } from '@shared/types';
import type { FrameRange } from './silences';
import { speedOf } from '@renderer/timing/clipSpeed';

/**
 * The words a clip says, and cutting the clip by choosing among them.
 *
 * This is the machinery under "edit by text": the transcript is not a
 * document beside the video, it IS the video - take a sentence out of the
 * text and that sentence's seconds come out of the footage, what follows
 * closing up. Premiere, Descript and Firefly all work this way now, and for
 * talking footage it is a different kind of editing: you read instead of
 * scrubbing, and you cut where the words are wrong rather than where the
 * waveform dips.
 *
 * Everything here rests on two things the app already had. The captions know
 * when each word was said (CaptionWord, from the transcription), and
 * `removeRanges` (edit/silences.ts) already takes a list of frame ranges out
 * of a clip and its linked sound and closes the gap. So this file is the
 * join between them: which words are where, and what cutting a chosen set of
 * them means in frames.
 *
 * "Remove filler words" (edit/fillers.ts) is the same cut with the choosing
 * done by a rule instead of by hand, and it is built on this.
 */

/** One word of a clip's transcript, with where it is on the timeline. */
export interface TranscriptWord {
  /** `captionId:index`: steady for as long as the captions are. */
  key: string;
  captionId: string;
  /** Where in that caption's own `words` it sits. */
  index: number;
  text: string;
  /** Seconds into the footage, as the transcription heard it. */
  start: number;
  end: number;
  /** Where it falls on the timeline. */
  frames: FrameRange;
}

/** A cut worked out but not made: what to take out, and the captions afterwards. */
export interface CutPlan {
  /** Timeline frames to cut, in order, merged where they touch. */
  ranges: FrameRange[];
  /** How many words it takes out. */
  count: number;
  /** Seconds it takes off the clip. */
  seconds: number;
  /** The captions' content with those words gone, by caption id. */
  captions: Map<string, CaptionContent>;
}

/**
 * Footage shorter than this, left between two cuts, is taken with them.
 * Two frames is a sixteenth of a second at 30 fps: a glitch, not a pause.
 */
const SLIVER_FRAMES = 2;

export const EMPTY_PLAN: CutPlan = { ranges: [], count: 0, seconds: 0, captions: new Map() };

/** Where a caption's word falls on the timeline, in frames. */
export function wordFrames(caption: Clip, word: CaptionWord, fps: number): FrameRange {
  const speed = speedOf(caption);
  return {
    from: caption.startFrame + (word.start * fps - caption.sourceOffsetFrames) / speed,
    to: caption.startFrame + (word.end * fps - caption.sourceOffsetFrames) / speed,
  };
}

/** The captions that follow `clipId` and carry words, soonest first. */
function captionsOf(project: ProjectState, clipId: string): Clip[] {
  return Object.values(project.clips)
    .filter((caption) => caption.caption?.words?.length && caption.caption.link?.clipId === clipId)
    .sort((a, b) => a.startFrame - b.startFrame);
}

/**
 * Everything `clipId` says, in the order it is said.
 *
 * Empty for a clip with no transcription: there is nothing to read and
 * nothing to cut, and the panel says so rather than showing an empty page.
 */
export function transcriptOf(project: ProjectState, clipId: string): TranscriptWord[] {
  const out: TranscriptWord[] = [];
  for (const caption of captionsOf(project, clipId)) {
    const words = caption.caption?.words ?? [];
    words.forEach((word, index) => {
      out.push({
        key: `${caption.id}:${index}`,
        captionId: caption.id,
        index,
        text: word.text,
        start: word.start,
        end: word.end,
        frames: wordFrames(caption, word, project.fps),
      });
    });
  }
  return out;
}

/** The text of a caption's remaining words, spaced as a sentence is. */
export const textOfWords = (words: readonly CaptionWord[]): string =>
  words
    .map((word) => word.text)
    .join(' ')
    .replace(/\s+([,.;:!?…])/g, '$1')
    .trim();

/**
 * What cutting `keys` out of `clipId` would do.
 *
 * Each word takes a frame either side with it, so no half of its sound is
 * left behind - the same padding "remove filler words" has always used, and
 * the reason a cut does not leave a click where the word was. Nothing is
 * allowed past the clip's own ends.
 *
 * Pure: it works out the cut and makes none. The store's
 * `removeTranscriptWords` is what applies one.
 */
export function cutPlan(project: ProjectState, clipId: string, keys: ReadonlySet<string>): CutPlan {
  const clip = project.clips[clipId];
  if (!clip || keys.size === 0) return EMPTY_PLAN;
  const end = clip.startFrame + clip.durationFrames;
  const ranges: FrameRange[] = [];
  const captions = new Map<string, CaptionContent>();
  let count = 0;

  for (const caption of captionsOf(project, clipId)) {
    const content = caption.caption as CaptionContent;
    const words = content.words ?? [];
    const kept: CaptionWord[] = [];
    let dropped = 0;
    words.forEach((word, index) => {
      if (!keys.has(`${caption.id}:${index}`)) {
        kept.push(word);
        return;
      }
      const span = wordFrames(caption, word, project.fps);
      const from = Math.max(clip.startFrame, Math.floor(span.from) - 1);
      const to = Math.min(end, Math.ceil(span.to) + 1);
      if (to <= from) return;
      ranges.push({ from, to });
      dropped += 1;
    });
    if (dropped === 0) continue;
    count += dropped;
    captions.set(caption.id, { ...content, words: kept, text: textOfWords(kept), manualBreaks: false });
  }

  ranges.sort((a, b) => a.from - b.from);
  const merged: FrameRange[] = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    // Joined when they touch, and when what is between them is too short to
    // be worth keeping. Two words said one after another leave a frame or two
    // of breath between them; cutting both and keeping that frame would put a
    // single stray frame of footage between two cuts, which reads as a glitch
    // rather than as a pause.
    if (last && range.from <= last.to + SLIVER_FRAMES) last.to = Math.max(last.to, range.to);
    else merged.push({ ...range });
  }
  const frames = merged.reduce((total, range) => total + (range.to - range.from), 0);
  return { ranges: merged, count, seconds: frames / Math.max(1, project.fps), captions };
}

/**
 * The keys of every word between two of them, in reading order - what a
 * shift-click selects.
 *
 * Reading order, not time order: they are the same here, because the words
 * come from captions sorted by when they start. If a caption ever overlapped
 * another, the run would still be a run of the text the person can see,
 * which is the thing they are pointing at.
 */
export function wordsBetween(words: readonly TranscriptWord[], fromKey: string, toKey: string): string[] {
  const first = words.findIndex((word) => word.key === fromKey);
  const last = words.findIndex((word) => word.key === toKey);
  if (first < 0 || last < 0) return [];
  const [low, high] = first <= last ? [first, last] : [last, first];
  return words.slice(low, high + 1).map((word) => word.key);
}

/** The words whose text matches `query`, for the search box. */
export function wordsMatching(words: readonly TranscriptWord[], query: string): TranscriptWord[] {
  const wanted = query.trim().toLocaleLowerCase();
  if (!wanted) return [];
  // Several words typed are matched as a run, so searching "no sirve" finds
  // the two words said together rather than every "no" in an hour.
  const parts = wanted.split(/\s+/);
  const bare = (text: string): string => text.toLocaleLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const found: TranscriptWord[] = [];
  for (let at = 0; at + parts.length <= words.length; at += 1) {
    if (parts.every((part, offset) => bare(words[at + offset].text).includes(part))) found.push(words[at]);
  }
  return found;
}
