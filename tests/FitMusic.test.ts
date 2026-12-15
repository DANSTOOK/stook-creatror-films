import { describe, expect, it } from 'vitest';
import { createClip, createEmptyProject } from '../src/renderer/store/types';
import { barFrames, fitMusicPlan, pictureLength, withFittedMusic } from '../src/renderer/edit/fitMusic';
import type { Clip } from '@shared/types';

/**
 * Fit the music to the video: a song shortened by taking whole bars out of
 * its middle, or lengthened by playing bars of its middle again, so that it
 * ends where the picture ends.
 *
 * What is tested here is the plan and what it leaves on the timeline: the
 * length always lands exactly on the target, the join is on a bar line, and
 * the pieces run back to back with no gap and no overlap.
 */

const FPS = 30;
/** 120 bpm: a beat every half second, a bar every two seconds - a bar line every 60 frames. */
const DOWNBEATS = Array.from({ length: 30 }, (_, index) => index * 2);

/** A music clip of `durationFrames` at frame 0, 120 bpm, on its own track. */
function music(durationFrames: number): { clips: Record<string, Clip>; clip: Clip } {
  const project = createEmptyProject(1280, 720, FPS);
  const clip = createClip({ trackId: project.tracks[2]?.id ?? project.tracks[0].id, name: 'song', sourceUri: 'song.mp3', startFrame: 0, durationFrames });
  return { clips: { [clip.id]: clip }, clip };
}

/** The pieces of the fitted song, in order. */
function piecesOf(clips: Record<string, Clip>, trackId: string): Clip[] {
  return Object.values(clips)
    .filter((clip) => clip.trackId === trackId)
    .sort((a, b) => a.startFrame - b.startFrame);
}

describe('fit the music to the video', () => {
  it('puts a bar line every two seconds and leaves the clip ends out', () => {
    const { clip } = music(600);
    const bars = barFrames(clip, DOWNBEATS, FPS);
    expect(bars[0]).toBe(60);
    expect(bars.every((frame) => frame % 60 === 0)).toBe(true);
    expect(bars).not.toContain(0);
    expect(bars.every((frame) => frame < 600)).toBe(true);
  });

  it('measures the picture without counting the music itself', () => {
    const project = createEmptyProject(1280, 720, FPS);
    const video = createClip({ trackId: project.tracks[0].id, name: 'shot', sourceUri: 'a.mp4', startFrame: 0, durationFrames: 420 });
    const song = createClip({ trackId: project.tracks[1].id, name: 'song', sourceUri: 'song.mp3', startFrame: 0, durationFrames: 900 });
    const full = { ...project, clips: { [video.id]: video, [song.id]: song } };
    expect(pictureLength(full, song.trackId)).toBe(420);
    expect(pictureLength(full, video.trackId)).toBe(900);
  });

  it('takes whole bars out of a song that is too long', () => {
    const { clip } = music(900);
    const plan = fitMusicPlan(clip, DOWNBEATS, FPS, 600);
    expect(plan).not.toBeNull();
    expect(plan?.kind).toBe('shorten');
    // 300 frames too long, a bar being 60: five bars come out and nothing is left to trim.
    expect(plan?.bars).toBe(5);
    expect(plan?.to! - plan?.from!).toBe(300);
    expect(plan?.trimFrames).toBe(0);
    expect(plan?.from! % 60).toBe(0);
  });

  it('cuts on the bar and trims the rest when the bars do not come out even', () => {
    const { clip } = music(900);
    const plan = fitMusicPlan(clip, DOWNBEATS, FPS, 610);
    // 290 too long: four bars (240) come out, the other 50 frames are trimmed.
    expect(plan?.kind).toBe('shorten');
    expect(plan?.bars).toBe(4);
    expect(plan?.trimFrames).toBe(50);
    expect(plan?.lengthFrames).toBe(610);
  });

  it('plays bars again when the song is shorter than the picture', () => {
    const { clip } = music(600);
    const plan = fitMusicPlan(clip, DOWNBEATS, FPS, 900);
    expect(plan?.kind).toBe('lengthen');
    expect(plan?.repeats).toBeGreaterThanOrEqual(1);
    // The run played again is bar-aligned and covers the shortfall.
    expect((plan!.to - plan!.from) % 60).toBe(0);
    expect(plan!.repeats * (plan!.to - plan!.from)).toBeGreaterThanOrEqual(300);
    expect(plan?.lengthFrames).toBe(900);
  });

  it('leaves a song that already ends with the picture alone', () => {
    const { clip } = music(600);
    expect(fitMusicPlan(clip, DOWNBEATS, FPS, 601)).toBeNull();
    expect(fitMusicPlan(clip, DOWNBEATS, FPS, 600)).toBeNull();
  });

  it('only trims when no run of bars is short enough to come out', () => {
    const { clip } = music(600);
    // 20 frames too long: no bar is that short, so just the end goes.
    const plan = fitMusicPlan(clip, DOWNBEATS, FPS, 580);
    expect(plan?.kind).toBe('trim');
    expect(plan?.trimFrames).toBe(20);
  });

  it('leaves the shortened song exactly as long as the picture, in pieces that touch', () => {
    const { clips, clip } = music(900);
    const plan = fitMusicPlan(clip, DOWNBEATS, FPS, 610)!;
    const next = withFittedMusic(clips, clip.id, plan, FPS)!;
    const pieces = piecesOf(next, clip.trackId);
    expect(pieces.length).toBe(2);
    expect(pieces[0].startFrame).toBe(0);
    expect(pieces[0].startFrame + pieces[0].durationFrames).toBe(pieces[1].startFrame);
    expect(pieces[1].startFrame + pieces[1].durationFrames).toBe(610);
    // The second piece carries on from past the cut, not from where the first stopped.
    expect(pieces[1].sourceOffsetFrames).toBe(plan.to);
    // The join is faded on both sides, and the trimmed end fades out.
    expect(pieces[0].fadeOutFrames).toBeGreaterThan(0);
    expect(pieces[1].fadeInFrames).toBeGreaterThan(0);
    expect(pieces[1].fadeOutFrames).toBeGreaterThan(0);
  });

  it('leaves the lengthened song exactly as long as the picture, in pieces that touch', () => {
    const { clips, clip } = music(600);
    const plan = fitMusicPlan(clip, DOWNBEATS, FPS, 900)!;
    const next = withFittedMusic(clips, clip.id, plan, FPS)!;
    const pieces = piecesOf(next, clip.trackId);
    expect(pieces.length).toBeGreaterThanOrEqual(3);
    expect(pieces[0].startFrame).toBe(0);
    for (let index = 1; index < pieces.length; index += 1) {
      expect(pieces[index].startFrame).toBe(pieces[index - 1].startFrame + pieces[index - 1].durationFrames);
    }
    const last = pieces[pieces.length - 1];
    expect(last.startFrame + last.durationFrames).toBe(900);
    // Every piece plays the same file, each with its own id.
    expect(new Set(pieces.map((piece) => piece.sourceUri)).size).toBe(1);
    expect(new Set(pieces.map((piece) => piece.id)).size).toBe(pieces.length);
  });

  it('refuses a target that is not a usable length', () => {
    const { clip } = music(600);
    expect(fitMusicPlan(clip, DOWNBEATS, FPS, 0)).toBeNull();
    expect(fitMusicPlan(clip, DOWNBEATS, FPS, 10)).toBeNull();
  });

  it('cannot lengthen a song with no bar lines in it', () => {
    const { clip } = music(600);
    expect(fitMusicPlan(clip, [], FPS, 900)).toBeNull();
  });
});
