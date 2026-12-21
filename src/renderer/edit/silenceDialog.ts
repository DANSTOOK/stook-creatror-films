import { create } from 'zustand';

/**
 * Whether the "Remove silences" dialog is open, and what it is working on:
 * one clip, or the whole timeline.
 *
 * The clip pass is opened from a clip's context menu on the timeline and from
 * the inspector's Audio tab; the timeline pass from Timeline > Remove
 * silences. The clip is kept while the dialog plays its exit, so it does not
 * empty as it goes.
 */
export type SilenceScope = 'clip' | 'timeline';

interface SilenceDialogState {
  open: boolean;
  scope: SilenceScope;
  clipId: string | null;
  show(clipId: string): void;
  /** The whole timeline: every track at once, as Resolve's Ripple Delete Silence. */
  showTimeline(): void;
  close(): void;
}

export const useSilenceDialogStore = create<SilenceDialogState>((set) => ({
  open: false,
  scope: 'clip',
  clipId: null,
  show(clipId) {
    set({ open: true, scope: 'clip', clipId });
  },
  showTimeline() {
    set({ open: true, scope: 'timeline', clipId: null });
  },
  close() {
    set({ open: false });
  },
}));
