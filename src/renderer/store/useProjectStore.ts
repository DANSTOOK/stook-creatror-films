import { create } from 'zustand';
import type {
  SpeedRampPreset,
  CaptionAnimation,
  CaptionLanguage,
  CaptionLook,
  CaptionPreset,
  CaptionTrackSettings,
  CaptionStyleOverride,
  Clip,
  ClipTransform,
  ColorGradingConfig,
  DuckingSettings,
  ExportSettings,
  Keyframe,
  Marker,
  MediaAsset,
  ProjectState,
  TitleAnimation,
  TitleContent,
  TitleOrigin,
  TitlePreset,
  TitleStyle,
  Track,
  TrackType,
  Transition,
  Vector2D,
  DrawnAnimation,
  Easing,
  OnionSkin,
  Stroke,
} from '@shared/types';
import { createTitleClip, planTitlePlacement, titleDropPlacement, TITLE_NAME, TITLE_SECONDS } from '@renderer/text/titleClip';
import { ANIM_SECONDS, createAnimationClip } from '@renderer/animation/animClip';
import { DEFAULT_ONION, duplicateCel, MAX_ONION, MAX_STEP, newId, withCel, withStroke } from '@renderer/animation/model';
import { nextCelAfter, planTween, type TweenRefusal } from '@renderer/animation/tween';
import { templateById, templateOf } from '@renderer/text/templates';
import { normalizeTitleStyle, titleName } from '@renderer/text/titleStyle';
import { NO_ANIMATION, normalizeAnimation } from '@renderer/text/animation';
import {
  createTransition,
  headHandle,
  MIN_TRANSITION_FRAMES,
  overlapClips,
  planTransition,
  tailHandle,
  tidyTransitions,
  transitionsOf,
  type TransitionPreset,
  presetKind,
} from '@renderer/timing/transitions';
import { t as translateNow } from '@renderer/i18n';
import { captionName, captionSettingsOf, captionTrack, createCaptionClip, cuesToClips, mergeCaptionClips, splitCaption, subtitleCuesToClips } from '@renderer/captions/captionClips';
import { normalizeCaptionAnimation } from '@renderer/captions/animation';
import { normalizeGlossary } from '@renderer/captions/glossary';
import { fixTiming, reflowText, rulesFor, type Cue } from '@renderer/captions/rules';
import { followCaptions, linkCaptions, unlinkCaptions, type SoundOf } from '@renderer/captions/follow';
import { replaceInText, type FindOptions } from '@renderer/captions/findReplace';
import { lookOf, normalizeLook } from '@renderer/captions/look';
import type { SubtitleCue } from '@renderer/captions/subtitleFiles';
import { newTransitionFrames } from '@renderer/timing/transitionLength';
import { createId } from '@shared/utils/id';
import { clamp } from '@shared/utils/math';
import {
  clipAtFrame,
  clipEndFrame,
  moveClip,
  projectContentLength,
  retimeProject,
  splitClip,
  trimClipEnd,
  trimClipStart,
} from '@renderer/components/Timeline/timelineOps';
import { collectSnapTargets, snapClipMove, snapFrame } from '@renderer/components/Timeline/snapping';
import { planDrop, type DropPlacement } from '@renderer/components/Timeline/dropPlacement';
import { assetLengthFrames } from '@renderer/media/assetLength';
import { fitScale } from '@renderer/media/fitToFrame';
import { clearRange, editLength } from '@renderer/components/Timeline/threePoint';
import { rippleTrim, rollEdit, slideClip, slipClip } from '@renderer/components/Timeline/trimModes';
import { retimed, speedOf } from '@renderer/timing/clipSpeed';
import { fadeFromDrag } from '@renderer/timing/clipFades';
import {
  clipTrimRoom,
  expandSelection,
  linkClips,
  partnersOf,
  regroupCopies,
  sharedTrimDelta,
  tidyLinkGroups,
  unlinkClips,
} from '@renderer/components/Timeline/linkGroups';
import {
  assetHasSound,
  bringIntoSync as bringPairIntoSync,
  detachAudio,
  rejoinAudio as rejoinAudioClips,
  type DetachResult,
} from '@renderer/components/Timeline/detachAudio';
import { currentLoopRange, insideLoop } from '@renderer/timing/loopRange';
import { rangeLength, withInPoint, withOutPoint } from './markRange';
import { fitZoom, playheadAnchor, revealSpan, zoomAround } from '@renderer/components/Timeline/zoom';
import {
  insertionRow,
  moveTrackRow,
  nextTrackName,
  timelineRows,
  clipKind,
  trackAccepts,
  isPictureTrack,
  withLayerNames,
  withRowOrders,
} from '@renderer/components/Timeline/trackRows';
import { trackAboveFor } from '@renderer/components/Timeline/layers';
import { copyClips, pasteClips, type ClipboardContent } from '@renderer/components/Timeline/clipboard';
import {
  clipsOnTrackExcept,
  closeGap,
  groupMoveCollides,
  insertIntoTrack,
  nudgeHopDelta,
  planGroupMove,
  rippleDelete,
  trimLimit,
  type GroupMoveOptions,
} from '@renderer/components/Timeline/trackPacking';
import { remapClipSources, settingsFromAsset } from '@renderer/media/importMedia';
import { recommendedBitrateKbps } from '@shared/utils/bitrate';
import { createSnapshotCommand, useHistoryStore } from './useHistoryStore';
import {
  DEFAULT_EXPORT_SETTINGS,
  DEFAULT_UI_STATE,
  PROJECT_FILE_VERSION,
  createClip,
  createEmptyProject,
  createMarker,
  createTrack,
  normalizeProject,
  type CreateClipInput,
  type EditorUiState,
  type PendingTransition,
  type ProjectDocument,
  type TimelineTool,
} from './types';
import type { MediaBin } from '@shared/types';
import {
  createBin as createMediaBin,
  deleteBin as deleteMediaBin,
  ensureBinPath as ensureMediaBinPath,
  moveAssetsToBin as moveMediaAssets,
  renameBin as renameMediaBin,
  librarySnapshot,
  restoreLibrary,
  sanitizeBins,
  type LibrarySnapshot,
} from '@renderer/media/bins';
import { createLibraryCommand } from './useHistoryStore';
import { removeRanges, type FrameRange } from '@renderer/edit/silences';
import { fillerPlan } from '@renderer/edit/fillers';
import { cutPlan } from '@renderer/edit/transcript';
import { splitAtFrames } from '@renderer/edit/scenes';
import { withFreeze } from '@renderer/edit/freeze';
import { withBeatMarkers, withCutsAtBeats, withoutBeatMarkers } from '@renderer/edit/beats';
import { fitMusicPlan, withFittedMusic, type MusicFit } from '@renderer/edit/fitMusic';
import { withCompound, withoutCompound } from '@renderer/edit/compound';
import { withAngle, withMulticam } from '@renderer/edit/multicam';
import { withSplitLayout, type SplitLayout } from '@renderer/edit/splitScreen';
import { cleanFx, composeFx, fxIsEmpty } from '@renderer/fx/motion/compose';
import { clearHistoryBurst, flushHistory } from '@renderer/history/burst';

/** Fired when a razor cut is made: `{ frame, trackIds }`, for the timeline's flash. */
export const CUT_EVENT = 'scf:cut';

/**
 * Single source of truth for the editor.
 *
 * Every mutation that belongs in the undo history goes through `transact`,
 * which computes the next project, pushes a command and commits - so no caller
 * can accidentally produce an un-undoable edit.
 */

export type VectorProperty = 'position' | 'scale';
export type NumberProperty = 'rotation' | 'opacity';

interface ProjectStore {
  project: ProjectState;
  assets: MediaAsset[];
  /** Library bins (folders). See media/bins.ts. */
  bins: MediaBin[];
  /** The bin the media panel shows, and where imports land. Null is the top level. */
  currentBinId: string | null;
  ui: EditorUiState;
  exportSettings: ExportSettings;
  /** Clips copied with Ctrl+C or Ctrl+X (point 10). Not saved with the project. */
  clipboard: ClipboardContent | null;
  /** A clip's whole grade, copied with Ctrl+Alt+C. Not saved with the project. */
  gradeClipboard: ColorGradingConfig | null;
  /** Name of the clip whose settings the project adopted, for the UI to report. */
  adoptedSettingsFrom: string | null;

  /* Document ------------------------------------------------------------- */
  /** `chosen`: the frame and rate were picked for it (the start screen), so the first import does not replace them. */
  newProject(width?: number, height?: number, fps?: ProjectState['fps'], options?: { chosen?: boolean }): void;
  loadDocument(document: ProjectDocument): void;
  toDocument(): ProjectDocument;

  /* History -------------------------------------------------------------- */
  transact(label: string, mutate: (project: ProjectState) => ProjectState, mergeKey?: string): void;
  undo(): void;
  redo(): void;

  /* Transport ------------------------------------------------------------ */
  setCurrentFrame(frame: number): void;
  stepFrames(delta: number): void;
  setPlaying(playing: boolean): void;
  setProjectSettings(
    settings: Partial<
      Pick<ProjectState, 'fps' | 'width' | 'height' | 'durationFrames' | 'hasAlphaBackground'>
    >,
    /** Rescale the edit so it keeps its wall-clock timing when `fps` changes. */
    retime?: boolean,
  ): void;

  /**
   * Auto reframe (edit/reframe.ts): the project at a new size, and the clips
   * given new position and scale tracks - their screen moves (fx.motion)
   * dropped, being made for the old frame. One undo step.
   */
  reframeProject(size: { width: number; height: number }, transforms: Record<string, Pick<ClipTransform, 'position' | 'scale'>>): void;

  /**
   * The viewer's shape menu (edit/frameShape.ts): the project at a new size,
   * every picture given the position and scale that keep it as it looked -
   * its screen moves kept, made again for the new frame. One undo step.
   */
  setFrameShape(size: { width: number; height: number }, transforms: Record<string, Pick<ClipTransform, 'position' | 'scale'>>, label?: string): void;

  /* Markers -------------------------------------------------------------- */
  /** Drop a marker at `frame`, defaulting to the playhead. Returns its id. */
  addMarker(frame?: number, label?: string): string | null;
  updateMarker(markerId: string, patch: Partial<Omit<Marker, 'id'>>): void;
  removeMarker(markerId: string): void;
  clearMarkers(): void;
  /** Move the playhead to the nearest marker in `direction`. */
  goToMarker(direction: -1 | 1): void;

  /* Mixer ---------------------------------------------------------------- */
  setMasterVolume(volume: number): void;
  setDucking(patch: Partial<DuckingSettings>): void;

  /* UI ------------------------------------------------------------------- */
  setUi(patch: Partial<EditorUiState>): void;
  setTool(tool: TimelineTool): void;

  /* The marked range, and the shuttle ------------------------------------- */
  /** Mark the in point at `frame`, or at the playhead (I). */
  markIn(frame?: number): void;
  /** Mark the out point, which sits one past the frame it keeps (O). */
  markOut(frame?: number): void;
  clearMarks(): void;
  /**
   * Play at a speed and direction: 1 plays, 8 is L pressed three times, -2
   * runs backwards, 0 stops (J, K, L).
   */
  setPlaybackRate(rate: number): void;

  /**
   * Three-point edits from the library clip in hand.
   *
   * The marked range says how long and where; the source says what. Insert
   * pushes what follows along, overwrite replaces what it covers.
   */
  insertSelectedAsset(): void;
  overwriteSelectedAsset(): void;
  /**
   * Select clips, bringing in every linked partner of what is named.
   * `exact` keeps to the clips given - Alt+click, to work on one half of
   * a linked pair without breaking the link.
   */
  selectClips(clipIds: string[], additive?: boolean, exact?: boolean): void;

  /* Linked clips -------------------------------------------------------- */
  /** Link the selection, so it moves, trims and is deleted as one. */
  linkSelection(): void;
  /** Take the selection out of its link groups. */
  unlinkSelection(): void;
  /**
   * Detach audio (Ctrl+Alt+S): the sound of the selected video clips (or of
   * `clipIds`) onto audio clips of their own, linked to them, the pictures'
   * own sound silenced - one undo step. Returns the new sound clips' ids.
   * See components/Timeline/detachAudio.ts.
   */
  detachAudio(clipIds?: string[]): string[];
  /**
   * Put detached sound back in its picture clips, where it still lines up -
   * one undo step. Returns how many were joined and how many had been moved
   * apart and were left alone.
   */
  rejoinAudio(clipIds?: string[]): { joined: number; apart: number };
  /** Move or slip one part of a drifted picture-and-sound pair back in step with the other. */
  bringIntoSync(clipId: string, mode: 'move' | 'slip'): boolean;
  /** Loop playback on or off (R); turned on while playing, it goes round from where it is. */
  setLoopPlayback(loop: boolean): void;
  /**
   * Zoom by `factor` around `anchorPx` (a position in the viewport); without an
   * anchor, around the playhead when it is on screen.
   */
  zoomBy(factor: number, anchorPx?: number): void;
  /** Zoom so every clip is visible - Premiere's "\". */
  zoomToFit(): void;
  /** Show `[start, end)`: scroll to it, zooming out only if it cannot fit. */
  revealFrames(start: number, end: number): void;

  /* Tracks --------------------------------------------------------------- */
  addTrack(type: TrackType, name?: string): void;
  /**
   * Insert a track at a timeline ROW (0 = top), for "add above / add below".
   * Clamped into its group: picture tracks above, audio below.
   */
  addTrackAt(type: TrackType, row?: number, name?: string): void;
  updateTrack(trackId: string, patch: Partial<Track>): void;
  removeTrack(trackId: string): void;
  /** Move a track one row up (-1) or down (+1) on screen, within its group. */
  moveTrack(trackId: string, delta: number): void;
  /**
   * Put picture clips on top of whatever overlaps them in time: each on the
   * first free picture track above all of it, or a new one on top. Same
   * frames; one undo step for all of them. See Timeline/layers.
   */
  moveClipsAbove(clipIds: readonly string[]): void;

  /* Clips ---------------------------------------------------------------- */
  addClip(input: CreateClipInput): string;
  addAssetToTimeline(asset: MediaAsset, trackId: string, startFrame: number): string;
  /**
   * Put dropped media on the timeline at the positions `planDrop` chose, as ONE
   * undoable edit - a drop of five files is one gesture, so it is one undo.
   * Placements with no track get a new track of the right type.
   */
  placeAssets(assets: readonly MediaAsset[], placements: readonly DropPlacement[]): string[];
  /**
   * The media panel's "+": put the asset at the PLAYHEAD - where Filmora puts
   * it - on the selected clip's track when that can take it, else the first
   * suitable one, pushed past anything it would cover.
   */
  addAssetAtPlayhead(asset: MediaAsset): string | null;
  /** Put the asset after the last clip on a suitable track. */
  appendAsset(asset: MediaAsset): string | null;
  /** Put the asset at the playhead on a brand new track of its own. */
  addAssetOnNewTrack(asset: MediaAsset): string | null;
  updateClip(clipId: string, patch: Partial<Clip>, mergeKey?: string): void;
  /**
   * The same edit on several clips, as one undo step however many it
   * touches. `patch` is asked for each clip and returns what changes on it,
   * or null to leave that one alone. With a merge key, a slider dragged
   * across the whole selection is one step too.
   */
  updateClips(clipIds: readonly string[], patch: (clip: Clip) => Partial<Clip> | null, mergeKey?: string): void;

  /* Drawn animation ------------------------------------------------------ */
  /**
   * A new animation clip at the playhead, placed as a title is. Empty: one
   * layer and nothing drawn on it. Selected and shown. Returns its id.
   */
  addAnimationClip(seconds?: number): string;
  /**
   * An animation clip made from a Lottie file already read into drawings.
   * It is an ordinary animation from the moment it lands: erasable,
   * tweenable, movable, exportable again.
   */
  addAnimationFrom(anim: DrawnAnimation, frames: number, name: string): string;
  /**
   * One stroke onto a layer at an exposure. One stroke is ONE undo step, so
   * Ctrl+Z takes back the line just drawn and no more.
   *
   * Drawing at an exposure that is only showing a held drawing starts a new
   * drawing there, carrying what was on screen: the hand sees what it drew
   * onto, so it must stay (animation/model).
   */
  drawStroke(clipId: string, layerId: string, exposure: number, stroke: Stroke): void;
  /**
   * The drawing shown at an exposure copied into one of its own, so the next
   * drawing starts from the last instead of from blank paper. Drawing on a
   * held exposure does NOT do this by itself: a new exposure is a new
   * drawing, and the old one is what onion skin shows.
   */
  duplicateCel(clipId: string, layerId: string, exposure: number): void;
  /**
   * A drawing with nothing on it at an exposure. It is not the same as no
   * drawing: it ENDS the hold, so the layer goes blank there - which is how a
   * character leaves the screen without the layer being hidden.
   */
  addBlankCel(clipId: string, layerId: string, exposure: number): void;
  /**
   * Fill the gap between the drawing at `exposure` and the next one with
   * in-betweens, worked out rather than drawn (animation/tween).
   *
   * Returns null when it worked, or a word saying why it would not: two
   * drawings that do not correspond cannot be blended into anything but a
   * smear, and saying so beats making one.
   */
  tweenFrom(clipId: string, layerId: string, exposure: number, easing?: Easing): TweenRefusal | null;
  /** Take a drawing off a layer, leaving the one before it to hold. */
  clearCel(clipId: string, layerId: string, exposure: number): void;
  /** How many frames each drawing is held for: 1 on ones, 2 on twos. */
  setAnimationStep(clipId: string, step: number): void;
  /** The onion skin, as animation/model describes it. */
  setOnionSkin(clipId: string, patch: Partial<OnionSkin>): void;
  /** A new layer above the others, and a name for it. Returns its id. */
  addAnimationLayer(clipId: string): string;
  removeAnimationLayer(clipId: string, layerId: string): void;
  /**
   * Cut-out animation: a keyframe on a layer at a frame, so a drawing can be
   * moved instead of redrawn. The keyframes are the app’s own, with the same
   * nine easings and the same curve editor a title uses.
   *
   * A keyframe already at that frame is replaced, as everywhere else.
   */
  setLayerKeyframe(clipId: string, layerId: string, channel: 'position' | 'scale' | 'rotation', frame: number, value: Vector2D | number, mergeKey?: string): void;
  /** Take a layer’s keyframe at a frame off; the layer stops moving when none are left. */
  removeLayerKeyframe(clipId: string, layerId: string, channel: 'position' | 'scale' | 'rotation', frame: number): void;
  /** Hang a layer from another, or from none. A loop or a missing parent is refused. */
  setLayerParent(clipId: string, layerId: string, parentId: string | null): void;
  /** The point a layer turns and scales about, 0..1 of the frame: a shoulder, for an arm. */
  setLayerPivot(clipId: string, layerId: string, pivot: Vector2D | null): void;
  updateAnimationLayer(clipId: string, layerId: string, patch: { name?: string; visible?: boolean; opacity?: number }): void;

  /* Titles --------------------------------------------------------------- */
  /**
   * A new title from a template, at the playhead, above the picture there
   * (see text/titleClip). Selected and shown. Returns its id. `at` is a
   * drop from the Titles panel: that track and frame when they are free.
   * `template` is a library template's id (text/templates) - the three
   * presets among them; one this build does not know makes a plain title.
   */
  addTitle(template: TitlePreset | string, at?: { trackId: string | null; startFrame: number }): string;
  /**
   * Change a title's text or look. The clip's name follows its first line.
   * A typing run or a drag with one `mergeKey` is one undo step.
   */
  updateTitle(
    clipId: string,
    patch: {
      text?: string;
      preset?: TitlePreset;
      /** A template's look: `style` is then the whole style, not merged into the old one. */
      template?: string;
      style?: Partial<TitleStyle>;
      animation?: Partial<TitleAnimation>;
      origin?: TitleOrigin;
    },
    mergeKey?: string,
  ): void;
  /**
   * Typing into a title in the viewer: the text changes on screen at once,
   * and stays out of the history until `commitTitleText` - so however long
   * the typing pauses, the whole edit is one undo step.
   */
  setTitleTextLive(clipId: string, text: string): void;

  /* Transitions ---------------------------------------------------------- */
  /**
   * Ctrl+T (and Ctrl+D): a transition on each cut at the ends of the
   * selected clips - a fade where an end has no neighbour - or, with nothing
   * selected, on the cut nearest the playhead. `cuts` names cuts outright
   * (the timeline's menu). Where a cut lacks the footage, nothing happens
   * yet: `ui.pendingTransition` asks the editor (see resolvePendingTransition).
   */
  addTransitions(preset?: TransitionPreset, cuts?: Array<{ fromId: string; toId: string }>): void;
  /**
   * A transition dropped from the panel on a cut: added there (asking when
   * footage is short), or, where the cut has one already, that one becomes
   * the dropped kind - as Final Cut replaces it - keeping its length.
   */
  dropTransition(preset: TransitionPreset, cut: { fromId: string; toId: string }): void;
  /** The editor's answer: overlap the clips, freeze frames, or leave it. One undo step. */
  resolvePendingTransition(choice: 'overlap' | 'freeze' | 'cancel'): void;
  updateTransition(transitionId: string, patch: Partial<Omit<Transition, 'id' | 'fromClipId' | 'toClipId'>>, mergeKey?: string): void;
  removeTransition(transitionId: string): void;
  /** Pick a transition on the timeline; the clip selection is cleared. */
  selectTransition(transitionId: string | null): void;
  /** The typing is over: one undo step, from `fromText` to what is there now. */
  commitTitleText(clipId: string, fromText: string): void;
  /* Captions ------------------------------------------------------------- */
  /**
   * A new captions track on top of the picture, holding these captions:
   * cues from a transcription (seconds from `offsetFrame`) or from a
   * subtitle file (milliseconds). One undo step; returns the track's id.
   */
  addCaptionTrack(
    source: { cues: Cue[]; offsetFrame: number; sourceTrackId?: string } | { subtitles: SubtitleCue[] },
    settings: CaptionTrackSettings,
  ): string;
  /**
   * A caption's text; a typing run with the same `mergeKey` is one undo step.
   * Its lines are laid out again by the rules as it changes - unless they are
   * its author's (`manual`: Enter was pressed, or they were before).
   */
  setCaptionText(clipId: string, text: string, mergeKey?: string, manual?: boolean): void;
  /** Whose the line breaks are: the author's, or (false) the rules' again, laid out now. */
  setCaptionBreaks(clipId: string, manual: boolean): void;
  /** Join a caption with the one after or before it on its track. Returns the joined caption's id. */
  mergeCaptions(clipId: string, direction: 'next' | 'previous'): string | null;
  /**
   * Put right the timing that can safely be put right (rules.fixTiming), on
   * a whole track or on the captions named. One undo step; returns how many changed.
   */
  fixCaptionTiming(trackId: string, clipIds?: readonly string[]): number;
  /**
   * Replace in the captions of a track: every match, or the one named. One
   * undo step; returns how many were replaced.
   */
  replaceInCaptions(trackId: string, query: string, replacement: string, options?: FindOptions & { only?: { clipId: string; occurrence: number } }): number;
  /** A track's look: a change to it, or null for its preset's own again. */
  setCaptionLook(trackId: string, patch: Partial<CaptionLook> | null, mergeKey?: string): void;
  /** A track's preset - its line rules and, with them, its look. */
  setCaptionPreset(trackId: string, preset: CaptionPreset): void;
  /**
   * Transcribed captions onto a captions track that has some already: those
   * it has between `range.from` and `range.to` (timeline frames) go, these
   * come. One undo step.
   */
  addCaptionsToTrack(trackId: string, source: { cues: Cue[]; offsetFrame: number; sourceTrackId?: string }, range: { from: number; to: number }): void;
  /** How a track's captions move word by word, or null for not at all. */
  setCaptionAnimation(trackId: string, animation: CaptionAnimation | null, mergeKey?: string): void;
  /** The language a track's captions are in: its tag in an export, and its line rules. */
  setCaptionLanguage(trackId: string, language: CaptionLanguage): void;
  /** A captions track with nothing on it yet, for captions typed by hand. One undo step; returns its id. */
  addEmptyCaptionTrack(settings: CaptionTrackSettings): string;
  /**
   * A caption typed by hand on a track at a frame: it fills the free time
   * there, up to a few seconds. Returns its id, or null if a caption is
   * already at that frame or the track is locked.
   */
  addCaptionAt(trackId: string, frame: number, text: string): string | null;
  /** The project's names and terms (captions/glossary.ts). */
  setGlossary(terms: readonly string[]): void;
  /** Tie captions to the footage under them, so they follow it (captions/follow.ts). */
  linkCaptionsToClips(clipIds: readonly string[]): number;
  /** Set captions free of their clips: they stay where they are. */
  unlinkCaptionsFromClips(clipIds: readonly string[]): void;


  /** Delete clips; with the magnet on - or `ripple`, Shift+Delete, whatever the magnet - what follows closes up. */
  removeClips(clipIds: string[], ripple?: boolean): void;
  /**
   * Premiere's Q and W: the clip under the playhead trimmed to it - its start (`start`) or
   * its end - and what follows on its track closed up. One undo step. True if it trimmed.
   */
  rippleTrimToPlayhead(edge: 'start' | 'end'): boolean;
  /** The filler words said in a clip cut out of it, and out of its captions (edit/fillers.ts). One undo step; how many. */
  removeFillers(clipId: string): number;
  /**
   * The chosen words of a clip's transcript cut out of it: "edit by text"
   * (edit/transcript.ts). The words go from the captions and their moments
   * from the footage and its linked sound, what follows closing up. One undo
   * step. Returns how many words came out.
   */
  removeTranscriptWords(clipId: string, keys: ReadonlySet<string>): number;
  /**
   * Take `ranges` (frames of the timeline) out of a clip and the clips linked
   * to it, closing up what follows on their tracks: "Remove silences"
   * (edit/silences.ts). One undo step. Returns how many frames came out.
   */
  removeClipRanges(clipId: string, ranges: readonly FrameRange[], label?: string): number;
  /**
   * Take `ranges` out of EVERY track at once, closing up what follows:
   * "Remove silences from the whole timeline" (edit/timelineSilences.ts).
   * One undo step. Returns how many frames came out.
   */
  removeTimelineRanges(ranges: readonly FrameRange[]): number;
  /** Cut a clip and the clips linked to it at each of `frames`: "Split at scene changes" (edit/scenes.ts). One undo step. Returns the pieces. */
  splitClipAtFrames(clipId: string, frames: readonly number[]): number;
  /** Beat markers at `frames` (edit/beats.ts), one undo step; `replace` takes the old beat markers away first. */
  addBeatMarkers(frames: readonly number[], replace: boolean): number;
  /** Clips replaced by a compound clip playing `sourceUri` that keeps them (edit/compound.ts). Its id. */
  replaceWithCompound(clipIds: readonly string[], sourceUri: string, name: string): string | null;
  /** A compound clip broken apart: its clips back, moved as far as it was (edit/compound.ts). One undo step. */
  breakApartCompound(clipId: string): void;
  /** Two to four clips laid out in the frame at once (edit/splitScreen.ts). One undo step. */
  applySplitLayout(clipIds: readonly string[], layout: SplitLayout): void;
  /** Clips made one multicam clip, lined up by `sync` (edit/multicam.ts), its sound on a clip of its own. Its id. */
  makeMulticam(clipIds: readonly string[], sync: ReadonlyMap<string, number>, names: ReadonlyMap<string, string>): string | null;
  /** Multicam clip `clipId` showing `angle`: from `atFrame` on (cut there), or all through. One undo step. */
  switchAngle(clipId: string, angle: number, atFrame?: number): string | null;
  /**
   * A music clip made to last `targetFrames`: whole bars out of its middle, or
   * bars of its middle played again, then its end trimmed to land exactly
   * (edit/fitMusic.ts). One undo step. Returns what it did, or null when there
   * was nothing to do.
   */
  fitMusic(clipId: string, downbeats: readonly number[], targetFrames: number): MusicFit | null;
  /** Every picture clip off `exceptTrackId` cut at `frames` (edit/beats.ts), one undo step. Returns the cuts made. */
  cutAtBeats(frames: readonly number[], exceptTrackId: string): number;
  /** Freeze frame (edit/freeze.ts): `still` held at `frame` on `clipId`'s track, the clip cut there and what follows moved along. One undo step. Returns the still's clip id. */
  insertFreeze(clipId: string, frame: number, still: CreateClipInput): string | null;
  /** One caption's own look over its track's (CaptionContent.style); undefined takes it back to the track's. */
  setCaptionStyle(clipId: string, style: CaptionStyleOverride | undefined, mergeKey?: string): void;
  /** Copy a clip and drop the copy immediately after the original. */
  duplicateClips(clipIds: string[]): void;
  /** Ctrl+C: copy the selected clips. */
  copySelection(): void;
  /** Ctrl+X: copy the selected clips and delete them (the magnet applies). */
  cutSelection(): void;
  /** Ctrl+V: paste at the playhead, select the result, playhead to its end. */
  paste(): void;
  /** Ctrl+Alt+C: copy a clip's grade - the first selected one's by default. */
  copyGrade(clipId?: string): void;
  /**
   * Ctrl+Alt+V: give the copied grade to these clips (the selection by
   * default), audio clips left out. One undo step, however many clips.
   */
  pasteGrade(clipIds?: string[]): void;
  /**
   * Move a clip, inserting it where it lands: clips it would cover on that
   * track move along. `base` is the clips as they were when a drag began, so
   * the whole drag is worked out from one starting point.
   */
  moveClipTo(clipId: string, trackId: string, startFrame: number, base?: Record<string, Clip>): void;
  /**
   * Put several clips at absolute start frames at once. A group drag calls
   * this on every pointer move with the same `mergeKey`, so the whole drag is
   * one undo step.
   */
  setClipStarts(starts: ReadonlyMap<string, number>, mergeKey?: string): void;
  /**
   * Move several clips together, by the rules a single clip follows: the
   * holes they leave close with the magnet, and what they land on moves
   * along. `base` is the clips when a drag began, so the whole drag is
   * placed from one starting point and pushed clips go back.
   */
  moveClipGroup(
    clipIds: readonly string[],
    deltaFrames: number,
    deltaTracks: number,
    options?: { base?: Record<string, Clip>; anchorId?: string; mergeKey?: string; ripple?: boolean },
  ): void;
  /**
   * Arrow keys: move the selected clips by frames, or a track up or down.
   * A nudge a neighbouring clip blocks hops over that clip instead.
   * `repeat` (a held key) folds the moves into one undo step.
   */
  nudgeSelection(frames: number, tracks: number, repeat?: boolean): void;
  trimClip(clipId: string, edge: 'start' | 'end', frame: number): void;

  /* Fades ---------------------------------------------------------------- */
  /**
   * Set the fade at one end of a clip, in frames.
   *
   * A whole drag is one undo step: the merge key is the clip and the end
   * being dragged, so pushing the handle back and forth lands as one.
   */
  setClipFade(clipId: string, edge: 'in' | 'out', frames: number): void;

  /* Speed ---------------------------------------------------------------- */
  /**
   * Retime a clip: the footage it shows stays, the time it takes changes.
   *
   * `ripple` moves everything after it on that track, which is Premiere's
   * "Ripple Edit, Shifting Trailing Clips"; without it the clip stops at
   * its neighbour rather than growing over it, by the rule every trim here
   * already follows.
   */
  /** Speed, reverse and a speed ramp (`ramp`: a curve, null for one speed; left out, kept as it was). One undo step. */
  setClipSpeed(clipId: string, change: { speed: number; reversed: boolean; ripple: boolean; ramp?: SpeedRampPreset | null; curve?: number[] | null }): void;

  /* The trim tool -------------------------------------------------------- */
  /** Drag one edge and take the rest of the track with it. */
  rippleTrimClip(clipId: string, edge: 'start' | 'end', frame: number): void;
  /** Move the join between two touching clips; the timeline keeps its length. */
  rollEditAt(leftId: string, rightId: string, frame: number): void;
  /**
   * Change which footage a clip shows without moving it (slip), or move it
   * between its neighbours, which give and take (slide). `base` is the clips
   * as the drag began, so the whole drag is worked out from one start and
   * lands as a single undo step.
   */
  slipClipBy(clipId: string, deltaFrames: number, base: Record<string, Clip>): void;
  slideClipBy(clipId: string, deltaFrames: number, base: Record<string, Clip>): void;
  /** Razor tool: split at the playhead. */
  razorAtFrame(frame?: number, clipIds?: string[]): void;

  /* Keyframes ------------------------------------------------------------ */
  setVectorKeyframe(clipId: string, property: VectorProperty, frame: number, value: Vector2D): void;
  setNumberKeyframe(clipId: string, property: NumberProperty, frame: number, value: number): void;
  /**
   * Write several transform properties at one frame as a single edit.
   *
   * Dragging a clip in the viewer moves and scales it at the same time; as two
   * separate keyframe edits, undo would take back half a drag.
   */
  setTransformAt(
    clipId: string,
    frame: number,
    patch: { position?: Vector2D; scale?: Vector2D; rotation?: number },
    /**
     * What makes the writes one undo step. A drag in the viewer passes one of
     * its own, so two drags are two steps however quickly they follow; by
     * default it is the clip and the frame, as an inspector slider wants.
     */
    mergeKey?: string,
  ): void;
  removeKeyframe(clipId: string, property: VectorProperty | NumberProperty, keyframeId: string): void;
  clearKeyframes(clipId: string, property: VectorProperty | NumberProperty): void;

  /* Media ---------------------------------------------------------------- */
  /** Assets without a bin of their own go into `binId`, or the current bin when it is omitted. */
  addAssets(assets: MediaAsset[], binId?: string | null): void;
  removeAsset(assetId: string): void;

  /**
   * Point an asset at its proxy - the small stand-in the preview draws while
   * editing. Not an undoable edit: it says what is on disk, not what the
   * project is, and undoing a build would not delete the file anyway.
   */
  setAssetProxy(assetId: string, proxyUri: string): void;
  /** The file shown stabilized at `strength`, or as it is with null - its URL already pointed there (StabilizeRow). */
  setAssetStabilize(assetId: string, strength: MediaAsset['stabilize'] | null): void;
  /**
   * Missing files found again: each asset gets its new path (and URL, when
   * it had to change) and is no longer missing; clips follow the URL.
   */
  relinkAssets(changes: ReadonlyArray<{ assetId: string; sourcePath: string; uri: string; audioUri?: string }>): void;
  /**
   * Record the sound pulled out of a video asset, so a clip of it can be
   * detached and played apart from the picture. Set when the audio was not
   * extracted at import (or extraction had failed) and is pulled out later,
   * on demand, the moment the user asks to detach it.
   */
  setAssetAudio(assetId: string, audioUri: string): void;
  /** Reduce noise on a file's sound (Inspector/DenoiseRow): the cleaned sound as its audio, or the original back with null. */
  setAssetDenoise(assetId: string, strength: MediaAsset['denoise'] | null, audioUri: string, voiceEnhance?: boolean): void;

  /* Media bins ----------------------------------------------------------- */
  setCurrentBin(binId: string | null): void;
  /** Returns the new bin's id. */
  createBin(parentId: string | null, name?: string): string;
  renameBin(binId: string, name: string): void;
  /** Its clips and sub-bins move up into its parent; nothing leaves the library. */
  deleteBin(binId: string): void;
  moveAssetsToBin(assetIds: string[], binId: string | null): void;
  /** Bins for a folder path under `parentId`, created where missing; returns the deepest. */
  ensureBinPath(parentId: string | null, segments: string[]): string | null;

  /* Export --------------------------------------------------------------- */
  setExportSettings(patch: Partial<ExportSettings>): void;
}


/** Record an applied bin edit as one undo step; an edit that changed nothing is not recorded. */
function pushLibraryEdit(label: string, before: LibrarySnapshot, after: LibrarySnapshot): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  useHistoryStore.getState().push(createLibraryCommand(label, before, after));
}

/**
 * The library as an undo or redo of a bin edit leaves it, or nothing when the
 * step was a timeline edit. The bin on show stays on show if it still exists.
 */
function libraryAt(
  state: { assets: MediaAsset[]; currentBinId: string | null },
  snapshot: LibrarySnapshot | undefined,
): Partial<{ bins: MediaBin[]; assets: MediaAsset[]; currentBinId: string | null }> {
  if (!snapshot) return {};
  const restored = restoreLibrary(state.assets, snapshot);
  const current = state.currentBinId;
  return { ...restored, currentBinId: current && restored.bins.some((bin) => bin.id === current) ? current : null };
}

/** Keep `durationFrames` at least as long as the content plus a little tail. */
/** How sure it is that a clip carries sound, from the library: for tying captions to footage. */
function soundOfAssets(assets: readonly MediaAsset[]): SoundOf {
  const byUri = new Map(assets.map((asset) => [asset.uri, asset]));
  return (clip) => {
    const asset = byUri.get(clip.sourceUri);
    if (!asset || asset.kind === 'image') return 0;
    // A picture whose sound was detached is silent: its captions follow the
    // sound clip, which is where the words are heard now.
    if (clip.audioDetached) return 0;
    // A video's sound is known only once it has been pulled out of the file.
    return asset.kind === 'audio' || asset.audioUri ? 2 : 1;
  };
}

function withContentLength(project: ProjectState): ProjectState {
  const content = projectContentLength(project);
  if (content <= project.durationFrames) return project;
  // Rounded: a legitimate rate can be fractional (23.976, 29.97), and adding
  // one straight to a frame count gave a project 16492260.71 frames long.
  return { ...project, durationFrames: Math.ceil(content + project.fps) };
}

/**
 * A project as opened, with its default track names counting by layer
 * (trackRows withLayerNames). A file saved before that can have "Video 3"
 * under "Video 2"; it opens with the names its stacking has. The stacking,
 * and so the picture, is exactly as saved.
 */
function withNamedLayers(project: ProjectState): ProjectState {
  const tracks = withLayerNames(project.tracks);
  return tracks.every((track, index) => track === project.tracks[index]) ? project : { ...project, tracks };
}

export const useProjectStore = create<ProjectStore>((set, get) => ({
  project: createEmptyProject(),
  assets: [],
  bins: [],
  currentBinId: null,
  ui: { ...DEFAULT_UI_STATE },
  exportSettings: { ...DEFAULT_EXPORT_SETTINGS },
  clipboard: null,
  gradeClipboard: null,
  adoptedSettingsFrom: null,

  /* Document ------------------------------------------------------------- */

  newProject(width = 1920, height = 1080, fps = 30, options = {}) {
    useHistoryStore.getState().clear();
    clearHistoryBurst();
    const empty = createEmptyProject(width, height, fps);
    set({
      project: options.chosen ? { ...empty, frameChosen: true } : empty,
      assets: [],
      bins: [],
      currentBinId: null,
      // The viewport's measured width is a fact about the window, not the
      // project, and fitting depends on it.
      ui: { ...DEFAULT_UI_STATE, viewportWidthPx: get().ui.viewportWidthPx },
      exportSettings: { ...DEFAULT_EXPORT_SETTINGS, width, height, fps },
      // A new project took nothing from anybody's clip: the note is about the last one.
      adoptedSettingsFrom: null,
    });
  },

  loadDocument(document) {
    if (document.version > PROJECT_FILE_VERSION) {
      throw new Error(
        `Project was saved by a newer version (file v${document.version}, app v${PROJECT_FILE_VERSION})`,
      );
    }
    useHistoryStore.getState().clear();
    clearHistoryBurst();
    set({
      // An opened file's frame was not adopted this session, whatever the last project's was.
      adoptedSettingsFrom: null,
      // Older files predate the mixer and markers; normalizing on the way in
      // means nothing downstream has to defend against a missing field.
      // Every other path that adds clips grows the project through
      // `transact`; opening a file was the one that did not, so a document
      // whose stored duration was shorter than its clips opened with the
      // playhead unable to reach them.
      project: withContentLength(withNamedLayers(normalizeProject(document.project))),
      assets: document.assets,
      // Files from before bins have none; a damaged list is repaired, not trusted.
      bins: sanitizeBins(document.bins),
      currentBinId: null,
      // The viewport's measured width is a fact about the window, not the
      // project, and fitting depends on it.
      ui: { ...DEFAULT_UI_STATE, viewportWidthPx: get().ui.viewportWidthPx },
      exportSettings: {
        ...DEFAULT_EXPORT_SETTINGS,
        width: document.project.width,
        height: document.project.height,
        fps: document.project.fps,
        // Zero means "the whole timeline", resolved when the export dialog
      // opens. Storing the length the project had when it was saved froze
      // the export range at that number for the rest of the session.
      endFrame: 0,
      },
    });
  },

  toDocument() {
    // Saving, autosaving or making a template reads the document straight out:
    // a queued undo has to have landed first, or what is written is the state
    // the user already took back.
    flushHistory();
    const { project, assets, bins } = get();
    return {
      version: PROJECT_FILE_VERSION,
      savedAt: new Date().toISOString(),
      project,
      // The blob URL is dead on reopen, but it is kept anyway: it is the only
      // link between a clip's `sourceUri` and the asset it came from, and
      // rehydration needs it to remap them onto the fresh URLs.
      assets,
      bins,
    };
  },

  /* History -------------------------------------------------------------- */

  transact(label, mutate, mergeKey) {
    // A burst of undos may still be queued a frame away; this edit has to be
    // recorded against the document they leave behind, not the one before them.
    flushHistory();
    const before = get().project;
    // Captions follow their footage: whatever the edit did to a clip, it did to its captions.
    const after = withContentLength(followCaptions(before, tidyTransitions(mutate(before)), soundOfAssets(get().assets)));
    if (after === before) return;

    useHistoryStore.getState().push(createSnapshotCommand(label, before, after, mergeKey));
    set({ project: after });
  },

  // Undo and redo keep the selection, less any clip the step removed. They
  // used to clear it, so undoing a group move meant selecting the whole group
  // again before trying the move a second time.
  undo() {
    const history = useHistoryStore.getState();
    // Read before undoing: a bin edit carries the library to put back.
    const command = history.peekUndo();
    const reverted = history.undo(get().project);
    if (!reverted) return;
    set({
      project: reverted,
      ui: keepSelectionIn(reverted, get().ui),
      ...libraryAt(get(), command?.library?.before),
    });
  },

  redo() {
    const history = useHistoryStore.getState();
    const command = history.peekRedo();
    const reapplied = history.redo(get().project);
    if (!reapplied) return;
    set({
      project: reapplied,
      ui: keepSelectionIn(reapplied, get().ui),
      ...libraryAt(get(), command?.library?.after),
    });
  },

  /* Transport ------------------------------------------------------------ */

  setCurrentFrame(frame) {
    const { project } = get();
    const clamped = clamp(Math.round(frame), 0, project.durationFrames);
    if (clamped === project.currentFrame) return;
    // Scrubbing is not an undoable edit.
    set({ project: { ...project, currentFrame: clamped } });
  },

  stepFrames(delta) {
    get().setCurrentFrame(get().project.currentFrame + delta);
  },

  setPlaying(playing) {
    if (!playing && get().ui.playbackRate !== 1) get().setUi({ playbackRate: 1 });
    if (playing && !get().ui.isPlaying) enterLoop(get());
    set({ ui: { ...get().ui, isPlaying: playing } });
  },

  setProjectSettings(settings, retime = true) {
    get().transact('Project settings', (project) => {
      // A frame rate change reinterprets every frame number in the document, so
      // it is applied through `retimeProject` rather than by assignment: the
      // edit keeps its wall-clock timing and only the grid underneath changes.
      const rated =
        settings.fps !== undefined && settings.fps !== project.fps && retime
          ? retimeProject(project, settings.fps)
          : project;

      const chosen = settings.width !== undefined || settings.height !== undefined || settings.fps !== undefined;
      return { ...rated, ...settings, ...(chosen ? { frameChosen: true } : {}) };
    });

    // The export settings mirror the project, and a stale resolution here is
    // how a 1080p project ends up rendering at whatever the last import was.
    const project = get().project;
    get().setExportSettings({
      width: project.width,
      height: project.height,
      fps: project.fps,
      bitrateKbps: recommendedBitrateKbps(project.width, project.height, project.fps),
    });
  },

  reframeProject(size, transforms) {
    get().transact('Reframe', (project) => {
      const clips = { ...project.clips };
      for (const [id, move] of Object.entries(transforms)) {
        const clip = clips[id];
        if (!clip) continue;
        // The new tracks are the clip's base now; its animations are made again on them, its move dropped.
        const base = { ...(clip.fx?.base ?? clip.transform), position: move.position, scale: move.scale };
        const kept = cleanFx(clip.fx ? { ...clip.fx, motion: undefined } : undefined);
        clips[id] = fxIsEmpty(kept)
          ? { ...clip, transform: base, fx: undefined }
          : { ...clip, transform: composeFx(base, kept, clip, { ...project, width: size.width, height: size.height }, get().assets), fx: { ...kept, base } };
      }
      return { ...project, width: size.width, height: size.height, clips };
    });
    const project = get().project;
    get().setExportSettings({
      width: project.width,
      height: project.height,
      bitrateKbps: recommendedBitrateKbps(project.width, project.height, project.fps),
    });
  },

  setFrameShape(size, transforms, label = 'Aspect ratio') {
    get().transact(label, (project) => {
      const framed = { ...project, width: size.width, height: size.height, frameChosen: true };
      const clips = { ...project.clips };
      for (const [id, move] of Object.entries(transforms)) {
        const clip = clips[id];
        if (!clip) continue;
        const base = { ...(clip.fx?.base ?? clip.transform), position: move.position, scale: move.scale };
        // Unlike a reframe, the screen moves stay: made again on the new tracks, for the new frame.
        clips[id] = clip.fx && !fxIsEmpty(clip.fx)
          ? { ...clip, transform: composeFx(base, clip.fx, clip, framed, get().assets), fx: { ...clip.fx, base } }
          : { ...clip, transform: base, fx: undefined };
      }
      return { ...framed, clips };
    });
    const project = get().project;
    get().setExportSettings({
      width: project.width,
      height: project.height,
      bitrateKbps: recommendedBitrateKbps(project.width, project.height, project.fps),
    });
  },

  /* Markers -------------------------------------------------------------- */

  addMarker(frame, label) {
    const { project } = get();
    const target = Math.max(0, Math.round(frame ?? project.currentFrame));

    // One marker per frame: a second one at the same spot is invisible on the
    // ruler and would be undeletable from the UI.
    const existing = project.markers.find((marker) => marker.frame === target);
    if (existing) {
      set({ ui: { ...get().ui, selectedMarkerId: existing.id } });
      return null;
    }

    const marker = createMarker(target, label);
    get().transact('Add marker', (current) => ({
      ...current,
      markers: [...current.markers, marker].sort((a, b) => a.frame - b.frame),
    }));
    set({ ui: { ...get().ui, selectedMarkerId: marker.id } });
    return marker.id;
  },

  updateMarker(markerId, patch) {
    get().transact('Edit marker', (project) => {
      const markers = project.markers
        .map((marker) =>
          marker.id === markerId
            ? {
                ...marker,
                ...patch,
                frame:
                  patch.frame === undefined
                    ? marker.frame
                    : Math.max(0, Math.round(patch.frame)),
              }
            : marker,
        )
        .sort((a, b) => a.frame - b.frame);

      return { ...project, markers };
    });
  },

  removeMarker(markerId) {
    get().transact('Delete marker', (project) => ({
      ...project,
      markers: project.markers.filter((marker) => marker.id !== markerId),
    }));
    set({ ui: { ...get().ui, selectedMarkerId: null } });
  },

  clearMarkers() {
    if (get().project.markers.length === 0) return;
    get().transact('Clear markers', (project) => ({ ...project, markers: [] }));
    set({ ui: { ...get().ui, selectedMarkerId: null } });
  },

  goToMarker(direction) {
    const { project } = get();
    const here = project.currentFrame;

    const candidate =
      direction === 1
        ? project.markers.find((marker) => marker.frame > here)
        : [...project.markers].reverse().find((marker) => marker.frame < here);

    if (!candidate) return;
    get().setCurrentFrame(candidate.frame);
    set({ ui: { ...get().ui, selectedMarkerId: candidate.id } });
  },

  /* Mixer ---------------------------------------------------------------- */

  setMasterVolume(volume) {
    get().transact(
      'Master volume',
      (project) => ({
        ...project,
        audio: { ...project.audio, masterVolume: clamp(volume, 0, 2) },
      }),
      'master-volume',
    );
  },

  setDucking(patch) {
    get().transact(
      'Auto ducking',
      (project) => ({
        ...project,
        audio: { ...project.audio, ducking: { ...project.audio.ducking, ...patch } },
      }),
      'ducking',
    );
  },

  /* UI ------------------------------------------------------------------- */

  setUi(patch) {
    set({ ui: { ...get().ui, ...patch } });
  },

  markIn(frame) {
    const { ui, project } = get();
    get().setUi(withInPoint({ inFrame: ui.inFrame, outFrame: ui.outFrame }, frame ?? project.currentFrame));
  },

  markOut(frame) {
    const { ui, project } = get();
    get().setUi(withOutPoint({ inFrame: ui.inFrame, outFrame: ui.outFrame }, frame ?? project.currentFrame));
  },

  clearMarks() {
    get().setUi({ inFrame: null, outFrame: null });
  },

  setPlaybackRate(rate) {
    const clamped = Math.max(-8, Math.min(8, rate));
    if (clamped !== 0 && !get().ui.isPlaying) enterLoop(get());
    // Stopping is a rate of zero, so K is the same action as L and J.
    get().setUi({ playbackRate: clamped === 0 ? 1 : clamped, isPlaying: clamped !== 0 });
  },

  insertSelectedAsset() {
    const plan = threePointPlan(get());
    if (!plan) return;
    const trackId = plan.placement.trackId;
    if (!trackId) {
      // No track of that kind yet: let the drop path make one.
      get().placeAssets([plan.asset], [{ ...plan.placement, startFrame: plan.start, durationFrames: plan.length }]);
      get().setCurrentFrame(plan.start + plan.length);
      return;
    }

    let placed: string | null = null;
    get().transact('Insert', (project) => {
      const clips = { ...project.clips };

      // Cut whatever is under the point, so the insert lands exactly there
      // rather than before the clip it fell inside.
      const straddling = Object.values(clips).find(
        (clip) => clip.trackId === trackId && clip.startFrame < plan.start && clipEndFrame(clip) > plan.start,
      );
      if (straddling) {
        const halves = splitClip(straddling, plan.start);
        if (halves) {
          clips[halves[0].id] = halves[0];
          clips[halves[1].id] = halves[1];
        }
      }

      // Everything from the point on moves along by the length going in.
      // Only this track: the others keep their timing, which is what makes
      // an insert on an overlay track safe.
      for (const clip of Object.values(clips)) {
        if (clip.trackId === trackId && clip.startFrame >= plan.start) {
          clips[clip.id] = moveClip(clip, clip.startFrame + plan.length);
        }
      }

      const clip = createClip({
        trackId,
        name: plan.asset.name,
        sourceUri: plan.asset.uri,
        startFrame: plan.start,
        durationFrames: plan.length,
        hasAlphaChannel: plan.asset.hasAlphaChannel,
        ...placedWhole(plan.asset, project),
      });
      placed = clip.id;
      clips[clip.id] = clip;
      return { ...project, clips };
    });

    if (placed) get().setUi({ selectedClipIds: [placed], selectedTrackId: trackId });
    get().setCurrentFrame(plan.start + plan.length);
  },

  overwriteSelectedAsset() {
    const plan = threePointPlan(get());
    if (!plan) return;
    const trackId = plan.placement.trackId;
    if (!trackId) {
      // No track of that kind yet, so there is nothing to overwrite.
      get().insertSelectedAsset();
      return;
    }

    let placed: string | null = null;
    get().transact('Overwrite', (project) => {
      const cleared = clearRange(project.clips, trackId, plan.start, plan.start + plan.length);
      const clip = createClip({
        trackId,
        name: plan.asset.name,
        sourceUri: plan.asset.uri,
        startFrame: plan.start,
        durationFrames: plan.length,
        hasAlphaChannel: plan.asset.hasAlphaChannel,
        ...placedWhole(plan.asset, project),
      });
      placed = clip.id;
      return { ...project, clips: { ...cleared.clips, [clip.id]: clip } };
    });

    if (placed) get().setUi({ selectedClipIds: [placed], selectedTrackId: trackId });
    get().setCurrentFrame(plan.start + plan.length);
  },

  setTool(tool) {
    set({ ui: { ...get().ui, tool } });
  },

  selectClips(clipIds, additive = false, exact = false) {
    const current = get().ui.selectedClipIds;
    const asked = exact ? clipIds : expandSelection(get().project.clips, clipIds);
    const next = additive ? [...new Set([...current, ...asked])] : asked;
    // Picking clips puts down a picked marker, so Delete takes what was picked last.
    set({ ui: { ...get().ui, selectedClipIds: next, selectedTransitionId: next.length > 0 ? null : get().ui.selectedTransitionId, selectedMarkerId: next.length > 0 ? null : get().ui.selectedMarkerId } });
  },

  linkSelection() {
    const ids = get().ui.selectedClipIds.filter((id) => get().project.clips[id]);
    if (ids.length < 2) return;
    get().transact('Link clips', (project) => ({ ...project, clips: linkClips(project.clips, ids) }));
    // The group is now the selection, however it was picked.
    get().selectClips(ids);
  },

  unlinkSelection() {
    const { project, ui } = get();
    const ids = ui.selectedClipIds.filter((id) => project.clips[id]);
    if (!ids.some((id) => project.clips[id].linkGroup)) return;
    get().transact('Unlink clips', (current) => ({ ...current, clips: unlinkClips(current.clips, ids) }));
  },

  detachAudio(clipIds) {
    const { ui, assets } = get();
    const ids = clipIds ?? ui.selectedClipIds;
    const kinds = new Map(assets.map((asset) => [asset.uri, asset]));
    let made: DetachResult | null = null;
    get().transact('Detach audio', (project) => {
      made = detachAudio(
        project,
        ids,
        (uri) => kinds.get(uri)?.kind,
        (uri) => assetHasSound(kinds.get(uri)),
      );
      return made.soundIds.length > 0 ? made.project : project;
    });
    const result = made as DetachResult | null;
    if (!result || result.soundIds.length === 0) return [];
    // The pairs are the selection now, as a linked group always is.
    get().selectClips([...result.pictureIds, ...result.soundIds]);
    return result.soundIds;
  },

  rejoinAudio(clipIds) {
    const ids = clipIds ?? get().ui.selectedClipIds;
    let outcome = { joined: 0, apart: 0 };
    get().transact('Rejoin audio', (project) => {
      const result = rejoinAudioClips(project.clips, ids);
      outcome = { joined: result.joined.length, apart: result.apart };
      return result.joined.length > 0 ? { ...project, clips: result.clips } : project;
    });
    return outcome;
  },

  bringIntoSync(clipId, mode) {
    let moved = false;
    get().transact(mode === 'move' ? 'Move into sync' : 'Slip into sync', (project) => {
      const clip = project.clips[clipId];
      const locked = project.tracks.find((track) => track.id === clip?.trackId)?.locked;
      if (!clip || locked) return project;
      const clips = bringPairIntoSync(project.clips, clipId, mode, sourceFramesFor(get(), clip));
      moved = clips !== project.clips;
      return moved ? { ...project, clips } : project;
    });
    return moved;
  },

  setLoopPlayback(loop) {
    get().setUi({ loopPlayback: loop });
  },

  zoomBy(factor, anchorPx) {
    const { ui, project } = get();
    const view = { pixelsPerFrame: ui.pixelsPerFrame, scrollLeftPx: ui.scrollLeftPx };
    const anchor = anchorPx ?? playheadAnchor(view, project.currentFrame, ui.viewportWidthPx);
    set({ ui: { ...ui, ...zoomAround(view, factor, anchor) } });
  },

  zoomToFit() {
    const { ui, project } = get();
    // An empty timeline fits its first half minute rather than nothing.
    const frames = projectContentLength(project) || project.fps * 30;
    const pixelsPerFrame = fitZoom(frames, ui.viewportWidthPx);
    if (pixelsPerFrame === null) return;
    set({ ui: { ...ui, pixelsPerFrame, scrollLeftPx: 0 } });
  },

  revealFrames(start, end) {
    const { ui, project } = get();
    const next = revealSpan(
      { pixelsPerFrame: ui.pixelsPerFrame, scrollLeftPx: ui.scrollLeftPx },
      start,
      end,
      projectContentLength(project),
      ui.viewportWidthPx,
    );
    set({ ui: { ...ui, ...next } });
  },

  /* Tracks --------------------------------------------------------------- */

  addTrack(type, name) {
    // A new picture track goes on top of the others, a new audio track under
    // the last one - where every editor puts them.
    get().addTrackAt(type, undefined, name);
  },

  addTrackAt(type, row, name) {
    get().transact('Add track', (project) => {
      const rows = timelineRows(project.tracks);
      const at = insertionRow(rows, type, row === undefined ? undefined : Math.round(row));
      rows.splice(at, 0, createTrack(type, 0, name ?? nextTrackName(project.tracks, type)));
      return { ...project, tracks: withRowOrders(rows) };
    });
  },

  updateTrack(trackId, patch) {
    get().transact('Update track', (project) => ({
      ...project,
      tracks: project.tracks.map((track) =>
        track.id === trackId ? { ...track, ...patch } : track,
      ),
    }));
  },

  removeTrack(trackId) {
    // Deleting a track takes its clips with it. That is undoable like any other
    // edit, which is why there is no confirmation prompt.
    get().transact('Delete track', (project) => {
      const clips = Object.fromEntries(
        Object.entries(project.clips).filter(([, clip]) => clip.trackId !== trackId),
      );
      return {
        ...project,
        clips,
        tracks: withRowOrders(timelineRows(project.tracks).filter((t) => t.id !== trackId)),
      };
    });
    set({ ui: { ...get().ui, selectedClipIds: [], selectedTrackId: null } });
  },

  moveClipsAbove(clipIds) {
    get().transact('Move clip above', (current) => {
      // Bottom first, so clips moved together keep their order among
      // themselves: the lower one goes up first, and the higher one then
      // goes above it as well.
      const orderOf = new Map(current.tracks.map((track) => [track.id, track.order]));
      const ids = clipIds
        .filter((id) => current.clips[id])
        .sort((a, b) => {
          const clipA = current.clips[a];
          const clipB = current.clips[b];
          return (orderOf.get(clipA.trackId) ?? 0) - (orderOf.get(clipB.trackId) ?? 0) || clipA.startFrame - clipB.startFrame;
        });
      let project = current;
      for (const id of ids) {
        const clip = project.clips[id];
        const own = project.tracks.find((track) => track.id === clip.trackId);
        // A locked track keeps its clips, as every other edit respects it.
        if (!own || !isPictureTrack(own) || own.locked || clip.caption) continue;
        let rows = timelineRows(project.tracks);
        let trackId = trackAboveFor(project, id);
        if (trackId) {
          // Only ever up: a free track below its own is no place to be seen from.
          const target = project.tracks.find((track) => track.id === trackId);
          if (!target || target.order <= own.order) continue;
        } else {
          const track = createTrack('video', 0, nextTrackName(rows, 'video'));
          rows = [...rows];
          rows.splice(insertionRow(rows, 'video'), 0, track);
          trackId = track.id;
        }
        project = { ...project, tracks: withRowOrders(rows), clips: { ...project.clips, [id]: { ...clip, trackId } } };
      }
      return project;
    });
    // One clip moved: its new track is the one picked, as a click on it would.
    const moved = clipIds.length === 1 ? get().project.clips[clipIds[0]] : undefined;
    if (moved) set({ ui: { ...get().ui, selectedTrackId: moved.trackId } });
  },

  moveTrack(trackId, delta) {
    get().transact('Reorder track', (project) => {
      // One row up or down on screen, never out of its group: a picture track
      // does not go below the audio.
      const rows = moveTrackRow(timelineRows(project.tracks), trackId, delta < 0 ? -1 : 1);
      return rows ? { ...project, tracks: withRowOrders(rows) } : project;
    });
  },

  /* Clips ---------------------------------------------------------------- */

  addClip(input) {
    const clip = createClip(input);
    get().transact('Add clip', (project) => ({
      ...project,
      clips: { ...project.clips, [clip.id]: clip },
    }));
    return clip.id;
  },

  addAssetToTimeline(asset, trackId, startFrame) {
    return get().addClip({
      trackId,
      name: asset.name,
      sourceUri: asset.uri,
      startFrame,
      // At the project's rate now, not the one it had when this was imported.
      durationFrames: assetLengthFrames(asset, get().project.fps),
      hasAlphaChannel: asset.hasAlphaChannel,
      ...placedWhole(asset, get().project),
    });
  },

  placeAssets(assets, placements) {
    const byId = new Map(assets.map((asset) => [asset.id, asset]));
    const created: string[] = [];
    const placed: [number, number][] = [];

    get().transact('Add clips', (project) => {
      let rows = timelineRows(project.tracks);
      const clips = { ...project.clips };
      const newTracks = new Map<Track['type'], string>();

      for (const placement of placements) {
        const asset = byId.get(placement.assetId);
        if (!asset) continue;

        let trackId = placement.trackId;
        if (!trackId) {
          // One new track per type, shared by every placement that needs it,
          // where a new track of that type goes: pictures on top, audio last.
          trackId = newTracks.get(placement.trackType) ?? null;
          if (!trackId) {
            const track = createTrack(placement.trackType, 0, nextTrackName(rows, placement.trackType));
            rows = [...rows];
            rows.splice(insertionRow(rows, placement.trackType), 0, track);
            newTracks.set(placement.trackType, track.id);
            trackId = track.id;
          }
        }

        // Inserted where it was put: a still dropped just before a video goes
        // there and the video moves along, instead of the two overlapping in
        // the export (point 8).
        const insertion = insertIntoTrack(
          clipsOnTrackExcept(clips, trackId, new Set()),
          placement.startFrame,
          placement.durationFrames,
        );
        for (const [id, start] of insertion.shifts) clips[id] = moveClip(clips[id], start);

        const clip = createClip({
          trackId,
          name: asset.name,
          sourceUri: asset.uri,
          startFrame: insertion.startFrame,
          durationFrames: placement.durationFrames,
          hasAlphaChannel: asset.hasAlphaChannel,
          ...placedWhole(asset, project),
        });
        clips[clip.id] = clip;
        created.push(clip.id);
        placed.push([insertion.startFrame, insertion.startFrame + placement.durationFrames]);
      }

      return created.length > 0 ? { ...project, tracks: withRowOrders(rows), clips } : project;
    });

    if (created.length > 0) {
      set({ ui: { ...get().ui, selectedClipIds: created } });

      // Whatever was just added is shown. It used to land wherever it landed,
      // often far off to the right, and the editor had to go and find it.
      get().revealFrames(Math.min(...placed.map(([start]) => start)), Math.max(...placed.map(([, end]) => end)));
    }
    return created;
  },

  addAssetAtPlayhead(asset) {
    const { project, ui } = get();
    const selected = ui.selectedClipIds.map((id) => project.clips[id]).find(Boolean);
    const placements = planDrop(project, [asset], selected?.trackId ?? null, project.currentFrame);
    return get().placeAssets([asset], placements)[0] ?? null;
  },

  appendAsset(asset) {
    const { project } = get();
    // Plan once to learn which track it goes on, then again at that track's end.
    const [probe] = planDrop(project, [asset], null, 0);
    const end = probe.trackId
      ? Object.values(project.clips)
          .filter((clip) => clip.trackId === probe.trackId)
          .reduce((latest, clip) => Math.max(latest, clipEndFrame(clip)), 0)
      : 0;
    return get().placeAssets([asset], planDrop(project, [asset], probe.trackId, end))[0] ?? null;
  },

  addAssetOnNewTrack(asset) {
    const { project } = get();
    const [placement] = planDrop(project, [asset], null, project.currentFrame);
    // A new track is empty, so the playhead position is free by definition.
    return (
      get().placeAssets([asset], [
        { ...placement, trackId: null, startFrame: project.currentFrame },
      ])[0] ?? null
    );
  },

  updateClip(clipId, patch, mergeKey) {
    get().transact(
      'Edit clip',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip) return project;
        return { ...project, clips: { ...project.clips, [clipId]: { ...clip, ...patch } } };
      },
      mergeKey,
    );
  },

  updateClips(clipIds, patch, mergeKey) {
    get().transact(
      'Edit clips',
      (project) => {
        const clips = { ...project.clips };
        let changed = false;
        for (const id of clipIds) {
          const clip = clips[id];
          const change = clip ? patch(clip) : null;
          if (!clip || !change) continue;
          clips[id] = { ...clip, ...change };
          changed = true;
        }
        // Nothing to change is not a step: Ctrl+Z must not land on it.
        return changed ? { ...project, clips } : project;
      },
      mergeKey,
    );
  },

  addAnimationFrom(anim, frames, name) {
    const { project } = get();
    const duration = Math.max(1, Math.round(frames));
    const placement = planTitlePlacement(project, project.currentFrame, duration);
    let createdId = '';
    get().transact('Import animation', (current) => {
      let rows = timelineRows(current.tracks);
      let trackId = placement.trackId;
      if (!trackId) {
        const track = createTrack('video', 0, nextTrackName(rows, 'video'));
        rows = [...rows];
        rows.splice(insertionRow(rows, 'video'), 0, track);
        trackId = track.id;
      }
      const clip = createAnimationClip(trackId, placement.startFrame, placement.durationFrames, name, anim);
      createdId = clip.id;
      return { ...current, tracks: withRowOrders(rows), clips: { ...current.clips, [clip.id]: clip } };
    });
    set({ ui: { ...get().ui, selectedClipIds: [createdId], selectedTrackId: get().project.clips[createdId]?.trackId ?? null } });
    get().revealFrames(placement.startFrame, placement.startFrame + placement.durationFrames);
    return createdId;
  },

  addAnimationClip(seconds = ANIM_SECONDS) {
    const { project } = get();
    const duration = Math.max(1, Math.round(seconds * project.fps));
    const placement = planTitlePlacement(project, project.currentFrame, duration);
    let createdId = '';
    get().transact('Add animation', (current) => {
      let rows = timelineRows(current.tracks);
      let trackId = placement.trackId;
      if (!trackId) {
        const track = createTrack('video', 0, nextTrackName(rows, 'video'));
        rows = [...rows];
        rows.splice(insertionRow(rows, 'video'), 0, track);
        trackId = track.id;
      }
      const used = Object.values(current.clips).filter((clip) => clip.anim).length;
      const clip = createAnimationClip(trackId, placement.startFrame, placement.durationFrames, `${translateNow('animation.clipName')} ${used + 1}`);
      createdId = clip.id;
      return { ...current, tracks: withRowOrders(rows), clips: { ...current.clips, [clip.id]: clip } };
    });
    set({ ui: { ...get().ui, selectedClipIds: [createdId], selectedTrackId: get().project.clips[createdId]?.trackId ?? null } });
    get().revealFrames(placement.startFrame, placement.startFrame + placement.durationFrames);
    return createdId;
  },

  drawStroke(clipId, layerId, exposure, stroke) {
    // Each stroke its own step, and never merged: a line is the unit a hand
    // draws in, so it is the unit undo should take back.
    get().transact('Draw', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const at = Math.max(0, Math.round(exposure));
      const layers = clip.anim.layers.map((layer) => (layer.id === layerId ? withStroke(layer, at, stroke) : layer));
      if (layers === clip.anim.layers) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  tweenFrom(clipId, layerId, exposure, easing = 'linear') {
    const clip = get().project.clips[clipId];
    const layer = clip?.anim?.layers.find((entry) => entry.id === layerId);
    if (!clip?.anim || !layer) return 'noStart';
    const to = nextCelAfter(layer, exposure);
    if (to === null) return 'noEnd';
    const plan = planTween(layer, exposure, to, easing);
    if (typeof plan === 'string') return plan;

    get().transact('In-betweens', (project) => {
      const current = project.clips[clipId];
      if (!current?.anim) return project;
      const layers = current.anim.layers.map((entry) => {
        if (entry.id !== layerId) return entry;
        // Anything already sitting in the gap is replaced: a half-filled gap
        // tweened again would otherwise keep the old drawings among the new.
        const kept = entry.cels.filter((cel) => cel.at <= exposure || cel.at >= to);
        return { ...entry, cels: [...kept, ...plan.cels].sort((a, b) => a.at - b.at) };
      });
      return { ...project, clips: { ...project.clips, [clipId]: { ...current, anim: { ...current.anim, layers } } } };
    });
    return null;
  },

  addBlankCel(clipId, layerId, exposure) {
    get().transact('New drawing', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const at = Math.max(0, Math.round(exposure));
      let changed = false;
      const layers = clip.anim.layers.map((layer) => {
        if (layer.id !== layerId || layer.cels.some((cel) => cel.at === at)) return layer;
        changed = true;
        return withCel(layer, { id: newId('cel'), at, strokes: [] });
      });
      if (!changed) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  duplicateCel(clipId, layerId, exposure) {
    get().transact('Duplicate drawing', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const at = Math.max(0, Math.round(exposure));
      let changed = false;
      const layers = clip.anim.layers.map((layer) => {
        if (layer.id !== layerId) return layer;
        const next = duplicateCel(layer, at);
        if (next !== layer) changed = true;
        return next;
      });
      if (!changed) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  clearCel(clipId, layerId, exposure) {
    get().transact('Clear drawing', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const at = Math.max(0, Math.round(exposure));
      let changed = false;
      const layers = clip.anim.layers.map((layer) => {
        if (layer.id !== layerId) return layer;
        const cels = layer.cels.filter((cel) => cel.at !== at);
        if (cels.length === layer.cels.length) return layer;
        changed = true;
        return { ...layer, cels };
      });
      if (!changed) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  setAnimationStep(clipId, step) {
    const wanted = Math.min(MAX_STEP, Math.max(1, Math.round(step)));
    get().transact('Exposure', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim || clip.anim.step === wanted) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, step: wanted } } } };
    });
  },

  setOnionSkin(clipId, patch) {
    // A setting of the view, not of the film, but it is kept with the clip so
    // it is there again tomorrow - and so one undo step covers a change of it.
    get().transact('Onion skin', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const current = clip.anim.onion ?? DEFAULT_ONION;
      const onion: OnionSkin = {
        ...current,
        ...patch,
        before: Math.min(MAX_ONION, Math.max(0, Math.round(patch.before ?? current.before))),
        after: Math.min(MAX_ONION, Math.max(0, Math.round(patch.after ?? current.after))),
        opacity: Math.min(1, Math.max(0, patch.opacity ?? current.opacity)),
      };
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, onion } } } };
    });
  },

  addAnimationLayer(clipId) {
    const id = newId('layer');
    get().transact('Add layer', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const layer = { id, name: `${translateNow('animation.layer')} ${clip.anim.layers.length + 1}`, visible: true, opacity: 1, cels: [] };
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers: [...clip.anim.layers, layer] } } } };
    });
    return id;
  },

  setLayerKeyframe(clipId, layerId, channel, frame, value, mergeKey) {
    get().transact(
      'Animate layer',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip?.anim) return project;
        const at = Math.round(frame);
        if (!Number.isFinite(at)) return project;
        const layers = clip.anim.layers.map((layer) => {
          if (layer.id !== layerId) return layer;
          const motion = layer.motion ?? {};
          const existing = (motion[channel] ?? []) as { id: string; frame: number; easing: Easing; value: unknown }[];
          // Replaced, not doubled: two keyframes on one frame cannot both be read.
          const kept = existing.filter((key) => key.frame !== at);
          const easing = existing.find((key) => key.frame === at)?.easing ?? 'easeInOut';
          const next = [...kept, { id: newId(`key-${channel}`), frame: at, value, easing }].sort((a, b) => a.frame - b.frame);
          return { ...layer, motion: { ...motion, [channel]: next } };
        });
        return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
      },
      // A drag writes a keyframe on every pointer move; one key makes the whole
      // drag a single undo step instead of a hundred.
      mergeKey,
    );
  },

  removeLayerKeyframe(clipId, layerId, channel, frame) {
    get().transact('Remove keyframe', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const at = Math.round(frame);
      let changed = false;
      const layers = clip.anim.layers.map((layer) => {
        if (layer.id !== layerId || !layer.motion) return layer;
        const existing = (layer.motion[channel] ?? []) as { frame: number }[];
        const kept = existing.filter((key) => key.frame !== at);
        if (kept.length === existing.length) return layer;
        changed = true;
        const motion = { ...layer.motion, [channel]: kept.length > 0 ? kept : undefined };
        // No keyframes left anywhere means no motion at all, not an empty one.
        const empty = !motion.position?.length && !motion.scale?.length && !motion.rotation?.length && !motion.pivot;
        return empty ? { ...layer, motion: undefined } : { ...layer, motion };
      });
      if (!changed) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  setLayerParent(clipId, layerId, parentId) {
    get().transact('Layer parent', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      if (parentId !== null) {
        // Itself, something that is not there, or a loop: refused outright
        // rather than drawn wrongly. Walk up from the would-be parent and see
        // whether this layer is already above it.
        if (parentId === layerId || !clip.anim.layers.some((layer) => layer.id === parentId)) return project;
        const byId = new Map(clip.anim.layers.map((layer) => [layer.id, layer]));
        let at = byId.get(parentId);
        for (let depth = 0; at && depth <= clip.anim.layers.length; depth += 1) {
          if (at.id === layerId) return project;
          at = at.parentId ? byId.get(at.parentId) : undefined;
        }
      }
      const layers = clip.anim.layers.map((layer) =>
        layer.id === layerId ? { ...layer, ...(parentId ? { parentId } : { parentId: undefined }) } : layer,
      );
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  setLayerPivot(clipId, layerId, pivot) {
    get().transact('Layer pivot', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const layers = clip.anim.layers.map((layer) => {
        if (layer.id !== layerId) return layer;
        const motion = { ...(layer.motion ?? {}), pivot: pivot ?? undefined };
        const empty = !motion.position?.length && !motion.scale?.length && !motion.rotation?.length && !motion.pivot;
        return empty ? { ...layer, motion: undefined } : { ...layer, motion };
      });
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  removeAnimationLayer(clipId, layerId) {
    get().transact('Remove layer', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const layers = clip.anim.layers.filter((layer) => layer.id !== layerId);
      // Never none: a clip with no layer has nothing to draw on, and the panel
      // would have nothing to show.
      if (layers.length === 0 || layers.length === clip.anim.layers.length) return project;
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  updateAnimationLayer(clipId, layerId, patch) {
    get().transact('Layer', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.anim) return project;
      const layers = clip.anim.layers.map((layer) =>
        layer.id === layerId
          ? {
              ...layer,
              ...(patch.name !== undefined ? { name: patch.name } : {}),
              ...(patch.visible !== undefined ? { visible: patch.visible } : {}),
              ...(patch.opacity !== undefined ? { opacity: Math.min(1, Math.max(0, patch.opacity)) } : {}),
            }
          : layer,
      );
      return { ...project, clips: { ...project.clips, [clipId]: { ...clip, anim: { ...clip.anim, layers } } } };
    });
  },

  addTitle(id, at) {
    const { project } = get();
    const template = templateById(id) ?? templateOf({ preset: 'title' });
    const duration = Math.max(1, Math.round((template.seconds ?? TITLE_SECONDS) * project.fps));
    const placement = at
      ? titleDropPlacement(project, at.trackId, at.startFrame, duration)
      : planTitlePlacement(project, project.currentFrame, duration);
    // Written in the language on screen; from then on it is the user's text.
    const text = translateNow(template.text);
    const fallbackName = translateNow(TITLE_NAME[template.preset]);
    const frame = { width: project.width, height: project.height };
    let createdId = '';

    get().transact('Add title', (current) => {
      let rows = timelineRows(current.tracks);
      let trackId = placement.trackId;
      if (!trackId) {
        const track = createTrack('video', 0, nextTrackName(rows, 'video'));
        rows = [...rows];
        rows.splice(insertionRow(rows, 'video'), 0, track);
        trackId = track.id;
      }
      const clip = createTitleClip(template, text, trackId, placement.startFrame, placement.durationFrames, fallbackName, frame);
      createdId = clip.id;
      return { ...current, tracks: withRowOrders(rows), clips: { ...current.clips, [clip.id]: clip } };
    });

    set({ ui: { ...get().ui, selectedClipIds: [createdId], selectedTrackId: get().project.clips[createdId]?.trackId ?? null } });
    get().revealFrames(placement.startFrame, placement.startFrame + placement.durationFrames);
    return createdId;
  },

  updateTitle(clipId, patch, mergeKey) {
    get().transact(
      'Edit title',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip?.title) return project;
        const preset = patch.preset ?? clip.title.preset;
        const text = patch.text ?? clip.title.text;
        // A new template's look replaces the old one whole: an accent colour or
        // a shape the old template had must not linger.
        const retemplated = patch.template !== undefined;
        const style = normalizeTitleStyle(retemplated ? { ...patch.style } : { ...clip.title.style, ...patch.style }, preset);
        const animation = patch.animation ? normalizeAnimation({ ...(clip.title.animation ?? NO_ANIMATION), ...patch.animation }) : clip.title.animation;
        const origin = patch.origin ?? clip.title.origin;
        // The three original templates go by their preset alone, as they always did.
        const template = retemplated ? (patch.template === preset ? undefined : patch.template) : clip.title.template;
        const title: TitleContent = {
          preset,
          text,
          style,
          ...(animation ? { animation } : {}),
          ...(origin ? { origin } : {}),
          ...(template ? { template } : {}),
        };
        const name = titleName(text, translateNow(TITLE_NAME[preset]));
        return { ...project, clips: { ...project.clips, [clipId]: { ...clip, name, title } } };
      },
      mergeKey,
    );
  },

  setTitleTextLive(clipId, text) {
    const { project } = get();
    const clip = project.clips[clipId];
    if (!clip?.title || clip.title.text === text) return;
    const name = titleName(text, translateNow(TITLE_NAME[clip.title.preset]));
    set({ project: { ...project, clips: { ...project.clips, [clipId]: { ...clip, name, title: { ...clip.title, text } } } } });
  },

  addTransitions(preset = 'crossDissolve', explicit) {
    const state = get();
    const { project, ui } = state;
    // The length chosen in Preferences (one second unless changed).
    const durationFrames = newTransitionFrames(project.fps, MIN_TRANSITION_FRAMES);
    const visual = new Set(project.tracks.filter((track) => track.type !== 'audio' && track.type !== 'captions').map((track) => track.id));
    let cuts: Array<{ fromId: string; toId: string }> = [];
    const fades: PendingTransition['fades'] = [];

    if (explicit) {
      cuts = explicit;
    } else {
      const selected = ui.selectedClipIds.map((id) => project.clips[id]).filter((clip): clip is Clip => Boolean(clip) && visual.has(clip.trackId));
      if (selected.length > 0) {
        // Both ends of each clip, as Final Cut's Command-T does: a cut where
        // there is a neighbour, a fade where there is not.
        for (const clip of selected) {
          const before = neighbourBefore(project.clips, clip);
          const after = neighbourAfter(project.clips, clip);
          if (before) cuts.push({ fromId: before.id, toId: clip.id });
          else fades.push({ clipId: clip.id, edge: 'in' });
          if (after) cuts.push({ fromId: clip.id, toId: after.id });
          else fades.push({ clipId: clip.id, edge: 'out' });
        }
      } else {
        const cut = cutNearPlayhead(project, ui.selectedTrackId);
        if (cut) cuts.push(cut);
      }
    }

    // Once each, and never on a cut that already has one.
    const taken = new Set(transitionsOf(project).map((transition) => `${transition.fromClipId}>${transition.toClipId}`));
    cuts = cuts.filter((cut) => {
      const key = `${cut.fromId}>${cut.toId}`;
      if (taken.has(key)) return false;
      taken.add(key);
      return true;
    });
    if (cuts.length === 0 && fades.length === 0) return;

    // What is short, and what an overlap would do - worked out on a copy.
    const lengthOf = (clip: Clip): number | undefined => sourceFramesFor(get(), clip);
    const short: PendingTransition['short'] = [];
    const leftBehind = new Set<string>();
    let overlapFrames = 0;
    let clips = project.clips;
    for (const cut of cuts) {
      const from = clips[cut.fromId];
      const to = clips[cut.toId];
      if (!from || !to) continue;
      const tail = tailHandle(from, lengthOf(from));
      const head = headHandle(to, lengthOf(to));
      const plan = planTransition(tail, head, durationFrames);
      if (plan.shortTail === 0 && plan.shortHead === 0) continue;
      short.push({ fromName: from.name, toName: to.name, tail, head, shortTail: plan.shortTail, shortHead: plan.shortHead });
      const overlap = overlapClips(clips, from, to, plan.shortTail, plan.shortHead);
      overlapFrames += overlap.shift;
      for (const clip of overlap.leftBehind) leftBehind.add(clip.name);
      clips = overlap.clips;
    }

    const request: PendingTransition = { preset, durationFrames, cuts, fades, short, overlapFrames, leftBehind: [...leftBehind] };
    // Not enough footage: ask, every time, as Final Cut and Resolve do.
    if (short.length > 0) {
      set({ ui: { ...get().ui, pendingTransition: request } });
      return;
    }
    applyTransitions(request, 'freeze');
  },

  dropTransition(preset, cut) {
    const existing = Object.values(get().project.transitions ?? {}).find(
      (transition) => transition.fromClipId === cut.fromId && transition.toClipId === cut.toId,
    );
    if (!existing) {
      get().addTransitions(preset, [cut]);
      return;
    }
    // Kind, colour, direction - and for a shader transition which one, its
    // settings starting from the defaults.
    get().updateTransition(existing.id, presetKind(preset));
    get().selectTransition(existing.id);
  },

  resolvePendingTransition(choice) {
    const request = get().ui.pendingTransition;
    set({ ui: { ...get().ui, pendingTransition: null } });
    if (!request || choice === 'cancel') return;
    applyTransitions(request, choice);
  },

  updateTransition(transitionId, patch, mergeKey) {
    get().transact(
      'Edit transition',
      (project) => {
        const transition = project.transitions?.[transitionId];
        if (!transition) return project;
        const next = { ...transition, ...patch };
        next.durationFrames = Math.max(MIN_TRANSITION_FRAMES, Math.round(next.durationFrames));
        return { ...project, transitions: { ...project.transitions, [transitionId]: next } };
      },
      mergeKey,
    );
  },

  removeTransition(transitionId) {
    get().transact('Delete transition', (project) => {
      if (!project.transitions?.[transitionId]) return project;
      const { [transitionId]: _gone, ...rest } = project.transitions;
      void _gone;
      return { ...project, transitions: rest };
    });
    if (get().ui.selectedTransitionId === transitionId) set({ ui: { ...get().ui, selectedTransitionId: null } });
  },

  selectTransition(transitionId) {
    set({ ui: { ...get().ui, selectedTransitionId: transitionId, selectedClipIds: transitionId ? [] : get().ui.selectedClipIds, selectedMarkerId: transitionId ? null : get().ui.selectedMarkerId } });
  },

  commitTitleText(clipId, fromText) {
    const clip = get().project.clips[clipId];
    if (!clip?.title || clip.title.text === fromText) return;
    const typed = clip.title.text;
    // Back to where the typing began, quietly, then the whole of it as one edit.
    get().setTitleTextLive(clipId, fromText);
    get().updateTitle(clipId, { text: typed });
  },

  addCaptionTrack(source, settings) {
    let trackId = '';
    get().transact('Add captions', (current) => {
      const rows = timelineRows(current.tracks);
      const track = captionTrack(createTrack('captions', 0, nextTrackName(current.tracks, 'captions')), settings.preset, settings.language);
      trackId = track.id;
      rows.splice(insertionRow(rows, 'captions'), 0, track);
      const made =
        'cues' in source
          ? cuesToClips(source.cues, track.id, current.fps, source.offsetFrame)
          : subtitleCuesToClips(source.subtitles, track.id, current.fps);
      const clips = { ...current.clips };
      for (const clip of made) clips[clip.id] = clip;
      const placed = { ...current, tracks: withRowOrders(rows), clips };
      // Transcribed captions are tied to the footage they were heard in, so
      // they follow it from now on. Captions read from a file are not: nothing
      // says they belong to what happens to be under them.
      if (!('cues' in source)) return placed;
      return linkCaptions(placed, made.map((clip) => clip.id), soundOfAssets(get().assets), source.sourceTrackId ?? null);
    });
    set({ ui: { ...get().ui, selectedTrackId: trackId } });
    return trackId;
  },

  setCaptionText(clipId, typed, mergeKey, manual) {
    get().transact(
      'Edit caption',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip?.caption) return project;
        const track = project.tracks.find((candidate) => candidate.id === clip.trackId);
        const settings = captionSettingsOf(track);
        const keep = manual === true || clip.caption.manualBreaks === true;
        const text = keep ? typed : reflowText(typed, rulesFor(settings.preset, project), settings.language);
        if (clip.caption.text === text && Boolean(clip.caption.manualBreaks) === keep) return project;
        const { manualBreaks: _was, ...content } = clip.caption;
        void _was;
        return {
          ...project,
          clips: { ...project.clips, [clipId]: { ...clip, name: captionName(text), caption: { ...content, text, ...(keep ? { manualBreaks: true } : {}) } } },
        };
      },
      mergeKey,
    );
  },

  setCaptionBreaks(clipId, manual) {
    get().transact('Caption line breaks', (project) => {
      const clip = project.clips[clipId];
      if (!clip?.caption || Boolean(clip.caption.manualBreaks) === manual) return project;
      const settings = captionSettingsOf(project.tracks.find((candidate) => candidate.id === clip.trackId));
      const { manualBreaks: _was, ...content } = clip.caption;
      void _was;
      const text = manual ? content.text : reflowText(content.text.replace(/\s+/g, ' ').trim(), rulesFor(settings.preset, project), settings.language);
      return {
        ...project,
        clips: { ...project.clips, [clipId]: { ...clip, name: captionName(text), caption: { ...content, text, ...(manual ? { manualBreaks: true } : {}) } } },
      };
    });
  },

  mergeCaptions(clipId, direction) {
    const { project } = get();
    const clip = project.clips[clipId];
    if (!clip?.caption) return null;
    const row = Object.values(project.clips)
      .filter((other) => other.trackId === clip.trackId && other.caption)
      .sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id));
    const at = row.findIndex((other) => other.id === clipId);
    const first = direction === 'next' ? clip : row[at - 1];
    const second = direction === 'next' ? row[at + 1] : clip;
    if (!first || !second) return null;
    const track = project.tracks.find((candidate) => candidate.id === clip.trackId);
    if (track?.locked) return null;
    const settings = captionSettingsOf(track);

    get().transact('Merge captions', (current) => {
      const a = current.clips[first.id];
      const b = current.clips[second.id];
      if (!a || !b) return current;
      const { [b.id]: _gone, ...clips } = current.clips;
      void _gone;
      clips[a.id] = mergeCaptionClips(a, b, current.fps, settings, current);
      return { ...current, clips };
    });
    set({ ui: { ...get().ui, selectedClipIds: [first.id] } });
    return first.id;
  },

  fixCaptionTiming(trackId, clipIds) {
    const { project } = get();
    const track = project.tracks.find((candidate) => candidate.id === trackId);
    if (!track || track.type !== 'captions' || track.locked) return 0;
    const settings = captionSettingsOf(track);
    const row = Object.values(project.clips).filter((clip) => clip.trackId === trackId && clip.caption);
    const ends = fixTiming(
      row.map((clip) => ({ id: clip.id, startFrame: clip.startFrame, endFrame: clip.startFrame + clip.durationFrames, text: clip.caption?.text ?? '' })),
      rulesFor(settings.preset, project),
      project.fps,
    );
    const wanted = clipIds ? new Set(clipIds) : null;
    const changes = [...ends].filter(([id]) => !wanted || wanted.has(id));
    if (changes.length === 0) return 0;
    get().transact('Fix caption timing', (current) => {
      const clips = { ...current.clips };
      for (const [id, endFrame] of changes) {
        const clip = clips[id];
        if (clip) clips[id] = { ...clip, durationFrames: Math.max(1, endFrame - clip.startFrame) };
      }
      return { ...current, clips };
    });
    return changes.length;
  },

  replaceInCaptions(trackId, query, replacement, options = {}) {
    const { project } = get();
    const track = project.tracks.find((candidate) => candidate.id === trackId);
    if (!track || track.type !== 'captions' || track.locked) return 0;
    const settings = captionSettingsOf(track);
    const rules = rulesFor(settings.preset, project);
    let count = 0;
    const changed: Record<string, Clip> = {};
    for (const clip of Object.values(project.clips)) {
      if (clip.trackId !== trackId || !clip.caption) continue;
      if (options.only && options.only.clipId !== clip.id) continue;
      const result = replaceInText(clip.caption.text, query, replacement, {
        matchCase: options.matchCase,
        wholeWord: options.wholeWord,
        ...(options.only ? { occurrence: options.only.occurrence } : {}),
      });
      if (result.count === 0) continue;
      count += result.count;
      // Laid out again, unless its breaks are its author's.
      const text = clip.caption.manualBreaks ? result.text : reflowText(result.text.replace(/\s+/g, ' ').trim(), rules, settings.language);
      changed[clip.id] = { ...clip, name: captionName(text), caption: { ...clip.caption, text } };
    }
    if (count === 0) return 0;
    get().transact('Replace in captions', (current) => ({ ...current, clips: { ...current.clips, ...changed } }));
    return count;
  },

  setCaptionLook(trackId, patch, mergeKey) {
    get().transact(
      'Caption style',
      (project) => {
        const track = project.tracks.find((candidate) => candidate.id === trackId);
        if (!track || track.type !== 'captions') return project;
        const settings = captionSettingsOf(track);
        const { look: _was, ...plain } = settings;
        void _was;
        const next: CaptionTrackSettings =
          patch === null
            ? plain
            : {
                ...plain,
                look: normalizeLook(
                  {
                    ...lookOf(settings),
                    ...patch,
                    outline: { ...lookOf(settings).outline, ...patch.outline },
                    box: { ...lookOf(settings).box, ...patch.box },
                  },
                  settings.preset,
                ),
              };
        if (JSON.stringify(next) === JSON.stringify(track.captions)) return project;
        return { ...project, tracks: project.tracks.map((candidate) => (candidate.id === trackId ? { ...candidate, captions: next } : candidate)) };
      },
      mergeKey,
    );
  },

  setCaptionPreset(trackId, preset) {
    get().transact('Caption preset', (project) => {
      const track = project.tracks.find((candidate) => candidate.id === trackId);
      if (!track || track.type !== 'captions') return project;
      const settings = captionSettingsOf(track);
      if (settings.preset === preset && !settings.look) return project;
      // A preset is its rules and its look: choosing one starts from both.
      // How the words move is not part of it, and stays.
      const captions: CaptionTrackSettings = { preset, language: settings.language, ...(settings.animation ? { animation: settings.animation } : {}) };
      return { ...project, tracks: project.tracks.map((candidate) => (candidate.id === trackId ? { ...candidate, captions } : candidate)) };
    });
  },

  addCaptionsToTrack(trackId, source, range) {
    get().transact('Add captions', (current) => {
      const track = current.tracks.find((candidate) => candidate.id === trackId);
      if (!track || track.type !== 'captions') return current;
      const clips = Object.fromEntries(
        Object.entries(current.clips).filter(
          ([, clip]) => !(clip.trackId === trackId && clip.caption && clip.startFrame < range.to && clip.startFrame + clip.durationFrames > range.from),
        ),
      );
      // The last may stay up past the stretch, but never into the caption after it.
      const after = Math.min(Infinity, ...Object.values(clips).filter((clip) => clip.trackId === trackId && clip.caption && clip.startFrame >= range.to).map((clip) => clip.startFrame));
      const made = cuesToClips(source.cues, trackId, current.fps, source.offsetFrame).map((clip) =>
        clip.startFrame + clip.durationFrames > after ? { ...clip, durationFrames: Math.max(1, after - clip.startFrame) } : clip,
      );
      for (const clip of made) clips[clip.id] = clip;
      return linkCaptions({ ...current, clips }, made.map((clip) => clip.id), soundOfAssets(get().assets), source.sourceTrackId ?? null);
    });
  },

  setCaptionAnimation(trackId, animation, mergeKey) {
    get().transact(
      'Caption animation',
      (project) => {
        const track = project.tracks.find((candidate) => candidate.id === trackId);
        if (!track || track.type !== 'captions') return project;
        const { animation: _was, ...settings } = captionSettingsOf(track);
        void _was;
        const next = animation ? normalizeCaptionAnimation(animation) : null;
        const captions: CaptionTrackSettings = { ...settings, ...(next ? { animation: next } : {}) };
        if (JSON.stringify(captions) === JSON.stringify(captionSettingsOf(track))) return project;
        return { ...project, tracks: project.tracks.map((candidate) => (candidate.id === trackId ? { ...candidate, captions } : candidate)) };
      },
      mergeKey,
    );
  },

  setCaptionLanguage(trackId, language) {
    get().transact('Caption language', (project) => {
      const track = project.tracks.find((candidate) => candidate.id === trackId);
      if (!track || track.type !== 'captions') return project;
      const settings = captionSettingsOf(track);
      if (settings.language === language) return project;
      return { ...project, tracks: project.tracks.map((candidate) => (candidate.id === trackId ? { ...candidate, captions: { ...settings, language } } : candidate)) };
    });
  },

  addEmptyCaptionTrack(settings) {
    let trackId = '';
    get().transact('Add captions track', (current) => {
      const rows = timelineRows(current.tracks);
      const track = captionTrack(createTrack('captions', 0, nextTrackName(current.tracks, 'captions')), settings.preset, settings.language);
      trackId = track.id;
      rows.splice(insertionRow(rows, 'captions'), 0, track);
      return { ...current, tracks: withRowOrders(rows) };
    });
    set({ ui: { ...get().ui, selectedTrackId: trackId } });
    return trackId;
  },

  addCaptionAt(trackId, frame, text) {
    const { project } = get();
    const track = project.tracks.find((candidate) => candidate.id === trackId);
    if (!track || track.type !== 'captions' || track.locked) return null;
    const row = Object.values(project.clips).filter((clip) => clip.trackId === trackId && clip.caption);
    const at = Math.max(0, Math.round(frame));
    if (row.some((clip) => at >= clip.startFrame && at < clip.startFrame + clip.durationFrames)) return null;
    // Up to three seconds, and never into the next caption.
    const next = Math.min(Infinity, ...row.filter((clip) => clip.startFrame > at).map((clip) => clip.startFrame));
    const end = Math.min(at + Math.round(project.fps * 3), next);
    if (end <= at) return null;
    const clip = createCaptionClip(trackId, at, end, text);
    get().transact('Add caption', (current) => ({ ...current, clips: { ...current.clips, [clip.id]: clip } }));
    set({ ui: { ...get().ui, selectedClipIds: [clip.id] } });
    return clip.id;
  },

  setGlossary(terms) {
    get().transact('Glossary', (project) => {
      const glossary = normalizeGlossary(terms);
      if (JSON.stringify(glossary) === JSON.stringify(project.glossary ?? [])) return project;
      if (glossary.length === 0) {
        const { glossary: _gone, ...rest } = project;
        void _gone;
        return rest;
      }
      return { ...project, glossary };
    });
  },

  linkCaptionsToClips(clipIds) {
    const before = get().project;
    get().transact('Link captions', (project) => linkCaptions(project, clipIds, soundOfAssets(get().assets)));
    const after = get().project;
    return clipIds.filter((id) => after.clips[id]?.caption?.link && !before.clips[id]?.caption?.link).length;
  },

  unlinkCaptionsFromClips(clipIds) {
    get().transact('Unlink captions', (project) => unlinkCaptions(project, clipIds));
  },

  removeClips(clipIds, forceRipple = false) {
    if (clipIds.length === 0) return;
    const doomed = new Set(clipIds);

    const ripple = forceRipple || get().ui.rippleEnabled;
    get().transact('Delete clip', (project) => {
      const clips = Object.fromEntries(Object.entries(project.clips).filter(([id]) => !doomed.has(id)));
      // The magnet: what came after a deleted clip closes up behind it.
      // Not on a captions track: closing the hole a deleted caption leaves
      // would pull every later caption away from its words.
      if (ripple) {
        const closing = new Set([...doomed].filter((id) => !project.clips[id]?.caption));
        for (const [id, start] of rippleDelete(project.clips, closing)) if (clips[id]) clips[id] = moveClip(clips[id], start);
      }
      // Deleting one half of a pair leaves the other linked to nothing.
      return { ...project, clips: tidyLinkGroups(clips) };
    });
    set({ ui: { ...get().ui, selectedClipIds: [] } });
  },

  removeFillers(clipId) {
    const plan = fillerPlan(get().project, clipId);
    if (plan.count === 0) return 0;
    const clip = get().project.clips[clipId];
    const group = clip.linkGroup
      ? Object.values(get().project.clips).filter((other) => other.linkGroup === clip.linkGroup).map((other) => other.id)
      : [clip.id];
    get().transact('Remove filler words', (current) => {
      // The words out of the captions first, then their moments out of the clip: the captions follow the cut.
      const clips = { ...current.clips };
      for (const [id, content] of plan.captions) if (clips[id]) clips[id] = { ...clips[id], caption: content };
      return { ...current, clips: removeRanges(clips, group, plan.ranges).clips };
    });
    return plan.count;
  },

  removeTranscriptWords(clipId, keys) {
    const plan = cutPlan(get().project, clipId, keys);
    if (plan.count === 0) return 0;
    const clip = get().project.clips[clipId];
    if (!clip) return 0;
    const group = clip.linkGroup
      ? Object.values(get().project.clips).filter((other) => other.linkGroup === clip.linkGroup).map((other) => other.id)
      : [clip.id];
    get().transact('Cut words', (current) => {
      // Exactly as the fillers go: the words out of the captions first, then
      // their moments out of the clip, so the captions follow the cut.
      const clips = { ...current.clips };
      for (const [id, content] of plan.captions) if (clips[id]) clips[id] = { ...clips[id], caption: content };
      return { ...current, clips: removeRanges(clips, group, plan.ranges).clips };
    });
    return plan.count;
  },

  rippleTrimToPlayhead(edge) {
    const { project, ui } = get();
    const frame = project.currentFrame;
    const order = new Map(project.tracks.map((track) => [track.id, track.order]));
    const under = (clip: Clip): boolean => frame > clip.startFrame && frame < clip.startFrame + clip.durationFrames;
    // The selected clip if the playhead is on it; else the top one under the playhead.
    const picked = ui.selectedClipIds.map((id) => project.clips[id]).find((clip) => clip && under(clip) && !clip.caption);
    const clip =
      picked ??
      Object.values(project.clips)
        .filter((candidate) => under(candidate) && !candidate.caption && !project.tracks.find((track) => track.id === candidate.trackId)?.locked)
        .sort((a, b) => (order.get(b.trackId) ?? 0) - (order.get(a.trackId) ?? 0))[0];
    if (!clip) return false;
    const range = edge === 'start' ? { from: clip.startFrame, to: frame } : { from: frame, to: clip.startFrame + clip.durationFrames };
    const removed = get().removeClipRanges(clip.id, [range], 'Ripple trim');
    // Trimmed at its start, the clip now begins where it was: the playhead goes there, as Premiere's does.
    if (removed > 0 && edge === 'start') get().setCurrentFrame(clip.startFrame);
    return removed > 0;
  },

  removeClipRanges(clipId, ranges, label = 'Remove silences') {
    const { project } = get();
    const clip = project.clips[clipId];
    if (!clip || ranges.length === 0) return 0;
    const group = clip.linkGroup
      ? Object.values(project.clips).filter((other) => other.linkGroup === clip.linkGroup).map((other) => other.id)
      : [clip.id];
    let removed = 0;
    get().transact(label, (current) => {
      const result = removeRanges(current.clips, group, ranges);
      removed = result.removed;
      return { ...current, clips: result.clips };
    });
    set({ ui: { ...get().ui, selectedClipIds: [] } });
    return removed;
  },

  removeTimelineRanges(ranges) {
    if (ranges.length === 0) return 0;
    let removed = 0;
    get().transact('Remove silences', (current) => {
      // Every clip is in the group: the cut lands on all of them, and every
      // track closes up by the same amount, so nothing goes out of sync.
      const result = removeRanges(current.clips, Object.keys(current.clips), ranges);
      removed = result.removed;
      return { ...current, clips: result.clips };
    });
    set({ ui: { ...get().ui, selectedClipIds: [] } });
    return removed;
  },

  setCaptionStyle(clipId, style, mergeKey) {
    const clip = get().project.clips[clipId];
    if (!clip?.caption) return;
    const { style: _old, ...rest } = clip.caption;
    void _old;
    const kept = style && Object.keys(style).length > 0 ? style : undefined;
    get().updateClip(clipId, { caption: kept ? { ...rest, style: kept } : rest }, mergeKey);
  },

  replaceWithCompound(clipIds, sourceUri, name) {
    let made: string | null = null;
    get().transact('Make compound clip', (current) => {
      const result = withCompound(current, clipIds, sourceUri, name);
      made = result.clipId;
      return result.project;
    });
    if (made) get().setUi({ selectedClipIds: [made] });
    return made;
  },

  makeMulticam(clipIds, sync, names) {
    let made: string | null = null;
    const { assets } = get();
    const kindOf = (uri: string) => assets.find((asset) => asset.uri === uri)?.kind;
    const hasSound = (uri: string) => assetHasSound(assets.find((asset) => asset.uri === uri));
    get().transact('Make multicam clip', (current) => {
      const result = withMulticam(current, clipIds, sync, names);
      made = result.clipId;
      if (!made) return current;
      // The first camera's sound on a clip of its own: cutting between cameras never cuts it.
      return detachAudio(result.project, [made], kindOf, hasSound).project;
    });
    if (made) get().setUi({ selectedClipIds: [made] });
    return made;
  },

  switchAngle(clipId, angle, atFrame) {
    let shown: string | null = null;
    get().transact('Switch angle', (current) => {
      const result = withAngle(current, clipId, angle, atFrame);
      shown = result.clipId;
      return result.project;
    });
    return shown;
  },

  applySplitLayout(clipIds, layout) {
    const { assets } = get();
    const aspectOf = (clip: Clip): number => {
      const asset = assets.find((candidate) => candidate.uri === clip.sourceUri);
      return asset && asset.width > 0 && asset.height > 0 ? asset.width / asset.height : 0;
    };
    get().transact('Split screen', (current) => withSplitLayout(current, clipIds, layout, aspectOf));
  },

  breakApartCompound(clipId) {
    const inner = get().project.clips[clipId]?.compound?.clips.map((clip) => clip.id) ?? [];
    get().transact('Break apart compound clip', (current) => withoutCompound(current, clipId));
    get().setUi({ selectedClipIds: inner });
  },

  addBeatMarkers(frames, replace) {
    let added = 0;
    get().transact('Beat markers', (current) => {
      const base = replace ? withoutBeatMarkers(current) : current;
      const next = withBeatMarkers(base, frames);
      added = next.markers.length - base.markers.length;
      return next;
    });
    return added;
  },

  fitMusic(clipId, downbeats, targetFrames) {
    const clip = get().project.clips[clipId];
    if (!clip) return null;
    const plan = fitMusicPlan(clip, downbeats, get().project.fps, targetFrames);
    if (!plan) return null;
    let done = false;
    get().transact('Fit the music', (current) => {
      const clips = withFittedMusic(current.clips, clipId, plan, current.fps);
      if (!clips) return current;
      done = true;
      return { ...current, clips };
    });
    return done ? plan : null;
  },

  cutAtBeats(frames, exceptTrackId) {
    let cuts = 0;
    get().transact('Cut to the beat', (current) => {
      const result = withCutsAtBeats(current, frames, exceptTrackId);
      cuts = result.cuts;
      return result.project;
    });
    return cuts;
  },

  insertFreeze(clipId, frame, still) {
    const clip = get().project.clips[clipId];
    if (!clip) return null;
    const made = createClip({ ...still, trackId: clip.trackId, startFrame: frame });
    get().transact('Freeze frame', (current) => withFreeze(current, clipId, frame, made));
    get().setUi({ selectedClipIds: [made.id], selectedTrackId: clip.trackId });
    return made.id;
  },

  splitClipAtFrames(clipId, frames) {
    const { project } = get();
    const clip = project.clips[clipId];
    if (!clip || frames.length === 0) return 1;
    const group = clip.linkGroup
      ? Object.values(project.clips).filter((other) => other.linkGroup === clip.linkGroup).map((other) => other.id)
      : [clip.id];
    let pieces = 1;
    get().transact('Split at scene changes', (current) => {
      const result = splitAtFrames(current.clips, group, frames);
      pieces = result.pieces;
      return { ...current, clips: result.clips };
    });
    return pieces;
  },

  copySelection() {
    const { project, ui } = get();
    const content = copyClips(project, ui.selectedClipIds);
    if (content) set({ clipboard: content });
  },

  copyGrade(clipId) {
    const { project, ui } = get();
    const clip = project.clips[clipId ?? ui.selectedClipIds[0] ?? ''];
    if (!clip) return;
    // A copy, so later edits to the clip do not reach the clipboard. The
    // whole grade, LUT included, as Resolve copies a grade.
    set({ gradeClipboard: structuredClone(clip.colorGrading) });
  },

  pasteGrade(clipIds) {
    const { gradeClipboard, ui } = get();
    if (!gradeClipboard) return;
    const targets = clipIds ?? ui.selectedClipIds;
    get().transact('Paste grade', (project) => {
      const audio = new Set(project.tracks.filter((track) => track.type === 'audio').map((track) => track.id));
      const clips = { ...project.clips };
      let changed = false;
      for (const id of targets) {
        const clip = clips[id];
        if (!clip || audio.has(clip.trackId)) continue;
        clips[id] = { ...clip, colorGrading: structuredClone(gradeClipboard) };
        changed = true;
      }
      return changed ? { ...project, clips } : project;
    });
  },

  cutSelection() {
    const { ui } = get();
    if (ui.selectedClipIds.length === 0) return;
    get().copySelection();
    get().removeClips(ui.selectedClipIds);
  },

  paste() {
    const { clipboard, assets } = get();
    if (!clipboard) return;

    let result: ReturnType<typeof pasteClips> | null = null;
    get().transact('Paste', (project) => {
      result = pasteClips(project, clipboard, project.currentFrame, assets);
      return result.pastedIds.length > 0 ? { ...project, clips: result.clips } : project;
    });

    const pasted = result as ReturnType<typeof pasteClips> | null;
    if (!pasted || pasted.pastedIds.length === 0) return;
    // Pasted clips are selected, and the playhead moves past them, so pressing
    // Ctrl+V again lays the next copy right after this one.
    set({ ui: { ...get().ui, selectedClipIds: pasted.pastedIds } });
    get().setCurrentFrame(pasted.endFrame);
  },

  duplicateClips(clipIds) {
    if (clipIds.length === 0) return;

    const copies: Clip[] = [];
    get().transact('Duplicate clip', (project) => {
      const clips = { ...project.clips };

      for (const id of clipIds) {
        const source = project.clips[id];
        if (!source) continue;

        // The copy lands directly after the original, which is where an editor
        // expects a duplicate to appear - inserted, so a clip that was right
        // after the original moves along rather than being covered.
        const insertion = insertIntoTrack(
          clipsOnTrackExcept(clips, source.trackId, new Set()),
          source.startFrame + source.durationFrames,
          source.durationFrames,
        );
        for (const [shiftedId, start] of insertion.shifts) clips[shiftedId] = moveClip(clips[shiftedId], start);
        const copy = moveClip({ ...structuredClone(source), id: createId('clip') }, insertion.startFrame);

        clips[copy.id] = copy;
        copies.push(copy);
      }

      const linked = regroupCopies(copies);
      for (const copy of linked) clips[copy.id] = copy;
      copies.splice(0, copies.length, ...linked);

      return { ...project, clips };
    });

    set({ ui: { ...get().ui, selectedClipIds: copies.map((clip) => clip.id) } });
  },

  moveClipTo(clipId, trackId, startFrame, base) {
    const { project, ui, assets } = get();
    const clip = project.clips[clipId];
    if (!clip) return;
    // A caption moves in time only, between its neighbours (planCaptionMove).
    if (clip.caption) {
      get().moveClipGroup([clipId], Math.round(startFrame) - (base?.[clipId] ?? clip).startFrame, 0, { base, mergeKey: `move:${clipId}` });
      return;
    }

    // Sound stays on audio tracks and pictures on picture tracks; a drag onto
    // the wrong kind keeps the clip on its own track and only moves it in time.
    const target = project.tracks.find((track) => track.id === trackId);
    // A title has no asset, but it is a picture: it stays off audio tracks.
    const kind = clipKind(clip, (uri) => assets.find((asset) => asset.uri === uri)?.kind);
    if (!target || target.locked || !trackAccepts(target, kind)) trackId = clip.trackId;

    // Everything is worked out from the clips as they were when the drag
    // began: a clip pushed aside a moment ago goes back when the dragged one
    // moves on, instead of staying pushed.
    const from = base ?? project.clips;
    const targets = collectSnapTargets({ ...project, clips: from }, { excludeClipIds: [clipId] });
    const snap = snapClipMove(startFrame, clip.durationFrames, targets, {
      pixelsPerFrame: ui.pixelsPerFrame,
      enabled: ui.snappingEnabled,
    });

    get().transact(
      'Move clip',
      (current) => {
        const moving = current.clips[clipId];
        if (!moving) return current;

        const clips = { ...current.clips };
        if (base) {
          // Linked captions are not put back: they follow their clips from where they are.
          for (const [id, original] of Object.entries(base)) if (id !== clipId && clips[id] && !original.caption?.link) clips[id] = original;
        }

        // The magnet (point 9): the hole the clip leaves where it was closes
        // up, before it is inserted where it lands. Worked out from where it
        // started, so on its own track this reorders clips without gaps.
        const origin = base?.[clipId] ?? moving;
        if (ui.rippleEnabled) {
          for (const [id, start] of closeGap(clips, origin.trackId, clipEndFrame(origin), origin.durationFrames, new Set([clipId]))) {
            clips[id] = moveClip(clips[id], start);
          }
        }

        // Inserted where it lands; whatever it would cover moves along (point 8).
        const insertion = insertIntoTrack(
          clipsOnTrackExcept(clips, trackId, new Set([clipId])),
          Math.max(0, snap.frame),
          moving.durationFrames,
        );
        for (const [id, start] of insertion.shifts) clips[id] = moveClip(clips[id], start);
        clips[clipId] = moveClip(moving, insertion.startFrame, trackId);
        return { ...current, clips };
      },
      `move:${clipId}`,
    );
  },

  moveClipGroup(clipIds, deltaFrames, deltaTracks, options = {}) {
    const state = get();
    const from = options.base ?? state.project.clips;
    const rules = groupMoveOptions(state, options.anchorId);
    const plan = planGroupMove(from, clipIds, deltaFrames, deltaTracks, {
      ...rules,
      ripple: options.ripple ?? rules.ripple,
    });
    if (plan.size === 0 && !options.base) return;

    get().transact(
      'Move clips',
      (current) => {
        const clips = { ...current.clips };
        // Clips pushed aside earlier in the same drag go back first.
        if (options.base) {
          // Linked captions that are not themselves being moved are not put
          // back: they follow their clips from where they are.
          const moving = new Set(clipIds);
          for (const [id, original] of Object.entries(options.base)) {
            if (clips[id] && (moving.has(id) || !original.caption?.link)) clips[id] = original;
          }
        }
        for (const [id, placement] of plan) {
          const clip = clips[id];
          // moveClip, not a bare write: keyframes travel with their clip.
          if (clip) clips[id] = moveClip(clip, placement.startFrame, placement.trackId);
        }
        return { ...current, clips };
      },
      options.mergeKey,
    );
  },

  nudgeSelection(frames, tracks, repeat = false) {
    const state = get();
    const ids = state.ui.selectedClipIds.filter((id) => state.project.clips[id]);
    if (ids.length === 0 || (frames === 0 && tracks === 0)) return;
    const mergeKey = repeat ? `nudge:${ids.join(',')}` : undefined;

    if (tracks !== 0) {
      state.moveClipGroup(ids, 0, tracks, { mergeKey });
      return;
    }

    // In free space: exactly the frames asked for, and without closing the
    // hole behind - or a one-frame nudge would drag the rest of the track.
    const step = planGroupMove(state.project.clips, ids, frames, 0, { ...groupMoveOptions(state), ripple: false });
    const moves = ids.some((id) => step.has(id));
    const pushesOthers = [...step.keys()].some((id) => !ids.includes(id));
    if (moves && !pushesOthers) {
      state.moveClipGroup(ids, frames, 0, { mergeKey, ripple: false });
      return;
    }

    // A neighbour is in the way: hop over it.
    const hop = nudgeHopDelta(state.project.clips, ids, frames > 0 ? 1 : -1, state.ui.rippleEnabled);
    if (hop !== null) state.moveClipGroup(ids, hop, 0, { mergeKey });
  },

  setClipStarts(starts, mergeKey) {
    get().transact(
      'Move clips',
      (project) => {
        // A group stops against a clip that is not moving rather than landing
        // on it (point 8).
        if (groupMoveCollides(project.clips, starts)) return project;

        const locked = new Set(project.tracks.filter((t) => t.locked).map((t) => t.id));
        const clips = { ...project.clips };
        let changed = false;

        for (const [id, start] of starts) {
          const clip = clips[id];
          if (!clip || locked.has(clip.trackId)) continue;
          const next = Math.max(0, Math.round(start));
          if (next === clip.startFrame) continue;
          // moveClip, not a bare startFrame write: keyframes are stored in
          // timeline time and have to travel with their clip.
          clips[id] = moveClip(clip, next);
          changed = true;
        }

        return changed ? { ...project, clips } : project;
      },
      mergeKey,
    );
  },

  trimClip(clipId, edge, frame) {
    const { project, ui } = get();
    const clip = project.clips[clipId];
    if (!clip) return;

    const targets = collectSnapTargets(project, { excludeClipIds: [clipId] });
    let snapped = snapFrame(frame, targets, {
      pixelsPerFrame: ui.pixelsPerFrame,
      enabled: ui.snappingEnabled,
    }).frame;

    // With the magnet, trimming the end carries the rest of the track along
    // (a ripple trim), so it neither leaves a hole nor runs into the next clip.
    // Never on a caption: the captions after it stay with their words.
    const rippleEnd = edge === 'end' && ui.rippleEnabled && !clip.caption;

    // Otherwise an edge stops at its neighbour: a trimmed clip never grows
    // over the next one on its track (point 8 - clips never overlap).
    if (!rippleEnd) {
      const limit = trimLimit(project.clips, clip, edge);
      snapped = edge === 'start' ? Math.max(snapped, limit) : Math.min(snapped, limit);
    }

    // Linked clips keep the same edges: the one with the least footage or
    // the closest neighbour decides how far the trim goes, so they do not
    // come back from a drag at different lengths.
    const partners = partnersOf(project.clips, clipId).filter((id) => id !== clipId);
    if (partners.length > 0) {
      const wanted = snapped - (edge === 'start' ? clip.startFrame : clipEndFrame(clip));
      const rooms = [clipId, ...partners].map((id) => {
        const member = project.clips[id];
        return clipTrimRoom(
          member,
          edge,
          trimLimit(project.clips, member, edge),
          timelineFramesFor(get(), member),
        );
      });
      const delta = sharedTrimDelta(rooms, wanted);
      snapped = (edge === 'start' ? clip.startFrame : clipEndFrame(clip)) + delta;
    }

    get().transact(
      edge === 'start' ? 'Trim clip in' : 'Trim clip out',
      (current) => {
        const target = current.clips[clipId];
        if (!target) return current;
        const trimmed =
          edge === 'start' ? trimClipStart(target, snapped) : trimClipEnd(target, snapped);
        const clips = { ...current.clips, [clipId]: trimmed };

        // Every partner moves the same edge by the same number of frames.
        const moved = edge === 'start'
          ? trimmed.startFrame - target.startFrame
          : clipEndFrame(trimmed) - clipEndFrame(target);
        for (const id of partners) {
          const member = current.clips[id];
          if (!member || moved === 0) continue;
          clips[id] = edge === 'start'
            ? trimClipStart(member, member.startFrame + moved)
            : trimClipEnd(member, clipEndFrame(member) + moved);
        }

        if (rippleEnd) {
          // Everything after the old end moves by exactly what the end moved.
          const delta = clipEndFrame(trimmed) - clipEndFrame(target);
          for (const other of Object.values(current.clips)) {
            if (other.id === clipId || other.trackId !== target.trackId) continue;
            if (other.startFrame < clipEndFrame(target)) continue;
            clips[other.id] = moveClip(other, Math.max(0, other.startFrame + delta));
          }
        }
        return { ...current, clips };
      },
      `trim:${clipId}:${edge}`,
    );
  },

  razorAtFrame(frame, clipIds) {
    const { project, ui } = get();
    const cutFrame = frame ?? project.currentFrame;

    // With no explicit selection, cut whatever sits under the playhead on every
    // unlocked track - the behaviour of a razor click with nothing selected.
    const candidates =
      clipIds && clipIds.length > 0
        ? clipIds.map((id) => project.clips[id]).filter((clip): clip is Clip => Boolean(clip))
        : project.tracks
            .filter((track) => !track.locked)
            .map((track) => clipAtFrame(project, track.id, cutFrame))
            .filter((clip): clip is Clip => Boolean(clip));

    const splits = candidates
      .map((clip) => splitClip(clip, cutFrame))
      .filter((pair): pair is [Clip, Clip] => pair !== null)
      // A caption's words go to the side of the cut they were spoken on.
      .map(([left, right]): [Clip, Clip] =>
        left.caption
          ? splitCaption(left, right, cutFrame, project.fps, captionSettingsOf(project.tracks.find((track) => track.id === left.trackId)), project)
          : [left, right],
      );

    if (splits.length === 0) return;

    get().transact('Split clip', (current) => {
      const clips = { ...current.clips };
      // The halves to the right of the cut are linked to each other from
      // here on, not to the halves on the left: cutting a linked pair gives
      // two pairs, the way Premiere cuts one.
      const rights = regroupCopies(splits.map(([, right]) => right));
      splits.forEach(([left], index) => {
        clips[left.id] = left;
        clips[rights[index].id] = rights[index];
      });
      return { ...current, clips: tidyLinkGroups(clips) };
    });

    set({ ui: { ...ui, selectedClipIds: splits.map(([, right]) => right.id) } });
    // The timeline marks the cut with a short flash on each track it went through.
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(CUT_EVENT, { detail: { frame: cutFrame, trackIds: [...new Set(splits.map(([left]) => left.trackId))] } }));
    }
  },

  /* Keyframes ------------------------------------------------------------ */

  setVectorKeyframe(clipId, property, frame, value) {
    get().transact(
      `Keyframe ${property}`,
      (project) => {
        const clip = project.clips[clipId];
        if (!clip) return project;

        const track = upsertKeyframe(clip.transform[property], frame, { ...value });
        return {
          ...project,
          clips: {
            ...project.clips,
            [clipId]: { ...clip, transform: { ...clip.transform, [property]: track } },
          },
        };
      },
      `kf:${clipId}:${property}:${frame}`,
    );
  },

  setNumberKeyframe(clipId, property, frame, value) {
    get().transact(
      `Keyframe ${property}`,
      (project) => {
        const clip = project.clips[clipId];
        if (!clip) return project;

        const track = upsertKeyframe(clip.transform[property], frame, value);
        return {
          ...project,
          clips: {
            ...project.clips,
            [clipId]: { ...clip, transform: { ...clip.transform, [property]: track } },
          },
        };
      },
      `kf:${clipId}:${property}:${frame}`,
    );
  },

  setTransformAt(clipId, frame, patch, mergeKey = `kf:${clipId}:transform:${frame}`) {
    get().transact(
      'Transform',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip) return project;

        // A property with one keyframe or none is a fixed value, and a drag
        // changes it in place. Writing a second keyframe at the playhead
        // instead would quietly animate the clip from its old size to the new
        // one - a photo placed fitted, then resized half-way through, would
        // grow across its whole length. Only an animation already there (two
        // keyframes or more) is edited at the playhead.
        const place = <T extends Vector2D | number>(track: Keyframe<T>[], value: T): Keyframe<T>[] =>
          track.length === 1 ? [{ ...track[0], value }] : upsertKeyframe(track, frame, value);
        const transform = { ...clip.transform };
        if (patch.position) transform.position = place(transform.position, { ...patch.position });
        if (patch.scale) transform.scale = place(transform.scale, { ...patch.scale });
        if (patch.rotation !== undefined) transform.rotation = place(transform.rotation, patch.rotation);

        return { ...project, clips: { ...project.clips, [clipId]: { ...clip, transform } } };
      },
      mergeKey,
    );
  },

  setClipFade(clipId, edge, frames) {
    get().transact(
      edge === 'in' ? 'Fade in' : 'Fade out',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip) return project;
        const length = fadeFromDrag(clip, edge, frames);
        return {
          ...project,
          clips: {
            ...project.clips,
            [clipId]: edge === 'in'
              ? { ...clip, fadeInFrames: length }
              : { ...clip, fadeOutFrames: length },
          },
        };
      },
      `fade:${clipId}:${edge}`,
    );
  },

  setClipSpeed(clipId, { speed, reversed, ripple, ramp, curve }) {
    const source = sourceFramesFor(get(), get().project.clips[clipId]);
    get().transact(
      'Change speed',
      (project) => {
        const clip = project.clips[clipId];
        if (!clip) return project;

        const timed = retimed(clip, { speed, reversed }, source);
        const ramped = ramp === undefined ? timed : { ...timed, speedRamp: ramp ?? undefined };
        // A curve of its own and a preset cannot both apply, so choosing one
        // clears the other: a clip carrying both would silently follow the
        // curve while the panel showed the preset as chosen.
        const next =
          curve === undefined
            ? ramped
            : curve === null
              ? { ...ramped, speedCurve: undefined }
              : { ...ramped, speedCurve: curve, speedRamp: undefined };
        const delta = next.durationFrames - clip.durationFrames;
        const clips = { ...project.clips, [clipId]: next };

        if (delta === 0) return { ...project, clips };

        if (ripple) {
          // Everything that starts after this clip ended moves by what the
          // clip gained or lost.
          const wasEnd = clip.startFrame + clip.durationFrames;
          for (const other of Object.values(project.clips)) {
            if (other.id === clipId || other.trackId !== clip.trackId) continue;
            if (other.startFrame < wasEnd) continue;
            clips[other.id] = moveClip(other, Math.max(0, other.startFrame + delta));
          }
          return { ...project, clips };
        }

        // No ripple: a clip that grew stops where its neighbour begins,
        // because clips on a track never overlap.
        const limit = trimLimit(project.clips, clip, 'end');
        const capped = Math.max(1, Math.min(next.durationFrames, limit - clip.startFrame));
        clips[clipId] = { ...next, durationFrames: capped };
        return { ...project, clips };
      },
      `speed:${clipId}`,
    );
  },

  rippleTrimClip(clipId, edge, frame) {
    get().transact(
      'Ripple trim',
      (project) => ({
        ...project,
        clips: rippleTrim(project.clips, clipId, edge, frame, timelineFramesFor(get(), project.clips[clipId])),
      }),
      `ripple:${clipId}:${edge}`,
    );
  },

  rollEditAt(leftId, rightId, frame) {
    get().transact(
      'Roll edit',
      (project) => ({
        ...project,
        clips: rollEdit(project.clips, leftId, rightId, frame, {
          left: timelineFramesFor(get(), project.clips[leftId]),
          right: timelineFramesFor(get(), project.clips[rightId]),
        }),
      }),
      `roll:${leftId}:${rightId}`,
    );
  },

  slipClipBy(clipId, deltaFrames, base) {
    const from = base[clipId];
    if (!from) return;
    get().transact(
      'Slip',
      (project) => ({
        ...project,
        // Slipping a retimed clip moves the footage by what that drag is
        // worth in film: at 200%, a frame of timeline is two frames of it.
        clips: {
          ...project.clips,
          [clipId]: slipClip(from, deltaFrames * speedOf(from), timelineFramesFor(get(), from)),
        },
      }),
      `slip:${clipId}`,
    );
  },

  slideClipBy(clipId, deltaFrames, base) {
    const from = base[clipId];
    if (!from) return;
    get().transact(
      'Slide',
      (project) => {
        // From the clips as they were when the drag began, so dragging back
        // and forth does not stack up trims on the neighbours.
        const restored = { ...project.clips };
        for (const clip of Object.values(base)) {
          if (clip.trackId === from.trackId && restored[clip.id]) restored[clip.id] = clip;
        }
        return {
          ...project,
          clips: slideClip(restored, clipId, deltaFrames, {
            previous: timelineFramesFor(get(), neighbourBefore(restored, from)),
          }),
        };
      },
      `slide:${clipId}`,
    );
  },

  removeKeyframe(clipId, property, keyframeId) {
    get().transact('Delete keyframe', (project) => {
      const clip = project.clips[clipId];
      if (!clip) return project;

      const track = (clip.transform[property] as Keyframe<never>[]).filter(
        (keyframe) => keyframe.id !== keyframeId,
      );
      return {
        ...project,
        clips: {
          ...project.clips,
          [clipId]: { ...clip, transform: { ...clip.transform, [property]: track } },
        },
      };
    });
  },

  clearKeyframes(clipId, property) {
    get().transact('Clear keyframes', (project) => {
      const clip = project.clips[clipId];
      if (!clip) return project;
      return {
        ...project,
        clips: {
          ...project.clips,
          [clipId]: { ...clip, transform: { ...clip.transform, [property]: [] } },
        },
      };
    });
  },

  /* Media ---------------------------------------------------------------- */

  addAssets(assets, binId) {
    const existing = new Set(get().assets.map((asset) => asset.uri));
    // Imports land in the bin being looked at, the way the Media Pool files
    // them into the selected bin; a folder import brings its own.
    const target = binId === undefined ? get().currentBinId : binId;
    const fresh = assets
      .filter((asset) => !existing.has(asset.uri))
      .map((asset) => (asset.binId || !target ? asset : { ...asset, binId: target }));
    if (fresh.length === 0) return;

    const wasEmpty = get().assets.length === 0 && Object.keys(get().project.clips).length === 0;
    set({ assets: [...get().assets, ...fresh] });

    // "New sequence from clip": an untouched project takes its frame rate and
    // resolution from the first thing imported, so 60 fps footage is not
    // silently resampled to the 30 fps default. Not one whose frame was
    // chosen: a 9:16 project made on the start screen stays 9:16.
    if (!wasEmpty || get().project.frameChosen) return;

    const settings = fresh
      .map(settingsFromAsset)
      .find((entry): entry is NonNullable<ReturnType<typeof settingsFromAsset>> => entry !== null);
    if (!settings) return;

    const project = get().project;
    const fps = settings.fps ?? project.fps;

    // The assets were measured in frames at the OLD rate, because the import
    // ran before the project adopted the new one. Left alone, a 60 fps clip in
    // a project that was at 30 would land on the timeline at half its length.
    const ratio = fps / project.fps;
    if (ratio !== 1) {
      const rescaled = new Set(fresh.map((asset) => asset.id));
      set({
        assets: get().assets.map((asset) =>
          rescaled.has(asset.id)
            ? { ...asset, durationFrames: Math.max(1, Math.round(asset.durationFrames * ratio)) }
            : asset,
        ),
      });
    }

    set({
      project: {
        ...project,
        fps,
        width: settings.width ?? project.width,
        height: settings.height ?? project.height,
        // durationFrames is expressed in frames, so it has to follow the rate.
        durationFrames: Math.round((project.durationFrames / project.fps) * fps),
      },
      exportSettings: {
        ...get().exportSettings,
        fps,
        width: settings.width ?? project.width,
        height: settings.height ?? project.height,
        // The bitrate has to follow the picture size, or a vertical phone clip
        // inherits a figure meant for 1080p.
        bitrateKbps: recommendedBitrateKbps(
          settings.width ?? project.width,
          settings.height ?? project.height,
          fps,
        ),
      },
      adoptedSettingsFrom: fresh[0]?.name ?? null,
    });
  },

  removeAsset(assetId) {
    set({ assets: get().assets.filter((asset) => asset.id !== assetId) });
  },

  relinkAssets(changes) {
    const byId = new Map(changes.map((change) => [change.assetId, change]));
    const remap = new Map<string, string>();
    const assets = get().assets.map((asset) => {
      const change = byId.get(asset.id);
      if (!change) return asset;
      if (change.uri !== asset.uri) remap.set(asset.uri, change.uri);
      // The proxy, extracted audio and playable copy of the old file are not this one's.
      const { proxyUri: _proxy, audioUri: _audio, playable: _copy, ...rest } = asset;
      void _proxy;
      void _audio;
      void _copy;
      return {
        ...rest,
        uri: change.uri,
        sourcePath: change.sourcePath,
        ...(change.audioUri ? { audioUri: change.audioUri } : {}),
        missing: false,
      };
    });
    // Usually the URL is kept (main/ipc/mediaProtocol.ts retargets it), so
    // clips and the undo history need nothing; a clip dropped in from a
    // browser session has no media:// URL to keep, and follows the new one.
    const project = remap.size > 0 ? remapClipSources(get().project, remap) : get().project;
    set({ assets, project });
  },

  setAssetAudio(assetId, audioUri) {
    set({ assets: get().assets.map((asset) => (asset.id === assetId ? { ...asset, audioUri } : asset)) });
  },

  setAssetDenoise(assetId, strength, audioUri, voiceEnhance = false) {
    set({
      assets: get().assets.map((asset) => {
        if (asset.id !== assetId) return asset;
        const { denoise: _old, voiceEnhance: _enhanced, ...rest } = asset;
        void _old;
        void _enhanced;
        return { ...rest, audioUri, ...(strength ? { denoise: strength } : {}), ...(voiceEnhance ? { voiceEnhance: true } : {}) };
      }),
    });
  },

  setAssetStabilize(assetId, strength) {
    set({
      assets: get().assets.map((asset) => {
        if (asset.id !== assetId) return asset;
        // A proxy is of the shaky original: the preview shows the stabilized file instead.
        const { stabilize: _old, proxyUri: _proxy, ...rest } = asset;
        void _old;
        void _proxy;
        return { ...rest, ...(strength ? { stabilize: strength } : {}) };
      }),
    });
  },

  setAssetProxy(assetId, proxyUri) {
    set({
      assets: get().assets.map((asset) => (asset.id === assetId ? { ...asset, proxyUri } : asset)),
    });
  },

  /* Media bins ----------------------------------------------------------- */

  setCurrentBin(binId) {
    set({ currentBinId: binId && get().bins.some((bin) => bin.id === binId) ? binId : null });
  },

  // Bin edits are undoable steps like timeline edits, in the same history,
  // so Ctrl+Z takes back whichever came last. Importing (and the bins a
  // folder import creates) is not, the same as importing a file.
  createBin(parentId, name) {
    const before = librarySnapshot(get().bins, get().assets);
    const created = createMediaBin(get().bins, parentId, name);
    set({ bins: created.bins });
    pushLibraryEdit('New bin', before, librarySnapshot(get().bins, get().assets));
    return created.bin.id;
  },

  renameBin(binId, name) {
    const before = librarySnapshot(get().bins, get().assets);
    set({ bins: renameMediaBin(get().bins, binId, name) });
    pushLibraryEdit('Rename bin', before, librarySnapshot(get().bins, get().assets));
  },

  deleteBin(binId) {
    const before = librarySnapshot(get().bins, get().assets);
    const parentId = get().bins.find((bin) => bin.id === binId)?.parentId ?? null;
    const next = deleteMediaBin(get().bins, get().assets, binId);
    // Looking at the bin being deleted would show nothing: follow its contents up.
    set({ ...next, currentBinId: get().currentBinId === binId ? parentId : get().currentBinId });
    pushLibraryEdit('Delete bin', before, librarySnapshot(get().bins, get().assets));
  },

  moveAssetsToBin(assetIds, binId) {
    const before = librarySnapshot(get().bins, get().assets);
    set({ assets: moveMediaAssets(get().assets, assetIds, binId) });
    pushLibraryEdit('Move to bin', before, librarySnapshot(get().bins, get().assets));
  },

  ensureBinPath(parentId, segments) {
    const result = ensureMediaBinPath(get().bins, parentId, segments);
    set({ bins: result.bins });
    return result.binId;
  },

  /* Export --------------------------------------------------------------- */

  setExportSettings(patch) {
    set({ exportSettings: { ...get().exportSettings, ...patch } });
  },
}));

/**
 * Insert a keyframe, or replace the one already sitting on `frame`.
 *
 * Returned tracks stay sorted, which every consumer of `evaluateKeyframes`
 * relies on for its binary search.
 */
function upsertKeyframe<T extends Vector2D | number>(
  track: Keyframe<T>[],
  frame: number,
  value: T,
): Keyframe<T>[] {
  const rounded = Math.round(frame);
  const existing = track.find((keyframe) => keyframe.frame === rounded);

  const next = existing
    ? track.map((keyframe) => (keyframe.frame === rounded ? { ...keyframe, value } : keyframe))
    : [...track, { id: createId('kf'), frame: rounded, value, easing: 'linear' as const }];

  return next.sort((a, b) => a.frame - b.frame);
}

/**
 * A picture comes in whole, at its own shape: fitted inside the frame with
 * bars, not stretched to fill it. Sound has no shape.
 */
function placedWhole(
  asset: { kind: string; width: number; height: number },
  project: { width: number; height: number },
): { initialScale?: Vector2D } {
  if (asset.kind === 'audio') return {};
  const scale = fitScale(asset, project);
  return scale ? { initialScale: scale } : {};
}

/**
 * What a three-point edit would do: which clip, where, and how long.
 *
 * The marked range decides the length and the landing point; with nothing
 * marked it is the whole source, at the playhead.
 */
function threePointPlan(state: ProjectStore): {
  asset: MediaAsset;
  placement: DropPlacement;
  start: number;
  length: number;
} | null {
  const { project, ui, assets } = state;
  const asset = assets.find((candidate) => candidate.id === ui.selectedAssetId);
  if (!asset) return null;

  const start = ui.inFrame ?? project.currentFrame;
  const length = editLength(
    assetLengthFrames(asset, project.fps),
    rangeLength({ inFrame: ui.inFrame, outFrame: ui.outFrame }),
  );
  const [placement] = planDrop(project, [asset], ui.selectedTrackId, start);
  return placement ? { asset, placement, start, length } : null;
}

/**
 * How many frames of footage a clip has to draw on.
 *
 * A still has no end - it can be held for as long as anyone likes - so it
 * reports none, and the trims leave it unlimited.
 */
function sourceFramesFor(state: ProjectStore, clip: Clip | null | undefined): number | undefined {
  if (!clip) return undefined;
  const asset = state.assets.find((candidate) => candidate.uri === clip.sourceUri);
  if (!asset || asset.kind === 'image') return undefined;
  return assetLengthFrames(asset, state.project.fps);
}

/**
 * The same footage, counted in frames of the timeline.
 *
 * The trims measure room against a clip's duration, which is timeline
 * time; at 200% a clip spends two frames of film for each of those, so the
 * room it has is half. Without this a retimed clip could be trimmed past
 * the end of its own footage.
 */
function timelineFramesFor(state: ProjectStore, clip: Clip | null | undefined): number | undefined {
  const frames = sourceFramesFor(state, clip);
  if (frames === undefined || !clip) return undefined;
  return Math.max(1, Math.floor(frames / speedOf(clip)));
}

/**
 * Put a request's transitions (and fades) in, as one undo step. Where a cut
 * is short, `overlap` shortens the clips and closes the track up first;
 * `freeze` leaves them as they are, and the renderer holds their last and
 * first frames for what is missing.
 */
function applyTransitions(request: PendingTransition, choice: 'overlap' | 'freeze'): void {
  const store = useProjectStore.getState();
  const lengthOf = (clip: Clip): number | undefined => sourceFramesFor(useProjectStore.getState(), clip);
  let added: string | null = null;
  store.transact('Add transition', (project) => {
    let clips = project.clips;
    const transitions = { ...(project.transitions ?? {}) };
    for (const cut of request.cuts) {
      let from = clips[cut.fromId];
      let to = clips[cut.toId];
      // Still a cut: the same track, one ending where the other begins.
      if (!from || !to || from.trackId !== to.trackId || from.startFrame + from.durationFrames !== to.startFrame) continue;
      let plan = planTransition(tailHandle(from, lengthOf(from)), headHandle(to, lengthOf(to)), request.durationFrames);
      if ((plan.shortTail > 0 || plan.shortHead > 0) && choice === 'overlap') {
        clips = overlapClips(clips, from, to, plan.shortTail, plan.shortHead).clips;
        from = clips[cut.fromId];
        to = clips[cut.toId];
        plan = { alignment: 'center', shortTail: 0, shortHead: 0 };
      }
      const transition = createTransition(from, to, request.preset, request.durationFrames, plan.alignment);
      transitions[transition.id] = transition;
      added = transition.id;
    }
    if (request.fades.length > 0) {
      clips = { ...clips };
      for (const fade of request.fades) {
        const clip = clips[fade.clipId];
        if (!clip) continue;
        const length = fadeFromDrag(clip, fade.edge, request.durationFrames);
        clips[clip.id] = fade.edge === 'in' ? { ...clip, fadeInFrames: length } : { ...clip, fadeOutFrames: length };
      }
    }
    return { ...project, clips, transitions };
  });
  // One new transition is shown picked, ready for the inspector.
  if (added && request.cuts.length === 1 && request.fades.length === 0) useProjectStore.getState().selectTransition(added);
}

/** The clip that begins where `clip` ends, if one does. */
function neighbourAfter(clips: Record<string, Clip>, clip: Clip): Clip | null {
  const end = clip.startFrame + clip.durationFrames;
  return Object.values(clips).find((candidate) => candidate.trackId === clip.trackId && candidate.id !== clip.id && candidate.startFrame === end) ?? null;
}

/**
 * With nothing selected, Ctrl+T acts on the cut nearest the playhead - on the
 * selected track when there is one, else on any picture track - within a
 * second of it.
 */
function cutNearPlayhead(project: ProjectState, trackId: string | null): { fromId: string; toId: string } | null {
  const visual = new Set(project.tracks.filter((track) => track.type !== 'audio' && track.type !== 'captions').map((track) => track.id));
  let best: { fromId: string; toId: string; distance: number; preferred: boolean } | null = null;
  const reach = Math.max(1, Math.round(project.fps));
  for (const to of Object.values(project.clips)) {
    if (!visual.has(to.trackId)) continue;
    const from = neighbourBefore(project.clips, to);
    if (!from) continue;
    const distance = Math.abs(to.startFrame - project.currentFrame);
    if (distance > reach) continue;
    const preferred = to.trackId === trackId;
    if (!best || (preferred && !best.preferred) || (preferred === best.preferred && distance < best.distance)) {
      best = { fromId: from.id, toId: to.id, distance, preferred };
    }
  }
  return best ? { fromId: best.fromId, toId: best.toId } : null;
}

/** The clip that ends where `clip` begins, if one does. */
function neighbourBefore(clips: Record<string, Clip>, clip: Clip): Clip | null {
  return (
    Object.values(clips).find(
      (candidate) =>
        candidate.trackId === clip.trackId &&
        candidate.id !== clip.id &&
        candidate.startFrame + candidate.durationFrames === clip.startFrame,
    ) ?? null
  );
}

/**
 * Playback starting with the loop on starts inside it: from its start when
 * the playhead is anywhere else, as Premiere and Resolve play In to Out from
 * the In point. A playhead already inside plays on from where it is.
 */
function enterLoop(state: ProjectStore): void {
  const { project, ui } = state;
  if (!ui.loopPlayback) return;
  const range = currentLoopRange(project, ui);
  if (!insideLoop(range, project.currentFrame)) state.setCurrentFrame(range.start);
}

/* Selectors ----------------------------------------------------------------- */

export const selectSelectedClips = (state: { project: ProjectState; ui: EditorUiState }): Clip[] =>
  state.ui.selectedClipIds
    .map((id) => state.project.clips[id])
    .filter((clip): clip is Clip => Boolean(clip));

export const selectTracksInDrawOrder = (project: ProjectState): Track[] =>
  [...project.tracks].sort((a, b) => b.order - a.order);

export const selectClipsForTrack = (project: ProjectState, trackId: string): Clip[] =>
  Object.values(project.clips)
    .filter((clip) => clip.trackId === trackId)
    .sort((a, b) => a.startFrame - b.startFrame);

export { clipEndFrame };

/** The rules a group move takes from the editor: magnet, track order, what each track accepts. */
function groupMoveOptions(
  state: { project: ProjectState; ui: { rippleEnabled: boolean }; assets: readonly MediaAsset[] },
  anchorId?: string,
): GroupMoveOptions {
  const kinds = new Map(state.assets.map((asset) => [asset.uri, asset.kind]));
  return {
    ripple: state.ui.rippleEnabled,
    tracks: timelineRows(state.project.tracks),
    accepts: (track, clip) => trackAccepts(track, clipKind(clip, (uri) => kinds.get(uri))),
    anchorId,
  };
}

/** The editor state with its selection narrowed to clips `project` still has. */
function keepSelectionIn<Ui extends { selectedClipIds: string[] }>(project: ProjectState, ui: Ui): Ui {
  const kept = ui.selectedClipIds.filter((id) => project.clips[id] !== undefined);
  return { ...ui, selectedClipIds: kept };
}
