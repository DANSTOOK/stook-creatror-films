import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type {
  ExportProgress,
  ExportSettings,
  GpuReport,
  HardwareEncoder,
} from '@shared/types';
import type { PhotoSearchReply } from '@shared/types/ipc';
import {
  IPC,
  type FilmoraApi,
  type MediaProbe,
  type AppMenuEntry,
  type CaptionEngineStatus,
  type CaptionModelProgress,
  type CaptionProgressEvent,
  type CaptionTranscribeResult,
  type StreamStatus,
  type TtsEngineStatus,
  type TtsVoiceProgress,
  type TtsProgressEvent,
  type TtsResult,
  type MatteEngineStatus,
  type MatteModelProgress,
  type MattePartial,
  type MatteProgressEvent,
  type MenuCommand,
  type PickedFile,
  type ProjectBackup,
  type ProjectRecovery,
  type ProxyProgressEvent,
  type ProxyUsage,
  type RecentProject,
  type YouTubeProgressEvent,
  type YouTubeStatus,
  type YouTubeUploadResult,
} from '@shared/types/ipc';

/**
 * The only bridge between the renderer and Node.
 *
 * `contextIsolation` is on and `nodeIntegration` off, so the renderer can only
 * reach the file system through the handlers enumerated here.
 */
const api: FilmoraApi = {
  // There is a main process behind this one. The Android bridge says false.
  native: true,
  openMedia: () => ipcRenderer.invoke(IPC.openMedia) as Promise<PickedFile[]>,
  openMediaFolder: () => ipcRenderer.invoke(IPC.openMediaFolder) as Promise<PickedFile[]>,
  // Paths are derived HERE, from the File objects themselves: getPathForFile
  // only knows the path of a file the OS handed over and returns '' for one
  // constructed in JavaScript, so page code cannot talk its way into a path.
  mediaUrl: (path) => ipcRenderer.invoke(IPC.mediaUrl, path) as Promise<string>,
  extractAudio: (path) => ipcRenderer.invoke(IPC.extractAudio, path) as Promise<string | null>,
  detectSilences: (path, request) => ipcRenderer.invoke(IPC.detectSilences, path, request) as Promise<Array<{ start: number; end: number }>>,
  detectScenes: (path, request) => ipcRenderer.invoke(IPC.detectScenes, path, request) as Promise<number[]>,
  detectBeats: (path, fromSeconds, toSeconds) => ipcRenderer.invoke(IPC.detectBeats, path, fromSeconds, toSeconds) as Promise<{ bpm: number; beats: number[]; downbeats: number[] }>,
  saveSticker: (id, png) => ipcRenderer.invoke(IPC.saveSticker, id, png) as Promise<string>,
  photosSearch: (query, page) => ipcRenderer.invoke(IPC.photosSearch, query, page) as Promise<PhotoSearchReply>,
  photosFetch: (url) => ipcRenderer.invoke(IPC.photosFetch, url) as Promise<ArrayBuffer | null>,
  animSaveLottie: (name, json) => ipcRenderer.invoke(IPC.animSaveLottie, name, json) as Promise<string | null>,
  animOpenLottie: () => ipcRenderer.invoke(IPC.animOpenLottie) as Promise<{ name: string; json: string } | null>,
  saveSound: (id, wav) => ipcRenderer.invoke(IPC.saveSound, id, wav) as Promise<string>,
  findSound: (id) => ipcRenderer.invoke(IPC.findSound, id) as Promise<string | null>,
  saveStill: (id, png) => ipcRenderer.invoke(IPC.saveStill, id, png) as Promise<string>,
  trackObject: (path, request) => ipcRenderer.invoke(IPC.trackObject, path, request) as Promise<Array<{ t: number; x: number; y: number; score: number; scale: number; angle: number }>>,
  registerDroppedFiles: (files) =>
    ipcRenderer.invoke(
      IPC.registerDroppedFiles,
      files.map((file) => webUtils.getPathForFile(file)).filter((path) => path !== ''),
    ) as Promise<PickedFile[]>,
  // A dropped folder is a File too, and getPathForFile gives its path the
  // same way - only for one the OS handed over.
  registerDroppedFolders: (folders) =>
    ipcRenderer.invoke(
      IPC.registerDroppedFolders,
      folders.map((folder) => webUtils.getPathForFile(folder)).filter((path) => path !== ''),
    ) as Promise<PickedFile[]>,
  projectsList: () => ipcRenderer.invoke(IPC.projectsList) as Promise<RecentProject[]>,
  projectsOpenRecent: (path) =>
    ipcRenderer.invoke(IPC.projectsOpenRecent, path) as Promise<{ path: string; contents: string } | null>,
  projectsForget: (path) => ipcRenderer.invoke(IPC.projectsForget, path) as Promise<void>,
  projectsRename: (path, name) => ipcRenderer.invoke(IPC.projectsRename, path, name) as Promise<{ path: string; name: string }>,
  projectsDefaultFolder: () => ipcRenderer.invoke(IPC.projectsDefaultFolder) as Promise<string>,
  projectsChooseFolder: () => ipcRenderer.invoke(IPC.projectsChooseFolder) as Promise<string | null>,
  projectsCreate: (folder, name, contents) =>
    ipcRenderer.invoke(IPC.projectsCreate, folder, name, contents) as Promise<string>,
  projectsSave: (path, contents) => ipcRenderer.invoke(IPC.projectsSave, path, contents) as Promise<string>,
  projectsRecord: (project, thumbnail) => ipcRenderer.invoke(IPC.projectsRecord, project, thumbnail) as Promise<void>,
  documentState: (state) => ipcRenderer.send(IPC.documentState, state),
  automated: process.env.SCF_BACKGROUND === '1' && process.env.SCF_TOUR !== '1',
  clipboardWrite: (text) => ipcRenderer.invoke(IPC.clipboardWrite, text) as Promise<void>,
  templatesList: () => ipcRenderer.invoke(IPC.templatesList) as Promise<import('@shared/types/ipc').ProjectTemplate[]>,
  cloudBackupState: () => ipcRenderer.invoke(IPC.cloudBackupState) as Promise<import('@shared/types/ipc').CloudBackupState>,
  cloudBackupChoose: () => ipcRenderer.invoke(IPC.cloudBackupChoose) as Promise<import('@shared/types/ipc').CloudBackupState>,
  cloudBackupSet: (folder) => ipcRenderer.invoke(IPC.cloudBackupSet, folder) as Promise<import('@shared/types/ipc').CloudBackupState>,
  cloudBackupNow: (path) => ipcRenderer.invoke(IPC.cloudBackupNow, path) as Promise<import('@shared/types/ipc').CloudBackupState>,
  cloudBackupOpen: () => ipcRenderer.invoke(IPC.cloudBackupOpen) as Promise<void>,
  logWrite: (entry) => ipcRenderer.send(IPC.logWrite, entry),
  logState: () => ipcRenderer.invoke(IPC.logState) as Promise<import('@shared/types/ipc').LogState>,
  logReport: () => ipcRenderer.invoke(IPC.logReport) as Promise<string>,
  logOpen: () => ipcRenderer.invoke(IPC.logOpen) as Promise<void>,
  templateSave: (name, documentJson) => ipcRenderer.invoke(IPC.templateSave, name, documentJson) as Promise<string>,
  templateRead: (id) => ipcRenderer.invoke(IPC.templateRead, id) as Promise<string>,
  templateDelete: (id) => ipcRenderer.invoke(IPC.templateDelete, id) as Promise<void>,
  setAppearance: (theme, resolved) => ipcRenderer.invoke(IPC.setAppearance, theme, resolved) as Promise<'dark' | 'light'>,
  onSaveBeforeClose(listener) {
    const handler = (): void => listener();
    ipcRenderer.on(IPC.saveBeforeClose, handler);
    return () => {
      ipcRenderer.off(IPC.saveBeforeClose, handler);
    };
  },
  closeAfterSave: () => ipcRenderer.invoke(IPC.closeAfterSave) as Promise<void>,
  menuState: (state) => ipcRenderer.send(IPC.menuState, state),
  onMenuCommand(listener) {
    const handler = (_event: unknown, command: MenuCommand): void => listener(command);
    ipcRenderer.on(IPC.menuCommand, handler);
    return () => {
      ipcRenderer.off(IPC.menuCommand, handler);
    };
  },
  editText: (operation) => ipcRenderer.send(IPC.editText, operation),
  appMenuModel: () => ipcRenderer.invoke(IPC.appMenuModel) as Promise<AppMenuEntry[]>,
  appMenuInvoke: (id) => ipcRenderer.send(IPC.appMenuInvoke, id),
  setWindowFullScreen: (on) => ipcRenderer.send(IPC.windowFullScreen, on),
  focusPanelWindow: (panel) => ipcRenderer.send(IPC.focusPanelWindow, panel),
  // Passed on the command line by the main process (index.ts), so it is known
  // before the first paint without a round trip.
  systemReducedMotion: process.argv.includes('--scf-reduced-motion'),
  openProject: () =>
    ipcRenderer.invoke(IPC.openProject) as Promise<{ path: string; contents: string } | null>,
  openLut: () =>
    ipcRenderer.invoke(IPC.openLut) as Promise<{ path: string; contents: string } | null>,
  saveProjectAs: (contents, suggestedName) =>
    ipcRenderer.invoke(IPC.saveProjectAs, contents, suggestedName) as Promise<string | null>,
  projectsBackups: (path) => ipcRenderer.invoke(IPC.projectsBackups, path) as Promise<ProjectBackup[]>,
  projectsBackupRead: (file) => ipcRenderer.invoke(IPC.projectsBackupRead, file) as Promise<string | null>,
  projectsRecoveryWrite: (snapshot) => ipcRenderer.invoke(IPC.projectsRecoveryWrite, snapshot) as Promise<void>,
  projectsRecoveryRead: () => ipcRenderer.invoke(IPC.projectsRecoveryRead) as Promise<ProjectRecovery | null>,
  projectsRecoveryClear: () => ipcRenderer.invoke(IPC.projectsRecoveryClear) as Promise<void>,
  proxiesFind: (path) => ipcRenderer.invoke(IPC.proxiesFind, path) as Promise<string | null>,
  proxiesBuild: (path, width, height, seconds) =>
    ipcRenderer.invoke(IPC.proxiesBuild, path, width, height, seconds) as Promise<string | null>,
  proxiesCancel: () => ipcRenderer.invoke(IPC.proxiesCancel) as Promise<void>,
  playableCopy: (path, mode, seconds) => ipcRenderer.invoke(IPC.playableCopy, path, mode, seconds) as Promise<string | null>,
  onPlayableProgress(listener) {
    const handler = (_event: unknown, progress: ProxyProgressEvent): void => listener(progress);
    ipcRenderer.on(IPC.playableProgress, handler);
    return () => {
      ipcRenderer.off(IPC.playableProgress, handler);
    };
  },
  proxiesClear: () => ipcRenderer.invoke(IPC.proxiesClear) as Promise<ProxyUsage>,
  proxiesUsage: () => ipcRenderer.invoke(IPC.proxiesUsage) as Promise<ProxyUsage>,

  onProxyProgress(listener) {
    const handler = (_event: unknown, progress: ProxyProgressEvent): void => listener(progress);
    ipcRenderer.on(IPC.proxiesProgress, handler);
    return () => {
      ipcRenderer.off(IPC.proxiesProgress, handler);
    };
  },
  contentPeaks: (path, seconds) => ipcRenderer.invoke(IPC.contentPeaks, path, seconds) as Promise<string | null>,
  contentThumbs: (path, kind, seconds, quick) =>
    ipcRenderer.invoke(IPC.contentThumbs, path, kind, seconds, quick === true) as Promise<string | null>,
  videoFrameTimes: (path) =>
    ipcRenderer.invoke(IPC.videoFrameTimes, path) as Promise<{ times: number[]; startSeconds: number } | null>,
  relinkPick: (name, oldPath, kind) => ipcRenderer.invoke(IPC.relinkPick, name, oldPath, kind) as Promise<string | null>,
  relinkFind: (folder, names) =>
    ipcRenderer.invoke(IPC.relinkFind, folder, names) as Promise<{ name: string; path: string }[]>,
  relinkApply: (url, path) => ipcRenderer.invoke(IPC.relinkApply, url, path) as Promise<string>,
  chooseExportFolder: () => ipcRenderer.invoke(IPC.chooseExportFolder) as Promise<string | null>,
  resolveExportTarget: (folder, name, format) =>
    ipcRenderer.invoke(IPC.resolveExportTarget, folder, name, format) as Promise<{ path: string; exists: boolean; inUse: boolean }>,
  defaultExportFolder: () => ipcRenderer.invoke(IPC.defaultExportFolder) as Promise<string>,
  chooseThumbnail: () => ipcRenderer.invoke(IPC.chooseThumbnail) as Promise<string | null>,
  writeThumbnail: (png) => ipcRenderer.invoke(IPC.writeThumbnail, png) as Promise<string>,
  chooseExportPath: (format) =>
    ipcRenderer.invoke(IPC.chooseExportPath, format) as Promise<string | null>,

  readFile: (path) => ipcRenderer.invoke(IPC.readFile, path) as Promise<ArrayBuffer>,
  readTextFile: (path) => ipcRenderer.invoke(IPC.readTextFile, path) as Promise<string>,
  writeTextFile: (path, contents) =>
    ipcRenderer.invoke(IPC.writeTextFile, path, contents) as Promise<void>,

  probeMedia: (path) => ipcRenderer.invoke(IPC.probeMedia, path) as Promise<MediaProbe>,
  detectEncoders: () => ipcRenderer.invoke(IPC.detectEncoders) as Promise<HardwareEncoder[]>,
  gpuReport: () => ipcRenderer.invoke(IPC.gpuReport) as Promise<GpuReport>,
  setGpuPreference: (preference) => ipcRenderer.invoke(IPC.setGpuPreference, preference),
  relaunch: () => ipcRenderer.invoke(IPC.relaunch),

  writeExportAudio: (wav) => ipcRenderer.invoke(IPC.writeExportAudio, wav) as Promise<string>,
  exportAudioOpen: () => ipcRenderer.invoke(IPC.exportAudioOpen) as Promise<string>,
  exportAudioAppend: (path, samples) => ipcRenderer.invoke(IPC.exportAudioAppend, path, samples) as Promise<void>,
  exportAudioClose: (path, discard) => ipcRenderer.invoke(IPC.exportAudioClose, path, discard) as Promise<void>,
  exportTempVideo: () => ipcRenderer.invoke(IPC.exportTempVideo) as Promise<string>,
  denoiseAudio: (path, strength, enhance) => ipcRenderer.invoke(IPC.denoiseAudio, path, strength, enhance === true) as Promise<string>,
  stabilizeVideo: (path, strength, durationSeconds, retarget) => ipcRenderer.invoke(IPC.stabilizeVideo, path, strength, durationSeconds, retarget) as Promise<string>,
  onStabilizeProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, progress: { path: string; fraction: number }) => listener(progress);
    ipcRenderer.on(IPC.stabilizeProgress, handler);
    return () => ipcRenderer.removeListener(IPC.stabilizeProgress, handler);
  },
  saveRecording: (name, webm) => ipcRenderer.invoke(IPC.saveRecording, name, webm) as Promise<string>,
  captureSources: () => ipcRenderer.invoke(IPC.captureSources) as Promise<Array<{ id: string; name: string; kind: 'screen' | 'window'; thumbnail: string }>>,
  saveScreenRecording: (name, webm) => ipcRenderer.invoke(IPC.saveScreenRecording, name, webm) as Promise<string>,
  compoundTarget: () => ipcRenderer.invoke(IPC.compoundTarget) as Promise<string>,
  alignBySound: (paths) => ipcRenderer.invoke(IPC.alignBySound, paths) as Promise<({ seconds: number; confidence: number } | null)[]>,
  captureStopShortcut: (on) => ipcRenderer.invoke(IPC.captureStopShortcut, on) as Promise<boolean>,
  onCaptureStop(listener) {
    const handler = (): void => listener();
    ipcRenderer.on(IPC.captureStopPressed, handler);
    return () => {
      ipcRenderer.off(IPC.captureStopPressed, handler);
    };
  },
  exportDeliver: (folder, name, kind, source, options) => ipcRenderer.invoke(IPC.exportDeliver, folder, name, kind, source, options) as Promise<string>,
  exportStart: (settings: ExportSettings) => ipcRenderer.invoke(IPC.exportStart, settings),
  exportFrame: (jobId, rgba) => ipcRenderer.invoke(IPC.exportFrame, jobId, rgba),
  exportFinish: (jobId) => ipcRenderer.invoke(IPC.exportFinish, jobId),
  exportCancel: (jobId) => ipcRenderer.invoke(IPC.exportCancel, jobId),
  showExportInFolder: (path) => ipcRenderer.invoke(IPC.exportShowInFolder, path) as Promise<void>,
  playExport: (path) => ipcRenderer.invoke(IPC.exportPlay, path) as Promise<void>,

  onExportProgress(listener) {
    const handler = (_event: unknown, progress: ExportProgress): void => listener(progress);
    ipcRenderer.on(IPC.exportProgress, handler);
    return () => {
      ipcRenderer.off(IPC.exportProgress, handler);
    };
  },

  youtubeStatus: () => ipcRenderer.invoke(IPC.youtubeStatus) as Promise<YouTubeStatus>,
  youtubeConfigure: (clientId, clientSecret) =>
    ipcRenderer.invoke(IPC.youtubeConfigure, clientId, clientSecret) as Promise<YouTubeStatus>,
  youtubeForgetClient: () => ipcRenderer.invoke(IPC.youtubeForgetClient) as Promise<YouTubeStatus>,
  youtubeSignIn: () => ipcRenderer.invoke(IPC.youtubeSignIn) as Promise<YouTubeStatus>,
  youtubeCancelSignIn: () => ipcRenderer.invoke(IPC.youtubeCancelSignIn) as Promise<void>,
  youtubeSignOut: () => ipcRenderer.invoke(IPC.youtubeSignOut) as Promise<YouTubeStatus>,
  youtubeUpload: (path, meta) => ipcRenderer.invoke(IPC.youtubeUpload, path, meta) as Promise<YouTubeUploadResult>,
  youtubeCancelUpload: () => ipcRenderer.invoke(IPC.youtubeCancelUpload) as Promise<void>,
  onYouTubeProgress(listener) {
    const handler = (_event: unknown, progress: YouTubeProgressEvent): void => listener(progress);
    ipcRenderer.on(IPC.youtubeProgress, handler);
    return () => {
      ipcRenderer.off(IPC.youtubeProgress, handler);
    };
  },
  youtubeOpenStudio: (path) => ipcRenderer.invoke(IPC.youtubeOpenStudio, path) as Promise<void>,

  captionsStatus: () => ipcRenderer.invoke(IPC.captionsStatus) as Promise<CaptionEngineStatus>,
  captionsModelDownload: (id) => ipcRenderer.invoke(IPC.captionsModelDownload, id) as Promise<CaptionEngineStatus>,
  captionsModelCancel: (id) => ipcRenderer.invoke(IPC.captionsModelCancel, id) as Promise<void>,
  captionsModelImport: () => ipcRenderer.invoke(IPC.captionsModelImport) as Promise<CaptionEngineStatus | null>,
  captionsModelDelete: (id) => ipcRenderer.invoke(IPC.captionsModelDelete, id) as Promise<CaptionEngineStatus>,
  onCaptionModelProgress(listener) {
    const handler = (_event: unknown, progress: CaptionModelProgress): void => listener(progress);
    ipcRenderer.on(IPC.captionsModelProgress, handler);
    return () => {
      ipcRenderer.off(IPC.captionsModelProgress, handler);
    };
  },
  captionsAudioOpen: () => ipcRenderer.invoke(IPC.captionsAudioOpen) as Promise<string>,
  captionsAudioAppend: (jobId, samples) => ipcRenderer.invoke(IPC.captionsAudioAppend, jobId, samples) as Promise<void>,
  captionsAudioClose: (jobId) => ipcRenderer.invoke(IPC.captionsAudioClose, jobId) as Promise<void>,
  captionsTranscribe: (jobId, request) => ipcRenderer.invoke(IPC.captionsTranscribe, jobId, request) as Promise<CaptionTranscribeResult>,
  captionsCancel: (jobId) => ipcRenderer.invoke(IPC.captionsCancel, jobId) as Promise<void>,
  onCaptionProgress(listener) {
    const handler = (_event: unknown, progress: CaptionProgressEvent): void => listener(progress);
    ipcRenderer.on(IPC.captionsProgress, handler);
    return () => {
      ipcRenderer.off(IPC.captionsProgress, handler);
    };
  },
  captionsOpenFile: () => ipcRenderer.invoke(IPC.captionsOpenFile) as Promise<{ path: string; contents: string } | null>,
  captionsSaveFile: (suggestedName, srt, vtt) => ipcRenderer.invoke(IPC.captionsSaveFile, suggestedName, srt, vtt) as Promise<string | null>,
  captionsWriteSidecar: (videoPath, format, contents, tag) => ipcRenderer.invoke(IPC.captionsWriteSidecar, videoPath, format, contents, tag) as Promise<string>,
  captionsWriteTemp: (srt) => ipcRenderer.invoke(IPC.captionsWriteTemp, srt) as Promise<string>,

  // Going live. The key goes one way only: in with the settings, never back.
  liveStart: (settings) => ipcRenderer.invoke(IPC.liveStart, settings) as Promise<{ encoder: string }>,
  liveWrite: (chunk) => ipcRenderer.invoke(IPC.liveWrite, chunk) as Promise<void>,
  liveStop: () => ipcRenderer.invoke(IPC.liveStop) as Promise<void>,
  liveRecordPath: (name) => ipcRenderer.invoke(IPC.liveRecordPath, name) as Promise<string>,
  onLiveStatus(listener) {
    const handler = (_event: unknown, status: StreamStatus): void => listener(status);
    ipcRenderer.on(IPC.liveStatus, handler);
    return () => {
      ipcRenderer.off(IPC.liveStatus, handler);
    };
  },

  ttsStatus: () => ipcRenderer.invoke(IPC.ttsStatus) as Promise<TtsEngineStatus>,
  ttsVoiceDownload: (id) => ipcRenderer.invoke(IPC.ttsVoiceDownload, id) as Promise<TtsEngineStatus>,
  ttsVoiceCancel: (id) => ipcRenderer.invoke(IPC.ttsVoiceCancel, id) as Promise<void>,
  ttsVoiceDelete: (id) => ipcRenderer.invoke(IPC.ttsVoiceDelete, id) as Promise<TtsEngineStatus>,
  onTtsVoiceProgress(listener) {
    const handler = (_event: unknown, progress: TtsVoiceProgress): void => listener(progress);
    ipcRenderer.on(IPC.ttsVoiceProgress, handler);
    return () => {
      ipcRenderer.off(IPC.ttsVoiceProgress, handler);
    };
  },
  ttsPreview: (request) => ipcRenderer.invoke(IPC.ttsPreview, request) as Promise<string>,
  ttsGenerate: (jobId, request) => ipcRenderer.invoke(IPC.ttsGenerate, jobId, request) as Promise<TtsResult>,
  ttsCancel: (jobId) => ipcRenderer.invoke(IPC.ttsCancel, jobId) as Promise<void>,
  // The key goes one way only. Nothing sends it back to the page: the status
  // it gets says whether there is one and what it can speak, never its value.
  ttsAzureSave: (key, region) => ipcRenderer.invoke(IPC.ttsAzureSave, key, region) as Promise<TtsEngineStatus>,
  ttsAzureForget: () => ipcRenderer.invoke(IPC.ttsAzureForget) as Promise<TtsEngineStatus>,
  ttsAzureCheck: () => ipcRenderer.invoke(IPC.ttsAzureCheck) as Promise<TtsEngineStatus>,
  onTtsProgress(listener) {
    const handler = (_event: unknown, progress: TtsProgressEvent): void => listener(progress);
    ipcRenderer.on(IPC.ttsProgress, handler);
    return () => {
      ipcRenderer.off(IPC.ttsProgress, handler);
    };
  },

  mattesStatus: () => ipcRenderer.invoke(IPC.mattesStatus) as Promise<MatteEngineStatus>,
  mattesModelDownload: (id) => ipcRenderer.invoke(IPC.mattesModelDownload, id) as Promise<MatteEngineStatus>,
  mattesModelCancel: (id) => ipcRenderer.invoke(IPC.mattesModelCancel, id) as Promise<void>,
  onMatteModelProgress(listener) {
    const handler = (_event: unknown, progress: MatteModelProgress): void => listener(progress);
    ipcRenderer.on(IPC.mattesModelProgress, handler);
    return () => {
      ipcRenderer.off(IPC.mattesModelProgress, handler);
    };
  },
  mattesFind: (path, model) => ipcRenderer.invoke(IPC.mattesFind, path, model) as Promise<string | null>,
  mattesBuild: (request) => ipcRenderer.invoke(IPC.mattesBuild, request) as Promise<string | null>,
  mattesCancel: (path, model) => ipcRenderer.invoke(IPC.mattesCancel, path, model) as Promise<void>,
  mattesDelete: (path, model) => ipcRenderer.invoke(IPC.mattesDelete, path, model) as Promise<void>,
  onMatteProgress(listener) {
    const handler = (_event: unknown, progress: MatteProgressEvent): void => listener(progress);
    ipcRenderer.on(IPC.mattesProgress, handler);
    return () => {
      ipcRenderer.off(IPC.mattesProgress, handler);
    };
  },
  mattesPartial: (url, from) => ipcRenderer.invoke(IPC.mattesPartial, url, from) as Promise<MattePartial | null>,
  mattesModelDelete: (id) => ipcRenderer.invoke(IPC.mattesModelDelete, id) as Promise<MatteEngineStatus>,
  mattesClearCache: () => ipcRenderer.invoke(IPC.mattesClearCache) as Promise<MatteEngineStatus>,
};

contextBridge.exposeInMainWorld('filmora', api);
