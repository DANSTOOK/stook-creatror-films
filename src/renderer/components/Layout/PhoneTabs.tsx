import { Clapperboard, FolderOpen, SlidersHorizontal } from 'lucide-react';
import { useT } from '@renderer/i18n';
import { TOUCH_TARGET_PX } from '@renderer/layout/pointerTargets';

/**
 * The chooser a phone gets instead of four panels at once.
 *
 * Below Android's `compact` width (600dp) there is room for the picture and
 * exactly one thing under it, so the timeline, the media panel and the
 * inspector take turns and this says whose turn it is. It sits at the bottom
 * where a thumb reaches, which is where Android puts a navigation bar - so
 * the row carries that bar's height underneath it (`--safe-bottom`, 48px on
 * the phone this was measured on), or the three buttons would sit under it,
 * where a finger reaches the bar and not them. On a desktop window the
 * variable is 0 and nothing moves. Each button is a full 48dp tall - the
 * floor Google asks for - with the label under the icon so it is still
 * readable at 360dp of width.
 *
 * On a tablet or a desktop window this is never rendered: there the panels
 * are all on screen together and a chooser would be a step backwards.
 */

export type PhonePanel = 'timeline' | 'media' | 'inspector';

const TABS: { id: PhonePanel; icon: typeof Clapperboard; key: 'titlebar.timeline' | 'titlebar.media' | 'titlebar.inspector' }[] = [
  { id: 'timeline', icon: Clapperboard, key: 'titlebar.timeline' },
  { id: 'media', icon: FolderOpen, key: 'titlebar.media' },
  { id: 'inspector', icon: SlidersHorizontal, key: 'titlebar.inspector' },
];

export function PhoneTabs({ active, onPick }: { active: PhonePanel; onPick(panel: PhonePanel): void }): JSX.Element {
  const t = useT();
  return (
    <nav
      data-testid="phone-tabs"
      aria-label={t('layout.phoneTabs')}
      className="flex shrink-0 gap-1 pt-1.5"
      style={{ paddingBottom: 'var(--safe-bottom)' }}
      role="tablist"
    >
      {TABS.map(({ id, icon: Icon, key }) => {
        const on = active === id;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={on}
            data-testid={`phone-tab-${id}`}
            onClick={() => onPick(id)}
            style={{ minHeight: TOUCH_TARGET_PX }}
            className={`flex flex-1 flex-col items-center justify-center gap-0.5 rounded-panel text-2xs transition-colors ${
              on ? 'bg-panel-700 text-slate-100' : 'text-slate-400 hover:bg-panel-800/70'
            }`}
          >
            <Icon size={18} aria-hidden />
            {t(key)}
          </button>
        );
      })}
    </nav>
  );
}
