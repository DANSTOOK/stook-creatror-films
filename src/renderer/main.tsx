import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { AudioStream } from './audio/AudioStream';
import { renderTimelineAudio, streamTimelineAudio } from './audio/renderMix';
import { useHistoryStore } from './store/useHistoryStore';
import { useDrawStore } from '@renderer/animation/drawStore';
import { useExportQueue } from './export/queue';
import { captureErrors } from './diagnostics/appLog';

// Before anything else runs: what goes wrong from here on is written down (main/logging).
captureErrors();
import { useProjectStore } from './store/useProjectStore';
import { useMediaStore } from './store/useMediaStore';
import { getAudioEngine } from './audio/AudioEngine';
import { getActiveFrameRenderer } from './engine/FrameRenderer';
import './index.css';
import { installMotionEnvironment } from './motion/environment';
import { installTheme } from './theme/theme';
import { installKeyRemap } from './keys/remap';
import { ghostCount, prepareGhosts } from './motion/ghost';
import { zoomStats } from './components/Timeline/zoomMotion';
import { windowSizeClass } from '@renderer/layout/layoutSizes';
import { timelineRowOf } from './components/Timeline/TimelineCanvas';
import { useCaptionJob } from './captions/captionJob';
import { useCaptionModels } from './captions/captionModels';
import { checkCue, isWeak, rulesFor } from './captions/rules';
import { captionCues } from './captions/captionClips';
import { captionWordLayout } from './captions/captionRender';
import { glossarySuggestions } from './captions/glossary';
import { parseSubtitles, writeSrt, writeVtt } from './captions/subtitleFiles';
import { TITLE_TEMPLATES } from './text/templates';

// Reduced motion, playing and exporting, as attributes on <html> for the CSS
// to read - set before the first render so nothing animates it should not.
// First of all the key handlers: a key of one's own is turned into the editor's before any of them sees it.
installKeyRemap();
installMotionEnvironment();
installTheme();
prepareGhosts();
// The motion test counts exits still on screen.
(window as { __scfMotion?: object }).__scfMotion = { ghostCount, zoomStats };

// For the interface tests, which check what an interaction did to the project
// (how many clips, where a cut landed) rather than guessing from pixels. The
// page already owns this state; naming it adds no access.
(window as { __scfStore?: typeof useProjectStore }).__scfStore = useProjectStore;
// Where a track's row is on the timeline: rows are of two heights (picture
// tracks taller), so the tests ask the layout rather than count rows.
(window as { __scfTimelineRow?: typeof timelineRowOf }).__scfTimelineRow = timelineRowOf;
// The stress test storms undo and redo and has to stop exactly where it began,
// which only the history itself can say.
(window as { __scfHistory?: typeof useHistoryStore }).__scfHistory = useHistoryStore;
// The brush in hand: its width, colour and which layer it draws on. The
// animation test presses the brush’s keys and reads what they did.
(window as { __scfDraw?: typeof useDrawStore }).__scfDraw = useDrawStore;
// Waveforms and filmstrips arrive from the main process; the probes wait for them.
(window as { __scfMediaStore?: typeof useMediaStore }).__scfMediaStore = useMediaStore;
// The render queue's jobs, for its test.
(window as { __scfExportQueue?: typeof useExportQueue }).__scfExportQueue = useExportQueue;
// La clase de ventana por sus dos lados - la cuenta de Android, no una
// inventada aquí. La batería de la tableta la pregunta con el tamaño real de
// la ventana en vez de fiarse de una etiqueta: lo que se quiere comprobar es
// que a 768 de ancho el editor se cree una tableta y no un teléfono.
(window as { __scfSizeClass?: typeof windowSizeClass }).__scfSizeClass = windowSizeClass;
// The mixer's meters read the engine; the probes count how often, and when.
(window as { __scfAudioEngine?: typeof getAudioEngine }).__scfAudioEngine = getAudioEngine;

// Which file the preview is drawing from: with proxies on it is the small
// stand-in, and the interface tests check exactly that - and that an export
// still reads the original.
(window as { __scfRenderer?: typeof getActiveFrameRenderer }).__scfRenderer = getActiveFrameRenderer;

// The title library, for the test that places and renders every template: it
// names the registry rather than keeping its own copy of the list.
(window as { __scfTitleTemplates?: Array<{ id: string; category: string; vertical: boolean; roll: boolean }> }).__scfTitleTemplates = TITLE_TEMPLATES.map(
  (template) => ({ id: template.id, category: template.category, vertical: template.vertical, roll: template.animation.roll }),
);

// Captions are checked against their own rules, and their job watched from
// outside: the tests ask the same code the app runs, not a copy of it.
(window as { __scfCaptions?: object }).__scfCaptions = {
  job: useCaptionJob,
  models: useCaptionModels,
  rulesFor,
  checkCue,
  isWeak,
  captionCues,
  writeSrt,
  writeVtt,
  parseSubtitles,
  // Where a moving caption's words are, and how they stand at a frame.
  wordLayout: (clipId: string, frame?: number) => captionWordLayout(useProjectStore.getState().project, clipId, frame),
  glossarySuggestions,
  // How many pictures of moving words have been drawn, for the cost of animated captions.
  wordsDrawn: () => getActiveFrameRenderer()?.titles.drawn ?? 0,
};

// Streamed audio can only be checked in a real page - WebCodecs does not
// exist under the unit tests - so the harness that compares it against a full
// decode reaches it here.
(window as { __scfAudioStream?: typeof AudioStream }).__scfAudioStream = AudioStream;

// The streamed export mix is checked against the single render in a real
// page, for the same reason.
(window as { __scfMix?: object }).__scfMix = { renderTimelineAudio, streamTimelineAudio };

const container = document.getElementById('root');
if (!container) throw new Error('Root element is missing from index.html');

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
