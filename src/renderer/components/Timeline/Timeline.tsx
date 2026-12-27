import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Diamond,
  Headphones,
  AudioLines,
  AudioWaveform,
  Clapperboard,
  Film,
  GalleryHorizontal,
  Type,
  ArrowDown,
  Gauge,
  Link2,
  ArrowUp,
  Copy,
  Palette,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Crosshair,
  Eye,
  EyeOff,
  Flag,
  Hand,
  Layers,
  LayoutGrid,
  Lock,
  Video,
  Speech,
  Youtube,
  LockOpen,
  Magnet,
  Maximize2,
  Mic,
  Music2,
  MousePointer2,
  Pencil,
  Plus,
  Scissors,
  Snowflake,
  Trash2,
  Volume2,
  Upload,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type { Clip, Marker, MediaAsset, Track } from '@shared/types';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '@renderer/components/ContextMenu';
import { useKeyframeWindow } from '@renderer/components/Keyframes/KeyframeWindow';
import { useMediaStore } from '@renderer/store/useMediaStore';
import { CUT_EVENT, useProjectStore } from '@renderer/store/useProjectStore';
import { framesToTimecode } from '@shared/utils/timecode';
import { dismissNotification, notify } from '@renderer/notifications/notifications';
import { suggestProxies } from '@renderer/media/useProxies';
import { keyLabel, t, useT, type MessageKey } from '@renderer/i18n';
import { tip } from '@renderer/components/Tooltip/Tooltip';
import { DetachButton } from '@renderer/components/Layout/DetachButton';
import { MAX_PIXELS_PER_FRAME, MIN_PIXELS_PER_FRAME } from './zoom';
import { clipEndFrame, clipsInPaintOrder, clipsOnTrack, razorClick } from './timelineOps';
import { trimTargetAt, type TrimTarget } from './trimModes';
import { isLinked } from './linkGroups';
import { assetHasSound, canDetachAudio, pairedClip, rejoinState, syncOffset, syncOffsetLabel, syncOffsets } from './detachAudio';
import { detachSelectionAudio, rejoinSelectionAudio } from '@renderer/hooks/useTransport';
import { currentLoopRange } from '@renderer/timing/loopRange';
import { SpeedDialog } from './SpeedDialog';
import { collectSnapTargets, pixelToFrame, snapClipMove, snapFrame, type SnapTarget } from './snapping';
import { ASSET_DRAG_TYPE, dropLandings, mainTrackOf, planDrop } from './dropPlacement';
import { clipsInMarquee } from './marquee';
import { importDroppedFiles } from '@renderer/media/importMedia';
import { emitScrub } from '@renderer/audio/scrubAudio';
import { canMoveTrack, timelineRows } from './trackRows';
import { useIndicator } from '@renderer/motion/useIndicator';
import { wheelZoomFactor } from './zoomMotion';
import type { ClipAppearance } from '@renderer/media/clipContent';
import { useLocalFamilies } from '@renderer/text/useLocalFamilies';
import { durationFromEdge, transitionAt, transitionBoxes } from './transitionBoxes';
import {
  cutNear,
  cutsOf,
  MIN_TRANSITION_FRAMES,
  presetKind,
  presetLabel,
  presetOf,
  isTransitionPreset,
  shortfall,
  TRANSITION_PRESETS,
  transitionWindow,
  transitionsOf,
  type BuiltinTransitionPreset,
  type TimelineCut,
  type TransitionPreset,
} from '@renderer/timing/transitions';
import { newTransitionFrames } from '@renderer/timing/transitionLength';
import { TITLE_SECONDS, titleDropPlacement } from '@renderer/text/titleClip';
import { isTemplateId } from '@renderer/text/templates';
import {
  EFFECT_DRAG_TYPE,
  TITLE_DRAG_TYPE,
  TRANSITION_DRAG_TYPE,
  libraryDragKind,
  useLibraryDragStore,
  type LibraryDragKind,
} from '@renderer/components/MediaLibrary/libraryDrag';
import { applyLibraryItem, effectClipAt, isLibraryEffectItem } from '@renderer/fx/applyLibraryItem';
import { smoothZoom, zooming } from './smoothZoom';
import { canRemoveSilences } from '@renderer/edit/silences';
import { useSilenceDialogStore } from '@renderer/edit/silenceDialog';
import { useSceneDialog } from '@renderer/components/SceneCuts/SceneCutsDialog';
import { canFreezeAtPlayhead, freezeFrame } from '@renderer/edit/freezeRun';
import { canCompound } from '@renderer/edit/compound';
import { makeCompound } from '@renderer/edit/compoundRun';
import { canMulticam } from '@renderer/edit/multicam';
import { makeMulticam } from '@renderer/edit/multicamRun';
import { copyChapters } from '@renderer/edit/chaptersRun';
import { fillerPlan } from '@renderer/edit/fillers';
import { OPEN_TTS_EVENT } from '@renderer/tts/events';
import { toggleMixer, useMixerOpen } from '@renderer/components/Mixer/mixerToggle';
import { narrateCaptions, readTitleAloud } from '@renderer/tts/speak';
import { layoutsFor, type SplitLayout } from '@renderer/edit/splitScreen';
import { useVoiceoverDialog } from '@renderer/voiceover/VoiceoverDialog';
import { useBeatDialog } from '@renderer/components/Beats/BeatDialog';
import { addAdjustmentLayer } from '@renderer/edit/adjustment';
import { withActivity } from '@renderer/activity/activity';
import { assetLengthFrames } from '@renderer/media/assetLength';
import { coarsePointer, edgeGrabPx } from '@renderer/layout/pointerTargets';
import { trackButtonsInHeader, trackHeaderWidth } from '@renderer/layout/layoutSizes';
import { useWindowSizeClass } from '@renderer/layout/useWindowSizeClass';
import { setBackgroundRemoval } from '@renderer/matting/mattes';
import TimelineCanvas, {
  type ClipHover,
  type LibraryDropHint,
  RULER_HEIGHT,
  TRACK_TYPE_COLORS,
  TRACK_GAP,
  fitTrackHeight,
  setRowLayout,
  setTrackHeight,
  hitsPlayheadScissors,
  markerAtPixel,
  trackIndexAtY,
  trackRowHeight,
  trackRowTop,
  setRowScroll,
} from './TimelineCanvas';

/** Width of the grab zone at each end of a clip, in pixels. */
const TRIM_HANDLE_PX = 6;
/** How near a fade grip a press counts as grabbing it. */
const FADE_GRIP_PX = 7;
/** The strip along the top of a clip where the fade grips live. */
const FADE_GRIP_ZONE_PX = 12;

/** A track header lower than this lays out on one line. */
const LOW_HEADER_PX = 52;

/** Asks the app to show the inspector: a double-clicked transition opens there. */
export const SHOW_INSPECTOR_EVENT = 'scf:show-inspector';

type DragMode =
  | { kind: 'none' }
  | { kind: 'scrub' }
  /** Pressed the scissors on the playhead: a click cuts, a drag scrubs. */
  | { kind: 'scissors'; startClientX: number }
  | {
      kind: 'move';
      clipId: string;
      grabOffsetFrames: number;
      /** The clips when the drag began: clips pushed aside go back if passed. */
      base: Record<string, Clip>;
    }
  | { kind: 'trim'; clipId: string; edge: 'start' | 'end' }
  /** A fade grip in one of the clip's top corners. */
  | { kind: 'fade'; clipId: string; edge: 'in' | 'out' }
  /**
   * The trim tool: which trim was picked up, where the drag began, and the
   * clips as they were then - slip and slide are worked out from that start,
   * so dragging back and forth does not pile trims onto the neighbours.
   */
  | { kind: 'smartTrim'; target: TrimTarget; startFrame: number; base: Record<string, Clip> }
  | { kind: 'pan'; startClientX: number; startScrollLeft: number; startClientY?: number; startScrollTop?: number }
  /** Two fingers: the time between them is held while they spread or close (touch). */
  | { kind: 'pinch'; startGap: number; startPixelsPerFrame: number; anchorX: number }
  /** An edge of a transition: its length follows, both sides together when centred. */
  | { kind: 'transitionEdge'; transitionId: string; cut: number }
  | {
      /** Rubber band from an empty spot; a plain click still moves the playhead. */
      kind: 'marquee';
      /** Start in CONTENT space, so the band survives the view scrolling. */
      startContentX: number;
      startY: number;
      /** Selection to add to (Shift / Ctrl), or empty for a fresh one. */
      base: string[];
      additive: boolean;
      moved: boolean;
    }
  | {
      /** Several selected clips dragged together. */
      kind: 'group';
      anchorId: string;
      grabOffsetFrames: number;
      origins: Map<string, number>;
      /** The clips when the drag began; every move of the group is placed from these. */
      base: Record<string, Clip>;
      /** A click (no drag) on a clip inside a selection narrows to that clip. */
      collapseTo: string | null;
      /** Alt was held: narrow to that clip alone, linked partners and all. */
      collapseExact: boolean;
      moved: boolean;
    };

/** Pointer travel, in pixels, before a press becomes a drag. */
const DRAG_THRESHOLD_PX = 4;

export interface MarqueeRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Multi-track timeline: track headers plus the canvas editing surface. */
export function Timeline(): JSX.Element {
  // On a phone the header keeps the name and the states that are on; the four
  // buttons move into the track menu, which a long press opens. That is what
  // makes 104px enough - 168px beside a 390px timeline was 43% of it.
  const windowSize = useWindowSizeClass();
  /** Una ventana de teléfono. */
  const unaMano = windowSize === 'compact';
  const headerWidth = trackHeaderWidth(windowSize);
  const headerButtons = trackButtonsInHeader(windowSize);
  // Re-renders the toolbar when the language changes; menus read `t` as they open.
  const tr = useT();
  const mixerOpen = useMixerOpen((state) => state.open);
  const keyframesOpen = useKeyframeWindow((state) => state.open);
  const project = useProjectStore((state) => state.project);
  const ui = useProjectStore((state) => state.ui);
  const waveforms = useMediaStore((state) => state.waveforms);
  const filmstrips = useMediaStore((state) => state.filmstrips);
  const contentVersion = useMediaStore((state) => state.contentVersion);
  const clipAppearance = useMediaStore((state) => state.clipAppearance);
  const assets = useProjectStore((state) => state.assets);
  const store = useProjectStore;
  // Clips whose file is missing are drawn offline, not as healthy clips that play nothing.
  const offlineUris = useMemo(
    () => new Set(assets.filter((asset) => asset.missing).map((asset) => asset.uri)),
    [assets],
  );
  // Where a clip runs out of footage under a transition: drawn as a red edge.
  const transitionShortfalls = useMemo(() => {
    const lengthOf = (clip: Clip): number | undefined => {
      const asset = assets.find((candidate) => candidate.uri === clip.sourceUri);
      return !asset || asset.kind === 'image' || clip.title ? undefined : assetLengthFrames(asset, project.fps);
    };
    const result = new Map<string, { tail: number; head: number }>();
    for (const transition of transitionsOf(project)) {
      const from = project.clips[transition.fromClipId];
      const to = project.clips[transition.toClipId];
      if (from && to) result.set(transition.id, shortfall(transition, from, to, lengthOf));
    }
    return result;
  }, [assets, project]);

  // Detached picture and sound that have drifted apart: the frames each is
  // off by, drawn on both (Premiere's red sync marks).
  const syncMarks = useMemo(() => syncOffsets(project.clips), [project.clips]);
  // What loop playback goes round, shown on the ruler while it is on.
  const loopRange = ui.loopPlayback
    ? currentLoopRange(project, ui)
    : null;

  // The installed fonts arriving is a change to what the canvas says: a
  // title whose font is missing gets its note then.
  const localFamilies = useLocalFamilies();
  const canvasLabels = useMemo(
    () => ({
      offline: tr('timeline.mediaOffline'),
      keyframes: (count: number) => tr('timeline.keyframes', { count }),
      fontMissing: tr('title.fontMissingShort'),
    }),
    [tr, localFamilies],
  );
  const appearanceButtonRef = useRef<HTMLButtonElement>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  // The track headers, kept level with the rows: the clips' box owns the scroll.
  const headerListRef = useRef<HTMLDivElement>(null);
  // Kept twice on purpose: the state lays the rows out, and the ref is what the
  // pointer handlers read - they are made once with their own dependencies, and
  // a scroll must not leave them working from where the rows used to be.
  const scrollTopRef = useRef(0);
  /**
   * The fingers on the canvas, by pointer id. Two of them are a pinch; one on
   * an empty stretch slides the view about. A mouse never appears here, so
   * nothing it does changes - and TimelineCanvas asks for touch-action: none,
   * which is what lets a finger's drag reach these handlers at all instead of
   * being taken for a scroll.
   */
  const touchesRef = useRef(new Map<number, { x: number; y: number }>());
  /**
   * Set while a press on the canvas is being answered, so the selection it
   * makes is not then revealed.
   *
   * A clip clicked was in front of the user's eyes already; scrolling the view
   * under their hand moves the clip out from under the pointer, which breaks
   * the very next thing they do with it - a right-click on a clip only half in
   * view opened the menu of whatever slid into its place (tests/ui/tts-plus).
   * The reveal is for a selection made somewhere else: the viewer, the
   * keyboard, the transcript.
   */
  const revealSkipRef = useRef(false);
  /** A finger held still on a clip opens its menu, where a mouse would right-click. */
  const longPressRef = useRef<number | null>(null);
  const cancelLongPress = (): void => {
    if (longPressRef.current !== null) window.clearTimeout(longPressRef.current);
    longPressRef.current = null;
  };
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [bodyHeight, setBodyHeight] = useState(0);
  const dragRef = useRef<DragMode>({ kind: 'none' });
  const [activeSnap, setActiveSnap] = useState<SnapTarget | null>(null);
  // A title, transition or effect being dragged from the library, and where it would land.
  const libraryDragging = useLibraryDragStore((state) => state.dragging);
  // A clip being dragged from the media panel, and the frame and track it is over.
  const draggedAsset = useLibraryDragStore((state) => state.asset);
  const [assetTarget, setAssetTarget] = useState<{ frame: number; trackId: string | null } | null>(null);
  useEffect(() => {
    if (!draggedAsset) setAssetTarget(null);
  }, [draggedAsset]);
  // The clips a drop has just put down: they land with a small bounce (TimelineCanvas).
  const [landing, setLanding] = useState<{ ids: readonly string[]; at: number } | null>(null);
  const [, setScrubEnded] = useState(0);
  // Razor cuts just made, each flashed for a moment on its tracks.
  const [cutFlashes, setCutFlashes] = useState<Array<{ id: number; frame: number; trackIds: string[] }>>([]);
  useEffect(() => {
    let next = 0;
    const onCut = (event: Event): void => {
      const detail = (event as CustomEvent<{ frame: number; trackIds: string[] }>).detail;
      if (!detail) return;
      const id = (next += 1);
      setCutFlashes((current) => [...current, { id, frame: detail.frame, trackIds: detail.trackIds }]);
      window.setTimeout(() => setCutFlashes((current) => current.filter((flash) => flash.id !== id)), 450);
    };
    window.addEventListener(CUT_EVENT, onCut);
    return () => window.removeEventListener(CUT_EVENT, onCut);
  }, []);
  const [libraryTarget, setLibraryTarget] = useState<
    | { kind: 'title'; trackId: string | null; start: number; end: number }
    | { kind: 'transition'; cut: TimelineCut | null }
    | { kind: 'effect'; clipId: string | null }
    | null
  >(null);
  useEffect(() => {
    if (!libraryDragging) setLibraryTarget(null);
  }, [libraryDragging]);
  /** The clip whose Speed/Duration dialog is open, if any. */
  const [speedFor, setSpeedFor] = useState<string | null>(null);
  /** The chosen tool's highlight, which slides from tool to tool. */
  const toolIndicator = useIndicator<HTMLDivElement, HTMLSpanElement>(ui.tool);

  // Ctrl+R opens it for the selected clip, the key Resolve uses for its
  // Retime controls. Premiere puts this on the right-click menu only.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'r') return;
      const selected = store.getState().ui.selectedClipIds;
      if (selected.length !== 1) return;
      event.preventDefault();
      setSpeedFor(selected[0]);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [store]);
  const [viewportWidth, setViewportWidth] = useState(1200);
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [renamingMarkerId, setRenamingMarkerId] = useState<string | null>(null);
  const [marquee, setMarquee] = useState<MarqueeRect | null>(null);
  const [hover, setHover] = useState<ClipHover | null>(null);
  const [overScissors, setOverScissors] = useState(false);
  /** The pointer is on a transition's edge: the cursor says it can be dragged. */
  const [overTransitionEdge, setOverTransitionEdge] = useState(false);

  const { menu, open: openMenu, close: closeMenu } = useContextMenu();

  // Picture tracks on top, the topmost layer first; audio underneath.
  const tracks = timelineRows(project.tracks);
  const renamingMarker = project.markers.find((marker) => marker.id === renamingMarkerId);
  const selectedMarker = project.markers.find((marker) => marker.id === ui.selectedMarkerId);
  const contentWidth = Math.max(
    viewportWidth,
    (project.durationFrames + project.fps * 5) * ui.pixelsPerFrame,
  );
  // Rows as tall as the room allows (TimelineCanvas.fitTrackHeight), picture rows taller than the rest,
  // laid out before anything below places one.
  setTrackHeight(fitTrackHeight(bodyHeight, tracks));
  setRowLayout(tracks);
  // How tall the whole stack is, and how far down it we are: the canvas paints
  // and every hit test measures through this (TimelineCanvas.setRowScroll).
  const contentHeight = trackRowTop(tracks.length) + 8;
  setRowScroll(scrollTop);
  const mainTrackId = mainTrackOf(project.tracks)?.id ?? null;

  // The height the rows have to fill.
  useLayoutEffect(() => {
    const element = bodyRef.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setBodyHeight(Math.round(entry.contentRect.height)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    // clientWidth and clientHeight, not the content box: they leave out the
    // scrollbars, and the canvas must not be drawn underneath one.
    const observer = new ResizeObserver(() => {
      setViewportWidth(element.clientWidth);
      setViewportHeight(element.clientHeight);
      // The store fits and reveals content, so it needs the width too.
      store.getState().setUi({ viewportWidthPx: element.clientWidth });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [store]);

  // Zoom and reveal set the scroll offset in the store; apply it to the
  // element. After layout, so a zoom-out that shrinks the content has already
  // shrunk it and the offset is not clamped against the old width.
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element && Math.abs(element.scrollLeft - ui.scrollLeftPx) > 1) {
      element.scrollLeft = ui.scrollLeftPx;
    }
  }, [ui.scrollLeftPx, ui.pixelsPerFrame]);

  /**
   * A selected clip on a track scrolled out of sight is brought into view.
   *
   * A clip can be chosen without the timeline being touched - from the viewer,
   * by a keyboard step, from the transcript - and with many tracks the one
   * chosen may be below the fold. The time axis has had `revealFrames` for
   * this all along; the rows had nothing, so the selection simply could not be
   * seen. It moves as little as it takes, the way a list scrolls to a focused
   * row, which is why a clip already in view is left exactly where it is -
   * otherwise every click would jump the view.
   *
   * Keyed on the selection alone, and the rows are read inside: `tracks` is a
   * fresh array on every render, so depending on it would run this - and read
   * clientHeight, forcing layout - on every change to the project, which
   * during a burst of undos is every frame.
   */
  const revealRow = useCallback(
    (trackId: string | null | undefined): void => {
      // Brought about by a press on the canvas: it was already in view. The
      // flag is consumed here, and let go on pointer up for a press that
      // selected nothing, so it never swallows the reveal after it.
      if (revealSkipRef.current) {
        revealSkipRef.current = false;
        return;
      }
      const element = scrollRef.current;
      if (!element || !trackId || element.clientHeight <= RULER_HEIGHT) return;
      const index = timelineRows(store.getState().project.tracks).findIndex((track) => track.id === trackId);
      if (index < 0) return;
      // trackRowTop already counts the ruler, and the rows are painted at
      // trackRowTop - scrollTop: so the stretch that can actually be seen runs
      // from scrollTop + RULER_HEIGHT (anything above that is behind the
      // ruler) to scrollTop + clientHeight. Getting this wrong by the ruler's
      // height put a row exactly where the ruler covers it, and a right-click
      // then opened the menu of whatever had slid into its place.
      const top = trackRowTop(index);
      const bottom = top + trackRowHeight(index);
      const view = element.scrollTop;
      if (top < view + RULER_HEIGHT) element.scrollTop = Math.max(0, top - RULER_HEIGHT - 4);
      else if (bottom > view + element.clientHeight) element.scrollTop = bottom - element.clientHeight + 4;
    },
    [store],
  );

  // A clip selected elsewhere brings its own track into view.
  const firstSelected = ui.selectedClipIds[0];
  useLayoutEffect(() => {
    if (!firstSelected) return;
    revealRow(store.getState().project.clips[firstSelected]?.trackId);
  }, [firstSelected, revealRow, store]);

  /**
   * And so does a track that becomes the chosen one - which is how a track
   * just added is seen.
   *
   * A captions or music track is inserted ABOVE the others, so on a timeline
   * already scrolled it is born behind the ruler: it existed, held the clips
   * it should, and could not be clicked. Two effects rather than one because
   * each has to fire only for its own change: while a clip stays selected its
   * track would otherwise win over the track just made.
   */
  const selectedTrackId = ui.selectedTrackId;
  useLayoutEffect(() => {
    revealRow(selectedTrackId);
  }, [selectedTrackId, revealRow]);

  // Ctrl+wheel zooms around the pointer, like every editor. Registered by hand
  // because React's onWheel is passive and cannot stop the page from scrolling.
  // A touchpad pinch arrives as Ctrl+wheel too, in small steps: the zoom is in
  // proportion to the delta (zoomMotion.ts), and the canvas eases to it.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const anchor = event.clientX - element.getBoundingClientRect().left;
      store.getState().zoomBy(wheelZoomFactor(event.deltaY, event.deltaMode), anchor);
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [store]);

  /*
    Playing past the edge of the view turns the page, as Premiere's "page
    scroll" does: the view jumps so the playhead starts again near the left,
    and holds still until it reaches the edge again. Never a continuous
    scroll - the whole timeline moving under the eye at 30 fps is the one
    thing that makes a long play tiring to watch - and never animated.
  */
  useEffect(
    () =>
      store.subscribe((state, previous) => {
        if (!state.ui.isPlaying || state.project.currentFrame === previous.project.currentFrame) return;
        const { pixelsPerFrame, scrollLeftPx, viewportWidthPx } = state.ui;
        if (!(viewportWidthPx > 0)) return;
        const x = state.project.currentFrame * pixelsPerFrame - scrollLeftPx;
        if (x >= 0 && x <= viewportWidthPx - 2) return;
        const lead = x < 0 ? viewportWidthPx * 0.9 : viewportWidthPx * 0.05;
        state.setUi({ scrollLeftPx: Math.max(0, state.project.currentFrame * pixelsPerFrame - lead) });
      }),
    [store],
  );

  // The canvas paints in scroll-space, so it needs the live scroll offset.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    const onScroll = (): void => {
      // An eased zoom owns the offset until it lands (smoothZoom).
      if (zooming()) return;
      store.getState().setUi({ scrollLeftPx: element.scrollLeft });
    };
    element.addEventListener('scroll', onScroll, { passive: true });
    return () => element.removeEventListener('scroll', onScroll);
  }, [store]);

  const clipAtPoint = useCallback(
    (x: number, y: number): { clip: Clip; edge: 'start' | 'end' | null } | null => {
      const trackIndex = trackIndexAtY(y);
      const track = tracks[trackIndex];
      if (!track) return null;

      const frame = (x + ui.scrollLeftPx) / ui.pixelsPerFrame;

      // Topmost first: the reverse of the order the canvas paints in, so the
      // clip a click selects is the one that is visibly on top.
      const topmostFirst = clipsInPaintOrder(project, track.id, ui.selectedClipIds).reverse();
      for (const clip of topmostFirst) {
        if (frame < clip.startFrame || frame > clipEndFrame(clip)) continue;

        const startX = clip.startFrame * ui.pixelsPerFrame - ui.scrollLeftPx;
        const endX = clipEndFrame(clip) * ui.pixelsPerFrame - ui.scrollLeftPx;

        // A finger gets half a touch target, a mouse the drawn handle; neither
        // takes more than a third of the clip, so its middle stays grabbable.
        const grab = edgeGrabPx(TRIM_HANDLE_PX, coarsePointer(), Math.abs(endX - startX));
        if (Math.abs(x - startX) <= grab) return { clip, edge: 'start' };
        if (Math.abs(x - endX) <= grab) return { clip, edge: 'end' };
        return { clip, edge: null };
      }
      return null;
    },
    [project, tracks, ui.pixelsPerFrame, ui.scrollLeftPx, ui.selectedClipIds],
  );

  /* Context menus -------------------------------------------------------- */

  const trackMenuItems = useCallback(
    (track: Track): ContextMenuItem[] => {
      const state = store.getState();
      const index = tracks.findIndex((candidate) => candidate.id === track.id);
      const clipCount = clipsOnTrack(state.project, track.id).length;

      return [
        {
          label: t('timeline.renameTrack'),
          icon: Pencil,
          onSelect: () => setRenamingTrackId(track.id),
        },
        { separator: true },
        {
          label: t('timeline.addTrackAbove'),
          icon: Plus,
          onSelect: () => state.addTrackAt(track.type, index),
        },
        {
          label: t('timeline.addTrackBelow'),
          icon: Plus,
          onSelect: () => state.addTrackAt(track.type, index + 1),
        },
        { separator: true },
        {
          label: t('timeline.moveUp'),
          icon: ArrowUp,
          // Within its group: a picture track never goes below the audio.
          disabled: !canMoveTrack(tracks, track.id, -1),
          onSelect: () => state.moveTrack(track.id, -1),
        },
        {
          label: t('timeline.moveDown'),
          icon: ArrowDown,
          disabled: !canMoveTrack(tracks, track.id, 1),
          onSelect: () => state.moveTrack(track.id, 1),
        },
        { separator: true },
        {
          label: t(track.visible ? 'timeline.hideTrack' : 'timeline.showTrack'),
          icon: track.visible ? EyeOff : Eye,
          onSelect: () => state.updateTrack(track.id, { visible: !track.visible }),
        },
        {
          label: t(track.muted ? 'timeline.unmuteTrack' : 'timeline.muteTrack'),
          icon: track.muted ? Volume2 : VolumeX,
          onSelect: () => state.updateTrack(track.id, { muted: !track.muted }),
        },
        {
          label: t(track.locked ? 'timeline.unlockTrack' : 'timeline.lockTrack'),
          icon: track.locked ? LockOpen : Lock,
          onSelect: () => state.updateTrack(track.id, { locked: !track.locked }),
        },
        { separator: true },
        {
          // Saying how much goes with it makes an undoable delete predictable.
          label: clipCount > 0 ? t('timeline.deleteTrackClips', { count: clipCount }) : t('timeline.deleteTrack'),
          icon: Trash2,
          danger: true,
          disabled: tracks.length <= 1,
          onSelect: () => state.removeTrack(track.id),
        },
      ];
    },
    [store, tracks],
  );

  /**
   * A clip's sound, apart from its picture: detach it, rejoin it, and - when
   * the two have drifted - Premiere's Move into Sync and Slip into Sync, on
   * the part that was right-clicked.
   */
  const soundItems = useCallback(
    (clip: Clip, selected: readonly string[]): ContextMenuItem[] => {
      const state = store.getState();
      const { project, assets } = state;
      const kindOf = (uri: string) => assets.find((asset) => asset.uri === uri)?.kind;
      const trackOf = (id: string) => project.tracks.find((track) => track.id === project.clips[id]?.trackId);
      // A video clip with sound is offered detach - a probed audio track or
      // sound already pulled out. The sound is extracted on demand when it was
      // not pulled out at import (detachSelectionAudio), so a clip whose
      // audioUri is merely missing is still offered; only a video the probe
      // found silent is not.
      const detachable = selected.filter(
        (id) => canDetachAudio(project.clips[id], trackOf(id), kindOf) && assetHasSound(assets.find((asset) => asset.uri === project.clips[id].sourceUri)),
      );
      const items: ContextMenuItem[] = [];
      const partner = pairedClip(project.clips, clip.id);
      const picture = clip.audioDetached ? clip : partner;
      const sound = clip.audioDetached ? partner : clip.audioOnly ? clip : undefined;
      const offset = picture && sound ? syncOffset(picture, sound) : null;
      if (offset !== null && offset !== 0) {
        // The amount this part is off, as the badge on it says.
        const label = syncOffsetLabel(clip.id === sound?.id ? offset : -offset, project.fps);
        items.push(
          {
            label: t('timeline.moveIntoSync', { offset: label }),
            onSelect: () => {
              if (!state.bringIntoSync(clip.id, 'move')) notify(t('timeline.syncBlocked'), 'warning');
            },
          },
          {
            label: t('timeline.slipIntoSync', { offset: label }),
            onSelect: () => {
              if (!state.bringIntoSync(clip.id, 'slip')) notify(t('timeline.slipBlocked'), 'warning');
            },
          },
        );
      }
      if (detachable.length > 0) {
        items.push({
          label: t('timeline.detachAudio'),
          icon: AudioLines,
          shortcut: keyLabel('Ctrl+Alt+S'),
          onSelect: () => detachSelectionAudio(detachable),
        });
      } else if (rejoinState(project.clips, clip.id) !== 'none') {
        items.push({
          label: t('timeline.rejoinAudio'),
          icon: AudioLines,
          onSelect: () => rejoinSelectionAudio(selected.includes(clip.id) ? [...selected] : [clip.id]),
        });
      } else if (canDetachAudio(clip, trackOf(clip.id), kindOf)) {
        // A video with no sound in it (a stock or screen clip): the item stays,
        // dimmed, and says why. Hidden, it read as an option that had been
        // taken away.
        items.push({ label: t('timeline.detachAudio'), icon: AudioLines, shortcut: keyLabel('Ctrl+Alt+S'), disabled: true, note: t('timeline.detachNoSound') });
      }
      // Jump cuts: the quiet stretches out of a clip with sound, or of a picture whose sound was detached.
      const hasSound = clip.audioOnly || Boolean(sound) || assetHasSound(assets.find((asset) => asset.uri === clip.sourceUri));
      // Cutting to the music: its beats as markers, or the pictures cut there.
      if (hasSound && !clip.title && !clip.caption) {
        items.push({
          label: t('beats.menu'),
          icon: Music2,
          onSelect: () => useBeatDialog.getState().show(clip.id),
        });
      }
      // The "eh"s and "um"s its captions heard, cut out (edit/fillers.ts).
      const fillers = hasSound ? fillerPlan(project, clip.id).count : 0;
      if (fillers > 0) {
        items.push({
          label: t('fillers.menu', { count: fillers }),
          icon: Scissors,
          onSelect: () => {
            const removed = state.removeFillers(clip.id);
            if (removed > 0) notify(t('fillers.done', { count: removed }), 'success');
          },
        });
      }
      if (hasSound && canRemoveSilences(clip)) {
        items.push({
          label: t('silence.menu'),
          icon: Scissors,
          onSelect: () => useSilenceDialogStore.getState().show(clip.id),
        });
      }
      // The picture at the playhead held: shown when the playhead is over this clip.
      if (!clip.audioOnly && kindOf(clip.sourceUri) === 'video' && canFreezeAtPlayhead(clip.id)) {
        items.push({
          label: t('freeze.menu'),
          icon: Snowflake,
          onSelect: () => void freezeFrame(clip.id),
        });
      }
      // One clip a take: the picture cut wherever it changes shot.
      if (!clip.audioOnly && kindOf(clip.sourceUri) === 'video' && canRemoveSilences(clip)) {
        items.push({
          label: t('scenes.menu'),
          icon: Clapperboard,
          onSelect: () => useSceneDialog.getState().show(clip.id),
        });
      }
      // Words on screen, spoken: a title read aloud, or a whole captions track narrated.
      if (clip.title && clip.title.text.trim()) {
        items.push({ label: t('tts.readAloud'), icon: Speech, onSelect: () => void readTitleAloud(clip) });
      }
      if (clip.caption) {
        items.push({ label: t('tts.narrate'), icon: Speech, onSelect: () => void narrateCaptions(clip.trackId) });
      }
      // Two to four pictures in the frame at once: a split screen, or one in a corner of the other.
      const pictures = selected.filter((id) => {
        const candidate = project.clips[id];
        const track = trackOf(id);
        return candidate && track && (track.type === 'video' || track.type === 'text') && !candidate.caption && !candidate.audioOnly && !candidate.adjustment;
      });
      const layouts = selected.includes(clip.id) && pictures.length === selected.length ? layoutsFor(pictures.length) : [];
      if (layouts.length > 0) {
        items.push({
          label: t('split.menu'),
          icon: LayoutGrid,
          submenu: layouts.map((layout: SplitLayout) => ({
            label: t(`split.${layout}` as MessageKey),
            onSelect: () => state.applySplitLayout(pictures, layout),
          })),
        });
      }
      // The cameras of one take made one clip; or, on one, the camera it shows.
      if (clip.multicam) {
        const { angles, angle: shown } = clip.multicam;
        items.push({
          label: t('multicam.angle'),
          icon: Video,
          submenu: angles.map((angle, index) => ({
            label: angle.name,
            checked: index === shown,
            radio: true,
            shortcut: String(index + 1),
            onSelect: () => state.switchAngle(clip.id, index),
          })),
        });
      } else if (selected.includes(clip.id) && canMulticam(project, selected, kindOf)) {
        items.push({
          label: t('multicam.make'),
          icon: Video,
          onSelect: () => void makeMulticam([...selected]),
        });
      }
      // Several clips made one, or one made several again.
      if (clip.compound) {
        items.push({
          label: t('compound.breakApart'),
          icon: Layers,
          onSelect: () => state.breakApartCompound(clip.id),
        });
      } else if (selected.includes(clip.id) && canCompound(project, selected)) {
        items.push({
          label: t('compound.make'),
          icon: Layers,
          onSelect: () => void makeCompound([...selected]),
        });
      }
      return items;
    },
    [store],
  );

  const clipMenuItems = useCallback(
    (clip: Clip, frame: number): ContextMenuItem[] => {
      const state = store.getState();
      const selected = state.ui.selectedClipIds.includes(clip.id)
        ? state.ui.selectedClipIds
        : [clip.id];

      const canSplit = frame > clip.startFrame && frame < clipEndFrame(clip);

      // A caption has a menu of its own: it has no speed, no grade and no
      // mask, and what it can be is cut between two words, joined to the one
      // beside it, and tied to or let go of the clip its words are in.
      if (clip.caption) {
        const row = Object.values(state.project.clips)
          .filter((other) => other.trackId === clip.trackId && other.caption)
          .sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id));
        const at = row.findIndex((other) => other.id === clip.id);
        const linked = Boolean(clip.caption.link);
        return [
          { label: t('transcript.split'), icon: Scissors, shortcut: 'B', disabled: !canSplit, onSelect: () => state.razorAtFrame(state.project.currentFrame, [clip.id]) },
          { label: t('transcript.mergePrevious'), disabled: at <= 0, onSelect: () => void state.mergeCaptions(clip.id, 'previous') },
          { label: t('transcript.mergeNext'), disabled: at === row.length - 1, onSelect: () => void state.mergeCaptions(clip.id, 'next') },
          { separator: true },
          {
            label: t(linked ? 'caption.unlink' : 'caption.link'),
            icon: Link2,
            onSelect: () => {
              const ids = selected.filter((id) => state.project.clips[id]?.caption);
              if (linked) state.unlinkCaptionsFromClips(ids);
              else if (state.linkCaptionsToClips(ids) === 0) notify(t('caption.nothingToFollow'), 'warning');
            },
          },
          { label: t('transcript.fixTiming'), onSelect: () => void state.fixCaptionTiming(clip.trackId, selected) },
          // The whole track spoken, each caption at its own time (tts/speak.ts).
          { label: t('tts.narrate'), icon: Speech, onSelect: () => void narrateCaptions(clip.trackId) },
          { separator: true },
          {
            label: selected.length > 1 ? t('timeline.deleteClips', { count: selected.length }) : t('transcript.delete'),
            icon: Trash2,
            shortcut: keyLabel('Del'),
            danger: true,
            onSelect: () => state.removeClips(selected),
          },
        ];
      }

      return [
        {
          label: t('timeline.split'),
          icon: Scissors,
          shortcut: 'B',
          disabled: !canSplit,
          onSelect: () => state.razorAtFrame(state.project.currentFrame, [clip.id]),
        },
        {
          label: t('timeline.speed'),
          icon: Gauge,
          shortcut: 'Ctrl+R',
          onSelect: () => setSpeedFor(clip.id),
        },
        {
          label: selected.length > 1 ? t('timeline.duplicateMany', { count: selected.length }) : t('timeline.duplicate'),
          icon: Copy,
          onSelect: () => state.duplicateClips(selected),
        },
        { separator: true },
        {
          label: isLinked(state.project.clips, selected)
            ? t('timeline.unlink')
            : selected.length > 1
              ? t('timeline.link', { count: selected.length })
              : t('timeline.linkClips'),
          icon: Link2,
          shortcut: keyLabel(isLinked(state.project.clips, selected) ? 'Ctrl+Shift+L' : 'Ctrl+L'),
          disabled: selected.length < 2 && !clip.linkGroup,
          onSelect: () => {
            state.selectClips(selected);
            if (clip.linkGroup) state.unlinkSelection();
            else state.linkSelection();
          },
        },
        ...soundItems(clip, selected),
        { separator: true },
        {
          label: t('timeline.cut'),
          icon: Scissors,
          shortcut: 'Ctrl+X',
          onSelect: () => {
            state.selectClips(selected);
            state.cutSelection();
          },
        },
        {
          label: t('timeline.copy'),
          icon: Copy,
          shortcut: 'Ctrl+C',
          onSelect: () => {
            state.selectClips(selected);
            state.copySelection();
          },
        },
        {
          label: t('timeline.paste'),
          icon: ClipboardPaste,
          shortcut: 'Ctrl+V',
          disabled: !state.clipboard,
          onSelect: () => state.paste(),
        },
        // A grade travels between picture clips; a sound has none.
        // A grade travels between picture clips; a sound has none, nor has a caption.
        ...(['audio', 'captions'].includes(state.project.tracks.find((track) => track.id === clip.trackId)?.type ?? '')
          ? []
          : [
              { separator: true },
              {
                label: t('timeline.copyGrade'),
                icon: Palette,
                shortcut: keyLabel('Ctrl+Alt+C'),
                onSelect: () => state.copyGrade(clip.id),
              },
              {
                label: selected.length > 1 ? t('timeline.pasteGradeMany', { count: selected.length }) : t('timeline.pasteGrade'),
                shortcut: keyLabel('Ctrl+Alt+V'),
                disabled: !state.gradeClipboard,
                onSelect: () => {
                  state.selectClips(selected);
                  state.pasteGrade(selected);
                },
              },
            ]),
        { separator: true },
        {
          label: t(clip.mask.enabled ? 'timeline.maskOff' : 'timeline.maskOn'),
          onSelect: () =>
            state.updateClip(clip.id, { mask: { ...clip.mask, enabled: !clip.mask.enabled } }),
        },
        {
          label: t(clip.chromaKey.enabled ? 'timeline.chromaOff' : 'timeline.chromaOn'),
          onSelect: () =>
            state.updateClip(clip.id, {
              chromaKey: { ...clip.chromaKey, enabled: !clip.chromaKey.enabled },
            }),
        },
        // The inspector's own way in: turned on, the file is analysed at once when the model is here.
        {
          label: t(clip.backgroundRemoval.enabled ? 'timeline.backgroundOff' : 'timeline.backgroundOn'),
          onSelect: () => setBackgroundRemoval(clip.id, { enabled: !clip.backgroundRemoval.enabled }),
        },
        {
          label: t(clip.pixelArt.enabled ? 'timeline.pixelOff' : 'timeline.pixelOn'),
          onSelect: () =>
            state.updateClip(clip.id, {
              pixelArt: { ...clip.pixelArt, enabled: !clip.pixelArt.enabled },
            }),
        },
        { separator: true },
        {
          label: selected.length > 1 ? t('timeline.deleteClips', { count: selected.length }) : t('timeline.deleteClip'),
          icon: Trash2,
          shortcut: keyLabel('Del'),
          danger: true,
          onSelect: () => state.removeClips(selected),
        },
      ];
    },
    [store, soundItems],
  );

  const emptyAreaMenuItems = useCallback((): ContextMenuItem[] => {
    const state = store.getState();
    // No "add text track": nothing renders text yet, so offering it would
    // create a track that can never show anything.
    return [
      { label: t('timeline.addVideoTrack'), icon: Plus, onSelect: () => state.addTrack('video') },
      { label: t('timeline.addAudioTrack'), icon: Plus, onSelect: () => state.addTrack('audio') },
      { separator: true },
      {
        label: t('timeline.split'),
        icon: Scissors,
        shortcut: 'B',
        onSelect: () => state.razorAtFrame(),
      },
      {
        label: t('timeline.paste'),
        icon: ClipboardPaste,
        shortcut: 'Ctrl+V',
        disabled: !state.clipboard,
        onSelect: () => state.paste(),
      },
    ];
  }, [store]);

  /**
   * The ruler's own menu.
   *
   * Markers were drawable and snappable long before anything could create one,
   * which is the same as not having them. This is where they get created,
   * named and removed.
   */
  const rulerMenuItems = useCallback(
    (frame: number, marker: Marker | undefined): ContextMenuItem[] => {
      const state = store.getState();
      const markerCount = state.project.markers.length;

      if (marker) {
        return [
          {
            label: t('timeline.renameMarker'),
            icon: Pencil,
            onSelect: () => {
              state.setUi({ selectedMarkerId: marker.id });
              setRenamingMarkerId(marker.id);
            },
          },
          {
            label: t('timeline.markerToPlayhead'),
            icon: Flag,
            disabled: marker.frame === state.project.currentFrame,
            onSelect: () => state.updateMarker(marker.id, { frame: state.project.currentFrame }),
          },
          { separator: true },
          {
            label: t('timeline.deleteMarker'),
            icon: Trash2,
            danger: true,
            onSelect: () => state.removeMarker(marker.id),
          },
        ];
      }

      return [
        {
          label: t('timeline.addMarkerHere'),
          icon: Flag,
          onSelect: () => {
            const id = state.addMarker(frame);
            if (id) setRenamingMarkerId(id);
          },
        },
        {
          label: t('timeline.addMarkerAtPlayhead'),
          icon: Flag,
          shortcut: 'M',
          onSelect: () => {
            const id = state.addMarker();
            if (id) setRenamingMarkerId(id);
          },
        },
        {
          label: t('chapters.copy'),
          icon: Youtube,
          disabled: markerCount === 0,
          onSelect: () => void copyChapters(),
        },
        { separator: true },
        {
          label: markerCount > 0 ? t('timeline.clearMarkersCount', { count: markerCount }) : t('timeline.clearMarkers'),
          icon: Trash2,
          danger: true,
          disabled: markerCount === 0,
          onSelect: () => state.clearMarkers(),
        },
      ];
    },
    [store],
  );

  /** The three a transition can be, as menu items that apply `choose`. */
  const transitionChoices = useCallback(
    (choose: (preset: TransitionPreset) => void, current?: TransitionPreset): ContextMenuItem[] =>
      // The six built in; a shader transition from the library, when that
      // is what this one is, heads the list so the tick has somewhere to be.
      [...(current && !TRANSITION_PRESETS.includes(current as BuiltinTransitionPreset) ? [current] : []), ...TRANSITION_PRESETS].map((preset) => ({
        label: t(presetLabel(preset)),
        ...(current ? { checked: current === preset, radio: true } : {}),
        onSelect: () => choose(preset),
      })),
    [],
  );

  const transitionMenuItems = useCallback(
    (transitionId: string): ContextMenuItem[] => {
      const state = store.getState();
      const transition = state.project.transitions?.[transitionId];
      if (!transition) return [];
      const current = presetOf(transition);
      return [
        ...transitionChoices(
          (preset) =>
            state.updateTransition(transitionId, presetKind(preset)),
          current,
        ),
        { separator: true },
        { label: t('transition.delete'), icon: Trash2, shortcut: keyLabel('Del'), danger: true, onSelect: () => state.removeTransition(transitionId) },
      ];
    },
    [store, transitionChoices],
  );

  /**
   * A pointer event on the canvas, in the coordinates the rest of the timeline
   * works in: the ruler is pinned, so its band is the view's own; below it the
   * rows have been scrolled, so their y carries the scroll.
   */
  const canvasY = useCallback((clientY: number, boundsTop: number): number => {
    const viewY = clientY - boundsTop;
    return viewY < RULER_HEIGHT ? viewY : viewY + scrollTopRef.current;
  }, []);

  const onCanvasContextMenu = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      // A right-click never reaches onPointerDown, so the flag is set here too:
      // the clip it picks is under the pointer already, and scrolling the view
      // would slide something else under the menu about to open.
      revealSkipRef.current = true;
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = canvasY(event.clientY, bounds.top);

      // A transition: its kind, and deleting it.
      const onTransition = y >= RULER_HEIGHT
        ? transitionAt(transitionBoxes(project, tracks, ui, { rowTop: trackRowTop, rowHeight: trackRowHeight }), x, y, coarsePointer())
        : null;
      if (onTransition) {
        store.getState().selectTransition(onTransition.box.transition.id);
        openMenu(event, transitionMenuItems(onTransition.box.transition.id));
        return;
      }

      if (y < RULER_HEIGHT) {
        openMenu(
          event,
          rulerMenuItems(
            pixelToFrame(x, ui.pixelsPerFrame, ui.scrollLeftPx),
            markerAtPixel(project, ui, x, coarsePointer()),
          ),
        );
        return;
      }

      const hit = clipAtPoint(x, y);
      if (hit) {
        // Right-clicking an unselected clip selects it first, so the menu acts
        // on what the user just pointed at.
        if (!ui.selectedClipIds.includes(hit.clip.id)) {
          store.getState().selectClips([hit.clip.id]);
        }
        // On a cut - an edge another clip touches - a transition can go on it.
        const clips = Object.values(project.clips);
        const touching = hit.edge === 'start'
          ? clips.find((other) => other.trackId === hit.clip.trackId && other.id !== hit.clip.id && clipEndFrame(other) === hit.clip.startFrame)
          : hit.edge === 'end'
            ? clips.find((other) => other.trackId === hit.clip.trackId && other.id !== hit.clip.id && other.startFrame === clipEndFrame(hit.clip))
            : undefined;
        const cut = touching ? (hit.edge === 'start' ? { fromId: touching.id, toId: hit.clip.id } : { fromId: hit.clip.id, toId: touching.id }) : null;
        const onPicture = !['audio', 'captions'].includes(tracks.find((track) => track.id === hit.clip.trackId)?.type ?? '');
        const transitionItems: ContextMenuItem[] = !onPicture
          ? []
          : cut
            ? [{ label: t('transition.add'), submenu: transitionChoices((preset) => store.getState().addTransitions(preset, [cut])) }, { separator: true }]
            : [{ label: t('transition.addBothEnds'), shortcut: keyLabel('Ctrl+T'), onSelect: () => store.getState().addTransitions() }, { separator: true }];
        openMenu(event, [...transitionItems, ...clipMenuItems(hit.clip, project.currentFrame)]);
        return;
      }

      openMenu(event, emptyAreaMenuItems());
    },
    [
      clipAtPoint,
      clipMenuItems,
      emptyAreaMenuItems,
      openMenu,
      project,
      rulerMenuItems,
      store,
      tracks,
      transitionChoices,
      transitionMenuItems,
      ui,
    ],
  );

  /** A double-click on a transition opens it in the inspector. */
  const onCanvasDoubleClick = useCallback(
    (event: React.MouseEvent<HTMLCanvasElement>) => {
      const bounds = event.currentTarget.getBoundingClientRect();
      const on = transitionAt(
        transitionBoxes(store.getState().project, tracks, ui, { rowTop: trackRowTop, rowHeight: trackRowHeight }),
        event.clientX - bounds.left,
        canvasY(event.clientY, bounds.top),
        coarsePointer(),
      );
      if (!on) return;
      store.getState().selectTransition(on.box.transition.id);
      window.dispatchEvent(new Event(SHOW_INSPECTOR_EVENT));
    },
    [store, tracks, ui],
  );

  /* Pointer interaction -------------------------------------------------- */

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      // The context menu handler owns right-click entirely.
      if (event.button !== 0) return;

      revealSkipRef.current = true;
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = canvasY(event.clientY, bounds.top);
      event.currentTarget.setPointerCapture(event.pointerId);

      const state = store.getState();

      if (event.pointerType === 'touch') {
        const touches = touchesRef.current;
        // The first finger of a gesture starts the count again: a pointercancel
        // or a window losing focus mid-gesture would otherwise leave a finger
        // behind, and the next tap would be read as the second of a pinch.
        if (event.isPrimary) touches.clear();
        touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        // A second finger: whatever the first was doing stops, and the two of
        // them zoom around the time between them.
        if (touches.size === 2) {
          cancelLongPress();
          const [first, second] = [...touches.values()];
          dragRef.current = {
            kind: 'pinch',
            startGap: Math.max(1, Math.hypot(first.x - second.x, first.y - second.y)),
            startPixelsPerFrame: state.ui.pixelsPerFrame,
            anchorX: (first.x + second.x) / 2 - bounds.left,
          };
          return;
        }
        if (touches.size > 2) return;
        // One finger on an empty stretch slides the timeline about, in both
        // axes. A selection band drawn by accident is not what a finger wants,
        // and with nothing under it there is nothing else to do there.
        const onSomething =
          y < RULER_HEIGHT ||
          clipAtPoint(x, y) !== null ||
          transitionAt(transitionBoxes(state.project, tracks, state.ui, { rowTop: trackRowTop, rowHeight: trackRowHeight }), x, y, coarsePointer()) !== null;
        if (!onSomething) {
          dragRef.current = {
            kind: 'pan',
            startClientX: event.clientX,
            startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
            startClientY: event.clientY,
            startScrollTop: scrollRef.current?.scrollTop ?? 0,
          };
          return;
        }
        // Held still on something: its menu.
        const press = { x: event.clientX, y: event.clientY };
        cancelLongPress();
        longPressRef.current = window.setTimeout(() => {
          longPressRef.current = null;
          const still = touchesRef.current.get(event.pointerId);
          if (!still || Math.hypot(still.x - press.x, still.y - press.y) > 10) return;
          dragRef.current = { kind: 'none' };
          onCanvasContextMenu({
            preventDefault: () => undefined,
            clientX: press.x,
            clientY: press.y,
            currentTarget: { getBoundingClientRect: () => bounds },
          } as unknown as React.MouseEvent<HTMLCanvasElement>);
        }, 500);
      }

      // The hand tool drags the view, so it takes precedence over everything -
      // including the ruler, which would otherwise scrub out from under it.
      if (state.ui.tool === 'hand') {
        dragRef.current = {
          kind: 'pan',
          startClientX: event.clientX,
          startScrollLeft: scrollRef.current?.scrollLeft ?? 0,
        };
        return;
      }

      // Clicking the ruler always scrubs, whatever tool is active - unless it
      // lands on a marker flag, which selects the marker and jumps to it.
      if (y < RULER_HEIGHT) {
        if (hitsPlayheadScissors(state.project, state.ui, x, y)) {
          dragRef.current = { kind: 'scissors', startClientX: event.clientX };
          return;
        }

        const marker = markerAtPixel(state.project, state.ui, x, coarsePointer());
        if (marker) {
          // The marker is what is picked now: Delete removes it, not the clips.
          state.setUi({ selectedMarkerId: marker.id, selectedClipIds: [], selectedTransitionId: null });
          state.setCurrentFrame(marker.frame);
          // Still a scrub if the pointer moves on. Zoomed out, a flag's few
          // pixels cover hundreds of frames, and a press anywhere near one used
          // to grab the marker and ignore the drag: across a fitted hour with
          // markers every minute, the ruler could not be scrubbed at all.
          dragRef.current = { kind: 'scrub' };
          emitScrub(store.getState().project.currentFrame);
          return;
        }

        if (state.ui.selectedMarkerId) state.setUi({ selectedMarkerId: null });
        dragRef.current = { kind: 'scrub' };
        state.setCurrentFrame(pixelToFrame(x, ui.pixelsPerFrame, ui.scrollLeftPx));
        emitScrub(store.getState().project.currentFrame);
        return;
      }

      // A transition sits over its cut, above the clips: it is picked first.
      if (state.ui.tool === 'select' || state.ui.tool === 'trim') {
        const onTransition = transitionAt(
          transitionBoxes(state.project, tracks, ui, { rowTop: trackRowTop, rowHeight: trackRowHeight }),
          x,
          y,
          coarsePointer(),
        );
        if (onTransition) {
          const { transition } = onTransition.box;
          state.selectTransition(transition.id);
          const from = state.project.clips[transition.fromClipId];
          if (onTransition.edge && from) {
            dragRef.current = { kind: 'transitionEdge', transitionId: transition.id, cut: transitionWindow(transition, from).cut };
          }
          return;
        }
      }

      const hit = clipAtPoint(x, y);

      if (state.ui.tool === 'razor') {
        const action = razorClick(
          hit?.clip ?? null,
          pixelToFrame(x, ui.pixelsPerFrame, ui.scrollLeftPx),
          state.project.currentFrame,
        );
        if (action.kind === 'cut') state.razorAtFrame(action.frame, [action.clipId]);
        else state.setCurrentFrame(action.frame);
        return;
      }

      const additive = event.shiftKey || event.ctrlKey || event.metaKey;

      if (!hit) {
        // Nothing happens until the pointer moves: a drag draws a rubber band,
        // a plain click (decided on release) still deselects and moves the
        // playhead, as it always did.
        dragRef.current = {
          kind: 'marquee',
          startContentX: x + ui.scrollLeftPx,
          startY: y,
          base: additive ? [...state.ui.selectedClipIds] : [],
          additive,
          moved: false,
        };
        return;
      }

      // Ctrl+click adds or removes one clip, like Ctrl+click in a file list.
      if (event.ctrlKey || event.metaKey) {
        const current = state.ui.selectedClipIds;
        state.selectClips(
          current.includes(hit.clip.id)
            ? current.filter((id) => id !== hit.clip.id)
            : [...current, hit.clip.id],
        );
        return;
      }

      const alreadySelected = state.ui.selectedClipIds.includes(hit.clip.id);
      // Pressing on a clip that is already part of a selection keeps the
      // selection, so the group can be dragged. It used to collapse to the one
      // clip, which made moving several clips together impossible.
      //
      // Alt takes just this clip, linked or not: the way to nudge one half of
      // a linked pair without having to unlink it first.
      if (!alreadySelected || (event.altKey && state.ui.selectedClipIds.length > 1)) {
        state.selectClips([hit.clip.id], event.shiftKey, event.altKey);
      }

      // The fade grips live in the top corners, inside the clip. They are
      // checked before the trim edges, which occupy the same few pixels
      // lower down: the top strip fades, the rest trims.
      const withinRowY = y - trackRowTop(trackIndexAtY(y));
      if (state.ui.tool === 'select' && withinRowY <= FADE_GRIP_ZONE_PX) {
        const clipStartX = hit.clip.startFrame * ui.pixelsPerFrame - ui.scrollLeftPx;
        const clipEndX = clipEndFrame(hit.clip) * ui.pixelsPerFrame - ui.scrollLeftPx;
        const fadeInX = clipStartX + (hit.clip.fadeInFrames ?? 0) * ui.pixelsPerFrame;
        const fadeOutX = clipEndX - (hit.clip.fadeOutFrames ?? 0) * ui.pixelsPerFrame;

        if (Math.abs(x - fadeInX) <= FADE_GRIP_PX) {
          dragRef.current = { kind: 'fade', clipId: hit.clip.id, edge: 'in' };
          return;
        }
        if (Math.abs(x - fadeOutX) <= FADE_GRIP_PX) {
          dragRef.current = { kind: 'fade', clipId: hit.clip.id, edge: 'out' };
          return;
        }
      }

      if (state.ui.tool === 'trim') {
        // Which trim depends on where on the clip the pointer is: a shared
        // join rolls, a free edge ripples, the top half slips and the
        // bottom half slides - the way Resolve's trim tool decides.
        const frameAt = (x + ui.scrollLeftPx) / ui.pixelsPerFrame;
        const row = trackIndexAtY(y);
        const withinRow = y - trackRowTop(row);
        const target = trimTargetAt(
          state.project.clips,
          hit.clip,
          frameAt,
          Math.min(1, Math.max(0, withinRow / trackRowHeight(row))),
          TRIM_HANDLE_PX / ui.pixelsPerFrame,
        );
        dragRef.current = {
          kind: 'smartTrim',
          target,
          startFrame: frameAt,
          base: { ...state.project.clips },
        };
        return;
      }

      if (hit.edge) {
        dragRef.current = { kind: 'trim', clipId: hit.clip.id, edge: hit.edge };
        return;
      }

      const pointerFrame = (x + ui.scrollLeftPx) / ui.pixelsPerFrame;
      // A picture picked on the timeline is shown in the viewer with its box
      // and grips, to move and size it there (ViewportControls): when the
      // playhead is not over it, the playhead goes to where it was clicked.
      // Sound, captions and adjustment layers have no box, and leave it be.
      {
        const kind = state.project.tracks.find((track) => track.id === hit.clip.trackId)?.type;
        const picture = kind !== 'audio' && kind !== 'captions' && kind !== 'adjustment' && !hit.clip.audioOnly && !hit.clip.caption && !hit.clip.adjustment;
        const playhead = state.project.currentFrame;
        if (picture && !event.shiftKey && (playhead < hit.clip.startFrame || playhead >= clipEndFrame(hit.clip))) {
          state.setCurrentFrame(Math.min(clipEndFrame(hit.clip) - 1, Math.max(hit.clip.startFrame, Math.floor(pointerFrame))));
        }
      }
      const selection = store.getState().ui.selectedClipIds;

      if (selection.length > 1) {
        const current = store.getState().project.clips;
        dragRef.current = {
          kind: 'group',
          anchorId: hit.clip.id,
          grabOffsetFrames: pointerFrame - hit.clip.startFrame,
          origins: new Map(
            selection
              .filter((id) => current[id])
              .map((id) => [id, current[id].startFrame] as [string, number]),
          ),
          base: current,
          collapseTo: alreadySelected && !event.shiftKey ? hit.clip.id : null,
          collapseExact: event.altKey,
          moved: false,
        };
        return;
      }

      dragRef.current = {
        kind: 'move',
        clipId: hit.clip.id,
        grabOffsetFrames: pointerFrame - hit.clip.startFrame,
        base: store.getState().project.clips,
      };
    },
    [clipAtPoint, store, tracks, ui],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      const drag = dragRef.current;
      const bounds = event.currentTarget.getBoundingClientRect();
      const x = event.clientX - bounds.left;
      const y = canvasY(event.clientY, bounds.top);

      if (drag.kind === 'none') {
        // Not dragging: track what is under the pointer, so the trim handles
        // and the cursor can say what a press would do. Only on a change -
        // pointermove fires far more often than this can matter.
        const hit = store.getState().ui.tool === 'select' ? clipAtPoint(x, y) : null;
        const next = hit ? { clipId: hit.clip.id, edge: hit.edge } : null;
        setHover((previous) =>
          previous?.clipId === next?.clipId && previous?.edge === next?.edge ? previous : next,
        );
        const current = store.getState();
        setOverScissors(y < RULER_HEIGHT && hitsPlayheadScissors(current.project, current.ui, x, y));
        const onTransition = y >= RULER_HEIGHT
          ? transitionAt(transitionBoxes(current.project, tracks, current.ui, { rowTop: trackRowTop, rowHeight: trackRowHeight }), x, y, coarsePointer())
          : null;
        setOverTransitionEdge(Boolean(onTransition?.edge));
        return;
      }

      if (drag.kind === 'transitionEdge') {
        const transition = store.getState().project.transitions?.[drag.transitionId];
        if (!transition) return;
        const pointerFrame = (x + ui.scrollLeftPx) / ui.pixelsPerFrame;
        const durationFrames = Math.max(MIN_TRANSITION_FRAMES, durationFromEdge(transition, drag.cut, pointerFrame));
        // One drag, one undo step.
        store.getState().updateTransition(drag.transitionId, { durationFrames }, `transition:${drag.transitionId}:edge`);
        return;
      }

      const state = store.getState();
      const frame = pixelToFrame(x, ui.pixelsPerFrame, ui.scrollLeftPx);

      if (event.pointerType === 'touch') {
        const touches = touchesRef.current;
        if (touches.has(event.pointerId)) touches.set(event.pointerId, { x: event.clientX, y: event.clientY });
        cancelLongPress();
        if (drag.kind === 'pinch' && touches.size >= 2) {
          const [first, second] = [...touches.values()];
          const gap = Math.max(1, Math.hypot(first.x - second.x, first.y - second.y));
          const wanted = (drag.startPixelsPerFrame * gap) / drag.startGap;
          const now = store.getState().ui.pixelsPerFrame;
          // zoomBy keeps the time at anchorX under the fingers as it zooms.
          if (Math.abs(wanted - now) / now > 0.002) store.getState().zoomBy(wanted / now, drag.anchorX);
          return;
        }
      }

      // A pinch is finished with by the touch branch above; with one finger
      // left there is nothing more for it to do.
      if (drag.kind === 'pinch') return;

      if (drag.kind === 'pan') {
        // Drag right, content moves right: the view scrolls the other way.
        const container = scrollRef.current;
        if (container) {
          container.scrollLeft = drag.startScrollLeft - (event.clientX - drag.startClientX);
          // A finger slides it up and down as well; the hand tool keeps to time.
          if (drag.startClientY !== undefined && drag.startScrollTop !== undefined) {
            container.scrollTop = drag.startScrollTop - (event.clientY - drag.startClientY);
          }
        }
        return;
      }

      if (drag.kind === 'scissors' || drag.kind === 'scrub') {
        if (drag.kind === 'scissors') {
          // Grabbing the playhead by its scissors and moving is a scrub.
          if (Math.abs(event.clientX - drag.startClientX) < DRAG_THRESHOLD_PX) return;
          dragRef.current = { kind: 'scrub' };
        }
        const before = state.project.currentFrame;
        state.setCurrentFrame(frame);
        // Only a real move sounds: pointermove also fires for sub-frame jitter.
        const after = store.getState().project.currentFrame;
        if (after !== before) emitScrub(after);
        return;
      }

      if (drag.kind === 'fade') {
        const clip = state.project.clips[drag.clipId];
        if (!clip) return;
        // The grip says where the fade ends, so its length is the distance
        // from the clip's own end of it.
        const frames =
          drag.edge === 'in' ? frame - clip.startFrame : clipEndFrame(clip) - frame;
        state.setClipFade(drag.clipId, drag.edge, frames);
        return;
      }

      if (drag.kind === 'trim') {
        state.trimClip(drag.clipId, drag.edge, frame);
        return;
      }

      if (drag.kind === 'smartTrim') {
        const { target } = drag;
        const delta = frame - drag.startFrame;
        if (target.mode === 'ripple' && target.edge) {
          state.rippleTrimClip(target.clipId, target.edge, frame);
        } else if (target.mode === 'roll' && target.otherId) {
          state.rollEditAt(target.clipId, target.otherId, frame);
        } else if (target.mode === 'slip') {
          // Dragging right shows later footage, which means the picture
          // moves left under the clip - hence the sign.
          state.slipClipBy(target.clipId, -delta, drag.base);
        } else {
          state.slideClipBy(target.clipId, delta, drag.base);
        }
        return;
      }

      if (drag.kind === 'marquee') {
        const contentX = x + ui.scrollLeftPx;
        if (
          !drag.moved &&
          Math.hypot(contentX - drag.startContentX, y - drag.startY) < DRAG_THRESHOLD_PX
        ) {
          return;
        }
        drag.moved = true;

        // Rows are clamped, so a band dragged into the ruler or below the last
        // track still covers the first or last track instead of nothing.
        const rowAt = (py: number): number =>
          Math.min(tracks.length - 1, Math.max(0, trackIndexAtY(Math.max(RULER_HEIGHT, py))));

        const touched = clipsInMarquee(state.project, tracks, {
          frameA: drag.startContentX / ui.pixelsPerFrame,
          frameB: contentX / ui.pixelsPerFrame,
          rowA: rowAt(drag.startY),
          rowB: rowAt(y),
        });
        state.selectClips([...new Set([...drag.base, ...touched])]);
        setMarquee({ x0: drag.startContentX - ui.scrollLeftPx, y0: drag.startY, x1: x, y1: y });
        return;
      }

      if (drag.kind === 'group') {
        const anchor = state.project.clips[drag.anchorId];
        const anchorOrigin = drag.origins.get(drag.anchorId);
        if (!anchor || anchorOrigin === undefined) return;

        const rawStart = Math.max(
          0,
          (x + ui.scrollLeftPx) / ui.pixelsPerFrame - drag.grabOffsetFrames,
        );
        // The grabbed clip snaps; the rest keep their spacing around it. None
        // of the moving clips is a snap target, or the group would snap to
        // itself.
        const targets = collectSnapTargets(state.project, { excludeClipIds: drag.origins.keys() });
        const snap = snapClipMove(rawStart, anchor.durationFrames, targets, {
          pixelsPerFrame: ui.pixelsPerFrame,
          enabled: state.ui.snappingEnabled,
        });

        const delta = snap.frame - anchorOrigin;
        // A vertical drag takes the whole group to other tracks, the way it
        // takes a single clip.
        const anchorRow = tracks.findIndex((track) => track.id === drag.base[drag.anchorId]?.trackId);
        const row = trackIndexAtY(y);
        const deltaTracks = anchorRow >= 0 && row >= 0 && row < tracks.length ? row - anchorRow : 0;
        if (delta !== 0 || deltaTracks !== 0) drag.moved = true;
        setActiveSnap(snap.snapped ? (snap.target ?? null) : null);
        state.moveClipGroup([...drag.origins.keys()], delta, deltaTracks, {
          base: drag.base,
          anchorId: drag.anchorId,
          mergeKey: `move-group:${drag.anchorId}`,
        });
        return;
      }

      const clip = state.project.clips[drag.clipId];
      if (!clip) return;

      const rawStart = Math.max(
        0,
        (x + ui.scrollLeftPx) / ui.pixelsPerFrame - drag.grabOffsetFrames,
      );

      // A vertical drag moves the clip between tracks.
      const targetTrack = tracks[trackIndexAtY(y)] ?? tracks.find((t) => t.id === clip.trackId);
      if (!targetTrack || targetTrack.locked) return;

      // Snap against where clips were before the drag pushed any aside.
      const targets = collectSnapTargets({ ...state.project, clips: drag.base }, { excludeClipIds: [clip.id] });
      const snap = snapClipMove(rawStart, clip.durationFrames, targets, {
        pixelsPerFrame: ui.pixelsPerFrame,
        enabled: state.ui.snappingEnabled,
      });

      setActiveSnap(snap.snapped ? (snap.target ?? null) : null);
      state.moveClipTo(clip.id, targetTrack.id, snap.frame, drag.base);
    },
    [clipAtPoint, store, tracks, ui.pixelsPerFrame, ui.scrollLeftPx],
  );

  /* Drag and drop -------------------------------------------------------- */

  /** Frame and track under a drag, in content space, snapped like a move. */
  const dropTargetAt = useCallback(
    (event: React.DragEvent<HTMLDivElement>): { frame: number; trackId: string | null; snap: SnapTarget | null } => {
      const bounds = event.currentTarget.getBoundingClientRect();
      // The element scrolls with its content, so this x is already content space.
      const x = event.clientX - bounds.left;
      const y = event.clientY - bounds.top;
      const state = store.getState();

      const raw = Math.max(0, Math.round(x / state.ui.pixelsPerFrame));
      const snap = snapFrame(raw, collectSnapTargets(state.project), {
        pixelsPerFrame: state.ui.pixelsPerFrame,
        enabled: state.ui.snappingEnabled,
      });

      return {
        frame: snap.frame,
        trackId: tracks[trackIndexAtY(y)]?.id ?? null,
        snap: { frame: snap.frame, kind: snap.target?.kind ?? 'playhead' },
      };
    },
    [store, tracks],
  );

  const acceptsDrag = (event: React.DragEvent): boolean =>
    event.dataTransfer.types.includes('Files') || event.dataTransfer.types.includes(ASSET_DRAG_TYPE);

  /**
   * A title from the library lands on the track under the pointer from the
   * (snapped) frame when it is free there, else above; a transition on the
   * nearest cut of the clip under the pointer. Worked out on every dragover
   * so the timeline shows it before the drop.
   */
  const libraryTargetAt = useCallback(
    (event: React.DragEvent<HTMLDivElement>, kind: LibraryDragKind) => {
      const target = dropTargetAt(event);
      const { project } = store.getState();
      if (kind === 'effect') {
        // The clip under the pointer, wherever on it: no snapping onto an edge.
        const rect = event.currentTarget.getBoundingClientRect();
        const frame = Math.max(0, Math.floor((event.clientX - rect.left) / store.getState().ui.pixelsPerFrame));
        const clip = effectClipAt(project, target.trackId, frame);
        return { target: { kind, clipId: clip?.id ?? null } as const, snap: null, frame, trackId: target.trackId };
      }
      if (kind === 'title') {
        const placement = titleDropPlacement(project, target.trackId, target.frame, Math.max(1, Math.round(TITLE_SECONDS * project.fps)));
        return {
          target: { kind, trackId: placement.trackId, start: placement.startFrame, end: placement.startFrame + placement.durationFrames } as const,
          snap: target.snap,
          frame: target.frame,
          trackId: target.trackId,
        };
      }
      const cut = cutNear(project, cutsOf(project), target.trackId, target.frame);
      return { target: { kind, cut } as const, snap: null, frame: target.frame, trackId: target.trackId };
    },
    [dropTargetAt, store],
  );

  const onDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const library = libraryDragKind(event.dataTransfer.types);
      if (library) {
        event.preventDefault();
        const { target, snap } = libraryTargetAt(event, library);
        // A transition off every cut, or an effect off every clip, is refused at the pointer, not dropped.
        event.dataTransfer.dropEffect = (target.kind === 'transition' && !target.cut) || (target.kind === 'effect' && !target.clipId) ? 'none' : 'copy';
        setLibraryTarget((previous) => (JSON.stringify(previous) === JSON.stringify(target) ? previous : target));
        setActiveSnap(snap);
        return;
      }
      if (!acceptsDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      const target = dropTargetAt(event);
      setActiveSnap(target.snap);
      // A clip from the media panel is drawn where it will land.
      if (event.dataTransfer.types.includes(ASSET_DRAG_TYPE)) {
        setAssetTarget((previous) =>
          previous?.frame === target.frame && previous.trackId === target.trackId ? previous : { frame: target.frame, trackId: target.trackId },
        );
      }
    },
    [dropTargetAt, libraryTargetAt],
  );

  const onDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    // dragleave also fires when moving onto a child; only clear on a real exit.
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setActiveSnap(null);
      setLibraryTarget(null);
      setAssetTarget(null);
    }
  }, []);

  const onDrop = useCallback(
    async (event: React.DragEvent<HTMLDivElement>) => {
      const library = libraryDragKind(event.dataTransfer.types);
      if (library) {
        event.preventDefault();
        setActiveSnap(null);
        setLibraryTarget(null);
        useLibraryDragStore.getState().setDragging(null);
        const { target, frame, trackId } = libraryTargetAt(event, library);
        const state = store.getState();
        if (target.kind === 'effect') {
          const item = event.dataTransfer.getData(EFFECT_DRAG_TYPE);
          const clip = target.clipId ? state.project.clips[target.clipId] : undefined;
          if (clip && isLibraryEffectItem(item)) applyLibraryItem(clip, item);
        } else if (target.kind === 'title') {
          const template = event.dataTransfer.getData(TITLE_DRAG_TYPE);
          if (isTemplateId(template)) state.addTitle(template, { trackId, startFrame: frame });
        } else if (target.cut) {
          const preset = event.dataTransfer.getData(TRANSITION_DRAG_TYPE) as TransitionPreset;
          if (isTransitionPreset(preset)) state.dropTransition(preset, target.cut);
        }
        return;
      }
      if (!acceptsDrag(event)) return;
      event.preventDefault();
      setActiveSnap(null);
      setAssetTarget(null);
      useLibraryDragStore.getState().setAsset(null);

      const { frame, trackId } = dropTargetAt(event);
      const assetId = event.dataTransfer.getData(ASSET_DRAG_TYPE);
      const files = Array.from(event.dataTransfer.files);
      const state = store.getState();

      let assets: MediaAsset[] = [];
      if (assetId) {
        const asset = state.assets.find((candidate) => candidate.id === assetId);
        if (asset && !asset.missing) assets = [asset];
      } else if (files.length > 0) {
        const importing = notify(t('notify.importing'), 'info', { persistent: true });
        const outcome = await withActivity('timeline-import', () => importDroppedFiles(files, state.project.fps)).catch((error: unknown) => ({
          assets: [],
          rejected: [{ name: 'drop', reason: error instanceof Error ? error.message : String(error) }],
        }));
        store.getState().addAssets(outcome.assets);
        // addAssets may adopt the first import's frame rate and rescale the
        // assets with it, so read them back rather than using the originals.
        const ids = new Set(outcome.assets.map((asset) => asset.id));
        assets = store.getState().assets.filter((asset) => ids.has(asset.id));
        void suggestProxies(outcome.assets);

        dismissNotification(importing);
        if (outcome.rejected.length > 0) {
          notify(
            t('notify.importFailed', { detail: outcome.rejected.map((entry) => `${entry.name} (${entry.reason})`).join(', ') }),
            'error',
          );
        }
      }

      if (assets.length === 0) return;

      const current = store.getState();
      const created = current.placeAssets(assets, planDrop(current.project, assets, trackId, frame, { magnet: current.ui.rippleEnabled }));
      if (created.length > 0) setLanding({ ids: created, at: performance.now() });
    },
    [dropTargetAt, libraryTargetAt, store],
  );

  /** What the canvas marks while a library item is dragged. */
  const libraryHint = useMemo((): LibraryDropHint | null => {
    // A clip from the media panel: drawn where the drop will put it.
    if (draggedAsset && assetTarget) {
      const asset = store.getState().assets.find((candidate) => candidate.id === draggedAsset);
      if (!asset) return null;
      const clips = dropLandings(project, [asset], assetTarget.trackId, assetTarget.frame, { magnet: ui.rippleEnabled }).map((spot) => ({ ...spot, name: asset.name }));
      return { cuts: [], title: null, transition: null, clips };
    }
    if (!libraryDragging) return null;
    if (libraryDragging === 'title') {
      return { cuts: [], title: libraryTarget?.kind === 'title' ? libraryTarget : null, transition: null };
    }
    if (libraryDragging === 'effect') {
      const clip = libraryTarget?.kind === 'effect' && libraryTarget.clipId ? project.clips[libraryTarget.clipId] : undefined;
      return { cuts: [], title: null, transition: null, clip: clip ? { trackId: clip.trackId, start: clip.startFrame, end: clip.startFrame + clip.durationFrames } : null };
    }
    const cuts = cutsOf(project);
    const cut = libraryTarget?.kind === 'transition' ? libraryTarget.cut : null;
    let transition: LibraryDropHint['transition'] = null;
    if (cut) {
      // The one it would replace, or a new one of the default length, centred.
      const existing = cut.transitionId ? project.transitions?.[cut.transitionId] : undefined;
      const from = project.clips[cut.fromId];
      if (existing && from) {
        const span = transitionWindow(existing, from);
        transition = { trackId: cut.trackId, start: span.start, end: span.end };
      } else {
        const length = newTransitionFrames(project.fps, MIN_TRANSITION_FRAMES);
        const start = cut.frame - Math.floor(length / 2);
        transition = { trackId: cut.trackId, start, end: start + length };
      }
    }
    return { cuts, title: null, transition };
  }, [libraryDragging, libraryTarget, project, draggedAsset, assetTarget, ui.rippleEnabled, store]);

  const onPointerUp = useCallback(
    (event: React.PointerEvent<HTMLCanvasElement>) => {
      revealSkipRef.current = false;
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }

      if (event.pointerType === 'touch') {
        touchesRef.current.delete(event.pointerId);
        cancelLongPress();
        // The second finger lifted: the pinch is over rather than half done.
        if (dragRef.current.kind === 'pinch') {
          dragRef.current = { kind: 'none' };
          return;
        }
      }

      const drag = dragRef.current;
      const state = store.getState();

      // The scissors on the playhead, clicked: cut at the line. The selected
      // clips if there are any, otherwise everything the playhead crosses.
      if (drag.kind === 'scissors') {
        const selected = state.ui.selectedClipIds;
        state.razorAtFrame(state.project.currentFrame, selected.length > 0 ? selected : undefined);
      }

      // A press on empty space that never became a drag is a click: deselect
      // (unless adding) and put the playhead there, as a click always did.
      if (drag.kind === 'marquee' && !drag.moved) {
        if (!drag.additive) state.selectClips([]);
        const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
        state.setCurrentFrame(pixelToFrame(x, ui.pixelsPerFrame, ui.scrollLeftPx));
      }

      // A click (no drag) on one clip of a selection narrows it to that clip.
      if (drag.kind === 'group' && !drag.moved && drag.collapseTo) {
        // Without Alt this keeps a linked group whole, which is the point of
        // linking; with Alt it holds the one clip that was clicked.
        state.selectClips([drag.collapseTo], false, drag.collapseExact);
      }

      const wasScrub = drag.kind === 'scrub';
      dragRef.current = { kind: 'none' };
      setActiveSnap(null);
      setMarquee(null);
      // The drag lives in a ref: the playhead's time chip needs a render to go.
      if (wasScrub) setScrubEnded((count) => count + 1);
    },
    [store, ui.pixelsPerFrame, ui.scrollLeftPx],
  );

  // Read straight off the live drag: every drag that matters changes the
  // project or the marquee on each move, so this re-renders as it goes.
  const drag = dragRef.current;
  const activeTrim = drag.kind === 'trim' ? { clipId: drag.clipId, edge: drag.edge } : null;
  const cursor =
    drag.kind === 'transitionEdge' || (overTransitionEdge && drag.kind === 'none' && ui.tool !== 'hand')
      ? 'ew-resize'
      : overScissors && ui.tool !== 'hand' && drag.kind === 'none'
      ? 'pointer'
      : ui.tool === 'hand'
      ? drag.kind === 'pan'
        ? 'grabbing'
        : 'grab'
      : ui.tool === 'trim'
        ? drag.kind === 'smartTrim'
          ? drag.target.mode === 'slip'
            ? 'grabbing'
            : drag.target.mode === 'slide'
              ? 'move'
              : 'col-resize'
          : hover?.edge
            ? 'col-resize'
            : 'grab'
      : ui.tool === 'razor'
        ? 'crosshair'
        : drag.kind === 'trim'
          ? 'ew-resize'
          : drag.kind === 'move' || drag.kind === 'group'
            ? 'grabbing'
            : drag.kind === 'marquee'
              ? 'crosshair'
              : hover?.edge
                ? 'ew-resize'
                : hover
                  ? 'grab'
                  : 'default';

  /** One segment of the tool picker: an icon, its name for the tooltip and the screen reader, its key. */
  const toolButton = (
    tool: 'select' | 'razor' | 'hand' | 'trim',
    label: string,
    key: string,
    hint: string,
    Icon: typeof MousePointer2,
  ): JSX.Element => (
    <button
      type="button"
      role="radio"
      aria-checked={ui.tool === tool}
      className={`tool-button tool-button-dense relative w-7 px-0 ${ui.tool === tool ? 'text-slate-50 hover:bg-transparent' : ''}`}
      onClick={() => store.getState().setTool(tool)}
      {...tip(label, { shortcut: key, hint })}
    >
      <Icon size={14} />
    </button>
  );

  /** An icon button that says what it does in its tooltip. */
  const iconButton = (
    label: string,
    Icon: typeof MousePointer2,
    onClick: () => void,
    options: { shortcut?: string; hint?: string; pressed?: boolean; disabled?: boolean; danger?: boolean; testId?: string } = {},
  ): JSX.Element => (
    <button
      type="button"
      data-testid={options.testId}
      aria-pressed={options.pressed}
      disabled={options.disabled}
      className={`tool-button tool-button-dense w-7 px-0 ${options.pressed ? 'tool-button-active' : ''} ${options.danger ? 'hover:text-red-400' : ''}`}
      onClick={onClick}
      {...tip(label, { shortcut: options.shortcut, hint: options.hint })}
    >
      <Icon size={14} />
    </button>
  );

  // The zoom slider works in logarithmic steps: each notch is the same
  // factor, the way a zoom feels, rather than the same number of pixels.
  const logMin = Math.log(MIN_PIXELS_PER_FRAME);
  const logMax = Math.log(MAX_PIXELS_PER_FRAME);
  const zoomValue = (Math.log(ui.pixelsPerFrame) - logMin) / (logMax - logMin);

  return (
    <section className="panel h-full">
      {/*
        The toolbar starts where the tracks start: the title sits over the
        track headers (the same 168px) and the tools over the canvas, as in
        Resolve. Icons with tooltips that say the key; the tools are one
        segmented control, since exactly one is always chosen.
      */}
      <header className="timeline-toolbar panel-header gap-0 !px-0">
        {/*
          En el teléfono, la palabra «Línea de tiempo» no está.

          Ese hueco mide lo que las cabeceras de pista -104 px de los 390-, y
          lo gastaba en un título que no cabía («Lín...») y en el botón de
          sacar el panel a otra ventana, que en Android no existe. Mientras
          tanto la papelera, al otro extremo de la fila, quedaba cortada por el
          borde. Abajo hay tres pestañas que ya dicen dónde estás.
        */}
        {!unaMano && (
        <span className="flex shrink-0 items-center gap-1 pl-3 pr-2" style={{ width: headerWidth }}>
          <span className="min-w-0 flex-1 truncate">{tr('timeline.title')}</span>
          {/* Off to a screen of its own, as Resolve's dual-screen layout gives it. */}
          <span className="font-normal">
            <DetachButton panel="timeline" wordless />
          </span>
        </span>
        )}
        <div className="scf-tool-strip flex min-w-0 flex-1 items-center gap-2 overflow-hidden px-2 font-normal">
          <div ref={toolIndicator.containerRef} role="radiogroup" aria-label={tr('timeline.tools')} className="toolbar-group relative">
            <span ref={toolIndicator.indicatorRef} aria-hidden className="scf-indicator rounded-control bg-panel-600" />
            {toolButton('select', tr('timeline.toolSelect'), 'V', tr('timeline.toolSelectHint'), MousePointer2)}
            {toolButton('razor', tr('timeline.toolRazor'), 'C', tr('timeline.toolRazorHint'), Scissors)}
            {toolButton('hand', tr('timeline.toolPan'), 'H', tr('timeline.toolPanHint'), Hand)}
            {toolButton('trim', tr('timeline.toolTrim'), 'T', tr('timeline.toolTrimHint'), ArrowLeftRight)}
          </div>

          <div className="flex items-center gap-0.5">
            {iconButton(tr('timeline.split'), Scissors, () => store.getState().razorAtFrame(), { shortcut: 'B' })}
            {iconButton(tr('timeline.deleteSelected'), Trash2, () => store.getState().removeClips(ui.selectedClipIds), {
              shortcut: keyLabel('Del'),
              disabled: ui.selectedClipIds.length === 0,
              danger: true,
            })}
            {/*
              Detach audio in sight, as CapCut has it beside split: kept only
              in the right-click menu it was missed. Lit for a selected video
              clip still carrying its sound; one with none says so when pressed.
            */}
            {iconButton(tr('timeline.detachAudio'), AudioLines, () => void detachSelectionAudio(), {
              shortcut: keyLabel('Ctrl+Alt+S'),
              hint: tr('timeline.detachAudioHint'),
              disabled: !ui.selectedClipIds.some((id) =>
                canDetachAudio(project.clips[id], project.tracks.find((track) => track.id === project.clips[id]?.trackId), (uri) => assets.find((asset) => asset.uri === uri)?.kind),
              ),
              testId: 'timeline-detach-audio',
            })}
          </div>

          <span aria-hidden className="h-4 w-px shrink-0 bg-panel-700" />

          <div className="flex items-center gap-0.5">
            {iconButton(tr('timeline.snap'), Crosshair, () => store.getState().setUi({ snappingEnabled: !ui.snappingEnabled }), {
              shortcut: 'S',
              hint: tr('timeline.snapHint'),
              pressed: ui.snappingEnabled,
            })}
            {iconButton(tr('timeline.magnet'), Magnet, () => store.getState().setUi({ rippleEnabled: !ui.rippleEnabled }), {
              shortcut: 'N',
              hint: tr('timeline.magnetHint'),
              pressed: ui.rippleEnabled,
            })}
          </div>

          <span aria-hidden className="h-4 w-px shrink-0 bg-panel-700" />

          <div className="flex items-center gap-0.5">
            {iconButton(
              tr('timeline.addMarker'),
              Flag,
              () => {
                const id = store.getState().addMarker();
                if (id) setRenamingMarkerId(id);
              },
              { shortcut: 'M', hint: tr('timeline.addMarkerHint') },
            )}
            {iconButton(tr('timeline.previousMarker'), ChevronLeft, () => store.getState().goToMarker(-1), { disabled: project.markers.length === 0 })}
            {iconButton(tr('timeline.nextMarker'), ChevronRight, () => store.getState().goToMarker(1), { disabled: project.markers.length === 0 })}
          </div>

          <div className="min-w-2 flex-1" />

          {/*
            Clip appearance, after Final Cut's button of the same name: what
            the clips show inside. A setting of this machine, remembered.
          */}
          <button
            ref={appearanceButtonRef}
            type="button"
            data-testid="clip-appearance"
            aria-haspopup="menu"
            aria-expanded={menu !== null && menu.label === tr('timeline.clipAppearance')}
            className="tool-button tool-button-dense w-7 shrink-0 px-0"
            onClick={() => {
              const box = appearanceButtonRef.current?.getBoundingClientRect();
              const choice = (value: ClipAppearance, label: string, icon: typeof Film): ContextMenuItem => ({
                label,
                icon,
                radio: true,
                checked: clipAppearance === value,
                onSelect: () => useMediaStore.getState().setClipAppearance(value),
              });
              openMenu(
                { preventDefault: () => undefined, clientX: box?.left ?? 0, clientY: (box?.bottom ?? 0) + 4 },
                [
                  choice('both', tr('timeline.appearanceBoth'), GalleryHorizontal),
                  choice('filmstrip', tr('timeline.appearanceFilmstrip'), Film),
                  choice('waveform', tr('timeline.appearanceWaveform'), AudioWaveform),
                  choice('name', tr('timeline.appearanceName'), Type),
                ],
                { label: tr('timeline.clipAppearance') },
              );
            }}
            {...tip(tr('timeline.clipAppearance'), { hint: tr('timeline.clipAppearanceHint') })}
          >
            <GalleryHorizontal size={14} />
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              className="tool-button tool-button-dense px-1.5"
              onClick={() => store.getState().addTrack('video')}
              {...tip(tr('timeline.addVideoTrack'))}
            >
              <Plus size={13} />
              {tr('timeline.video')}
            </button>
            <button
              type="button"
              className="tool-button tool-button-dense px-1.5"
              onClick={() => store.getState().addTrack('audio')}
              {...tip(tr('timeline.addAudioTrack'))}
            >
              <Plus size={13} />
              {tr('timeline.audio')}
            </button>
            {/* A grade and effects over everything under it (edit/adjustment). */}
            <button
              type="button"
              data-testid="timeline-adjustment"
              className="tool-button tool-button-dense px-1.5"
              onClick={() => addAdjustmentLayer()}
              {...tip(tr('adjustment.button'), { hint: tr('adjustment.buttonHint') })}
            >
              <Plus size={13} />
              {tr('adjustment.short')}
            </button>
            {/* The keyframe editor: the selected clip's animation in a window of its own (components/Keyframes). */}
            <button
              type="button"
              data-testid="timeline-keyframes"
              aria-pressed={keyframesOpen}
              className={`tool-button tool-button-dense w-6 px-0 ${keyframesOpen ? 'tool-button-active' : ''}`}
              aria-label={tr('kf.open')}
              onClick={() => useKeyframeWindow.getState().toggle()}
              {...tip(tr('kf.open'), { shortcut: keyLabel('Shift+K'), hint: tr('kf.openHint'), named: false })}
            >
              <Diamond size={13} />
            </button>
            {/* The mixer, by the sound it mixes: it opens beside the timeline (App, Mixer). */}
            <button
              type="button"
              data-testid="timeline-mixer"
              aria-pressed={mixerOpen}
              className={`tool-button tool-button-dense w-6 px-0 ${mixerOpen ? 'tool-button-active' : ''}`}
              aria-label={tr('toolbar.mixer')}
              onClick={toggleMixer}
              {...tip(tr('toolbar.mixer'), { hint: tr('toolbar.mixerHint'), named: false })}
            >
              <Headphones size={13} />
            </button>
            {/* A narration recorded onto its own track, at the playhead (voiceover/VoiceoverDialog). */}
            <button
              type="button"
              data-testid="timeline-voiceover"
              className="tool-button tool-button-dense w-6 px-0"
              onClick={() => useVoiceoverDialog.getState().show()}
              {...tip(tr('voiceover.button'), { hint: tr('voiceover.buttonHint') })}
            >
              <Mic size={13} />
            </button>
            {/* Text to speech: a voice from what you type, at the playhead (tts/speak.ts). */}
            <button
              type="button"
              data-testid="timeline-tts"
              className="tool-button tool-button-dense gap-1 px-1.5 text-2xs"
              onClick={() => window.dispatchEvent(new Event(OPEN_TTS_EVENT))}
              {...tip(tr('tts.title'), { hint: tr('tts.buttonHint') })}
            >
              <Speech size={13} />
              {/* Named, not only an icon: it is what people look for. */}
              <span>{tr('tts.buttonLabel')}</span>
            </button>
          </div>

          <span aria-hidden className="h-4 w-px shrink-0 bg-panel-700" />

          <div className="flex shrink-0 items-center gap-1.5">
            {iconButton(tr('timeline.zoomOut'), ZoomOut, () => smoothZoom(store, () => store.getState().zoomBy(1 / 1.4)), { shortcut: '-' })}
            <input
              type="range"
              aria-label={tr('timeline.zoom')}
              className="w-24"
              min={0}
              max={1}
              step={0.005}
              value={zoomValue}
              style={{ '--fill': `${zoomValue * 100}%` } as React.CSSProperties}
              onChange={(event) => {
                const wanted = Math.exp(logMin + Number(event.target.value) * (logMax - logMin));
                store.getState().zoomBy(wanted / ui.pixelsPerFrame);
              }}
              {...tip(tr('timeline.zoom'), { hint: tr('timeline.zoomHint'), named: false })}
            />
            {iconButton(tr('timeline.zoomIn'), ZoomIn, () => smoothZoom(store, () => store.getState().zoomBy(1.4)), { shortcut: '=' })}
            <button
              type="button"
              className="tool-button tool-button-dense px-1.5"
              onClick={() => smoothZoom(store, () => store.getState().zoomToFit())}
              {...tip(tr('timeline.fitHint'), { shortcut: '\\', named: false })}
            >
              <Maximize2 size={13} />
              <span className="tl-label">{tr('timeline.fit')}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Scrolls vertically as one, headers and tracks together, so a timeline
          dragged shorter than its tracks still reaches every row. */}
      <div ref={bodyRef} className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="shrink-0 overflow-hidden border-r border-panel-700 bg-panel-900"
          style={{ width: headerWidth }}
          // The headers are not a scrolling box of their own - they follow the
          // clips - so the wheel over them is handed to the box that scrolls.
          onWheel={(event) => {
            const element = scrollRef.current;
            if (element && !event.ctrlKey && !event.metaKey) element.scrollTop += event.deltaY;
          }}
        >
          <div style={{ height: RULER_HEIGHT }} className="border-b border-panel-700" />
          {/* The headers move with the rows: the clips' box has the scrollbars
              and hands its scrollTop over here, so the two never drift apart. */}
          <div ref={headerListRef} className="overflow-hidden" style={{ height: Math.max(0, viewportHeight - RULER_HEIGHT) }}>
          {tracks.map((track, index) => {
            // A low row - sound, titles, captions - has room for one line: its name and its buttons side by side.
            const low = trackRowHeight(index) < LOW_HEADER_PX;
            return (
            <div
              key={track.id}
              data-testid={`track-header-${track.id}`}
              className={`group relative flex ${low ? 'flex-row items-center' : 'flex-col justify-center'} gap-1 border-b border-panel-800 pl-3 pr-2 hover:bg-panel-800`}
              style={{ height: trackRowHeight(index), marginTop: index === 0 ? 0 : TRACK_GAP }}
              onContextMenu={(event) => openMenu(event, trackMenuItems(track))}
            >
              {/* The kind of track as a colour, the one its clips are drawn in,
                  instead of the word VIDEO or AUDIO on every row. */}
              <span
                aria-hidden
                className="absolute inset-y-1 left-0 w-1 rounded-r-sm"
                style={{ background: TRACK_TYPE_COLORS[track.type] }}
              />
              <span className="sr-only">{t(track.type === 'audio' ? 'timeline.audioTrack' : track.type === 'captions' ? 'timeline.captionsTrack' : 'timeline.videoTrack')}</span>
              <div className={`flex min-w-0 items-center justify-between gap-1 ${low ? 'relative flex-1' : ''}`}>
                {renamingTrackId === track.id ? (
                  <input
                    autoFocus
                    defaultValue={track.name}
                    className="numeric-input h-6"
                    onBlur={(event) => {
                      const name = event.target.value.trim();
                      if (name && name !== track.name) {
                        store.getState().updateTrack(track.id, { name });
                      }
                      setRenamingTrackId(null);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') setRenamingTrackId(null);
                    }}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      title={t('timeline.renameHint')}
                      className="track-head-name min-w-0 flex-1 truncate text-left text-xs font-medium text-slate-200"
                      onDoubleClick={() => setRenamingTrackId(track.id)}
                    >
                      {track.name}
                    </button>
                    <button
                      type="button"
                      // Nothing on a touch screen: it only ever appears under a
                      // pointer, and a finger is not one. It was still taking
                      // its width there - 44 of the header's 103 px, which is
                      // why the phone showed "Vide..." for "Video 1". Deleting
                      // a track is on the long-press menu.
                      data-hover-only
                      // On a low row it floats over the end of the name, so the name has the room until the pointer comes.
                      className={`tool-button tool-button-dense shrink-0 opacity-0 hover:text-red-400 focus-visible:opacity-100 group-hover:opacity-100 ${low ? 'absolute right-0 top-1/2 -translate-y-1/2 bg-panel-800' : ''}`}
                      title={t('timeline.deleteTrack')}
                      aria-label={t('timeline.deleteTrack')}
                      disabled={tracks.length <= 1}
                      onClick={() => store.getState().removeTrack(track.id)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </>
                )}
              </div>

              {/* A picture track can be hidden; a sound track has nothing to
                  hide, so it gets solo instead, as in every NLE's audio
                  headers. Both can be muted (a video clip carries its sound)
                  and locked. The state reads from the button itself: pressed,
                  and in colour when it changes what is heard or seen. */}
              <div className="flex shrink-0 items-center gap-0.5">
                {!headerButtons && (
                  /* The states that are ON, as marks rather than buttons: a
                     track in no state at all shows nothing and the name has
                     the whole header. Changing them is the track's menu. */
                  <span className="flex items-center gap-0.5 text-amber-300" data-testid={`track-flags-${track.id}`}>
                    {!track.visible && track.type !== 'audio' && <EyeOff size={12} aria-label={t('timeline.showTrack')} />}
                    {track.muted && <VolumeX size={12} aria-label={t('timeline.unmuteTrack')} />}
                    {track.solo && <span className="text-2xs font-semibold text-yellow-200" aria-label={t('timeline.soloTrack')}>S</span>}
                    {track.locked && <Lock size={12} aria-label={t('timeline.unlockTrack')} />}
                  </span>
                )}
                {headerButtons && track.type !== 'audio' && (
                  <button
                    type="button"
                    className={`tool-button tool-button-dense ${track.visible ? '' : 'text-amber-300'}`}
                    title={track.visible ? t('timeline.hideTrack') : t('timeline.showTrack')}
                    aria-label={track.visible ? t('timeline.hideTrack') : t('timeline.showTrack')}
                    aria-pressed={!track.visible}
                    onClick={() =>
                      store.getState().updateTrack(track.id, { visible: !track.visible })
                    }
                  >
                    {track.visible ? <Eye size={13} /> : <EyeOff size={13} />}
                  </button>
                )}
                {/* Captions make no sound: nothing to mute. */}
                {headerButtons && track.type !== 'captions' && (
                <button
                  type="button"
                  className={`tool-button tool-button-dense ${track.muted ? 'bg-amber-400/15 text-amber-300' : ''}`}
                  title={track.muted ? t('timeline.unmuteTrack') : t('timeline.muteTrack')}
                  aria-label={track.muted ? t('timeline.unmuteTrack') : t('timeline.muteTrack')}
                  aria-pressed={track.muted}
                  onClick={() => store.getState().updateTrack(track.id, { muted: !track.muted })}
                >
                  {track.muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
                </button>
                )}
                {headerButtons && track.type === 'audio' && (
                  <button
                    type="button"
                    className={`tool-button tool-button-dense w-6 px-0 text-2xs font-semibold ${track.solo ? 'bg-yellow-300/20 text-yellow-200' : ''}`}
                    title={t('timeline.soloTrack')}
                    aria-label={t('timeline.soloTrack')}
                    aria-pressed={track.solo}
                    onClick={() => store.getState().updateTrack(track.id, { solo: !track.solo })}
                  >
                    S
                  </button>
                )}
                {headerButtons && (
                <button
                  type="button"
                  className={`tool-button tool-button-dense ${track.locked ? 'text-amber-300' : ''}`}
                  title={track.locked ? t('timeline.unlockTrack') : t('timeline.lockTrack')}
                  aria-label={track.locked ? t('timeline.unlockTrack') : t('timeline.lockTrack')}
                  aria-pressed={track.locked}
                  onClick={() => store.getState().updateTrack(track.id, { locked: !track.locked })}
                >
                  {track.locked ? <Lock size={13} /> : <LockOpen size={13} />}
                </button>
                )}
                {/* The main track - the bottom picture track - is what the edit is built
                    on: with the magnet, what is dropped past its end lands against it. */}
                {track.id === mainTrackId && (
                  <span
                    data-testid="main-track-badge"
                    className={`ml-auto truncate rounded-full bg-accent/15 text-2xs font-medium text-accent-hover ${headerButtons ? 'px-1.5' : 'h-2 w-2 shrink-0 bg-accent'}`}
                    {...tip(t('timeline.mainTrack'), { hint: t('timeline.mainTrackHint') })}
                  >
                    {/* No room for the word on a phone: a dot in the same colour,
                        with the same tooltip and the same words for a reader. */}
                    {headerButtons ? t('timeline.mainTrack') : <span className="sr-only">{t('timeline.mainTrack')}</span>}
                  </span>
                )}
              </div>
            </div>
            );
          })}
          {/* The same tail the rows have, so both reach the bottom together. */}
          <div style={{ height: 8 }} />
          </div>
        </div>

        <div
          ref={scrollRef}
          className="min-w-0 flex-1 overflow-auto"
          onScroll={(event) => {
            const top = event.currentTarget.scrollTop;
            scrollTopRef.current = top;
            setScrollTop(top);
            if (headerListRef.current) headerListRef.current.scrollTop = top;
          }}
        >
          {/* Positioned in CONTENT space, so the rename field rides the scroll
              with its marker instead of needing scroll arithmetic. */}
          <div
            className="relative"
            style={{ width: contentWidth, height: contentHeight }}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={(event) => void onDrop(event)}
          >
            {/* The canvas is the size of the VIEW and stays put while the
                content scrolls under it; this div's full width only exists to
                give the scrollbar its range. The canvas used to be as wide as
                the whole timeline - hundreds of thousands of pixels for long
                footage, past what a canvas can be - and it scrolled physically
                while also subtracting the scroll when painting, so everything
                moved at twice the scrollbar's speed. */}
            <div className="sticky left-0 top-0" style={{ width: viewportWidth }}>
              <TimelineCanvas
                project={project}
                ui={ui}
                tracks={tracks}
                activeSnap={activeSnap}
                libraryDrop={libraryHint}
                landing={landing}
                marquee={marquee}
                hover={hover}
                activeTrim={activeTrim}
                cursor={cursor}
                animateDisplacement={drag.kind !== 'trim' && drag.kind !== 'smartTrim'}
                onPointerLeave={() => setHover(null)}
                waveforms={waveforms}
                filmstrips={filmstrips}
                offlineUris={offlineUris}
                appearance={clipAppearance}
                contentVersion={contentVersion}
                labels={canvasLabels}
                width={viewportWidth}
                height={viewportHeight}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onContextMenu={onCanvasContextMenu}
                onDoubleClick={onCanvasDoubleClick}
                transitionShortfalls={transitionShortfalls}
                syncOffsets={syncMarks}
                loopRange={loopRange}
              />
              {/* An empty timeline says what goes here, over the tracks, out of the pointer's way. */}
              {Object.keys(project.clips).length === 0 && !libraryDragging && !draggedAsset && (
                <div
                  data-testid="timeline-empty"
                  className="scf-rise pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center p-3"
                  style={{ top: RULER_HEIGHT }}
                >
                  <p className="flex items-center gap-2 rounded-lg border border-dashed border-panel-600 bg-panel-950/70 px-4 py-2 text-xs text-slate-300">
                    <Upload size={14} aria-hidden className="text-accent-hover" />
                    {/* En un teléfono no hay nada que arrastrar ni Explorador
                        del que traerlo: lo que hay es la ficha Medios. */}
                    {t(unaMano ? 'timeline.emptyHintPhone' : 'timeline.emptyHint')}
                  </p>
                </div>
              )}
            </div>

            {/* A razor cut, just made: a short flash on each track it went through. */}
            {cutFlashes.flatMap((flash) =>
              flash.trackIds.map((trackId) => {
                const row = tracks.findIndex((track) => track.id === trackId);
                if (row < 0) return null;
                return (
                  <span
                    key={`${flash.id}-${trackId}`}
                    data-testid="cut-flash"
                    aria-hidden
                    className="scf-cut-flash pointer-events-none absolute w-0.5 rounded-full bg-white"
                    style={{ left: flash.frame * ui.pixelsPerFrame - 1, top: trackRowTop(row) + 2, height: trackRowHeight(row) - 4 }}
                  />
                );
              }),
            )}

            {/* Dragging the playhead: where it is, in a chip above it on the ruler. */}
            {drag.kind === 'scrub' && (
              <span
                data-testid="scrub-time"
                aria-hidden
                className="timecode pointer-events-none absolute z-10 ml-3 rounded-full bg-[rgb(var(--tl-playhead))] px-2 py-0.5 text-2xs font-semibold leading-none text-[rgb(var(--tl-playhead-ink))] shadow-lg"
                style={{ left: project.currentFrame * ui.pixelsPerFrame, top: scrollTop + 26 }}
              >
                {framesToTimecode(project.currentFrame, project.fps)}
              </span>
            )}

            {/* The picked marker's own buttons, beside its flag: rename and delete in plain sight. */}
            {selectedMarker && !renamingMarker && (
              <div
                data-testid="marker-tools"
                className="absolute z-10 flex h-5 items-center gap-0.5 rounded-control bg-panel-800/95 pl-1.5 pr-0.5 shadow-md ring-1 ring-panel-600"
                style={{ left: Math.max(0, selectedMarker.frame * ui.pixelsPerFrame + 6), top: 1 }}
                onPointerDown={(event) => event.stopPropagation()}
              >
                <span className="max-w-[120px] truncate text-2xs text-slate-200">{selectedMarker.label || t('timeline.marker')}</span>
                <button
                  type="button"
                  data-testid="marker-rename"
                  className="flex h-4 w-4 items-center justify-center rounded text-slate-300 hover:bg-panel-600 hover:text-white"
                  onClick={() => setRenamingMarkerId(selectedMarker.id)}
                  {...tip(t('timeline.renameMarker'))}
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  data-testid="marker-delete"
                  className="flex h-4 w-4 items-center justify-center rounded text-slate-300 hover:bg-red-500/80 hover:text-white"
                  onClick={() => store.getState().removeMarker(selectedMarker.id)}
                  {...tip(t('timeline.deleteMarker'), { shortcut: keyLabel('Del') })}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            )}
            {renamingMarker && (
              <input
                autoFocus
                defaultValue={renamingMarker.label}
                className="numeric-input absolute h-6 w-36"
                style={{
                  left: Math.max(0, renamingMarker.frame * ui.pixelsPerFrame + 6),
                  top: 0,
                }}
                onFocus={(event) => event.currentTarget.select()}
                onBlur={(event) => {
                  const label = event.target.value.trim();
                  if (label && label !== renamingMarker.label) {
                    store.getState().updateMarker(renamingMarker.id, { label });
                  }
                  setRenamingMarkerId(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur();
                  if (event.key === 'Escape') setRenamingMarkerId(null);
                }}
              />
            )}
          </div>
        </div>
      </div>

      {menu && <ContextMenu {...menu} onClose={closeMenu} />}

      {speedFor && project.clips[speedFor] && (
        <SpeedDialog
          clip={project.clips[speedFor]}
          fps={project.fps}
          onClose={() => setSpeedFor(null)}
          onApply={(change) => {
            store.getState().setClipSpeed(speedFor, change);
            setSpeedFor(null);
          }}
        />
      )}
    </section>
  );
}

export default Timeline;
