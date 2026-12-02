const $ = (id) => document.getElementById(id);
const send = (type, data = {}) => chrome.runtime.sendMessage({ target: 'background', type, ...data });

const MIN_DB = -60; // left edge of the loudness meter
const pct = (db) => Math.max(0, Math.min(100, ((db - MIN_DB) / -MIN_DB) * 100));
const fmt = (db) => (db == null || !Number.isFinite(db) ? '–' : `${db.toFixed(0)} dB`);

const FORMAT = {
  thresholdDb: (v) => `+${v} dB`,
  maxReductionDb: (v) => `${v} dB`,
  releaseMs: (v) => `${(v / 1000).toFixed(1)} s`,
};

let tabId;
let active = false;
let settings;

async function saveSettings(patch) {
  settings = { ...settings, ...patch };
  await chrome.storage.sync.set({ settings });
}

function renderSettings() {
  for (const key of Object.keys(FORMAT)) {
    const input = $(key);
    input.value = settings[key];
    input.nextElementSibling.textContent = FORMAT[key](settings[key]);
  }
  $('limiter').checked = settings.limiter !== false;
  $('enabled').checked = settings.enabled;
}

function renderActive() {
  $('toggle').textContent = active ? 'Stop guarding this tab' : 'Guard this tab';
  $('toggle').classList.toggle('stop', active);
  $('meters').classList.toggle('inactive', !active);
}

function renderMeter(m) {
  const level = m?.levelDb;
  $('levelBar').style.width = `${pct(level ?? MIN_DB)}%`;
  $('levelText').textContent = fmt(level);
  const baseline = m?.baselineDb;
  $('baselineMark').style.left = `${pct(baseline ?? MIN_DB)}%`;
  $('baselineMark').hidden = baseline == null;
  $('baselineText').textContent = baseline == null ? (active ? 'learning…' : '–') : fmt(baseline);
  const gain = m?.gainDb ?? 0;
  $('gainBar').style.width = `${Math.min(100, (-gain / settings.maxReductionDb) * 100)}%`;
  $('gainText').textContent = gain <= -0.5 ? fmt(gain) : '0 dB';
}

async function poll() {
  const s = await send('status', { tabId });
  active = s.active;
  renderActive();
  renderMeter(s.meter);
}

async function init() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab.id;
  const s = await send('status', { tabId });
  settings = s.settings;
  active = s.active;
  renderSettings();
  renderActive();
  renderMeter(s.meter);
  setInterval(poll, 100);

  $('toggle').addEventListener('click', async () => {
    $('error').hidden = true;
    const res = await send(active ? 'stop' : 'start', { tabId });
    if (!res?.ok) {
      const err = res?.error || 'Something went wrong.';
      $('error').textContent = /activeTab|cannot be captured/i.test(err)
        ? "This page can't be guarded. Open a normal web page (e.g. a video), then click the Volume Guard icon again."
        : err;
      $('error').hidden = false;
    }
    poll();
  });

  $('reset').addEventListener('click', () => send('resetBaseline', { tabId }));

  for (const key of Object.keys(FORMAT)) {
    $(key).addEventListener('input', (e) => {
      const v = Number(e.target.value);
      e.target.nextElementSibling.textContent = FORMAT[key](v);
      saveSettings({ [key]: v });
    });
  }
  $('limiter').addEventListener('change', (e) => saveSettings({ limiter: e.target.checked }));
  $('enabled').addEventListener('change', (e) => saveSettings({ enabled: e.target.checked }));
}

init();
