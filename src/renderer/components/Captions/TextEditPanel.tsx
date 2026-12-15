import { useEffect, useMemo, useRef, useState } from 'react';
import { Eraser, Scissors, Search, Type } from 'lucide-react';
import { PanelEmptyState } from '@renderer/components/Layout/PanelEmptyState';
import { useT } from '@renderer/i18n';
import { notify } from '@renderer/notifications/notifications';
import { useProjectStore } from '@renderer/store/useProjectStore';
import { cutPlan, transcriptOf, wordsBetween, wordsMatching, type TranscriptWord } from '@renderer/edit/transcript';
import { isFiller } from '@renderer/edit/fillers';
import { openCaptionsForm } from './CaptionsTab';

/**
 * Edit by text: the words a clip says, and taking some of them out of it.
 *
 * Choose a run of words and the footage those words were said in leaves the
 * film - the picture, its sound, and the words themselves - and what follows
 * closes up. One undo step puts it all back.
 *
 * This is for talking footage, where the thing wrong with a take is a
 * sentence rather than a frame: an interview, a piece to camera, a tutorial.
 * Reading is a quicker way through twenty minutes of talking than scrubbing
 * is, and the cut lands between words rather than wherever the playhead was.
 * Premiere, Descript and Firefly all work this way now; what makes it
 * possible here is that the transcription already knows when each word was
 * said, and that the app already knows how to take frame ranges out of a
 * clip and close the gap (edit/silences.removeRanges).
 *
 * Deliberately NOT a text editor. Nothing here types, replaces or rewrites a
 * word: the captions panel beside it does that, and it changes the subtitle
 * rather than the film. This one only ever takes away, because that is the
 * operation that has an honest meaning in footage - there is no frame to put
 * back for a word that was never said.
 */

/** Which clip's words are shown: the selected one, else what the playhead is over. */
function clipInFocus(): string | null {
  const { project, ui } = useProjectStore.getState();
  const chosen = ui.selectedClipIds.map((id) => project.clips[id]).find((clip) => clip && !clip.caption && !clip.title);
  if (chosen) return chosen.id;
  const frame = project.currentFrame;
  const under = Object.values(project.clips)
    .filter((clip) => !clip.caption && !clip.title && frame >= clip.startFrame && frame < clip.startFrame + clip.durationFrames)
    .sort((a, b) => (project.tracks.find((track) => track.id === b.trackId)?.order ?? 0) - (project.tracks.find((track) => track.id === a.trackId)?.order ?? 0));
  return under[0]?.id ?? null;
}

export function TextEditPanel(): JSX.Element {
  const t = useT();
  const project = useProjectStore((state) => state.project);
  const selectedIds = useProjectStore((state) => state.ui.selectedClipIds);
  /*
   * What the heavy work below is keyed on, and why it is not `project`.
   *
   * Moving the playhead makes a new project object every frame while
   * `clips` stays the same object (the store's setCurrentFrame spreads).
   * Keyed on `project`, the transcript of a twenty-minute interview would
   * be rebuilt thirty times a second during playback, for nothing.
   */
  const clips = useProjectStore((state) => state.project.clips);
  const fps = useProjectStore((state) => state.project.fps);
  const currentFrame = useProjectStore((state) => state.project.currentFrame);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  // Which clip is being read: worked out from the selection and the playhead,
  // the way the inspector decides what it is inspecting.
  const clipId = useMemo(() => clipInFocus(), [selectedIds, currentFrame, clips]);
  const clip = clipId ? clips[clipId] : undefined;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- see the note above: `project` changes every frame, `clips` does not.
  const words = useMemo(() => (clipId ? transcriptOf(project, clipId) : []), [clips, fps, clipId]);

  // A cut, or a change of clip, leaves a selection that points at words that
  // are no longer there: dropped rather than carried.
  useEffect(() => {
    setChosen((current) => {
      if (current.size === 0) return current;
      const alive = new Set(words.map((word) => word.key));
      const kept = new Set([...current].filter((key) => alive.has(key)));
      return kept.size === current.size ? current : kept;
    });
  }, [words]);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- as above.
  const plan = useMemo(() => (clipId ? cutPlan(project, clipId, chosen) : null), [clips, fps, clipId, chosen]);
  const fillers = useMemo(() => words.filter((word) => isFiller(word.text)), [words]);
  const matches = useMemo(() => wordsMatching(words, query), [words, query]);
  const matching = useMemo(() => new Set(matches.map((word) => word.key)), [matches]);

  /** The word the playhead is inside, so reading follows playing. */
  const atPlayhead = useMemo(
    () => words.find((word) => currentFrame >= word.frames.from && currentFrame < word.frames.to)?.key ?? null,
    [words, currentFrame],
  );

  const pick = (word: TranscriptWord, event: React.MouseEvent): void => {
    if (event.shiftKey && anchor) {
      setChosen(new Set(wordsBetween(words, anchor, word.key)));
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      setChosen((current) => {
        const next = new Set(current);
        if (next.has(word.key)) next.delete(word.key);
        else next.add(word.key);
        return next;
      });
      setAnchor(word.key);
      return;
    }
    // A plain click is "take me there and start a selection here", which is
    // the two things a person wants from a word they can see.
    setChosen(new Set([word.key]));
    setAnchor(word.key);
    useProjectStore.getState().setCurrentFrame(Math.max(0, Math.round(word.frames.from)));
  };

  const cut = (keys: Set<string>, what: 'chosen' | 'fillers'): void => {
    if (!clipId || keys.size === 0) return;
    const taken = useProjectStore.getState().removeTranscriptWords(clipId, keys);
    if (taken > 0) {
      setChosen(new Set());
      setAnchor(null);
      notify(t(what === 'fillers' ? 'textEdit.fillersDone' : 'textEdit.done', { count: taken }), 'success');
    }
  };

  if (!clip) {
    return <PanelEmptyState icon={Type} title={t('textEdit.noClip')} hint={t('textEdit.noClipHint')} />;
  }

  if (words.length === 0) {
    return (
      <PanelEmptyState icon={Type} title={t('textEdit.noWords')} hint={t('textEdit.noWordsHint')}>
        <button type="button" data-testid="text-edit-transcribe" className="button-primary h-control justify-center" onClick={() => openCaptionsForm()}>
          {t('textEdit.transcribe')}
        </button>
      </PanelEmptyState>
    );
  }

  const seconds = plan?.seconds ?? 0;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="text-edit-panel">
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-2xs text-slate-400" data-testid="text-edit-clip">
          {clip.name}
        </span>
        <span className="shrink-0 text-2xs tabular-nums text-slate-500">{t('textEdit.words', { count: words.length })}</span>
      </div>
      <label className="mx-2 mb-1.5 flex items-center gap-1.5 rounded-control bg-panel-900 px-2 ring-1 ring-panel-700 focus-within:ring-accent">
        <Search size={12} className="shrink-0 text-slate-500" aria-hidden />
        <input
          type="search"
          data-testid="text-edit-search"
          className="h-6 w-full min-w-0 bg-transparent text-xs text-slate-100 outline-none"
          placeholder={t('textEdit.search')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || matches.length === 0) return;
            event.preventDefault();
            // Enter walks the matches, and taking you there is the point.
            const at = matches.findIndex((word) => word.key === anchor);
            const next = matches[(at + 1) % matches.length];
            setChosen(new Set([next.key]));
            setAnchor(next.key);
            useProjectStore.getState().setCurrentFrame(Math.max(0, Math.round(next.frames.from)));
            listRef.current?.querySelector(`[data-word="${next.key}"]`)?.scrollIntoView({ block: 'center' });
          }}
        />
        {query.trim().length > 0 && (
          <span className="shrink-0 text-2xs tabular-nums text-slate-500" data-testid="text-edit-matches">
            {matches.length}
          </span>
        )}
      </label>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto px-2 pb-2 text-sm leading-relaxed" data-testid="text-edit-words">
        {words.map((word) => {
          const picked = chosen.has(word.key);
          return (
            <span
              key={word.key}
              data-word={word.key}
              data-testid={`text-edit-word-${word.key}`}
              role="button"
              tabIndex={0}
              aria-pressed={picked}
              className={`mr-1 inline-block cursor-pointer rounded px-0.5 ${
                picked
                  ? 'bg-accent/30 text-slate-50 ring-1 ring-accent'
                  : word.key === atPlayhead
                    ? 'bg-panel-700 text-slate-50'
                    : matching.has(word.key)
                      ? 'bg-amber-400/20 text-slate-100'
                      : 'text-slate-300 hover:bg-panel-800'
              }`}
              onClick={(event) => pick(word, event)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return;
                event.preventDefault();
                pick(word, event as unknown as React.MouseEvent);
              }}
            >
              {word.text}
            </span>
          );
        })}
      </div>
      <div className="border-t border-panel-700 p-2">
        <div className="mb-1.5 flex items-baseline justify-between gap-2">
          <span className="text-2xs text-slate-400" data-testid="text-edit-chosen">
            {chosen.size > 0 ? t('textEdit.chosen', { count: chosen.size, seconds: seconds.toFixed(1) }) : t('textEdit.pickHint')}
          </span>
        </div>
        <button
          type="button"
          data-testid="text-edit-cut"
          className="button-primary h-control w-full justify-center"
          disabled={chosen.size === 0}
          onClick={() => cut(chosen, 'chosen')}
        >
          <Scissors size={13} />
          {t('textEdit.cut')}
        </button>
        {fillers.length > 0 && (
          <button
            type="button"
            data-testid="text-edit-fillers"
            className="tool-button mt-1.5 h-control w-full justify-center border border-panel-600"
            onClick={() => cut(new Set(fillers.map((word) => word.key)), 'fillers')}
          >
            <Eraser size={13} />
            {t('textEdit.fillers', { count: fillers.length })}
          </button>
        )}
      </div>
    </div>
  );
}
