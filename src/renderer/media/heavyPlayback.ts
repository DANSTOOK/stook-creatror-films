import type { MediaAsset, ProjectState } from '@shared/types';
import { wantsProxy } from './proxyState';

/**
 * Playback that stutters on footage too big for the timeline it is in.
 *
 * What this is for, measured rather than assumed. A project of 1080p with
 * 4K clips among it was dropping frames while it played: three or four
 * frames of 50-65 ms in six seconds, every one of them inside a 4K clip and
 * none inside a 1080p one. The same project with proxies built dropped none
 * at all - 0.1% against 6-8%, worst frame 11 ms against 62 - which is as
 * plain as a cause gets.
 *
 * It was blamed for three versions on the GPU ("a single GPUTask of 78 ms").
 * That was wrong: through all of this the GPU process's longest task was 17
 * ms, and the main thread was IDLE while the picture waited. The wait is the
 * decoder being handed more pixels than the project asks for.
 *
 * The app already builds proxies and already offers them when such a file is
 * imported - but an offer at import is read while thinking about something
 * else, and nothing said it again at the moment it was actually costing
 * something. This watches playback and asks once, when the stutter is
 * happening, naming the clip that is causing it.
 *
 * It only WATCHES. Nothing here builds anything, changes anything or slows
 * anything down: a comparison and a counter per frame, and a question for the
 * person, who may perfectly well decide that the stutter is not worth the
 * disk space.
 */

/**
 * A gap this much longer than a frame is a frame missed rather than a frame
 * late. The hitches measured were 50-65 ms against a 33 ms frame; ordinary
 * gaps on the same run were 5-6 ms.
 */
const MISSED_RATIO = 1.5;

/** And never less than this, so a high frame rate does not cry at every wobble. */
const MISSED_FLOOR_MS = 45;

/**
 * How many missed frames, within how long, count as a stutter worth naming.
 *
 * Two, from the measurements: a bad six seconds of the 4K project held two to
 * four frames past 50 ms, while the same project on proxies held none at all.
 * Three would have sat silent through runs that visibly stuttered.
 */
const ENOUGH = 2;
const WINDOW_MS = 4000;

export interface Stutter {
  /** The clip's asset: what to offer a proxy for. */
  asset: MediaAsset;
}

/** The video clip under the playhead, if there is one. */
function assetUnderPlayhead(project: ProjectState, assets: readonly MediaAsset[]): MediaAsset | null {
  const videoTracks = new Set(project.tracks.filter((track) => track.type === 'video').map((track) => track.id));
  let best: { order: number; asset: MediaAsset } | null = null;
  for (const clip of Object.values(project.clips)) {
    if (!videoTracks.has(clip.trackId)) continue;
    if (project.currentFrame < clip.startFrame || project.currentFrame >= clip.startFrame + clip.durationFrames) continue;
    const asset = assets.find((one) => one.uri === clip.sourceUri);
    if (!asset || asset.kind !== 'video') continue;
    const order = project.tracks.find((track) => track.id === clip.trackId)?.order ?? 0;
    // The topmost one: that is the picture being shown, and the one being decoded.
    if (!best || order > best.order) best = { order, asset };
  }
  return best?.asset ?? null;
}

/**
 * Watches the gaps between playback frames and names the clip behind a
 * stutter, once per clip.
 *
 * `missed` is deliberately forgetful: the count is of the last few seconds,
 * so a single rough patch at the start of play never adds up with another one
 * a minute later into a complaint about neither.
 */
export class HeavyPlaybackWatch {
  private missedAt: number[] = [];
  private readonly told = new Set<string>();

  /** Forget what was said, for a project that has just been opened. */
  reset(): void {
    this.missedAt = [];
    this.told.clear();
  }

  /**
   * One playback frame. Returns the clip to offer a proxy for, or null -
   * which is almost always, and is why this does as little as it does.
   */
  note(gapMs: number, now: number, project: ProjectState, assets: readonly MediaAsset[]): Stutter | null {
    const frameMs = 1000 / Math.max(1, project.fps);
    if (gapMs < Math.max(MISSED_FLOOR_MS, frameMs * MISSED_RATIO)) return null;

    this.missedAt = this.missedAt.filter((at) => now - at < WINDOW_MS);
    this.missedAt.push(now);
    if (this.missedAt.length < ENOUGH) return null;

    const asset = assetUnderPlayhead(project, assets);
    // Only footage a proxy would actually help with, and only one that has
    // none: a stutter on 1080p is not this, and saying so would be guessing.
    if (!asset || !wantsProxy(asset) || asset.proxyUri) return null;
    if (this.told.has(asset.id)) return null;
    this.told.add(asset.id);
    this.missedAt = [];
    return { asset };
  }
}
