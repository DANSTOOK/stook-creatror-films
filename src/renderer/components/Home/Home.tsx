import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Clock, Film, FolderOpen, FolderPlus, HardDrive, Languages, LifeBuoy, Plus, Search, Sparkles, X } from 'lucide-react';
import type { ProjectRecovery, ProjectTemplate, RecentProject } from '@shared/types/ipc';
import { MyTemplates } from '@renderer/project/templates';
import { canStoreProjects, hasNativeBridge } from '@renderer/media/importMedia';
import {
  canStoreMedia,
  megabytes,
  storedMediaUsage,
  sweepUnreferenced,
  type StoredMediaUsage,
} from '@renderer/media/pageStore';
import { notify } from '@renderer/notifications/notifications';
import { STARTER_KITS } from '@renderer/project/kits';
import { useFlip } from '@renderer/motion/useFlip';
import { formatLength, nextUntitledName, relativeTime } from '@renderer/project/projectSession';
import type { NewProjectOptions } from '@renderer/project/useProjectActions';
import { useLanguageStore, useT } from '@renderer/i18n';
import { LanguageSelect } from '@renderer/components/Preferences/PreferencesDialog';

/**
 * The start screen: a new project, or one to carry on with.
 *
 * Modelled on DaVinci Resolve's Project Manager and Premiere's Home: recent
 * projects as thumbnails, newest first, one click away; a new project named and
 * placed up front rather than an "Untitled" that has to be renamed later; and
 * a blank project for trying something without keeping it.
 *
 * The recent projects take the whole width beside the new-project column, and
 * their search sits beside their title, where the eye already is - it used to
 * be at the far edge of a page capped at 1360px, with a lone card on the left
 * and an empty band on the right.
 *
 * As CapCut's home has it, a big Create project card heads that side, saying
 * what it will make - the shape, the size, the rate and the name chosen in
 * the column beside it - with a blank project and Open beside it, and the
 * recent projects under it in large thumbnails.
 */

const LOGO_URL = new URL('../../assets/logo.png', import.meta.url).href;

/**
 * A new project's shape, picked by sight - where it will be watched decides
 * it, as CapCut and Premiere Rush start - and its quality, the short side.
 */
const SHAPES = [
  { id: 'landscape', w: 16, h: 9, label: 'home.shapeLandscape', where: 'YouTube' },
  { id: 'vertical', w: 9, h: 16, label: 'home.shapeVertical', where: 'TikTok · Reels · Shorts' },
  { id: 'square', w: 1, h: 1, label: 'home.shapeSquare', where: 'Instagram' },
  { id: 'portrait', w: 4, h: 5, label: 'home.shapePortrait', where: 'Instagram feed' },
] as const;
const QUALITIES = [
  { short: 720, label: '720p' },
  { short: 1080, label: '1080p (Full HD)' },
  { short: 2160, label: '4K' },
] as const;
type ShapeId = (typeof SHAPES)[number]['id'];

/** The frame for a shape at a quality: the short side as asked, the long one from the shape, even. */
export function frameFor(shape: { w: number; h: number }, short: number): { width: number; height: number } {
  const long = Math.round((short * Math.max(shape.w, shape.h)) / Math.min(shape.w, shape.h) / 2) * 2;
  return shape.w >= shape.h ? { width: long, height: short } : { width: short, height: long };
}
const RATES = [24, 25, 30, 50, 60, 120];

/** Entrance stagger: 30 ms a step, six steps at most, so a long list does not keep arriving. */
const stagger = (index: number): CSSProperties => ({ ['--delay' as string]: `${Math.min(index, 6) * 30}ms` });

export interface HomeProps {
  onBlank(): void;
  onCreate(options: NewProjectOptions): Promise<boolean>;
  onOpenDialog(): void;
  onOpenRecent(path: string): void;
  /** Take back up work a previous session never saved. */
  onRecover(): void;
  /** A new project from one of the user's own templates. */
  onOpenTemplate(template: ProjectTemplate): void;
}

export function Home({ onBlank, onCreate, onOpenDialog, onOpenRecent, onRecover, onOpenTemplate }: HomeProps): JSX.Element {
  const t = useT();
  const language = useLanguageStore((state) => state.language);
  // Guardar un proyecto y abrir el diálogo del sistema son dos permisos
  // distintos: en Android hay lo primero y no lo segundo.
  const native = canStoreProjects();
  const dialogos = hasNativeBridge();
  const [recent, setRecent] = useState<RecentProject[] | null>(null);
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [shapeId, setShapeId] = useState<ShapeId>('landscape');
  const [short, setShort] = useState(1080);
  const [fps, setFps] = useState(30);
  const [folder, setFolder] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Which kit a new project arrives with; 'blank' is the empty timeline.
  const [kitId, setKitId] = useState('blank');

  const refresh = useCallback(async () => {
    if (!native) {
      setRecent([]);
      return;
    }
    setRecent(await window.filmora.projectsList().catch(() => []));
  }, [native]);

  useEffect(() => {
    void refresh();
    if (native) void window.filmora.projectsDefaultFolder().then(setFolder).catch(() => undefined);
  }, [native, refresh]);

  // Work a previous session was in the middle of and never saved. Offered
  // here rather than in a dialog on top of everything: it is a thing to
  // open, and this is the screen for opening things.
  const [recovery, setRecovery] = useState<ProjectRecovery | null>(null);
  useEffect(() => {
    if (!native) return;
    void window.filmora.projectsRecoveryRead().then(setRecovery).catch(() => undefined);
  }, [native]);

  // A sensible name ready to accept, not one the user must invent first.
  useEffect(() => {
    if (recent && !name) setName(nextUntitledName(recent.map((project) => project.name), t('home.untitled')));
    // Only when the list first arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recent]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (recent ?? []).filter((project) => !needle || project.name.toLowerCase().includes(needle) || project.path.toLowerCase().includes(needle));
  }, [recent, query]);

  // Searching, or removing a project, moves every card after it: FLIP slides
  // them to their new places so the eye can follow which is which.
  const cardsRef = useRef<HTMLUListElement>(null);
  useFlip(cardsRef, shown.map((project) => project.path).join('|'));

  const chosenShape = SHAPES.find((candidate) => candidate.id === shapeId) ?? SHAPES[0];
  const frame = frameFor(chosenShape, short);

  const create = async (): Promise<void> => {
    setCreating(true);
    try {
      await onCreate({ name: name.trim() || t('home.untitled'), folder, width: frame.width, height: frame.height, fps, kit: kitId === 'blank' ? undefined : kitId });
    } finally {
      setCreating(false);
    }
  };

  const forget = async (path: string): Promise<void> => {
    await window.filmora.projectsForget(path).catch(() => undefined);
    await refresh();
    void readStorage();
  };

  /*
    Lo que ocupan las copias, y cómo devolver lo que ya no sirve.

    Sólo aparece donde la aplicación guarda copias - el teléfono -, porque en
    el escritorio no hay ninguna: allí el proyecto apunta al fichero donde
    está. Y aparece con su cifra desde el principio en vez de detrás de un
    ajuste: son los megabytes de la memoria del aparato, y el usuario los paga
    tanto si se los enseñamos como si no.
  */
  const [storage, setStorage] = useState<StoredMediaUsage | null>(null);
  const [sweeping, setSweeping] = useState(false);

  const readStorage = useCallback(async () => {
    if (!canStoreMedia()) return;
    setStorage(await storedMediaUsage().catch(() => null));
  }, []);

  useEffect(() => {
    void readStorage();
  }, [readStorage]);

  const freeUp = useCallback(async (): Promise<void> => {
    setSweeping(true);
    try {
      // De los proyectos guardados, no del índice: la pregunta es qué ficheros
      // hay dentro de ellos. Y del trabajo sin guardar que se ofrece recuperar,
      // que es el que más fácil sería tirar por accidente.
      const projects = await window.filmora.projectsList().catch(() => []);
      const documents: string[] = [];
      for (const project of projects) {
        const opened = await window.filmora.projectsOpenRecent(project.path).catch(() => null);
        if (opened) documents.push(opened.contents);
      }
      if (recovery?.contents) documents.push(recovery.contents);

      const swept = await sweepUnreferenced(documents);
      notify(
        swept.refused
          ? t('store.sweptRefused')
          : swept.removed === 0
            ? t('store.sweptNothing')
            : t('store.swept', { size: megabytes(swept.bytes), count: swept.removed }),
        swept.refused ? 'warning' : swept.removed === 0 ? 'info' : 'success',
      );
      await readStorage();
    } finally {
      setSweeping(false);
    }
  }, [readStorage, recovery, t]);

  return (
    <main
      aria-label={t('home.region')}
      className="scf-home relative flex h-full overflow-hidden bg-panel-950"
      /* La fila del idioma quedaba justo bajo la barra de navegación de
         Android. El resplandor del fondo sigue llegando a los bordes: lo que
         se aparta es el contenido, no la pintura. */
      style={{
        paddingBottom: 'var(--safe-bottom)',
        paddingLeft: 'var(--safe-left)',
        paddingRight: 'var(--safe-right)',
      }}
    >
      {/* Slow light behind everything; still under reduced motion. */}
      <div aria-hidden className="scf-glow scf-glow-a pointer-events-none absolute -left-40 -top-40 h-[520px] w-[520px] rounded-full" />
      <div aria-hidden className="scf-glow scf-glow-b pointer-events-none absolute -bottom-48 right-[-120px] h-[600px] w-[600px] rounded-full" />

      <div className="scf-home-columns relative flex h-full w-full gap-8 px-10 py-9">
        {/* Start something */}
        <section className="scf-home-start flex w-[340px] shrink-0 flex-col gap-5">
          <header className="scf-rise flex items-center gap-3" style={stagger(0)}>
            <img src={LOGO_URL} alt="" className="h-11 w-11 rounded-panel shadow-lg shadow-black/40" draggable={false} />
            <div>
              <h1 className="font-display text-lg font-semibold tracking-wide text-slate-100">STOOK CREATOR FILMS</h1>
              <p className="text-xs text-slate-400">{t('home.tagline')}</p>
            </div>
          </header>

          <div className="scf-rise scf-surface space-y-3 rounded-panel p-4" style={stagger(1)}>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-100">
              <Sparkles size={15} className="text-accent-hover" />
              {t('home.newProject')}
            </h2>

            <label className="flex flex-col gap-1">
              <span className="field-label">{t('home.projectName')}</span>
              <input
                className="numeric-input text-sm"
                value={name}
                spellCheck={false}
                onChange={(event) => setName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && native && !creating) void create();
                }}
              />
            </label>

            <div className="flex flex-col gap-1">
              <span className="field-label">{t('home.shape')}</span>
              <div role="radiogroup" aria-label={t('home.shape')} className="grid grid-cols-4 gap-1.5">
                {SHAPES.map((shape) => {
                  const on = shape.id === shapeId;
                  // The shape itself, drawn: 34 px on its long side.
                  const scale = 34 / Math.max(shape.w, shape.h);
                  return (
                    <button
                      key={shape.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-testid={`home-shape-${shape.id}`}
                      title={shape.where}
                      onClick={() => setShapeId(shape.id)}
                      className={`press flex flex-col items-center gap-1 rounded-menu border px-1 pb-2 pt-2.5 text-center transition-colors ${
                        on ? 'border-accent/70 bg-accent/15 text-slate-100' : 'border-panel-700 bg-panel-900 text-slate-400 hover:border-panel-600 hover:text-slate-200'
                      }`}
                    >
                      <span className="flex h-9 items-center justify-center">
                        <span
                          aria-hidden
                          className={`block rounded-[3px] border-2 transition-colors ${on ? 'border-accent-hover bg-accent/25' : 'border-slate-500'}`}
                          style={{ width: shape.w * scale, height: shape.h * scale }}
                        />
                      </span>
                      <span className="text-2xs font-medium leading-tight">{t(shape.label)}</span>
                      <span className="text-[10px] tabular-nums leading-none text-slate-500">
                        {shape.w}:{shape.h}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="text-2xs text-slate-500" data-testid="home-shape-where">
                {chosenShape.where}
              </p>
            </div>

            <div className="grid grid-cols-[1fr_96px] gap-2">
              <label className="flex flex-col gap-1">
                <span className="field-label">{t('home.resolution')}</span>
                <select className="numeric-input" data-testid="home-quality" value={short} onChange={(event) => setShort(Number(event.target.value))}>
                  {QUALITIES.map((option) => {
                    const size = frameFor(chosenShape, option.short);
                    return (
                      <option key={option.short} value={option.short}>
                        {option.label} · {size.width}x{size.height}
                      </option>
                    );
                  })}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="field-label">{t('home.frameRate')}</span>
                <select className="numeric-input" value={fps} onChange={(event) => setFps(Number(event.target.value))}>
                  {RATES.map((rate) => (
                    <option key={rate} value={rate}>
                      {rate} fps
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="flex flex-col gap-1">
              <span className="field-label">{t('kit.heading')}</span>
              <div role="radiogroup" aria-label={t('kit.heading')} className="grid grid-cols-5 gap-1.5">
                {[{ id: 'blank', name: 'kit.blank', what: 'kit.blankWhat' } as const, ...STARTER_KITS].map((kit) => {
                  const on = kit.id === kitId;
                  return (
                    <button
                      key={kit.id}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      data-testid={`home-kit-${kit.id}`}
                      title={t(kit.what)}
                      onClick={() => setKitId(kit.id)}
                      className={`press rounded-menu border px-1 py-1.5 text-2xs font-medium leading-tight transition-colors ${
                        on ? 'border-accent/70 bg-accent/15 text-slate-100' : 'border-panel-700 bg-panel-900 text-slate-400 hover:border-panel-600 hover:text-slate-200'
                      }`}
                    >
                      {t(kit.name)}
                    </button>
                  );
                })}
              </div>
              <p className="text-2xs leading-relaxed text-slate-500" data-testid="home-kit-what">
                {t(kitId === 'blank' ? 'kit.hint' : (STARTER_KITS.find((kit) => kit.id === kitId)?.what ?? 'kit.hint'))}
              </p>
            </div>
            <div className="flex items-end gap-2">
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="field-label">{t('home.location')}</span>
                <input readOnly className="numeric-input truncate" value={folder ?? ''} placeholder={t('home.folderPlaceholder')} title={folder ?? ''} />
              </label>
              <button
                type="button"
                className="tool-button"
                disabled={!dialogos}
                title={t('home.changeHint')}
                onClick={() => void window.filmora.projectsChooseFolder().then((picked) => picked && setFolder(picked))}
              >
                <FolderPlus size={14} />
                {t('home.change')}
              </button>
            </div>

            <p className="text-2xs leading-relaxed text-slate-500">{t('home.createHint')}</p>
          </div>

          {native && <MyTemplates onOpen={onOpenTemplate} />}

          <label className="scf-rise mt-auto flex items-center gap-2 text-2xs text-slate-400" style={stagger(3)}>
            <Languages size={13} aria-hidden />
            <span>{t('prefs.language')}</span>
            <LanguageSelect className="w-40" />
          </label>

        </section>

        {/* Carry on */}
        <section className="scf-home-carry flex min-w-0 flex-1 flex-col">
          <div className="scf-home-actions scf-rise mb-6 flex gap-3" style={stagger(0)}>
            <button
              type="button"
              data-testid="home-create"
              className="scf-hero group flex h-[132px] min-w-0 flex-1 items-center gap-5 rounded-panel px-7 text-left text-accent-contrast"
              disabled={!native || creating}
              onClick={() => void create()}
            >
              <span aria-hidden className="grid h-14 w-14 shrink-0 place-items-center rounded-full bg-white/25 shadow-inner transition-transform duration-200 group-hover:scale-110">
                <Plus size={30} strokeWidth={2.6} />
              </span>
              <span className="min-w-0">
                <span className="block text-xl font-semibold">{creating ? t('home.creating') : t('home.create')}</span>
                <span data-testid="home-create-summary" className="mt-1 block truncate text-xs font-medium opacity-80">
                  {`${chosenShape.w}:${chosenShape.h} · ${frame.width}×${frame.height} · ${fps} fps · ${name.trim() || t('home.untitled')}`}
                </span>
              </span>
            </button>
            <button
              type="button"
              className="scf-surface scf-lift flex h-[132px] w-40 shrink-0 flex-col items-center justify-center gap-2.5 rounded-panel text-sm text-slate-200"
              onClick={onBlank}
            >
              <Film size={26} className="text-slate-300" />
              {t('home.blank')}
            </button>
            <button
              type="button"
              className="scf-surface scf-lift flex h-[132px] w-40 shrink-0 flex-col items-center justify-center gap-2.5 rounded-panel text-sm text-slate-200"
              /* Abrir un .scf ya no necesita proceso principal: lo abre el
                 selector del sistema, y el proyecto se queda dentro de la
                 aplicación. Lo que sí sigue sin existir en el teléfono es
                 elegir carpeta, que es el botón de arriba. */
              disabled={!native}
              onClick={onOpenDialog}
            >
              <FolderOpen size={26} className="text-slate-300" />
              {t('home.open')}
            </button>
          </div>
          {recovery && (
            <div
              data-testid="recovery-card"
              className="scf-rise scf-surface mb-4 flex items-center gap-3 rounded-panel border border-amber-500/30 bg-amber-500/5 px-4 py-3"
            >
              <LifeBuoy size={18} className="shrink-0 text-amber-400" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-slate-100">{t('home.recoveryTitle', { name: recovery.name })}</p>
                <p className="text-2xs text-slate-400">
                  {t('home.recoveryBody', { when: relativeTime(recovery.savedAt, Date.now(), language) })}
                </p>
              </div>
              <button
                type="button"
                className="tool-button shrink-0"
                title={t('home.discardHint')}
                onClick={() => {
                  setRecovery(null);
                  void window.filmora.projectsRecoveryClear().catch(() => undefined);
                }}
              >
                {t('home.discard')}
              </button>
              <button type="button" className="button-primary shrink-0" onClick={onRecover}>
                {t('home.recover')}
              </button>
            </div>
          )}
          <div className="scf-rise mb-4 flex h-11 items-center gap-4" style={stagger(1)}>
            <h2 className="flex shrink-0 items-center gap-2 text-sm font-semibold text-slate-100">
              <Clock size={15} className="text-slate-400" />
              {t('home.recent')}
              {recent && recent.length > 0 && <span className="rounded-full bg-panel-800 px-2 py-0.5 text-2xs text-slate-400">{recent.length}</span>}
            </h2>
            {/* Beside the title it filters, not at the far edge of the page. */}
            {recent && recent.length > 0 && (
              <label className="relative w-72">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  className="numeric-input pl-8"
                  placeholder={t('home.search')}
                  aria-label={t('home.search')}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            )}
          </div>

          {storage && storage.files > 0 && (
            <div
              className="scf-rise mb-3 flex items-center gap-3 rounded-menu border border-panel-700 bg-panel-800/60 px-3 py-2"
              style={stagger(1)}
              data-testid="home-storage"
            >
              <HardDrive size={14} className="shrink-0 text-slate-400" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs text-slate-200">
                  {t('store.title')} · {t('store.copies', { size: megabytes(storage.bytes), count: storage.files })}
                </p>
                <p className="truncate text-2xs text-slate-400" title={t('store.what')}>
                  {t('store.what')}
                </p>
              </div>
              <button
                type="button"
                className="tool-button h-control shrink-0"
                data-testid="home-storage-sweep"
                disabled={sweeping}
                onClick={() => void freeUp()}
              >
                {t('store.freeUp')}
              </button>
            </div>
          )}

          <div className="scf-home-recent min-h-0 flex-1 overflow-y-auto pr-1">
            {recent === null ? null : recent.length === 0 ? (
              // The whole area beside the new-project column, not a 256px box at
              // its top: on a 1080p screen that box left the rest of the page an
              // empty field under a lone heading.
              <div className="scf-rise scf-surface flex h-full min-h-64 flex-col items-center justify-center gap-2 rounded-panel text-center" style={stagger(2)}>
                <span aria-hidden className="mb-1 grid h-12 w-12 place-items-center rounded-lg border border-panel-700 bg-panel-800 text-slate-400">
                  <Film size={22} />
                </span>
                <p className="text-sm font-semibold text-slate-200">{t('home.noRecent')}</p>
                <p className="max-w-sm text-2xs leading-relaxed text-slate-400">{t('home.noRecentHint')}</p>
              </div>
            ) : shown.length === 0 ? (
              <p className="px-1 py-8 text-center text-xs text-slate-400">{t('home.noMatch', { query })}</p>
            ) : (
              // Columns of at least 260px across the whole width, as many as fit: large thumbnails, as CapCut's.
              <ul ref={cardsRef} className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-4 pb-4">
                {shown.map((project, index) => (
                  <li key={project.path} data-flip-key={project.path} className="scf-rise group relative" style={stagger(index + 2)}>
                    <button
                      type="button"
                      aria-label={t('home.openCard', { name: project.name })}
                      title={project.exists ? project.path : t('home.notFoundPath', { path: project.path })}
                      disabled={!project.exists}
                      onClick={() => onOpenRecent(project.path)}
                      className="scf-card flex w-full flex-col overflow-hidden rounded-menu text-left disabled:cursor-not-allowed"
                    >
                      <div className="relative aspect-video w-full overflow-hidden bg-panel-950">
                        {project.thumbnailUrl ? (
                          <img
                            src={project.thumbnailUrl}
                            alt=""
                            className="scf-thumb h-full w-full object-cover"
                            draggable={false}
                            // Faded in when it actually decodes, so a card does
                            // not flash from empty to picture. The ref covers an
                            // image that was already in cache, whose load event
                            // fired before React ever saw it.
                            ref={(image) => {
                              if (image?.complete && image.naturalWidth > 0) image.setAttribute('data-loaded', 'true');
                            }}
                            onLoad={(event) => event.currentTarget.setAttribute('data-loaded', 'true')}
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            <Film size={26} className="text-slate-700" />
                          </div>
                        )}
                        {!project.exists && (
                          <span className="absolute inset-x-0 bottom-0 bg-red-950/85 px-2 py-1 text-center text-2xs text-red-200">{t('home.fileNotFound')}</span>
                        )}
                      </div>
                      <div className="space-y-0.5 px-3 py-2.5">
                        <p className="truncate text-sm font-medium text-slate-100">{project.name}</p>
                        <p className="truncate text-2xs text-slate-400">
                          {project.width > 0 ? `${project.width}×${project.height}` : t('home.empty')}
                          {project.fps > 0 ? ` · ${project.fps} fps` : ''} · {formatLength(project.durationFrames, project.fps)}
                          {project.clipCount > 0
                            ? ` · ${t(project.clipCount === 1 ? 'home.oneClip' : 'home.clips', { count: project.clipCount })}`
                            : ''}
                        </p>
                        <p className="text-2xs text-slate-400">{relativeTime(project.lastOpened, Date.now(), language)}</p>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={t('home.removeCard', { name: project.name })}
                      title={t('home.removeHint')}
                      className="home-card-remove absolute right-2 top-2 flex h-7 w-7 items-center justify-center rounded-full bg-black/60 text-slate-300 opacity-0 backdrop-blur transition-opacity duration-150 hover:text-white focus-visible:opacity-100 group-hover:opacity-100"
                      onClick={() => void forget(project.path)}
                    >
                      <X size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

export default Home;
