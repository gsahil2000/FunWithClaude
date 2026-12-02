// Service worker: owns the offscreen document, hands it tab-capture stream IDs,
// relays settings, and keeps the toolbar badge up to date.
import { DEFAULTS } from './leveler.js';

const OFFSCREEN_URL = 'offscreen.html';

async function getSettings() {
  const stored = await chrome.storage.sync.get('settings');
  return { ...DEFAULTS, ...(stored.settings || {}) };
}

async function getActiveTabs() {
  const { activeTabs = [] } = await chrome.storage.session.get('activeTabs');
  return new Set(activeTabs);
}

async function setTabActive(tabId, active) {
  const tabs = await getActiveTabs();
  active ? tabs.add(tabId) : tabs.delete(tabId);
  await chrome.storage.session.set({ activeTabs: [...tabs] });
  await setBadge(tabId, active ? 'ON' : '');
}

async function setBadge(tabId, text, color = '#2e7d32') {
  try {
    await chrome.action.setBadgeBackgroundColor({ tabId, color });
    await chrome.action.setBadgeText({ tabId, text });
  } catch {
    // Tab is gone.
  }
}

async function ensureOffscreen() {
  const existing = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  if (existing.length) return;
  await chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['USER_MEDIA'],
    justification: 'Measure tab audio loudness and turn down sudden volume spikes.',
  });
}

function toOffscreen(type, data = {}) {
  return chrome.runtime.sendMessage({ target: 'offscreen', type, ...data });
}

async function offscreenExists() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function startTab(tabId) {
  await ensureOffscreen();
  const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const settings = await getSettings();
  const res = await toOffscreen('start', { tabId, streamId, settings });
  if (!res?.ok) throw new Error(res?.error || 'Could not start audio capture.');
  await setTabActive(tabId, true);
}

async function stopTab(tabId) {
  if (await offscreenExists()) await toOffscreen('stop', { tabId });
  await setTabActive(tabId, false);
  const remaining = await getActiveTabs();
  if (remaining.size === 0 && (await offscreenExists())) await chrome.offscreen.closeDocument();
}

async function status(tabId) {
  const active = (await getActiveTabs()).has(tabId);
  let meter = null;
  if (active && (await offscreenExists())) meter = await toOffscreen('status', { tabId });
  return { active: active && !!meter, meter, settings: await getSettings() };
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg.target !== 'background') return false;
  const handlers = {
    start: () => startTab(msg.tabId).then(() => ({ ok: true })),
    stop: () => stopTab(msg.tabId).then(() => ({ ok: true })),
    status: () => status(msg.tabId),
    resetBaseline: async () => {
      if (await offscreenExists()) await toOffscreen('reset', { tabId: msg.tabId });
      return { ok: true };
    },
    // From the offscreen document:
    ended: () => setTabActive(msg.tabId, false).then(() => ({ ok: true })),
    reduction: async () => {
      const db = Math.round(msg.gainDb);
      await setBadge(msg.tabId, db <= -1 ? String(db) : 'ON', db <= -1 ? '#e65100' : '#2e7d32');
      return { ok: true };
    },
  };
  const handler = handlers[msg.type];
  if (!handler) return false;
  handler()
    .then(sendResponse)
    .catch((err) => sendResponse({ ok: false, error: err.message }));
  return true; // async response
});

// Push settings changes to every running capture.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'sync' || !changes.settings) return;
  if (await offscreenExists()) toOffscreen('settings', { settings: await getSettings() });
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if ((await getActiveTabs()).has(tabId)) stopTab(tabId);
});

// Tab-specific badges are cleared on navigation; put ours back.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status === 'loading' && (await getActiveTabs()).has(tabId)) setBadge(tabId, 'ON');
});
