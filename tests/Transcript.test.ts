import { describe, expect, it } from 'vitest';
import { createClip, createEmptyProject } from '../src/renderer/store/types';
import { cutPlan, transcriptOf, wordsBetween, wordsMatching } from '../src/renderer/edit/transcript';
import type { ProjectState } from '@shared/types';

/**
 * Edit by text: which words a clip says, and what cutting a chosen set of
 * them means in frames.
 *
 * The cut itself - the ranges coming out of the footage and its linked sound
 * with the gap closed - is `removeRanges`, which has its own tests and years
 * of use behind it through "remove silences". What is new here is the
 * mapping from words a person pointed at to the frames that go.
 */

/** A talking clip at 30 fps with two captions on it, six words in all. */
function talking(): { project: ProjectState; clipId: string; captionIds: string[] } {
  const project = createEmptyProject(1280, 720, 30);
  const clip = createClip({ trackId: project.tracks[0].id, name: 'talk', sourceUri: 'talk.mp4', startFrame: 0, durationFrames: 300 });
  const first = createClip({ trackId: project.tracks[1].id, name: 'c1', sourceUri: '', startFrame: 0, durationFrames: 60 });
  first.caption = {
    text: 'Hola a todos',
    words: [
      { text: 'Hola', start: 0.2, end: 0.6 },
      { text: 'a', start: 0.7, end: 0.8 },
      { text: 'todos', start: 0.9, end: 1.4 },
    ],
    link: { clipId: clip.id, sourceUri: 'talk.mp4', from: 0, to: 60, origin: 0 },
  };
    // Its content starts two seconds into the footage, which is what
  // sourceOffsetFrames says: without it a caption placed at frame 60 would
  // put its words sixty frames after they were said.
  const second = createClip({ trackId: project.tracks[1].id, name: 'c2', sourceUri: '', startFrame: 60, durationFrames: 60 });
  second.sourceOffsetFrames = 60;
  second.caption = {
    text: 'esto no sirve',
    words: [
      { text: 'esto', start: 2.1, end: 2.5 },
      { text: 'no', start: 2.6, end: 2.8 },
      { text: 'sirve', start: 2.9, end: 3.4 },
    ],
    link: { clipId: clip.id, sourceUri: 'talk.mp4', from: 60, to: 120, origin: 0 },
  };
  project.clips = { [clip.id]: clip, [first.id]: first, [second.id]: second };
  return { project, clipId: clip.id, captionIds: [first.id, second.id] };
}

describe('the transcript of a clip', () => {
  it('is every word of the captions that follow it, in the order it is said', () => {
    const { project, clipId } = talking();
    expect(transcriptOf(project, clipId).map((word) => word.text)).toEqual(['Hola', 'a', 'todos', 'esto', 'no', 'sirve']);
  });

  it('gives each word a key of its own and where it falls on the timeline', () => {
    const { project, clipId, captionIds } = talking();
    const words = transcriptOf(project, clipId);
    expect(words[0].key).toBe(`${captionIds[0]}:0`);
    // 0.2 s to 0.6 s at 30 fps, on a caption that starts at frame 0.
    expect(words[0].frames).toEqual({ from: 6, to: 18 });
    // The second caption starts at frame 60 and its own content at 60 too,
    // so a word at 2.1 s lands where it was said, not 60 frames late.
    expect(words[3].frames.from).toBeCloseTo(63, 5);
  });

  it('is empty for a clip nothing was transcribed for', () => {
    const project = createEmptyProject(1280, 720, 30);
    const clip = createClip({ trackId: project.tracks[0].id, name: 'silent', sourceUri: 'a.mp4', startFrame: 0, durationFrames: 90 });
    project.clips = { [clip.id]: clip };
    expect(transcriptOf(project, clip.id)).toEqual([]);
  });
});

describe('the cut a choice of words means', () => {
  it('takes a frame either side of each word, so no half of its sound is left', () => {
    const { project, clipId } = talking();
    const words = transcriptOf(project, clipId);
    const plan = cutPlan(project, clipId, new Set([words[1].key]));
    expect(plan.count).toBe(1);
    // 0.7-0.8 s is frames 21-24; a frame either side.
    expect(plan.ranges).toEqual([{ from: 20, to: 25 }]);
    expect(plan.seconds).toBeCloseTo(5 / 30, 5);
  });

  it('joins words chosen side by side into one range', () => {
    const { project, clipId } = talking();
    const words = transcriptOf(project, clipId);
    const plan = cutPlan(project, clipId, new Set([words[3].key, words[4].key, words[5].key]));
    expect(plan.count).toBe(3);
    // One run, not three: the three words were said one after another.
    expect(plan.ranges).toHaveLength(1);
    expect(plan.ranges[0].from).toBe(62);
  });

  it('takes the words out of the captions, and writes the text they leave', () => {
    const { project, clipId, captionIds } = talking();
    const words = transcriptOf(project, clipId);
    const plan = cutPlan(project, clipId, new Set([words[1].key]));
    const left = plan.captions.get(captionIds[0]);
    expect(left?.words?.map((word) => word.text)).toEqual(['Hola', 'todos']);
    expect(left?.text).toBe('Hola todos');
    // The caption nothing was taken from is not rewritten at all.
    expect(plan.captions.has(captionIds[1])).toBe(false);
  });

  it('never reaches past the clip it is cutting', () => {
    const { project, clipId } = talking();
    const words = transcriptOf(project, clipId);
    // A clip that starts late: the padding cannot take frames that are not its.
    project.clips[clipId] = { ...project.clips[clipId], startFrame: 6, durationFrames: 20 };
    const plan = cutPlan(project, clipId, new Set([words[0].key]));
    expect(plan.ranges[0].from).toBeGreaterThanOrEqual(6);
    expect(plan.ranges[0].to).toBeLessThanOrEqual(26);
  });

  it('is nothing at all when nothing is chosen, or the clip is gone', () => {
    const { project, clipId } = talking();
    expect(cutPlan(project, clipId, new Set()).count).toBe(0);
    expect(cutPlan(project, 'no-such-clip', new Set(['a:0'])).count).toBe(0);
  });
});

describe('choosing with the mouse and the search box', () => {
  it('shift-clicking takes the run between two words, whichever way round', () => {
    const { project, clipId } = talking();
    const words = transcriptOf(project, clipId);
    const forwards = wordsBetween(words, words[1].key, words[3].key);
    expect(forwards).toEqual([words[1].key, words[2].key, words[3].key]);
    expect(wordsBetween(words, words[3].key, words[1].key)).toEqual(forwards);
    expect(wordsBetween(words, 'nope', words[1].key)).toEqual([]);
  });

  it('finds a word whatever its case or the punctuation stuck to it', () => {
    const { project, clipId } = talking();
    const words = transcriptOf(project, clipId);
    expect(wordsMatching(words, 'HOLA').map((word) => word.text)).toEqual(['Hola']);
    expect(wordsMatching(words, '  ').map((word) => word.text)).toEqual([]);
  });

  it('finds several words as the run they were said in, not one by one', () => {
    const { project, clipId } = talking();
    const words = transcriptOf(project, clipId);
    const found = wordsMatching(words, 'no sirve');
    // One hit, at the first word of the run - which is where it takes you.
    expect(found).toHaveLength(1);
    expect(found[0].text).toBe('no');
  });
});
