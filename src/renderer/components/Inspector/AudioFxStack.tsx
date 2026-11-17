import { useRef } from 'react';
import { Plus, Trash2, Volume2 } from 'lucide-react';
import type { Clip, ClipAudioFx } from '@shared/types';
import { useT } from '@renderer/i18n';
import { useProjectStore } from '@renderer/store/useProjectStore';
import { ContextMenu, useContextMenu } from '@renderer/components/ContextMenu';
import { AUDIO_FX, audioFxDef, defaultAudioFxParams, type AudioFxParamDef } from '@renderer/audio/clipFx';
import { SliderRow } from './rows';

/**
 * What the clip's SOUND is put through, in the Audio tab: a high voice, a
 * robot, a telephone, an echo.
 *
 * Laid out as the picture's effect stack is - in the order they run, each
 * with its switch, its settings and a way to take it off - and deliberately
 * simpler in one way: a sound effect's settings do not animate. A picture
 * effect's do, because a blur that comes on over a second is an ordinary
 * thing to want; a telephone that becomes a different telephone halfway
 * through a word is not, and the keyframe machinery would be carried by every
 * clip for something nobody asked for. Fading one IN is what a person
 * actually wants, and that is the mix slider at either end of a cut.
 *
 * What is heard here is what is exported: both are built from the same
 * `buildAudioFxChain`, one for the live mix and one for the render.
 */

const display = (param: AudioFxParamDef, value: number): string => {
  switch (param.format) {
    case 'percent':
      return `${Math.round(value * 100)}%`;
    case 'semitones':
      return `${value > 0 ? '+' : ''}${value}`;
    case 'hz':
      return value >= 1000 ? `${(value / 1000).toFixed(1)} kHz` : `${Math.round(value)} Hz`;
    case 'seconds':
      return `${value.toFixed(2)} s`;
    default:
      return String(Math.round(value * 100) / 100);
  }
};

/** A new effect of `type`, with its settings at their defaults. */
export function createAudioFx(type: string): ClipAudioFx | null {
  const def = audioFxDef(type);
  if (!def) return null;
  return {
    id: `afx-${Math.random().toString(36).slice(2, 10)}`,
    type: def.type,
    enabled: true,
    params: defaultAudioFxParams(def),
  };
}

export function AudioFxStack({ clip }: { clip: Clip }): JSX.Element {
  const t = useT();
  const { menu, open: openMenu, close: closeMenu } = useContextMenu();
  const addButton = useRef<HTMLButtonElement>(null);
  const list = clip.audioFx ?? [];
  const updateClip = useProjectStore((state) => state.updateClip);

  const change = (next: ClipAudioFx[], merge = false): void => {
    updateClip(clip.id, { audioFx: next }, merge ? `audioFx:${clip.id}` : undefined);
  };
  const replace = (id: string, made: ClipAudioFx, merge: boolean): void => {
    change(
      list.map((one) => (one.id === id ? made : one)),
      merge,
    );
  };

  return (
    <div className="space-y-2 px-3 pb-2" data-testid="inspector-audio-fx">
      {list.map((fx) => {
        const def = audioFxDef(fx.type);
        // A project made by a newer build may name an effect this one does not
        // have. It is kept in the project and simply not shown, rather than
        // thrown away because this build is the older one.
        if (!def) return null;
        return (
          <div key={fx.id} className="rounded-lg border border-panel-700 bg-panel-900/60 p-2.5" data-testid={`audio-fx-${fx.type}`}>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <label className="flex min-w-0 items-center gap-2 text-xs font-medium text-slate-100">
                <input
                  type="checkbox"
                  role="switch"
                  data-testid={`audio-fx-on-${fx.type}`}
                  checked={fx.enabled !== false}
                  onChange={(event) => replace(fx.id, { ...fx, enabled: event.target.checked }, false)}
                />
                <span className="truncate">{t(def.label)}</span>
              </label>
              <button
                type="button"
                data-testid={`audio-fx-remove-${fx.type}`}
                className="tool-button tool-button-dense w-6 shrink-0 justify-center px-0"
                aria-label={t('inspector.audioFxRemove')}
                onClick={() => change(list.filter((one) => one.id !== fx.id))}
              >
                <Trash2 size={12} />
              </button>
            </div>
            {def.params.map((param) => (
              <SliderRow
                key={param.name}
                label={t(param.label)}
                value={fx.params[param.name] ?? param.default}
                min={param.min}
                max={param.max}
                step={param.step}
                format={(value) => display(param, value)}
                onChange={(value) => replace(fx.id, { ...fx, params: { ...fx.params, [param.name]: value } }, true)}
              />
            ))}
          </div>
        );
      })}
      <button
        ref={addButton}
        type="button"
        data-testid="inspector-add-audio-fx"
        aria-haspopup="menu"
        className="tool-button h-control w-full justify-center border border-dashed border-panel-600"
        onClick={() => {
          const box = addButton.current?.getBoundingClientRect();
          openMenu(
            { preventDefault: () => undefined, clientX: box?.left ?? 0, clientY: (box?.bottom ?? 0) + 4 },
            AUDIO_FX.map((def) => ({
              label: t(def.label),
              // The one line under each name is what makes a list of ten
              // names a list a person can choose from.
              note: t(def.hint),
              onSelect: () => {
                const made = createAudioFx(def.type);
                if (made) change([...list, made]);
              },
            })),
            { label: t('inspector.audioFxAdd') },
          );
        }}
      >
        <Plus size={13} />
        {t('inspector.audioFxAdd')}
      </button>
      {list.length === 0 && (
        <p className="flex items-start gap-1.5 text-2xs leading-relaxed text-slate-400">
          <Volume2 size={12} className="mt-0.5 shrink-0" aria-hidden />
          {t('inspector.audioFxHint')}
        </p>
      )}
      {menu && <ContextMenu {...menu} onClose={closeMenu} />}
    </div>
  );
}
