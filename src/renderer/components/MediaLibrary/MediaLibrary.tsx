import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { AudioLines,
  ArrowRightToLine,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderPlus,
  FolderSymlink,
  Import,
  Image as ImageIcon,
  LayoutGrid,
  Link2,
  Library,
  List,
  Pencil,
  Plus,
  Rows3,
  Trash2,
  Upload,
  Film,
  Type,
  ArrowLeftRight,
  Smile,
  Music2,
  MonitorUp,
  Radio,
  Sparkles,
  Captions,
  Frame,
  PencilLine,
  type LucideProps,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { tip } from '@renderer/components/Tooltip/Tooltip';
import type { MediaAsset, MediaBin } from '@shared/types';
import { ContextMenu, useContextMenu, type ContextMenuItem } from '@renderer/components/ContextMenu';
import {
  ACCEPT_ATTRIBUTE,
  hasNativeBridge,
  importFolderFromDialog,
  importFromDialog,
  importDroppedFiles,
  importDroppedFolders,
  importFromFiles,
  type ImportOutcome,
} from '@renderer/media/importMedia';
import { assetsInBin, binPath, childBins, countAssetsDeep } from '@renderer/media/bins';
import { useWindowSizeClass } from '@renderer/layout/useWindowSizeClass';
import { useFlip } from '@renderer/motion/useFlip';
import { ProxyBar } from './ProxyBar';
import { suggestProxies } from '@renderer/media/useProxies';
import { AssetItem, TILE_ZOOM, loadMediaView, loadTileZoom, saveMediaView, saveTileZoom, type MediaView } from './AssetItem';
import { useMediaStore } from '@renderer/store/useMediaStore';
import { canRelink, relinkMissing } from '@renderer/media/relink';
import { errorText } from '@renderer/errorText';
import { ASSET_DRAG_TYPE } from '@renderer/components/Timeline/dropPlacement';
import { useProjectStore } from '@renderer/store/useProjectStore';
import { useSessionStore } from '@renderer/store/useSessionStore';
import { useIndicator } from '@renderer/motion/useIndicator';
import { TransitionsBrowser } from './LibraryBrowsers';
import { EffectsBrowser } from './EffectsBrowser';
import { StickersBrowser } from './StickersBrowser';
import { BackgroundsBrowser } from './BackgroundsBrowser';
import { FramesBrowser } from './FramesBrowser';
import { SoundsBrowser } from './SoundsBrowser';
import { useScreenRecordDialog } from '@renderer/capture/ScreenRecordDialog';
import { TitlesBrowser } from './TitlesBrowser';
import { CaptionsTab } from '@renderer/components/Captions/CaptionsTab';
import { VoicePanel } from '@renderer/components/TextToSpeech/VoicePanel';
import { AnimationPanel } from '@renderer/components/Animation/AnimationPanel';
import { LIBRARY_TAB_EVENT, takeRequestedLibraryTab, type LibraryTab } from './libraryTabs';
import type { MessageKey } from '@shared/i18n';
import { notify } from '@renderer/notifications/notifications';
import { keyLabel, t, useT } from '@renderer/i18n';
import { useActivityStore } from '@renderer/activity/activity';
import { DetachButton } from '@renderer/components/Layout/DetachButton';

/**
 * The media library: asset import, bins, and the transparent-asset toggle.
 *
 * Four ways in - the native dialog, a drag onto the panel or onto the timeline,
 * and the file picker - because the dialog only exists under Electron and the
 * editor has to remain usable in a plain browser.
 *
 * Bins work like DaVinci Resolve's Media Pool: a bin list with "Master" at the
 * top, imports landing in the bin being looked at, clips dragged onto a bin to
 * file them, and a folder added with its subfolders turning into bins of the
 * same names. See media/bins.ts for the rules.
 *
 * The bin list is the sidebar and the list below it shows clips only, as
 * Final Cut's browser does: folders used to be listed twice, in the tree and
 * again as rows above the clips. The header has one "+" for everything that
 * adds to the library (files, a folder, a new bin) where there were two
 * identical unlabelled folder icons, and proxies are a small indicator there
 * rather than a strip across the panel.
 */

/** Indent per level in the bin list. */
const BIN_INDENT_PX = 12;

const hasAssetDrag = (event: DragEvent): boolean => event.dataTransfer.types.includes(ASSET_DRAG_TYPE);

/**
 * The panel's three tabs: the project's files, and the title and transition
 * templates - side by side, as Final Cut's browser keeps its Titles and
 * Transitions and Premiere its Effects beside the Project panel. Which one is
 * open is a convenience of this machine.
 */
const LIBRARY_TABS: readonly LibraryTab[] = ['media', 'titles', 'transitions', 'effects', 'stickers', 'backgrounds', 'frames', 'sounds', 'voice', 'captions', 'animation'];
/**
 * The parts that show the app's own templates, not the project: kept mounted
 * once opened.
 *
 * Voice is here for a different reason: a long piece of text takes a while to
 * speak, and the job lived in the panel - so changing tab to Stickers
 * unmounted it and the voice was never made. Kept mounted, the work carries
 * on and the clip arrives whatever tab is open.
 */
const KEPT_TABS: ReadonlySet<LibraryTab> = new Set<LibraryTab>(['titles', 'transitions', 'effects', 'stickers', 'backgrounds', 'frames', 'sounds', 'voice', 'animation']);
const LIBRARY_TAB_LABEL: Record<LibraryTab, MessageKey> = {
  media: 'library.media',
  titles: 'library.titles',
  transitions: 'library.transitions',
  effects: 'library.effects',
  stickers: 'library.stickers',
  backgrounds: 'library.backgrounds',
  frames: 'library.frames',
  sounds: 'library.sounds',
  // Text to speech (components/TextToSpeech/VoicePanel).
  voice: 'library.voice',
  // The transcript: the captions as a list (components/Captions/TranscriptPanel).
  captions: 'library.captions',
  // Drawing frame by frame (components/Animation/AnimationPanel).
  animation: 'library.animation',
};

/**
 * An icon beside each tab's name. Four short words in a dark strip read as one
 * grey block; a glyph gives each tab a shape the eye can aim for, the way
 * Resolve marks Edit/Fusion/Color and Premiere its panel tabs. The active tab
 * is the one in full white over the sliding highlight.
 */
const LIBRARY_TAB_ICON: Record<LibraryTab, ComponentType<LucideProps>> = {
  media: Film,
  titles: Type,
  transitions: ArrowLeftRight,
  effects: Sparkles,
  stickers: Smile,
  backgrounds: ImageIcon,
  animation: PencilLine,
  frames: Frame,
  sounds: Music2,
  voice: AudioLines,
  captions: Captions,
};

/**
 * The one-line "what is this?" each tab shows on hover and to a screen reader,
 * so every tab - the open one included - says which window it is, not only the
 * icon-only ones. Kept short, the way Final Cut and Resolve label a browser.
 */
const LIBRARY_TAB_TIP: Record<LibraryTab, MessageKey> = {
  media: 'library.mediaTip',
  titles: 'library.titlesTip',
  transitions: 'library.transitionsTip',
  effects: 'library.effectsTip',
  stickers: 'library.stickersTip',
  backgrounds: 'library.backgroundsTip',
  frames: 'library.framesTip',
  sounds: 'library.soundsTip',
  voice: 'library.voiceTip',
  captions: 'library.captionsTip',
  animation: 'library.animationTip',
};

/** File > Import media: the application menu asks the panel to run its Import. */
export const MENU_IMPORT_EVENT = 'scf:menu-import';

/**
 * An import asked for while the panel was away, until the panel takes it.
 *
 * The same latch as the library tabs below, for the same reason, and found
 * the same way round: on a phone only the panel on screen is mounted, so the
 * menu's Import - and the button in the empty viewer - were shouting at a
 * component that did not exist. Measured on the device: with the timeline on
 * screen the page held no `input[type=file]` at all, and the button did
 * nothing, with nothing to show for it.
 *
 * So the request waits here. The panel is brought forward by the router, and
 * finds it waiting when it arrives.
 */
let importWanted = false;

export function requestImport(): void {
  importWanted = true;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(MENU_IMPORT_EVENT));
}

/** The import asked for while the panel was away, once. */
function takeRequestedImport(): boolean {
  const wanted = importWanted;
  importWanted = false;
  return wanted;
}

/**
 * The room under the clips is where more go: a place to drop or click, the
 * height that is left - a few clips in a tall panel or a window of its own no
 * longer sit over an empty void. It says as much as fits: the whole
 * invitation when tall, its one line when it is a strip.
 */
function DropMore({ label, hint, onClick }: { label: string; hint: string; onClick(): void }): JSX.Element {
  const ref = useRef<HTMLButtonElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <button
      ref={ref}
      type="button"
      data-testid="media-drop-more"
      onClick={onClick}
      className="press group mt-3 flex min-h-[64px] flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-panel-700 bg-panel-900/30 px-4 text-center text-slate-500 transition-colors hover:border-accent/70 hover:bg-accent/5 hover:text-slate-300"
    >
      {height > 100 && (
        <span aria-hidden className="grid h-9 w-9 place-items-center rounded-lg border border-panel-700 bg-panel-800/80 text-slate-400 transition-colors group-hover:border-accent/50 group-hover:text-accent-hover">
          <Upload size={16} />
        </span>
      )}
      <span className="text-xs font-medium text-slate-300">{label}</span>
      {height > 150 && <span className="max-w-[260px] text-2xs leading-relaxed text-slate-500">{hint}</span>}
    </button>
  );
}

export function MediaLibrary(): JSX.Element {
  const assets = useProjectStore((state) => state.assets);
  const bins = useProjectStore((state) => state.bins);
  /** Una ventana de teléfono: la misma clase que pone los paneles de uno en uno. */
  const unaMano = useWindowSizeClass() === 'compact';
  const currentBinId = useProjectStore((state) => state.currentBinId);
  // The clip a three-point edit (comma, full stop) takes its source from.
  const selectedAssetId = useProjectStore((state) => state.ui.selectedAssetId);
  const setUi = useProjectStore((state) => state.setUi);
  const project = useProjectStore((state) => state.project);
  const addAssets = useProjectStore((state) => state.addAssets);
  const removeAsset = useProjectStore((state) => state.removeAsset);
  const setCurrentBin = useProjectStore((state) => state.setCurrentBin);

  const tr = useT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const { menu, open: openMenu, close: closeMenu } = useContextMenu();
  const [busy, setBusy] = useState(false);
  // An import in progress shows on the bar along the top of the editor (Layout/ActivityBar).
  useEffect(() => {
    const activity = useActivityStore.getState();
    if (busy) activity.begin('library-import');
    else activity.end('library-import');
  }, [busy]);
  const [dragActive, setDragActive] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [renamingBinId, setRenamingBinId] = useState<string | null>(null);
  /** Bin a clip is being dragged over: `undefined` for none, `null` for Master. */
  const [dropBin, setDropBin] = useState<string | null | undefined>(undefined);
  const dragDepth = useRef(0);
  // Thumbnails or a list, as Resolve's Media Pool and Final Cut's browser
  // offer; a setting of this machine, like the panel sizes.
  const [view, setViewState] = useState<MediaView>(loadMediaView);
  const setView = (next: MediaView): void => {
    saveMediaView(next);
    setViewState(next);
  };
  const [tileZoom, setTileZoomState] = useState(loadTileZoom);
  const setTileZoom = (next: number): void => {
    saveTileZoom(next);
    setTileZoomState(next);
  };
  const waveforms = useMediaStore((state) => state.waveforms);
  // Opening a project always starts on Media - the files are where editing
  // begins - so the tab is not remembered across opens. It is free to change
  // for the rest of the session; the effect below only resets it on a fresh
  // open (see projectEpoch).
  const [tab, setTab] = useState<LibraryTab>(() => takeRequestedLibraryTab() ?? 'media');
  const projectEpoch = useSessionStore((state) => state.projectEpoch);
  // Another project opens on its media; the panel coming back does not.
  const openedEpoch = useRef(projectEpoch);
  useEffect(() => {
    if (openedEpoch.current === projectEpoch) return;
    openedEpoch.current = projectEpoch;
    setTab('media');
  }, [projectEpoch]);
  const tabIndicator = useIndicator<HTMLDivElement, HTMLSpanElement>(tab);
  // The parts whose content is the app's own, not the project's, stay
  // mounted once opened - hidden, not rebuilt - so coming back to one is
  // instant and keeps what was searched in it (KEPT_TABS).
  const [visited, setVisited] = useState<ReadonlySet<LibraryTab>>(() => new Set());
  useEffect(() => {
    if (!KEPT_TABS.has(tab) || visited.has(tab)) return;
    setVisited((current) => new Set([...current, tab]));
  }, [tab, visited]);
  // New captions bring their list forward, as a new title selects itself.
  useEffect(() => {
    const show = (event: Event): void => {
      const wanted = (event as CustomEvent<string>).detail;
      takeRequestedLibraryTab();
      if (LIBRARY_TABS.includes(wanted as LibraryTab)) setTab(wanted as LibraryTab);
    };
    window.addEventListener(LIBRARY_TAB_EVENT, show);
    return () => window.removeEventListener(LIBRARY_TAB_EVENT, show);
  }, [setTab]);

  const visibleAssets = useMemo(() => assetsInBin(assets, bins, currentBinId), [assets, bins, currentBinId]);

  // Filing a clip into a bin, or switching bins, moves everything below it.
  // FLIP slides them there instead of teleporting them.
  const assetListRef = useRef<HTMLUListElement>(null);
  useFlip(assetListRef, visibleAssets.map((asset) => asset.id).join('|'));
  const subBins = useMemo(() => childBins(bins, currentBinId), [bins, currentBinId]);
  const path = useMemo(() => binPath(bins, currentBinId), [bins, currentBinId]);
  const currentBinName = path.length > 0 ? path[path.length - 1].name : tr('media.master');
  const libraryEmpty = assets.length === 0 && bins.length === 0;

  const applyOutcome = useCallback(
    (outcome: ImportOutcome) => {
      // The library keeps one entry per file, so importing the same file
      // again adds nothing. That used to happen in silence and read as the
      // app refusing the file - hence saying so.
      const known = new Set(useProjectStore.getState().assets.map((asset) => asset.uri));
      const duplicates = outcome.assets.filter((asset) => known.has(asset.uri));

      // A folder import mirrors its subfolders as bins inside the bin being
      // looked at, then shows the top one so the result is in view.
      const folders = outcome.folders;
      if (folders && Object.keys(folders).length > 0) {
        const state = useProjectStore.getState();
        const parent = state.currentBinId;
        let top: string | null = null;
        const filed = outcome.assets.map((asset) => {
          const segments = (folders[asset.id] ?? '').split('/').filter(Boolean);
          const binId = useProjectStore.getState().ensureBinPath(parent, segments);
          // Loose files dropped beside a folder have no folder of their own.
          if (segments.length > 0) top ??= useProjectStore.getState().ensureBinPath(parent, segments.slice(0, 1));
          return binId ? { ...asset, binId } : asset;
        });
        addAssets(filed, parent);
        if (top) setCurrentBin(top);
      } else {
        addAssets(outcome.assets);
      }
      // 4K footage is offered its proxies as it arrives (useProxies).
      void suggestProxies(outcome.assets);

      if (outcome.rejected.length > 0) {
        const detail = outcome.rejected
          .map((entry) => `${entry.name} (${entry.reason})`)
          .join(', ');
        notify(t('notify.importFailed', { detail }), 'error');
      } else if (duplicates.length > 0 && duplicates.length === outcome.assets.length) {
        const names = duplicates.map((asset) => asset.name).join(', ');
        notify(
          duplicates.length === 1
            ? t('notify.alreadyInLibrary', { name: names })
            : t('notify.alreadyInLibraryMany', { names }),
          'info',
        );
      }
    },
    [addAssets, setCurrentBin],
  );

  const runImport = useCallback(
    async (task: () => Promise<ImportOutcome>) => {
      setBusy(true);
      try {
        applyOutcome(await task());
      } catch (error) {
        notify(errorText(error), 'error');
      } finally {
        setBusy(false);
      }
    },
    [applyOutcome],
  );

  /** Native dialog under Electron, file picker everywhere else. */
  const handleImportClick = useCallback(() => {
    // Taken whether it was latched or not: the panel is here now, so a later
    // one must not find the same request still waiting and open a second
    // picker.
    takeRequestedImport();
    // What is imported lands in Media: show it there.
    setTab('media');
    if (hasNativeBridge()) {
      void runImport(() => importFromDialog(project.fps));
      return;
    }
    fileInputRef.current?.click();
  }, [project.fps, runImport, setTab]);

  useEffect(() => {
    window.addEventListener(MENU_IMPORT_EVENT, handleImportClick);
    return () => window.removeEventListener(MENU_IMPORT_EVENT, handleImportClick);
  }, [handleImportClick]);

  // An import asked for before this panel existed (see requestImport). The
  // latch is emptied by the first read, so this runs once however often the
  // callback is rebuilt.
  useEffect(() => {
    if (takeRequestedImport()) handleImportClick();
  }, [handleImportClick]);

  const handleFolderClick = useCallback(() => {
    void runImport(() => importFolderFromDialog(project.fps));
  }, [project.fps, runImport]);

  const handleFileInput = useCallback(
    (files: FileList | null) => {
      if (!files || files.length === 0) return;
      void runImport(() => importFromFiles(Array.from(files), project.fps));
    },
    [project.fps, runImport],
  );

  // Drag tracking uses a depth counter: dragenter/dragleave fire for every
  // child element, so a naive boolean flickers as the pointer moves inside.
  const onDragEnter = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepth.current += 1;
    if (event.dataTransfer.types.includes('Files')) {
      setDragActive(true);
      // Files are dropped into Media, whichever tab was open.
      setTab('media');
    }
  }, [setTab]);

  const onDragLeave = useCallback((event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  }, []);

  const onDrop = useCallback(
    (event: DragEvent<HTMLElement>) => {
      event.preventDefault();
      dragDepth.current = 0;
      setDragActive(false);

      // Read it all now: the DataTransfer is emptied once the event returns.
      // A folder from Explorer arrives as an item whose entry is a directory,
      // and becomes bins the same way "Add folder and subfolders" does.
      const files: File[] = [];
      const folders: File[] = [];
      for (const item of Array.from(event.dataTransfer.items ?? [])) {
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (!file) continue;
        if (item.webkitGetAsEntry?.()?.isDirectory) folders.push(file);
        else files.push(file);
      }
      if (files.length === 0 && folders.length === 0) files.push(...Array.from(event.dataTransfer.files));
      if (files.length === 0 && folders.length === 0) return;

      // Same path as the Import dialog under Electron: a dropped file keeps
      // its location on disk, so the project reopens with it.
      void runImport(async () => {
        const [fromFiles, fromFolders] = await Promise.all([
          files.length > 0 ? importDroppedFiles(files, project.fps) : Promise.resolve<ImportOutcome>({ assets: [], rejected: [] }),
          importDroppedFolders(folders, project.fps),
        ]);
        return {
          assets: [...fromFiles.assets, ...fromFolders.assets],
          rejected: [...fromFiles.rejected, ...fromFolders.rejected],
          ...(fromFolders.folders ? { folders: fromFolders.folders } : {}),
        };
      });
    },
    [project.fps, runImport],
  );

  // "+" puts the clip at the playhead, the way Filmora does, instead of after
  // the last clip on the track - which was usually far off screen.
  const addAtPlayhead = useCallback(
    (asset: MediaAsset) => useProjectStore.getState().addAssetAtPlayhead(asset),
    [],
  );

  /* Bins -------------------------------------------------------------------- */

  const newBin = useCallback(
    (parentId: string | null) => {
      const id = useProjectStore.getState().createBin(parentId);
      // Open the parent so the new bin is visible, and name it straight away.
      if (parentId) {
        setCollapsed((current) => {
          const next = new Set(current);
          next.delete(parentId);
          return next;
        });
      }
      setRenamingBinId(id);
    },
    [],
  );

  const toggleBin = (binId: string): void =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(binId)) next.delete(binId);
      else next.add(binId);
      return next;
    });

  /** Drop target props for a bin row (null is Master). */
  const binDropProps = (binId: string | null) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!hasAssetDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      setDropBin(binId);
    },
    onDragLeave: () => setDropBin(undefined),
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!hasAssetDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDropBin(undefined);
      const assetId = event.dataTransfer.getData(ASSET_DRAG_TYPE);
      if (assetId) useProjectStore.getState().moveAssetsToBin([assetId], binId);
    },
  });

  const binMenu = (bin: MediaBin | null): ContextMenuItem[] =>
    bin
      ? [
          { label: tr('media.newBinInside'), icon: FolderPlus, onSelect: () => newBin(bin.id) },
          { label: tr('media.renameBin'), icon: Pencil, onSelect: () => setRenamingBinId(bin.id) },
          { separator: true },
          {
            label: tr('media.deleteBin'),
            icon: Trash2,
            danger: true,
            onSelect: () => useProjectStore.getState().deleteBin(bin.id),
          },
        ]
      : [{ label: tr('media.newBin'), icon: FolderPlus, onSelect: () => newBin(null) }];

  const renameField = (bin: MediaBin): JSX.Element => (
    <input
      autoFocus
      defaultValue={bin.name}
      aria-label={tr('media.binName')}
      className="numeric-input h-6 min-w-0 flex-1"
      onClick={(event) => event.stopPropagation()}
      onFocus={(event) => event.currentTarget.select()}
      onBlur={(event) => {
        useProjectStore.getState().renameBin(bin.id, event.target.value);
        setRenamingBinId(null);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') setRenamingBinId(null);
      }}
    />
  );

  const binRow = (bin: MediaBin | null, depth: number): JSX.Element => {
    const id = bin?.id ?? null;
    const selected = currentBinId === id;
    const children = childBins(bins, id);
    const open = bin ? !collapsed.has(bin.id) : true;
    const count = countAssetsDeep(assets, bins, id);
    const Icon = bin ? Folder : Library;

    return (
      <div
        key={id ?? 'master'}
        role="treeitem"
        aria-selected={selected}
        aria-expanded={bin && children.length > 0 ? open : undefined}
        // 24px rows, the dense size: a sidebar of names, not a list of cards.
        className={`flex h-6 cursor-pointer items-center gap-1 rounded-control pr-1.5 text-xs ${
          selected ? 'bg-accent/20 text-accent-hover' : 'text-slate-300 hover:bg-panel-800'
        } ${dropBin === id ? 'ring-1 ring-accent' : ''}`}
        style={{ paddingLeft: 4 + depth * BIN_INDENT_PX }}
        onClick={() => setCurrentBin(id)}
        onDoubleClick={() => bin && setRenamingBinId(bin.id)}
        onContextMenu={(event) => openMenu(event, binMenu(bin))}
        {...binDropProps(id)}
      >
        {bin && children.length > 0 ? (
          <button
            type="button"
            aria-label={tr(open ? 'media.collapse' : 'media.expand', { name: bin.name })}
            className="flex h-5 w-4 shrink-0 items-center justify-center text-slate-400 hover:text-slate-200"
            onClick={(event) => {
              event.stopPropagation();
              toggleBin(bin.id);
            }}
          >
            {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          </button>
        ) : (
          <span className="w-4 shrink-0" />
        )}
        <Icon size={13} className={`shrink-0 ${selected ? 'text-accent-hover' : 'text-slate-400'}`} />
        {bin && renamingBinId === bin.id ? (
          renameField(bin)
        ) : (
          <span className="min-w-0 flex-1 truncate">{bin ? bin.name : tr('media.master')}</span>
        )}
        <span className="shrink-0 text-2xs tabular-nums text-slate-400">{count}</span>
      </div>
    );
  };

  const binTree = (parentId: string | null, depth: number): JSX.Element[] =>
    childBins(bins, parentId).flatMap((bin) => [
      binRow(bin, depth),
      ...(collapsed.has(bin.id) ? [] : binTree(bin.id, depth + 1)),
    ]);

  /** "Move to" entries for a clip: every bin but the one it is in. */
  const moveTargets = (asset: MediaAsset): ContextMenuItem[] => {
    const all: { id: string | null; label: string }[] = [
      { id: null, label: tr('media.master') },
      ...bins
        .map((bin) => ({ id: bin.id, label: binPath(bins, bin.id).map((entry) => entry.name).join(' / ') }))
        .sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true })),
    ];
    return all
      .filter((target) => target.id !== currentBinId)
      .map((target) => ({
        label: tr('media.moveTo', { name: target.label }),
        icon: FolderSymlink,
        onSelect: () => useProjectStore.getState().moveAssetsToBin([asset.id], target.id),
      }));
  };

  return (
    <aside
      data-testid="media-panel"
      className={`panel relative w-full ${dragActive ? 'ring-2 ring-accent' : ''}`}
      onDragEnter={onDragEnter}
      onDragLeave={onDragLeave}
      onDragOver={(event) => event.preventDefault()}
      onDrop={onDrop}
    >
      <header className="panel-header">
        {/* The panel's name; which of its three is open, the tabs below say. */}
        <span className="min-w-0 flex-1 truncate">{tr('library.tabs')}</span>
        <DetachButton panel="media" />
        {/* Import and the + menu add files: only where the files are. */}
        {tab === 'media' && (
        <div className="flex shrink-0 items-center gap-1 font-normal">
          <ProxyBar />
          {/*
            Import stays one click away - it is what the panel is for - as an
            icon: with its word as well, the panel's own title no longer fit
            in a 220px panel. The empty panel still says it in full.
          */}
          <button
            type="button"
            className="tool-button tool-button-dense w-6 px-0"
            onClick={handleImportClick}
            disabled={busy}
            {...tip(busy ? tr('media.importing') : tr('media.import'), { shortcut: 'Ctrl+I', hint: tr('media.importHint') })}
          >
            <Import size={14} />
          </button>
          <button
            ref={addButtonRef}
            type="button"
            data-testid="media-add-menu"
            aria-haspopup="menu"
            aria-expanded={menu !== null && menu.label === tr('media.add')}
            className="tool-button tool-button-dense w-6 px-0"
            disabled={busy}
            onClick={() => {
              const box = addButtonRef.current?.getBoundingClientRect();
              openMenu(
                { preventDefault: () => undefined, clientX: box?.left ?? 0, clientY: (box?.bottom ?? 0) + 4 },
                [
                  { label: tr('media.importFiles'), icon: Import, shortcut: keyLabel('Ctrl+I'), onSelect: handleImportClick },
                  { label: tr('capture.menu'), icon: MonitorUp, onSelect: () => useScreenRecordDialog.getState().show() },
                  { label: tr('live.menu'), icon: Radio, onSelect: () => useSessionStore.getState().setView('live') },
                  ...(hasNativeBridge()
                    ? [{ label: tr('media.importFolder'), icon: FolderInput, onSelect: handleFolderClick }]
                    : []),
                  { separator: true },
                  { label: tr('media.newBin'), icon: FolderPlus, onSelect: () => newBin(currentBinId) },
                ],
                { label: tr('media.add') },
              );
            }}
            {...tip(tr('media.add'), { hint: tr('media.addHint') })}
          >
            <Plus size={15} />
          </button>
        </div>
        )}
      </header>

      {/*
        The panel's parts as a rail down its left side, as CapCut's: an icon
        and its name, one under the other, every name always there to read -
        eight of them no longer fit a row across a docked panel. The open one
        is lit in the accent; arrow keys (up and down, or left and right) move
        between them. The rail and what it opens sit side by side.
      */}
      {/*
        Y en un teléfono, cruzada arriba en vez de en pie a un lado.

        De pie son 62 px de los 390 -una sexta parte del ancho- para once
        nombres en letra de 10 px, con «Backgrou...» cortado y las dos últimas
        pestañas por debajo del borde de abajo. Cruzada es una fila que se
        arrastra con el pulgar, como la de CapCut o la de VN, y el panel
        recupera el ancho entero para lo que de verdad se mira: las miniaturas.
      */}
      <div className={`flex min-h-0 flex-1 ${unaMano ? 'flex-col' : ''}`}>
      <div
        ref={tabIndicator.containerRef}
        role="tablist"
        aria-orientation={unaMano ? 'horizontal' : 'vertical'}
        aria-label={tr('library.tabs')}
        data-testid="library-rail"
        className={`library-rail relative flex shrink-0 gap-0.5 p-1 ${
          unaMano
            ? 'w-full flex-row overflow-x-auto overflow-y-hidden border-b border-panel-800'
            : 'w-[62px] flex-col overflow-y-auto overflow-x-hidden border-r border-panel-800'
        }`}
      >
        {/* The moving highlight is the accent now, not a grey tile: the open
            tab is filled with the app's blue and underlined with it, so which
            window is open reads at a glance. */}
        <span ref={tabIndicator.indicatorRef} aria-hidden className="scf-indicator library-tab-indicator rounded-control" />
        {LIBRARY_TABS.map((id) => {
          const Icon = LIBRARY_TAB_ICON[id];
          return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`library-tab-${id}`}
            data-testid={`library-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="library-tabpanel"
            tabIndex={tab === id ? 0 : -1}
            // Every tab says what window it is on hover and to a screen reader -
            // the open one included - through the shared tooltip. `named: false`
            // because the visible label (or its sr-only copy) is already the
            // accessible name; the tip only adds the one-line description.
            {...tip(tr(LIBRARY_TAB_LABEL[id]), { hint: tr(LIBRARY_TAB_TIP[id]), named: false })}
            className={`library-tab press relative flex shrink-0 flex-col items-center justify-center gap-1 rounded-menu py-1.5 transition-colors ${unaMano ? 'w-[68px] px-1' : 'w-full px-0.5'} ${
              tab === id ? 'font-semibold text-accent-hover' : 'text-slate-400 hover:bg-panel-800 hover:text-slate-200'
            }`}
            onClick={() => setTab(id)}
            onKeyDown={(event) => {
              const forward = event.key === 'ArrowDown' || event.key === 'ArrowRight';
              if (!forward && event.key !== 'ArrowUp' && event.key !== 'ArrowLeft') return;
              event.preventDefault();
              event.stopPropagation();
              const next = LIBRARY_TABS[(LIBRARY_TABS.indexOf(tab) + (forward ? 1 : LIBRARY_TABS.length - 1)) % LIBRARY_TABS.length];
              setTab(next);
              document.getElementById(`library-tab-${next}`)?.focus();
            }}
          >
            <Icon size={17} aria-hidden className="shrink-0" />
            <span className="library-tab-label w-full truncate text-center text-[10px] leading-3">{tr(LIBRARY_TAB_LABEL[id])}</span>
          </button>
          );
        })}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPT_ATTRIBUTE}
        className="hidden"
        onChange={(event) => {
          handleFileInput(event.target.files);
          // Reset so picking the same file twice still fires a change event.
          event.target.value = '';
        }}
      />

      {/* The kept parts: each in its own panel, shown when chosen. Shown again,
          its content comes in with the same short fade (the animation restarts). */}
      {[...KEPT_TABS].map((id) =>
        visited.has(id) || tab === id ? (
          <div
            key={`kept-${id}`}
            id={tab === id ? 'library-tabpanel' : `library-tabpanel-${id}`}
            role="tabpanel"
            aria-labelledby={`library-tab-${id}`}
            className={`scf-tab-enter min-h-0 min-w-0 flex-1 flex-col ${tab === id ? 'flex' : 'hidden'}`}
          >
            {id === 'titles' && <TitlesBrowser />}
            {id === 'transitions' && <TransitionsBrowser />}
            {id === 'effects' && <EffectsBrowser />}
            {id === 'stickers' && <StickersBrowser />}
            {id === 'backgrounds' && <BackgroundsBrowser />}
            {id === 'frames' && <FramesBrowser />}
            {id === 'sounds' && <SoundsBrowser />}
            {id === 'voice' && <VoicePanel />}
            {id === 'animation' && <AnimationPanel />}
          </div>
        ) : null,
      )}
      {!KEPT_TABS.has(tab) && (
      <div
        // A new tab's content comes in with a short fade, not a cut (index.css).
        key={tab}
        id="library-tabpanel"
        role="tabpanel"
        aria-labelledby={`library-tab-${tab}`}
        className={`scf-tab-enter flex min-h-0 min-w-0 flex-1 flex-col ${tab === 'media' ? 'media-browser' : ''}`}
      >
      {tab === 'captions' && <CaptionsTab />}
      {/* Bins above the clips in a narrow panel; beside them, as Resolve's
          Media Pool keeps its bin list, once the panel is wide (index.css). */}
      {tab === 'media' && (
      <div className="media-browser-body flex min-h-0 flex-1 flex-col">
      {/*
        La lista de carpetas, sólo si hay alguna carpeta.

        En una ventana de teléfono esto era una fila entera -«Master», con su
        cuenta a la derecha- encima de las miniaturas, y debajo otra con el
        mismo nombre otra vez. Con una sola carpeta no hay nada que elegir:
        todo lo que se importa va ahí. En cuanto hay una subcarpeta vuelve,
        porque entonces sí hay a dónde ir, y en ventana ancha no se va nunca.
      */}
      {!libraryEmpty && (bins.length > 0 || !unaMano) && (
        <nav
          role="tree"
          aria-label={tr('media.bins')}
          className="media-bins max-h-[38%] shrink-0 overflow-y-auto border-b border-panel-700 p-1.5"
        >
          {binRow(null, 0)}
          {binTree(null, 1)}
        </nav>
      )}

      <div className="media-clips min-h-0 min-w-0 flex-1 overflow-y-auto p-2">
        {libraryEmpty ? (
          // Centred in the whole clip area rather than pinned to the top: an
          // empty media panel is a tall column, and a small box at the top of
          // it left most of the panel an awkward void.
          <div className="flex min-h-full flex-col items-center justify-center p-2">
            <button
              type="button"
              onClick={handleImportClick}
              className="flex w-full max-w-[300px] flex-col items-center gap-2 rounded-lg border border-dashed border-panel-600 px-6 py-8 text-center transition-colors hover:border-accent hover:bg-panel-800"
            >
              <span aria-hidden className="mb-1 grid h-11 w-11 place-items-center rounded-lg border border-panel-700 bg-panel-800 text-slate-400">
                <Upload size={20} />
              </span>
              <span className="text-sm font-semibold text-slate-200">{tr(unaMano ? 'media.tapHere' : 'media.dropHere')}</span>
              <span className="text-2xs leading-relaxed text-slate-400">{tr(unaMano ? 'media.tapHint' : 'media.dropHint')}</span>
            </button>
          </div>
        ) : (
          <div className="flex min-h-full flex-col">
            {/*
              Which bin the clips are from, and where an import will land.
              Its folders are in the list above and only there.
            */}
            <div className="mb-1.5 flex min-w-0 items-center gap-2 px-1">
              <span className="truncate text-xs font-semibold text-slate-200">{currentBinName}</span>
              <span className="shrink-0 text-2xs tabular-nums text-slate-400">
                {tr(visibleAssets.length === 1 ? 'media.oneClip' : 'media.clips', { count: visibleAssets.length })}
              </span>
              <span className="flex-1" />
              {/* Thumbnail size, on a slider as Premiere and Resolve have it.
                  Double-click puts it back, as Premiere's does. */}
              {view === 'grid' && !unaMano && (
                <label className="media-zoom flex shrink-0 items-center gap-1 text-slate-400" {...tip(tr('media.thumbSize'), { hint: tr('media.thumbSizeHint'), named: false })}>
                  <ImageIcon size={10} aria-hidden />
                  <input
                    type="range"
                    data-testid="media-thumb-size"
                    aria-label={tr('media.thumbSize')}
                    className="w-16"
                    min={TILE_ZOOM.min}
                    max={TILE_ZOOM.max}
                    step={TILE_ZOOM.step}
                    value={tileZoom}
                    style={{ '--fill': `${((tileZoom - TILE_ZOOM.min) / (TILE_ZOOM.max - TILE_ZOOM.min)) * 100}%` } as CSSProperties}
                    onChange={(event) => setTileZoom(Number(event.target.value))}
                    onDoubleClick={() => setTileZoom(TILE_ZOOM.initial)}
                  />
                  <ImageIcon size={14} aria-hidden />
                </label>
              )}
              {/* Thumbnails or list: two choices, one always on, so a segmented pair.
                  En el teléfono no: la rejilla es la que sirve ahí -una lista de
                  nombres sin imagen no dice cuál es cuál- y el par era otro trozo
                  de mando de escritorio encima de las miniaturas. */}
              {!unaMano && (
              <div role="radiogroup" aria-label={tr('media.view')} className="flex shrink-0 items-center rounded-control bg-panel-950 p-px">
                {(
                  [
                    ['grid', tr('media.viewGrid'), LayoutGrid],
                    ['list', tr('media.viewList'), List],
                  ] as const
                ).map(([value, label, Icon]) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={view === value}
                    data-testid={`media-view-${value}`}
                    className={`flex h-5 w-6 items-center justify-center rounded-[3px] ${
                      view === value ? 'bg-panel-600 text-slate-100' : 'text-slate-400 hover:text-slate-200'
                    }`}
                    onClick={() => setView(value)}
                    {...tip(label)}
                  >
                    <Icon size={12} />
                  </button>
                ))}
              </div>
              )}
            </div>

            {visibleAssets.length === 0 && (
              <p className="px-2 py-6 text-center text-2xs leading-relaxed text-slate-400">
                {tr(subBins.length > 0 ? 'media.onlyBins' : 'media.emptyBin')}
              </p>
            )}

            <ul
              ref={assetListRef}
              role="listbox"
              aria-label={tr('media.clipsLabel', { name: currentBinName })}
              data-view={view}
              // The grid's tile size follows the panel's width and the slider
              // (index.css, .media-grid).
              className={view === 'grid' ? 'media-grid' : 'flex flex-col gap-1'}
              style={view === 'grid' ? ({ '--tile-zoom': tileZoom } as CSSProperties) : undefined}
            >
              {visibleAssets.map((asset) => (
                <AssetItem
                  key={asset.id}
                  asset={asset}
                  view={view}
                  selected={selectedAssetId === asset.id}
                  fps={project.fps}
                  peaks={asset.kind === 'audio' ? waveforms[asset.uri] : undefined}
                  onSelect={() => setUi({ selectedAssetId: asset.id })}
                  onDragEnd={() => setDropBin(undefined)}
                  onAdd={() => addAtPlayhead(asset)}
                  onRemove={() => removeAsset(asset.id)}
                  onRelink={canRelink() ? () => void relinkMissing(asset) : undefined}
                  onContextMenu={(event) =>
                    openMenu(event, [
                      ...(asset.missing && canRelink()
                        ? [{ label: tr('media.relink'), icon: Link2, onSelect: () => void relinkMissing(asset) }, { separator: true }]
                        : []),
                      {
                        label: tr('media.addAtPlayhead'),
                        icon: Plus,
                        disabled: asset.missing,
                        onSelect: () => addAtPlayhead(asset),
                      },
                      {
                        label: tr('media.addToEnd'),
                        icon: ArrowRightToLine,
                        disabled: asset.missing,
                        onSelect: () => useProjectStore.getState().appendAsset(asset),
                      },
                      {
                        label: tr('media.addOnNewTrack'),
                        icon: Rows3,
                        disabled: asset.missing,
                        onSelect: () => useProjectStore.getState().addAssetOnNewTrack(asset),
                      },
                      { separator: true },
                      ...moveTargets(asset),
                      { separator: true },
                      {
                        label: tr('media.remove'),
                        icon: Trash2,
                        danger: true,
                        onSelect: () => removeAsset(asset.id),
                      },
                    ])
                  }
                />
              ))}
            </ul>
            {/* The room under the clips is where more go: a place to drop or
                click, the height that is left - a few clips in a tall panel or
                a window of its own no longer sit over an empty void. */}
            {visibleAssets.length > 0 && (
              <DropMore
                label={tr(unaMano ? 'media.tapMore' : 'media.dropMore')}
                hint={tr(unaMano ? 'media.tapMoreHint' : 'media.dropMoreHint')}
                onClick={handleImportClick}
              />
            )}
          </div>
        )}
      </div>
      </div>
      )}
      </div>
      )}
      </div>

      {dragActive && (
        <div className="scf-drop-overlay pointer-events-none absolute inset-0 flex items-center justify-center bg-panel-950/80">
          <span className="scf-drop-label rounded border border-accent px-3 py-2 text-xs text-accent-hover">
            {path.length > 0 ? tr('media.dropInto', { name: currentBinName }) : tr('media.dropToImport')}
          </span>
        </div>
      )}

      {/*
        The transparent-background switch used to sit here. It is a property
        of the sequence - it decides what gets rendered - so it belongs with
        the frame rate and the resolution in Project settings, which is where
        Premiere keeps its equivalent. The media panel is for files.
      */}

      {menu && <ContextMenu {...menu} onClose={closeMenu} />}
    </aside>
  );
}

export default MediaLibrary;
