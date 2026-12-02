// Offscreen document: receives the tab's audio stream and runs it through the
// leveling pipeline. One pipeline per guarded tab.
import { createPipeline } from './pipeline.js';

const sessions = new Map(); // tabId -> pipeline

const toBackground = (type, data) => chrome.runtime.sendMessage({ target: 'background', type, ...data });

async function start(tabId, streamId, settings) {
  stop(tabId);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  const pipeline = createPipeline(stream, settings, {
    onGainChange: (gainDb) => toBackground('reduction', { tabId, gainDb }),
  });
  sessions.set(tabId, pipeline);

  // Fires if the tab closes or Chrome stops the capture.
  stream.getAudioTracks()[0].addEventListener('ended', () => {
    stop(tabId);
    toBackground('ended', { tabId });
  });
}

function stop(tabId) {
  sessions.get(tabId)?.close();
  sessions.delete(tabId);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'offscreen') return false;
  switch (msg.type) {
    case 'start':
      start(msg.tabId, msg.streamId, msg.settings)
        .then(() => sendResponse({ ok: true }))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    case 'stop':
      stop(msg.tabId);
      break;
    case 'status':
      sendResponse(sessions.get(msg.tabId)?.leveler.state() ?? null);
      return false;
    case 'reset':
      sessions.get(msg.tabId)?.leveler.reset();
      break;
    case 'settings':
      for (const p of sessions.values()) p.updateSettings(msg.settings);
      break;
  }
  sendResponse({ ok: true });
  return false;
});
