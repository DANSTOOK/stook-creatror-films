import { app, ipcMain, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { IPC, type StreamSettings, type StreamStatus } from '@shared/types/ipc';
import { StreamPipe } from './StreamPipe';
import { allowPath } from '../ipc/fileSystem';

/**
 * Going live, from the page.
 *
 * The page composites the scene and records it; this side owns the one
 * ffmpeg that sends it on. Four messages and one event: start, write a
 * piece, stop, ask where a recording would go - and a status that says how
 * long it has been live, what it is sending and what it has dropped.
 *
 * The stream key never comes back out. It goes in with `start`, is used to
 * build the address, and is taken out of anything that could be read later
 * (StreamPipe.hideKey) - a key in a log file is a key somebody else can use.
 */
export function registerLiveHandlers(getWindow: () => BrowserWindow | null): StreamPipe {
  const send = (channel: string, payload: unknown): void => {
    const window = getWindow();
    if (window && !window.isDestroyed()) window.webContents.send(channel, payload);
  };

  const pipe = new StreamPipe((status: StreamStatus) => send(IPC.liveStatus, status));

  ipcMain.handle(IPC.liveStart, async (_event, settings: StreamSettings) => {
    const made = await pipe.start(settings);
    if (settings.recordPath) allowPath(settings.recordPath);
    return made;
  });

  ipcMain.handle(IPC.liveWrite, (_event, chunk: ArrayBuffer) => {
    pipe.write(Buffer.from(chunk));
  });

  ipcMain.handle(IPC.liveStop, async () => {
    await pipe.stop();
  });

  /** Where a kept copy of a stream goes, beside the app's other recordings. */
  ipcMain.handle(IPC.liveRecordPath, (_event, name: string) => {
    const safe = String(name).replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 60) || 'live';
    return join(app.getPath('videos'), 'STOOK CREATOR FILMS', `${safe}.mp4`);
  });

  return pipe;
}
