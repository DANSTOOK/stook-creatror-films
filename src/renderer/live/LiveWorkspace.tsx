import { useEffect, useMemo, useRef, useState } from 'react';
import { AppWindow, Camera, Circle, Mic, Monitor, Plus, Radio, Square, Trash2, Volume2, X } from 'lucide-react';
import { useT } from '@renderer/i18n';
import { notify } from '@renderer/notifications/notifications';
import { errorText } from '@renderer/errorText';
import { LiveEngine, type EngineStatus } from './engine';
import {
  PLACEMENTS,
  TRANSITION_MAX_MS,
  TRANSITION_MIN_MS,
  contentBox,
  drawOrder,
  isPicture,
  isSound,
  meterShare,
  movedRect,
  rectOf,
  resizedRect,
  type LiveSource,
  type Placement,
  type Rect,
  type SourceKind,
  type TransitionKind,
} from './model';
import { activeScene, useLiveStore } from './useLiveStore';

/**
 * Live: the workspace for streaming, beside the editor rather than inside it.
 *
 * The shape is the one every streamer already knows, because it is the one
 * that works: the programme in the middle, the SCENES on the left, the
 * SOURCES of the chosen scene under them, the sound on the right, and the
 * one button that starts it all at the bottom. OBS, Streamlabs and Twitch
 * Studio differ in a hundred details and agree on this.
 *
 * What it is not: it does not pretend to be OBS. There are no plugins, no
 * browser sources, no filters per source and no studio mode in this first
 * version - and the panel does not hint at them either. What it does, it
 * does completely: capture screens, windows and the camera, arrange them,
 * mix the sound, and send the result to any service that takes RTMP, RTMPS
 * or SRT, keeping a copy on disk if asked - and, since this second pass:
 * fade from one scene to the next, drag the sources where they go, and watch
 * each sound on its own meter.
 */

const KIND_ICON: Record<SourceKind, typeof Camera> = {
  screen: Monitor,
  window: AppWindow,
  camera: Camera,
  microphone: Mic,
  desktopAudio: Volume2,
};

const clock = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const rest = whole % 60;
  const pad = (value: number): string => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
};

export function LiveWorkspace({ onClose }: { onClose(): void }): JSX.Element {
  const t = useT();
  const state = useLiveStore();
  const scene = useLiveStore(activeScene);
  const previewRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<LiveEngine | null>(null);
  const [engine, setEngine] = useState<EngineStatus>({ drawn: 0, frames: 0, failed: new Map() });
  const [sources, setSources] = useState<Array<{ id: string; name: string; kind: 'screen' | 'window' }>>([]);
  const [picking, setPicking] = useState<null | 'screen' | 'window'>(null);
  /**
   * Leaving while on air ends the broadcast, because the workspace owns the
   * captures and lets them go when it closes. So it is asked for twice: the
   * first press says what will happen, the second does it. Nobody should be
   * able to end a broadcast by clicking the wrong thing once.
   */
  const [leaving, setLeaving] = useState(false);
  /** Where the programme really is inside its panel, the black bars taken off. */
  const [box, setBox] = useState<Rect>({ x: 0, y: 0, width: 0, height: 0 });
  const [held, setHeld] = useState<string | null>(null);
  const holding = useRef<null | { id: string; mode: 'move' | 'size'; x: number; y: number; rect: Rect }>(null);
  /** The meter bars, written to directly: a level is not worth a re-render. */
  const meterRefs = useRef(new Map<string, HTMLDivElement>());
  const masterRef = useRef<HTMLDivElement | null>(null);

  // One engine for as long as the workspace is open.
  useEffect(() => {
    const made = new LiveEngine(state.settings.width, state.settings.height);
    made.watch(setEngine);
    engineRef.current = made;
    // The live test asks the engine what its sound side is made of; see
    // LiveEngine.audioState.
    (window as unknown as { __scfLive?: LiveEngine }).__scfLive = made;
    previewRef.current?.appendChild(made.surface);
    made.surface.className = 'h-full w-full object-contain';
    return () => {
      void made.close();
      engineRef.current = null;
      delete (window as unknown as { __scfLive?: LiveEngine }).__scfLive;
    };
    // Built once: changing the size while live would restart every capture.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The frame inside the panel, measured and re-measured as it changes.
  useEffect(() => {
    const panel = previewRef.current;
    if (!panel) return undefined;
    const measure = (): void => {
      // The canvas sits inside the panel's padding, which is what inset-2 is.
      const width = panel.clientWidth - 16;
      const height = panel.clientHeight - 16;
      setBox(contentBox(width, height, state.settings.width, state.settings.height));
    };
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(panel);
    return () => watcher.disconnect();
  }, [state.settings.width, state.settings.height]);

  // How scenes give way to each other.
  useEffect(() => {
    engineRef.current?.setTransition(state.transition, state.transitionMs);
  }, [state.transition, state.transitionMs]);

  /**
   * The meters, read ten times a second.
   *
   * Not every frame: a meter that moves at 10 Hz reads the same to a person
   * as one at 60, and the engine is drawing and encoding at the same time.
   * The widths are written to the DOM, not to React state, so a loud room
   * does not re-render the panel sixty times a second.
   */
  useEffect(() => {
    const tick = window.setInterval(() => {
      const levels = engineRef.current?.levels();
      if (!levels) return;
      let loudest = 0;
      for (const [id, peak] of levels) {
        const share = meterShare(peak);
        if (share > loudest) loudest = share;
        const bar = meterRefs.current.get(id);
        if (bar) {
          bar.style.width = `${Math.round(share * 100)}%`;
          bar.dataset.level = String(Math.round(share * 100));
        }
      }
      if (masterRef.current) {
        masterRef.current.style.width = `${Math.round(loudest * 100)}%`;
        masterRef.current.dataset.level = String(Math.round(loudest * 100));
      }
    }, 100);
    return () => window.clearInterval(tick);
  }, []);

  // Whatever the scenes need, opened - and the scene on the programme kept
  // in step as its sources are moved or switched.
  useEffect(() => {
    void engineRef.current?.open(state.scenes, scene);
  }, [state.scenes, scene]);

  // Which scene is on the programme. Apart from the above on purpose: this is
  // the change that fades, and it must not wait for any capture to open.
  useEffect(() => {
    engineRef.current?.show(scene);
    // The scene it stands for, not every edit to its sources.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.activeId]);

  useEffect(() => window.filmora.onLiveStatus?.((status) => {
    state.setStatus(status);
    if (status.error) notify(status.error, 'error');
  }), []);

  useEffect(() => {
    if (!picking) return;
    void window.filmora.captureSources().then((found) => setSources(found.filter((one) => one.kind === picking)));
  }, [picking]);

  const live = state.status.live;
  const pictures = useMemo(() => drawOrder(scene), [scene]);

  const grab = (event: React.PointerEvent, source: LiveSource, mode: 'move' | 'size'): void => {
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    holding.current = { id: source.id, mode, x: event.clientX, y: event.clientY, rect: rectOf(source) };
    setHeld(source.id);
  };
  const drag = (event: React.PointerEvent): void => {
    const hold = holding.current;
    if (!hold || box.width <= 0 || box.height <= 0) return;
    const dx = (event.clientX - hold.x) / box.width;
    const dy = (event.clientY - hold.y) / box.height;
    state.drag(hold.id, hold.mode === 'move' ? movedRect(hold.rect, dx, dy) : resizedRect(hold.rect, dx, dy));
  };
  const drop = (): void => {
    if (!holding.current) return;
    holding.current = null;
    setHeld(null);
    // Written once the drag is over, not on every pointer move.
    state.flush();
  };
  const failures = useMemo(() => [...engine.failed.entries()], [engine.failed]);

  const go = async (): Promise<void> => {
    try {
      if (live) {
        await engineRef.current?.stopSending();
        return;
      }
      const made = await engineRef.current?.startSending({ ...state.settings, key: state.key });
      if (made) state.setEncoder(made.encoder);
      state.setStatus({ ...state.status, live: true });
    } catch (error) {
      notify(errorText(error), 'error');
    }
  };

  return (
    <div className="absolute inset-0 z-40 flex flex-col bg-panel-950" data-testid="live-workspace">
      <header className="flex items-center gap-2 border-b border-panel-700 px-3 py-2">
        <Radio size={15} className={live ? 'text-red-400' : 'text-slate-400'} aria-hidden />
        <h1 className="text-sm font-medium text-slate-100">{t('live.title')}</h1>
        {live && (
          <span className="flex items-center gap-1.5 rounded-full bg-red-500/15 px-2 py-0.5 text-2xs font-medium text-red-300" data-testid="live-onair">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-red-500" aria-hidden />
            {t('live.onAir')} {clock(state.status.seconds)}
          </span>
        )}
        <span className="flex-1" />
        <button
          type="button"
          data-testid="live-close"
          className={`tool-button h-7 px-2 ${leaving ? 'bg-red-600/20 text-red-200 ring-1 ring-red-500' : ''}`}
          onClick={() => {
            if (!live) {
              onClose();
              return;
            }
            if (!leaving) {
              setLeaving(true);
              return;
            }
            void engineRef.current?.stopSending().finally(onClose);
          }}
          onBlur={() => setLeaving(false)}
        >
          <X size={13} />
          {live ? (leaving ? t('live.leaveConfirm') : t('live.leaveWhileLive')) : t('live.backToEditor')}
        </button>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* Scenes and the sources of the one chosen. */}
        <aside className="flex w-56 shrink-0 flex-col border-r border-panel-700">
          <section className="min-h-0 flex-1 overflow-y-auto p-2">
            <h2 className="field-label mb-1.5">{t('live.scenes')}</h2>
            <ul className="space-y-1" data-testid="live-scenes">
              {state.scenes.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    data-testid={`live-scene-${one.id}`}
                    aria-current={one.id === state.activeId}
                    className={`flex w-full items-center justify-between gap-1 rounded-control px-2 py-1 text-xs ${one.id === state.activeId ? 'bg-accent/20 text-slate-50 ring-1 ring-accent' : 'text-slate-300 hover:bg-panel-800'}`}
                    onClick={() => state.show(one.id)}
                  >
                    <span className="truncate">{one.name}</span>
                    {state.scenes.length > 1 && (
                      <span
                        role="button"
                        tabIndex={-1}
                        aria-label={t('live.removeScene')}
                        className="shrink-0 opacity-60 hover:opacity-100"
                        onClick={(event) => {
                          event.stopPropagation();
                          state.removeScene(one.id);
                        }}
                      >
                        <Trash2 size={11} />
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
            <button
              type="button"
              data-testid="live-add-scene"
              className="tool-button mt-1.5 h-6 w-full justify-center border border-dashed border-panel-600 text-2xs"
              onClick={() => state.addScene(t('live.sceneName', { count: state.scenes.length + 1 }))}
            >
              <Plus size={11} />
              {t('live.addScene')}
            </button>

            <div className="mt-1.5 grid grid-cols-2 gap-1">
              <label className="block">
                <span className="field-label">{t('live.transition')}</span>
                <select
                  className="input-field h-6 w-full text-[10px]"
                  data-testid="live-transition"
                  value={state.transition}
                  onChange={(event) => state.setTransition(event.target.value as TransitionKind)}
                >
                  <option value="cut">{t('live.transitionCut')}</option>
                  <option value="fade">{t('live.transitionFade')}</option>
                </select>
              </label>
              <label className="block">
                <span className="field-label">{t('live.transitionMs')}</span>
                <input
                  type="number"
                  className="input-field h-6 w-full text-[10px]"
                  data-testid="live-transition-ms"
                  min={TRANSITION_MIN_MS}
                  max={TRANSITION_MAX_MS}
                  step={50}
                  value={state.transitionMs}
                  disabled={state.transition === 'cut'}
                  onChange={(event) => state.setTransition(state.transition, Number(event.target.value))}
                />
              </label>
            </div>
          </section>

          <section className="min-h-0 flex-[2] overflow-y-auto border-t border-panel-700 p-2">
            <h2 className="field-label mb-1.5">{t('live.sources')}</h2>
            <ul className="space-y-1" data-testid="live-sources">
              {(scene?.sources ?? []).map((source) => {
                const Icon = KIND_ICON[source.kind];
                const problem = engine.failed.get(source.id);
                return (
                  <li key={source.id} className="rounded-control bg-panel-900 p-1.5" data-testid={`live-source-${source.kind}`}>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        className="shrink-0"
                        aria-label={source.name}
                        checked={source.enabled}
                        data-testid={`live-source-on-${source.kind}`}
                        onChange={(event) => state.updateSource(source.id, { enabled: event.target.checked })}
                      />
                      <Icon size={12} className="shrink-0 text-slate-400" aria-hidden />
                      <span className="min-w-0 flex-1 truncate text-2xs text-slate-200">{source.name}</span>
                      <button type="button" aria-label={t('live.removeSource')} className="tool-button tool-button-dense w-5 shrink-0 px-0" onClick={() => state.removeSource(source.id)}>
                        <Trash2 size={10} />
                      </button>
                    </div>
                    {problem && <p className="mt-1 text-[10px] leading-tight text-amber-300">{problem}</p>}
                    {isPicture(source) && (
                      <select
                        className="input-field mt-1 h-5 w-full text-[10px]"
                        data-testid={`live-place-${source.kind}`}
                        value={source.placement ?? 'full'}
                        onChange={(event) => state.place(source.id, event.target.value as Placement)}
                      >
                        {PLACEMENTS.map((place) => (
                          <option key={place} value={place}>
                            {t(`live.place.${place}` as never)}
                          </option>
                        ))}
                      </select>
                    )}
                    {isSound(source) && (
                      <div className="mt-1 flex items-center gap-1.5">
                        <input
                          type="range"
                          className="min-w-0 flex-1"
                          min={0}
                          max={2}
                          step={0.05}
                          value={source.volume ?? 1}
                          aria-label={t('live.volume')}
                          onChange={(event) => state.updateSource(source.id, { volume: Number(event.target.value) })}
                        />
                        <button
                          type="button"
                          aria-pressed={source.muted === true}
                          data-testid={`live-mute-${source.kind}`}
                          className={`tool-button tool-button-dense w-5 px-0 ${source.muted ? 'text-red-300' : ''}`}
                          onClick={() => state.updateSource(source.id, { muted: !source.muted })}
                        >
                          <Volume2 size={10} />
                        </button>
                      </div>
                    )}
                    {isSound(source) && (
                      <div className="mt-1 h-1 overflow-hidden rounded-full bg-panel-950" aria-hidden>
                        <div
                          ref={(node) => {
                            if (node) meterRefs.current.set(source.id, node);
                            else meterRefs.current.delete(source.id);
                          }}
                          data-testid={`live-meter-${source.kind}`}
                          className="h-full w-0 rounded-full bg-emerald-400 transition-[width] duration-100"
                        />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="mt-1.5 grid grid-cols-2 gap-1">
              <button type="button" data-testid="live-add-screen" className="tool-button h-6 justify-center border border-panel-600 text-[10px]" onClick={() => setPicking('screen')}>
                <Monitor size={10} />
                {t('live.addScreen')}
              </button>
              <button type="button" data-testid="live-add-window" className="tool-button h-6 justify-center border border-panel-600 text-[10px]" onClick={() => setPicking('window')}>
                <AppWindow size={10} />
                {t('live.addWindow')}
              </button>
              <button type="button" data-testid="live-add-camera" className="tool-button h-6 justify-center border border-panel-600 text-[10px]" onClick={() => state.addSource('camera', { name: t('live.camera') })}>
                <Camera size={10} />
                {t('live.camera')}
              </button>
              <button type="button" data-testid="live-add-mic" className="tool-button h-6 justify-center border border-panel-600 text-[10px]" onClick={() => state.addSource('microphone', { name: t('live.microphone') })}>
                <Mic size={10} />
                {t('live.microphone')}
              </button>
              <button type="button" data-testid="live-add-desktop-audio" className="tool-button col-span-2 h-6 justify-center border border-panel-600 text-[10px]" onClick={() => state.addSource('desktopAudio', { name: t('live.desktopAudio') })}>
                <Volume2 size={10} />
                {t('live.desktopAudio')}
              </button>
            </div>
          </section>
        </aside>

        {/* The programme. */}
        <main className="flex min-w-0 flex-1 flex-col">
          <div ref={previewRef} className="relative flex min-h-0 flex-1 items-center justify-center bg-black p-2" data-testid="live-preview">
            {/* The sources, draggable where they are drawn. */}
            <div className="pointer-events-none absolute inset-2" data-testid="live-boxes">
              {box.width > 0 &&
                pictures.map((source) => {
                  const rect = rectOf(source);
                  return (
                    <div
                      key={source.id}
                      role="button"
                      tabIndex={0}
                      aria-label={t('live.dragSource', { name: source.name })}
                      data-testid={`live-box-${source.kind}`}
                      className={`pointer-events-auto absolute cursor-move rounded-sm border ${held === source.id ? 'border-accent' : 'border-white/30 hover:border-white/70'}`}
                      style={{
                        left: box.x + rect.x * box.width,
                        top: box.y + rect.y * box.height,
                        width: rect.width * box.width,
                        height: rect.height * box.height,
                      }}
                      onPointerDown={(event) => grab(event, source, 'move')}
                      onPointerMove={drag}
                      onPointerUp={drop}
                      onPointerCancel={drop}
                    >
                      <span
                        role="button"
                        tabIndex={-1}
                        aria-label={t('live.resizeSource', { name: source.name })}
                        data-testid={`live-size-${source.kind}`}
                        className="absolute -bottom-1 -right-1 h-2.5 w-2.5 cursor-nwse-resize rounded-sm border border-white/60 bg-accent"
                        onPointerDown={(event) => grab(event, source, 'size')}
                        onPointerMove={drag}
                        onPointerUp={drop}
                        onPointerCancel={drop}
                      />
                    </div>
                  );
                })}
            </div>
          </div>
          <div className="flex items-center gap-3 border-t border-panel-700 px-3 py-2 text-2xs text-slate-400">
            <span data-testid="live-stats">
              {state.settings.width}×{state.settings.height} · {state.settings.fps} fps · {engine.drawn} {t('live.drawn')}
            </span>
            {live && (
              <span data-testid="live-bitrate">
                {state.status.kbps} kbps · {t('live.dropped', { count: state.status.dropped })}
                {state.encoder ? ` · ${state.encoder}` : ''}
              </span>
            )}
            <span className="flex items-center gap-1.5" title={t('live.mix')}>
              <Volume2 size={11} aria-hidden />
              <span className="h-1 w-24 overflow-hidden rounded-full bg-panel-800">
                <span ref={masterRef} data-testid="live-meter-master" className="block h-full w-0 rounded-full bg-emerald-400 transition-[width] duration-100" />
              </span>
            </span>
            {failures.length > 0 && <span className="text-amber-300">{t('live.someFailed', { count: failures.length })}</span>}
          </div>
        </main>

        {/* Where it goes. */}
        <aside className="flex w-64 shrink-0 flex-col gap-2 overflow-y-auto border-l border-panel-700 p-2">
          <h2 className="field-label">{t('live.destination')}</h2>
          <label className="block">
            <span className="field-label">{t('live.server')}</span>
            <input
              type="text"
              spellCheck={false}
              data-testid="live-url"
              className="input-field h-6 w-full text-2xs"
              placeholder="rtmp://live.twitch.tv/app"
              value={state.settings.url}
              disabled={live}
              onChange={(event) => state.setSettings({ url: event.target.value })}
            />
          </label>
          <label className="block">
            <span className="field-label">{t('live.key')}</span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              data-testid="live-key"
              className="input-field h-6 w-full text-2xs"
              value={state.key}
              disabled={live}
              onChange={(event) => state.setKey(event.target.value)}
            />
          </label>
          <p className="text-[10px] leading-relaxed text-slate-500">{t('live.keyHint')}</p>

          <div className="grid grid-cols-2 gap-1.5">
            <label className="block">
              <span className="field-label">{t('live.size')}</span>
              <select
                className="input-field h-6 w-full text-2xs"
                data-testid="live-size"
                value={`${state.settings.width}x${state.settings.height}`}
                disabled={live}
                onChange={(event) => {
                  const [width, height] = event.target.value.split('x').map(Number);
                  state.setSettings({ width, height });
                  engineRef.current?.size(width, height);
                }}
              >
                <option value="1280x720">1280×720</option>
                <option value="1920x1080">1920×1080</option>
                <option value="854x480">854×480</option>
              </select>
            </label>
            <label className="block">
              <span className="field-label">{t('live.fps')}</span>
              <select className="input-field h-6 w-full text-2xs" data-testid="live-fps" value={state.settings.fps} disabled={live} onChange={(event) => state.setSettings({ fps: Number(event.target.value) })}>
                <option value={30}>30</option>
                <option value={60}>60</option>
              </select>
            </label>
            <label className="block">
              <span className="field-label">{t('live.bitrate')}</span>
              <input
                type="number"
                className="input-field h-6 w-full text-2xs"
                data-testid="live-bitrate-input"
                min={500}
                max={20000}
                step={100}
                value={state.settings.videoKbps}
                disabled={live}
                onChange={(event) => state.setSettings({ videoKbps: Number(event.target.value) })}
              />
            </label>
            <label className="block">
              <span className="field-label">{t('live.encoder')}</span>
              <select
                className="input-field h-6 w-full text-2xs"
                data-testid="live-encoder"
                value={state.settings.encoder}
                disabled={live}
                onChange={(event) => state.setSettings({ encoder: event.target.value as typeof state.settings.encoder })}
              >
                <option value="auto">{t('live.encoderAuto')}</option>
                <option value="nvenc">NVENC</option>
                <option value="amf">AMF</option>
                <option value="qsv">Quick Sync</option>
                <option value="x264">x264</option>
              </select>
            </label>
          </div>

          <label className="flex items-center justify-between gap-2 text-2xs text-slate-300">
            <span>{t('live.alsoRecord')}</span>
            <input
              type="checkbox"
              role="switch"
              data-testid="live-record"
              checked={Boolean(state.settings.recordPath)}
              disabled={live}
              onChange={async (event) => {
                if (!event.target.checked) {
                  state.setSettings({ recordPath: undefined });
                  return;
                }
                const path = await window.filmora.liveRecordPath?.(`live-${new Date().toISOString().slice(0, 10)}`);
                state.setSettings({ recordPath: path });
              }}
            />
          </label>

          <span className="flex-1" />
          <button
            type="button"
            data-testid="live-go"
            className={`button-primary h-control w-full justify-center ${live ? 'bg-red-600 hover:bg-red-700' : ''}`}
            onClick={() => void go()}
          >
            {live ? <Square size={13} /> : <Circle size={13} className="fill-current text-red-300" />}
            {live ? t('live.stop') : t('live.start')}
          </button>
        </aside>
      </div>

      {/* Choosing which screen or window. */}
      {picking && (
        <div className="absolute inset-0 z-50 grid place-items-center bg-black/60 p-8" role="dialog" aria-modal="true" data-testid="live-picker">
          <div className="max-h-full w-[640px] overflow-y-auto rounded-xl border border-panel-700 bg-panel-900 p-3">
            <h2 className="mb-2 text-sm text-slate-100">{picking === 'screen' ? t('live.addScreen') : t('live.addWindow')}</h2>
            <ul className="grid grid-cols-3 gap-2">
              {sources.map((one) => (
                <li key={one.id}>
                  <button
                    type="button"
                    data-testid={`live-pick-${one.kind}`}
                    className="w-full rounded-md border border-panel-700 bg-panel-950 p-1 text-left hover:border-accent"
                    onClick={() => {
                      state.addSource(picking, { name: one.name, captureId: one.id, placement: 'full' });
                      setPicking(null);
                    }}
                  >
                    <span className="block truncate text-2xs text-slate-300">{one.name}</span>
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="tool-button mt-2 h-6 w-full justify-center border border-panel-600 text-2xs" onClick={() => setPicking(null)}>
              {t('live.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
