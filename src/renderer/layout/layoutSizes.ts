/**
 * Sizes of the resizable panels, and the rules that keep the editor usable.
 *
 * Every border between panels drags, the way it does in DaVinci Resolve: the
 * media panel and the inspector get wider or narrower, the timeline taller or
 * shorter, and the preview takes whatever is left. The preview never drops
 * below a working size, however far a border is pulled, and double-clicking a
 * border (or "Reset layout") puts it back.
 *
 * The layout is a preference about this window, not part of the project, so
 * it lives in localStorage rather than in the saved file. Pure apart from the
 * two storage helpers, which swallow every failure: a blocked or empty store
 * just means the defaults.
 */
import { TOUCH_TARGET_PX } from './pointerTargets';


export interface PanelLayout {
  mediaWidth: number;
  inspectorWidth: number;
  timelineHeight: number;
  /**
   * The media and inspector row's height while the viewer is in a window of
   * its own. The timeline takes the rest then: with the picture on another
   * screen, this window is for editing, and editing wants a tall timeline -
   * the split Resolve's dual-screen Edit page makes. Kept apart from
   * timelineHeight so that docking the viewer again finds the layout it left.
   */
  browserHeight: number;
}

export type LayoutKey = keyof PanelLayout;

interface Limit {
  min: number;
  max: number;
}

export const DEFAULT_LAYOUT: PanelLayout = {
  mediaWidth: 260,
  inspectorWidth: 300,
  timelineHeight: 300,
  browserHeight: 340,
};

export const LAYOUT_LIMITS: Record<LayoutKey, Limit> = {
  mediaWidth: { min: 200, max: 640 },
  inspectorWidth: { min: 240, max: 640 },
  timelineHeight: { min: 170, max: 900 },
  browserHeight: { min: 180, max: 900 },
};

/** Width and height the preview keeps, whatever the other panels do. */
export const MIN_PREVIEW_WIDTH = 320;
export const MIN_PREVIEW_HEIGHT = 200;

/**
 * Smaller windows. Below NARROW_WINDOW_PX the side panels start narrower -
 * only where they are at their default width: a width somebody chose is
 * kept. Below COMPACT_WINDOW_PX they fold away and the title bar's buttons
 * bring them back on demand, so the viewer never shrinks to a thumbnail,
 * which is what a 1280px window with both panels open used to leave it.
 */
export const NARROW_WINDOW_PX = 1440;
export const COMPACT_WINDOW_PX = 1280;
export const NARROW_WIDTHS = { mediaWidth: 220, inspectorWidth: 264 } as const;
/**
 * In a short window the picture is limited by height, not width: an
 * untouched timeline takes about a third of the window there instead of its
 * usual 300px (a 760px laptop window gets 258px, and the picture the rest).
 */
export const SHORT_WINDOW_PX = 900;
export const SHORT_TIMELINE_SHARE = 0.34;

/** The layout as a window this wide shows it: narrower side panels where they are untouched. */
export function responsiveLayout(layout: PanelLayout, windowWidth: number, windowHeight = 0): PanelLayout {
  const short = windowHeight > 0 && windowHeight < SHORT_WINDOW_PX && layout.timelineHeight === DEFAULT_LAYOUT.timelineHeight;
  const timelineHeight = short
    ? Math.max(LAYOUT_LIMITS.timelineHeight.min, Math.round(windowHeight * SHORT_TIMELINE_SHARE))
    : layout.timelineHeight;
  if (!(windowWidth > 0) || windowWidth >= NARROW_WINDOW_PX) return { ...layout, timelineHeight };
  return {
    ...layout,
    timelineHeight,
    mediaWidth: layout.mediaWidth === DEFAULT_LAYOUT.mediaWidth ? NARROW_WIDTHS.mediaWidth : layout.mediaWidth,
    inspectorWidth: layout.inspectorWidth === DEFAULT_LAYOUT.inspectorWidth ? NARROW_WIDTHS.inspectorWidth : layout.inspectorWidth,
  };
}

/** A window too narrow for both side panels and a usable viewer. */
export const isCompactWindow = (windowWidth: number): boolean => windowWidth > 0 && windowWidth < COMPACT_WINDOW_PX;

/**
 * How much of an editor a window can hold, by Android's own cuts.
 *
 * The thresholds above (1440, 1280) were drawn for desktop windows and stop at
 * this window's 1024 px minimum, because below that there was never anything
 * to show. A tablet or a phone goes under it, so the three classes Android
 * publishes are used from here on, unchanged, rather than a second set of
 * numbers invented for this app:
 *
 *   compact   width < 600dp     a phone upright
 *   medium    600dp - 839dp     a small tablet, or a phone on its side
 *   expanded  840dp and up      a ten-inch tablet, and every desktop window
 *
 * A dp is a CSS pixel at the default density, which is what the page measures,
 * so the numbers carry over as they are. Everything this editor is written for
 * today lands in `expanded` - its 1024 px minimum is well inside it - so
 * nothing on a desktop changes; the other two classes are what a port has to
 * answer for.
 */
export type WindowSizeClass = 'compact' | 'medium' | 'expanded';

export const MEDIUM_WINDOW_PX = 600;
export const EXPANDED_WINDOW_PX = 840;

/**
 * Android publishes a height class too, and it is not decoration.
 *
 * A phone on its side measures about 832 by 384: wide enough to pass for a
 * tablet by width alone, and far too short to stack a picture over a timeline.
 * Judged on width only, the editor opened the Library, the Inspector and the
 * Mixer at once on top of 384 px, the picture was left about 40 px tall, and
 * its empty card spilled out over the title bar - which is exactly what the
 * first APK did on a real phone.
 *
 * 480dp is Android's own line for compact height, used here as it is rather
 * than a number invented for this app.
 */
export const COMPACT_HEIGHT_PX = 480;

/**
 * The class of a window, by both of its sides.
 *
 * `windowHeight` is optional so a caller that only has the width still gets
 * the old answer; passing it is what makes a phone held sideways compact.
 */
export function windowSizeClass(windowWidth: number, windowHeight = 0): WindowSizeClass {
  if (windowHeight > 0 && windowHeight < COMPACT_HEIGHT_PX) return 'compact';
  if (!(windowWidth > 0) || windowWidth >= EXPANDED_WINDOW_PX) return 'expanded';
  return windowWidth >= MEDIUM_WINDOW_PX ? 'medium' : 'compact';
}

/**
 * Which panels a window of this class shows at once.
 *
 * Expanded and medium are both the editor as it stands: the side panels fold
 * on their own below COMPACT_WINDOW_PX and open as drawers over the picture,
 * which is what a tablet held upright wants and needs nothing added. Compact
 * is the one that changes: it can hold one panel at a time, so the picture
 * stays and the rest becomes a chooser.
 */
export interface PanelPlan {
  /** Only one of media / timeline / inspector at a time, the picture above it. */
  onePanelAtATime: boolean;
}

/**
 * How much of a phone the picture takes, with one panel under it.
 *
 * A share, not a number of pixels: a phone upright and a phone on its side
 * are both compact, and their heights are nothing alike. The floor is what a
 * 16:9 picture needs to be worth looking at at 360dp of width (about 202dp),
 * rounded up; the ceiling leaves the panel under it more than the timeline's
 * own minimum.
 */
export const PHONE_VIEWER_SHARE = 0.4;
export const PHONE_VIEWER_MIN_PX = 210;

/**
 * And a floor under the floor, for a phone held sideways.
 *
 * 210 was drawn for a phone upright, where there are 800 px of height to share
 * out. Sideways there are 384, and 210 of them for the picture left the panel
 * under it about 100: not a timeline, a sliver. So the ceiling wins over the
 * 210 when they disagree, and this is the number that stops the picture from
 * disappearing altogether.
 */
export const PHONE_VIEWER_FLOOR_PX = 120;

/**
 * And what the timeline is allowed to shrink to on a phone.
 *
 * Its usual minimum is 170, drawn for a window where the timeline is always on
 * screen and has to stay worth having. On a phone it is not always on screen:
 * the tabs put the Timeline, the Library and the Inspector in turns, so a
 * short timeline is a glance and not a workplace. Held sideways there are 384
 * px to share between a picture, a panel and the tabs, and somebody has to
 * give way. It is this one, because rotating the phone is something people do
 * to see the picture bigger, not smaller.
 */
export const PHONE_TIMELINE_MIN_PX = 120;

/**
 * And on a phone held sideways, the picture goes BESIDE the panel, not above.
 *
 * This is the lesson from the editors that live on Android. KineMaster is
 * landscape-first and lays itself out like a desktop editor; CapCut is
 * upright-first with big buttons. Neither of them stacks a desktop's rows into
 * 360 px of height, because it cannot be done: the title bar, the picture's
 * own header, the transport and the tabs are about 170 px before a single
 * frame of video is drawn.
 *
 * Sideways there are 780 px of width and 360 of height. So the layout turns
 * with the phone and spends what it has: the picture takes a little over half
 * the width and the whole height, and the panel takes the rest.
 *
 * `sideBySide` is only ever true in this one case - a compact window that is
 * wider than it is tall. Upright, and on every desktop window, nothing moves.
 */
export const PHONE_VIEWER_WIDTH_SHARE = 0.56;

/**
 * And how much of it the picture actually asks for.
 *
 * A share alone spends the same width on every project, and most of what it
 * spends on a vertical one is black. Measured on the phone sideways: 780 px
 * of window, 437 of them to the viewer, and a 9:16 picture 186 px wide in the
 * middle of it - 250 px of letterbox, while the panel beside it had 322 and
 * the Inspector's six tabs did not fit in that.
 *
 * So the width is asked of the picture: as tall as the column allows, how
 * wide does this project come out? A 16:9 project wants more than the share
 * and is held to it; a 9:16 project wants a third of it and is given the
 * floor, which is what the transport row underneath needs to stay whole
 * (timecode, four buttons and the full-screen button: about 320 px).
 *
 * Nothing upright changes: the picture is above the panel there, and width
 * was never the scarce side.
 */
export const PHONE_VIEWER_MIN_WIDTH_PX = 320;
/** The viewer's own header and transport row, above and below the picture. */
export const PHONE_VIEWER_CHROME_PX = 92;
/** Breathing room either side of the picture, so it is not wall to wall. */
export const PHONE_VIEWER_PADDING_PX = 16;

export function phoneSideBySide(windowWidth: number, windowHeight: number): boolean {
  return (
    windowSizeClass(windowWidth, windowHeight) === 'compact' &&
    windowWidth > windowHeight
  );
}

/**
 * The picture's width when it sits beside the panel.
 *
 * With no project to go on it is the old share, which is also what the share
 * means now: a ceiling. `pictureAspect` is width over height.
 */
export function phoneViewerWidth(spaceWidth: number, spaceHeight = 0, pictureAspect = 0): number {
  const ceiling = Math.round(spaceWidth * PHONE_VIEWER_WIDTH_SHARE);
  if (!(spaceHeight > 0) || !(pictureAspect > 0)) return ceiling;
  const pictureHeight = Math.max(0, spaceHeight - PHONE_VIEWER_CHROME_PX);
  const wanted = Math.round(pictureHeight * pictureAspect) + PHONE_VIEWER_PADDING_PX;
  // The floor never climbs over the ceiling: on a very narrow window the
  // share still wins, because there is nothing to give away.
  const floor = Math.min(ceiling, PHONE_VIEWER_MIN_WIDTH_PX);
  return Math.min(ceiling, Math.max(floor, wanted));
}

/** The picture's height on a phone, for a workspace this tall. */
export function phoneViewerHeight(spaceHeight: number): number {
  if (!(spaceHeight > 0)) return PHONE_VIEWER_MIN_PX;
  const share = Math.round(spaceHeight * PHONE_VIEWER_SHARE);
  const ceiling = Math.max(PHONE_VIEWER_FLOOR_PX, spaceHeight - PHONE_TIMELINE_MIN_PX - TOUCH_TARGET_PX);
  // El techo manda: es el que deja sitio a la línea de tiempo y a las
  // pestañas. Antes el 210 se imponía después y se lo comía.
  return Math.min(ceiling, Math.max(PHONE_VIEWER_MIN_PX, share));
}

/**
 * How wide the timeline's track headers are.
 *
 * 168px is right beside a 1600px timeline and takes 43% of a 390px one,
 * which was the worst thing about the editor on a phone. Narrowing the number
 * alone did not work - at 140px every audio track read "Audi..." while the
 * video tracks still read "Video 1", which looks like a bug rather than a
 * choice. What makes the room is taking the four per-track buttons out: on a
 * phone they move into the track's own menu, which a long press opens, and the
 * header keeps the name and a mark for any state that is actually ON. Most
 * tracks are in no state at all, so most headers are just a name, and 104px
 * holds "Video 1" and "Audio 1" whole.
 */
export const TRACK_HEADER_PX = 168;
/*
  Y 104 seguían siendo mucho.

  En un teléfono de 390 px, 104 de nombres de pista son el 27% de la línea de
  tiempo gastados en «Video 2», «Video 1», «Audio 1» -tres palabras que no
  cambian nunca y que el color de la pista ya dice-. Los editores de teléfono
  no enseñan ninguna. Aquí se quedan, porque sin ellas no hay dónde tocar para
  el menú de la pista ni dónde ver que una está muda, pero en 72: entra
  «Video 1» entero en letra de 12 px y la línea de tiempo gana 32 px.
*/
export const TRACK_HEADER_COMPACT_PX = 72;

export const trackHeaderWidth = (size: WindowSizeClass): number =>
  size === 'compact' ? TRACK_HEADER_COMPACT_PX : TRACK_HEADER_PX;

/** Whether the track headers show their four buttons, or hand them to the menu. */
export const trackButtonsInHeader = (size: WindowSizeClass): boolean => size !== 'compact';

/**
 * There was a second field here, sidePanelsOverlay, true for medium and
 * compact. Nothing ever used it, and the reason is worth keeping: the editor
 * already does that, and has for longer. Below COMPACT_WINDOW_PX (1280) the
 * side panels fold away and open as drawers over the picture, which is both
 * what Android's medium class asks for and a more generous threshold than its
 * 840. Measured at 700px in the running app: the picture gets 640 of the 700
 * and there are no side columns at all (touch.mjs step 11). Implementing the
 * field would have been a second mechanism for a behaviour that exists, so it
 * is gone instead.
 */
export function panelPlan(windowWidth: number, windowHeight = 0): PanelPlan {
  return { onePanelAtATime: windowSizeClass(windowWidth, windowHeight) === 'compact' };
}

/** Keyboard step for a focused border; Shift moves four times as far. */
export const LAYOUT_STEP_PX = 16;

export const LAYOUT_STORAGE_KEY = 'scf.panelLayout.v1';

function clampOne(value: number, limit: Limit, ceiling: number): number {
  const top = Math.max(limit.min, Math.min(limit.max, ceiling));
  const safe = Number.isFinite(value) ? value : limit.min;
  return Math.round(Math.min(top, Math.max(limit.min, safe)));
}

/**
 * Fit a layout into the space the editor has.
 *
 * `space` is the area below the toolbar. Before it has been measured (zero),
 * only the fixed limits apply. When the window is too small for every minimum
 * at once, the minimums win and the page scrolls nothing - the preview is what
 * gives way last.
 */
export function clampLayout(layout: PanelLayout, space: { width: number; height: number }): PanelLayout {
  const width = space.width > 0 ? space.width : Number.POSITIVE_INFINITY;
  const height = space.height > 0 ? space.height : Number.POSITIVE_INFINITY;

  // Widening the media panel stops where the preview would get too narrow; it
  // does not push the inspector smaller.
  const inspectorAsIs = clampOne(layout.inspectorWidth, LAYOUT_LIMITS.inspectorWidth, Number.POSITIVE_INFINITY);
  const mediaWidth = clampOne(layout.mediaWidth, LAYOUT_LIMITS.mediaWidth, width - MIN_PREVIEW_WIDTH - inspectorAsIs);
  const inspectorWidth = clampOne(
    layout.inspectorWidth,
    LAYOUT_LIMITS.inspectorWidth,
    width - MIN_PREVIEW_WIDTH - mediaWidth,
  );
  const timelineHeight = clampOne(layout.timelineHeight, LAYOUT_LIMITS.timelineHeight, height - MIN_PREVIEW_HEIGHT);
  // The timeline under that row never gets less than its own minimum.
  const browserHeight = clampOne(layout.browserHeight, LAYOUT_LIMITS.browserHeight, height - LAYOUT_LIMITS.timelineHeight.min);

  return { mediaWidth, inspectorWidth, timelineHeight, browserHeight };
}

/** `layout` with one panel grown by `growPx` (negative shrinks it), then fitted. */
export function resizePanel(
  layout: PanelLayout,
  key: LayoutKey,
  growPx: number,
  space: { width: number; height: number },
): PanelLayout {
  return clampLayout({ ...layout, [key]: layout[key] + growPx }, space);
}

/** A stored layout, field by field: anything missing or malformed takes its default. */
export function parseLayout(raw: string | null): PanelLayout {
  if (!raw) return { ...DEFAULT_LAYOUT };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
  const source = (parsed && typeof parsed === 'object' ? parsed : {}) as Partial<Record<LayoutKey, unknown>>;
  const field = (key: LayoutKey): number => {
    const value = source[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : DEFAULT_LAYOUT[key];
  };
  return clampLayout(
    {
      mediaWidth: field('mediaWidth'),
      inspectorWidth: field('inspectorWidth'),
      timelineHeight: field('timelineHeight'),
      browserHeight: field('browserHeight'),
    },
    { width: 0, height: 0 },
  );
}

export function loadLayout(): PanelLayout {
  try {
    return parseLayout(window.localStorage.getItem(LAYOUT_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_LAYOUT };
  }
}

export function saveLayout(layout: PanelLayout): void {
  try {
    window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // Storage blocked: the layout simply does not survive a restart.
  }
}
