import { useEffect, useState } from 'react';
import { List, Type } from 'lucide-react';
import { TranscriptPanel } from './TranscriptPanel';
import { TextEditPanel } from './TextEditPanel';
import { GenerateCaptionsForm } from './GenerateCaptionsDialog';
import { useT } from '@renderer/i18n';

/**
 * The library's Captions tab: the transcript, and - when asked for, from the
 * menu, the timeline or the tab's own button - the form that generates
 * captions from the sound, in its place, as CapCut's captions panel has it.
 * Generating or cancelling brings the transcript back.
 *
 * Two views of the same words, because they are two different jobs done in
 * the same place. LIST is the captions as captions: their times, their text,
 * what is wrong with them, find and replace. EDIT BY TEXT is the words as a
 * handle on the footage: choose a sentence and it leaves the film. One
 * changes what the viewer reads, the other changes what they see, and
 * putting them in one list of rows would have made that difference
 * invisible.
 */

export const OPEN_CAPTIONS_FORM = 'scf:open-captions-form';

/** Asked for while the tab was not there to hear it: shown when it comes. */
let pending = false;

export function openCaptionsForm(): void {
  pending = true;
  window.dispatchEvent(new Event(OPEN_CAPTIONS_FORM));
}

type View = 'list' | 'text';

export function CaptionsTab(): JSX.Element {
  const t = useT();
  const [view, setView] = useState<View>('list');
  const [form, setForm] = useState(() => {
    const asked = pending;
    pending = false;
    return asked;
  });
  useEffect(() => {
    const open = (): void => {
      pending = false;
      setForm(true);
    };
    window.addEventListener(OPEN_CAPTIONS_FORM, open);
    return () => window.removeEventListener(OPEN_CAPTIONS_FORM, open);
  }, []);

  if (form) return <GenerateCaptionsForm onClose={() => setForm(false)} />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex gap-1 p-2 pb-1" role="tablist" aria-label={t('captions.title')}>
        {(
          [
            { id: 'list' as const, label: t('textEdit.listTab'), icon: List },
            { id: 'text' as const, label: t('textEdit.tab'), icon: Type },
          ]
        ).map((one) => (
          <button
            key={one.id}
            type="button"
            role="tab"
            aria-selected={view === one.id}
            data-testid={`captions-view-${one.id}`}
            className={`tool-button h-6 flex-1 justify-center gap-1 text-2xs ${view === one.id ? 'bg-accent/15 text-slate-50 ring-1 ring-accent' : 'border border-panel-700'}`}
            onClick={() => setView(one.id)}
          >
            <one.icon size={12} />
            {one.label}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">{view === 'list' ? <TranscriptPanel /> : <TextEditPanel />}</div>
    </div>
  );
}
