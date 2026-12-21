import { useEffect, useMemo, useRef, useState } from 'react';
import { Scissors } from 'lucide-react';
import type { Clip, MediaAsset, Track } from '@shared/types';
import { Dialog } from '@renderer/components/Dialog/Dialog';
import { SliderRow } from '@renderer/components/Inspector/rows';
import { useProjectStore } from '@renderer/store/useProjectStore';
import { useT } from '@renderer/i18n';
import { notify } from '@renderer/notifications/notifications';
import { hasNativeBridge } from '@renderer/media/importMedia';
import { pairedClip } from '@renderer/components/Timeline/detachAudio';
import { useSilenceDialogStore } from '@renderer/edit/silenceDialog';
import { canRemoveSilences, clipSourceSeconds, silenceRanges, type FrameRange } from '@renderer/edit/silences';
import { lockedTracksInWay, quietTimelineRanges, timelineSpan, type SoundingClip } from '@renderer/edit/timelineSilences';

/**
 * "Remove silences": find where the sound goes quiet, show it, and take it
 * out - a jump cut, the way creators trim talking-head footage. The three
 * settings are the ones every such tool has: how quiet counts as silence, how
 * long a pause has to be, and how much quiet to keep either side so words are
 * not clipped. Each change looks again (it takes a moment of ffmpeg); nothing
 * is cut until "Remove".
 *
 * Two scopes. One clip (edit/silences.ts): its own file, its linked picture
 * or sound cut with it. The whole timeline (edit/timelineSilences.ts, which
 * is Resolve's Ripple Delete Silence): every sounding clip listened to at
 * once, and a stretch comes out only where they are ALL quiet - so a pause in
 * the speaker is kept if the music under it is playing.
 */

/** The file a clip's sound is in: its own, or for a picture whose sound was detached, its sound's. */
function soundSource(clip: Clip, clips: Record<string, Clip>, assets: readonly MediaAsset[]): { clip: Clip; path: string } | null {
  const owner = clip.audioDetached ? pairedClip(clips, clip.id) ?? clip : clip;
  const asset = assets.find((candidate) => candidate.uri === owner.sourceUri || candidate.audioUri === owner.sourceUri);
  return asset?.sourcePath ? { clip: owner, path: asset.sourcePath } : null;
}

/**
 * The clips of the timeline worth listening to: one sound file each, counted
 * once. A clip on a muted track, or turned down to nothing, is not heard, so
 * it is left out - which makes it quiet, and its frames free to come out.
 */
function soundingClips(clips: Record<string, Clip>, tracks: readonly Track[], assets: readonly MediaAsset[]): { clip: Clip; path: string }[] {
  const muted = new Set(tracks.filter((track) => track.muted).map((track) => track.id));
  const anySolo = tracks.some((track) => track.solo);
  const heard = (clip: Clip): boolean => {
    const track = tracks.find((one) => one.id === clip.trackId);
    if (!track || muted.has(clip.trackId)) return false;
    if (anySolo && !track.solo) return false;
    return clip.volume > 0;
  };
  const found = new Map<string, { clip: Clip; path: string }>();
  for (const clip of Object.values(clips)) {
    if (!heard(clip) || !canRemoveSilences(clip)) continue;
    const source = soundSource(clip, clips, assets);
    // Keyed on the clip the sound belongs to: a detached pair must not be listened to twice.
    if (source && !found.has(source.clip.id)) found.set(source.clip.id, source);
  }
  return [...found.values()];
}

type Status = { kind: 'looking' } | { kind: 'found'; ranges: FrameRange[] } | { kind: 'failed' };

export function RemoveSilencesDialog({ closing, onClose }: { closing: boolean; onClose(): void }): JSX.Element | null {
  const t = useT();
  const scope = useSilenceDialogStore((state) => state.scope);
  const clipId = useSilenceDialogStore((state) => state.clipId);
  const clip = useProjectStore((state) => (clipId ? state.project.clips[clipId] : undefined));
  const clips = useProjectStore((state) => state.project.clips);
  const tracks = useProjectStore((state) => state.project.tracks);
  const assets = useProjectStore((state) => state.assets);
  const fps = useProjectStore((state) => state.project.fps);
  const [noiseDb, setNoiseDb] = useState(-38);
  const [minSeconds, setMinSeconds] = useState(0.5);
  const [padSeconds, setPadSeconds] = useState(0.12);
  const [status, setStatus] = useState<Status>({ kind: 'looking' });
  const asked = useRef(0);

  const whole = scope === 'timeline';
  const source = useMemo(() => (clip ? soundSource(clip, clips, assets) : null), [clip, clips, assets]);
  const span = useMemo(() => (whole ? timelineSpan(clips) : null), [whole, clips]);
  const sounding = useMemo(() => (whole ? soundingClips(clips, tracks, assets) : []), [whole, clips, tracks, assets]);
  const usable = whole ? Boolean(span && hasNativeBridge()) : Boolean(clip && source && canRemoveSilences(clip) && hasNativeBridge());

  // Look again whenever a setting settles, a moment after the last change.
  useEffect(() => {
    if (!usable) return undefined;
    const ask = ++asked.current;
    setStatus({ kind: 'looking' });
    const listen = (one: Clip, path: string): Promise<SoundingClip> => {
      const reach = clipSourceSeconds(one, fps);
      return window.filmora
        .detectSilences(path, { noiseDb, minSeconds, fromSeconds: reach.from, toSeconds: reach.to })
        .then((silences) => ({ clip: one, quiet: silenceRanges(one, silences, fps, padSeconds) }))
        // A file that cannot be read is treated as sounding all the way through: never cut what you could not hear.
        .catch(() => ({ clip: one, quiet: [] }));
    };

    const timer = window.setTimeout(() => {
      if (whole) {
        if (!span) return;
        Promise.all(sounding.map((one) => listen(one.clip, one.path)))
          .then((heard) => {
            if (ask !== asked.current) return;
            setStatus({ kind: 'found', ranges: quietTimelineRanges(heard, span, Math.round(minSeconds * fps)) });
          })
          .catch(() => {
            if (ask === asked.current) setStatus({ kind: 'failed' });
          });
        return;
      }
      if (!source) return;
      listen(source.clip, source.path)
        .then(({ quiet }) => {
          if (ask !== asked.current) return;
          // In the frames of the sound's own clip: the cut is made there, and on what is linked to it at the same frames.
          setStatus({ kind: 'found', ranges: [...quiet] });
        })
        .catch(() => {
          if (ask === asked.current) setStatus({ kind: 'failed' });
        });
    }, 280);
    return () => window.clearTimeout(timer);
  }, [whole, span, sounding, source, usable, fps, noiseDb, minSeconds, padSeconds]);

  if (!whole && !clip) return null;
  const ranges = status.kind === 'found' ? status.ranges : [];
  const locked = whole ? lockedTracksInWay(clips, tracks, ranges) : [];
  const blocked = locked.length > 0;
  // What the bar below draws over: the whole timeline, or the clip.
  const bar = whole ? span ?? { from: 0, to: 1 } : { from: clip!.startFrame, to: clip!.startFrame + clip!.durationFrames };
  const barFrames = Math.max(1, bar.to - bar.from);
  const removedFrames = ranges.reduce((sum, range) => sum + range.to - range.from, 0);
  const seconds = (frames: number): string => (frames / fps).toFixed(1);

  const apply = (): void => {
    if (ranges.length === 0 || blocked) return;
    const store = useProjectStore.getState();
    const removed = whole ? store.removeTimelineRanges(ranges) : store.removeClipRanges((source?.clip ?? clip!).id, ranges);
    notify(t('silence.done', { count: ranges.length, seconds: seconds(removed) }), 'success');
    onClose();
  };

  return (
    <Dialog
      title={whole ? t('silence.titleAll') : t('silence.title')}
      icon={Scissors}
      onClose={onClose}
      closing={closing}
      testId="silence-dialog"
      widthClass="w-[480px]"
      bodyClassName="space-y-3 p-4"
      initialFocus="dialog"
      footer={
        <>
          <button type="button" className="tool-button" onClick={onClose}>
            {t('dialog.cancel')}
          </button>
          <button
            type="button"
            className="button-primary"
            data-testid="silence-apply"
            disabled={!usable || ranges.length === 0 || blocked}
            onClick={apply}
          >
            {ranges.length > 0 ? t('silence.apply', { count: ranges.length }) : t('silence.applyNone')}
          </button>
        </>
      }
    >
      <p className="text-xs leading-relaxed text-slate-300">{whole ? t('silence.introAll') : t('silence.intro', { name: clip!.name })}</p>

      {!usable ? (
        <p className="rounded-md border border-amber-400/40 bg-amber-400/10 p-2 text-xs text-amber-100" data-testid="silence-unusable">
          {whole ? t('silence.unusableAll') : t('silence.unusable')}
        </p>
      ) : (
        <>
          <div className="space-y-2 rounded-lg border border-panel-700 bg-panel-900/60 p-3">
            <SliderRow label={t('silence.level')} value={noiseDb} min={-60} max={-20} step={1} format={(value) => `${Math.round(value)} dB`} onChange={setNoiseDb} />
            <SliderRow label={t('silence.minimum')} value={minSeconds} min={0.2} max={3} step={0.05} format={(value) => `${value.toFixed(2)} s`} onChange={setMinSeconds} />
            <SliderRow label={t('silence.keep')} value={padSeconds} min={0} max={0.5} step={0.01} format={(value) => `${value.toFixed(2)} s`} onChange={setPadSeconds} />
            <p className="text-2xs leading-relaxed text-slate-400">{whole ? t('silence.settingsHintAll') : t('silence.settingsHint')}</p>
          </div>

          {/* The clip, or the timeline, with what would come out of it marked. */}
          <div>
            <div data-testid="silence-preview" className="relative h-9 overflow-hidden rounded-md bg-emerald-500/25 ring-1 ring-panel-600" aria-hidden>
              {ranges.map((range) => (
                <span
                  key={`${range.from}-${range.to}`}
                  className="absolute inset-y-0 bg-red-500/85"
                  style={{
                    left: `${((range.from - bar.from) / barFrames) * 100}%`,
                    width: `${Math.max(0.4, ((range.to - range.from) / barFrames) * 100)}%`,
                    backgroundImage: 'repeating-linear-gradient(135deg, rgb(255 255 255 / 0.18) 0 3px, transparent 3px 7px)',
                  }}
                />
              ))}
            </div>
            <p className="mt-1.5 flex items-center justify-between text-2xs text-slate-400">
              <span className="flex items-center gap-1.5">
                <span aria-hidden className="h-2 w-2 rounded-sm bg-emerald-500/60" /> {t('silence.legendKept')}
                <span aria-hidden className="ml-2 h-2 w-2 rounded-sm bg-red-500/85" /> {t('silence.legendRemoved')}
              </span>
            </p>
          </div>

          {blocked && (
            <p className="rounded-md border border-amber-400/40 bg-amber-400/10 p-2 text-xs text-amber-100" data-testid="silence-locked">
              {t('silence.locked', { tracks: locked.join(', ') })}
            </p>
          )}

          <p data-testid="silence-status" aria-live="polite" className="text-xs text-slate-200">
            {status.kind === 'looking'
              ? t('silence.looking')
              : status.kind === 'failed'
                ? t('silence.failed')
                : ranges.length === 0
                  ? t('silence.none')
                  : t('silence.found', { count: ranges.length, seconds: seconds(removedFrames), total: seconds(barFrames) })}
          </p>
        </>
      )}
    </Dialog>
  );
}
