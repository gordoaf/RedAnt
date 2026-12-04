// The popup only shows the job; the background worker does the work, so closing the popup is fine.
// Opening it starts a snapshot of the current tab, unless one is running or this page was just saved.
// On a subreddit it first asks how far back to go.
import { parseSubredditUrl } from './lib/subreddit.js';

const $ = (id) => document.getElementById(id);
$('ver').textContent = `v${chrome.runtime.getManifest().version}`;

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
let current = (await chrome.storage.session.get('lastJob')).lastJob || null;
const sub = tab ? parseSubredditUrl(tab.url || '') : null;

function render(job) {
  current = job;
  if (!job) return;
  $('sub').hidden = true;
  document.body.dataset.status = job.status;
  $('title').textContent = job.title || job.url || '';
  $('step').textContent = job.step || '';
  $('log').textContent = (job.log || []).join('\n');
  const done = job.status === 'done';
  const failed = job.status === 'error';
  const running = job.status === 'running';
  $('result').hidden = !done;
  $('error').hidden = !failed;
  $('again').hidden = running;
  $('stop').hidden = !(running && job.kind === 'subreddit');
  $('stop').disabled = !!job.stopping;
  $('stop').textContent = job.stopping ? 'Stopping after the post being saved now…' : "Stop (keeps what's saved so far)";
  if (done) {
    $('path').textContent = job.path || '';
    const s = job.stats;
    const size = s ? ` · ${s.lines.toLocaleString('en-US')} lines, ${s.words.toLocaleString('en-US')} words` : '';
    $('summary').textContent = `${job.summary || ''}${size}${job.copied ? ' · path copied' : ''}`;
  }
  if (failed) $('error').textContent = job.error || 'Something went wrong.';
}

async function start(since) {
  if (!tab) return;
  $('sub').hidden = true;
  $('step').hidden = false;
  $('step').textContent = 'Starting…';
  const r = await chrome.runtime.sendMessage({ type: 'start', tabId: tab.id, since }).catch(() => null);
  if (r && !r.ok && r.error === 'busy') $('step').textContent = 'Another snapshot is still running.';
}

// ---- subreddit: pick a date first
const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return localDate(d);
};

function showSubForm() {
  document.body.dataset.status = 'idle';
  for (const id of ['result', 'error', 'again', 'stop', 'step']) $(id).hidden = true;
  $('title').textContent = `r/${sub.name}`;
  $('subname').textContent = `r/${sub.name}`;
  $('since').max = localDate(new Date());
  if (!$('since').value) $('since').value = daysAgo(7);
  $('subError').hidden = true;
  $('sub').hidden = false;
}

for (const chip of document.querySelectorAll('.chip')) {
  chip.addEventListener('click', () => { $('since').value = daysAgo(Number(chip.dataset.days)); });
}

$('go').addEventListener('click', () => {
  const v = $('since').value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || v > localDate(new Date())) {
    $('subError').textContent = 'Pick a date that is today or earlier.';
    $('subError').hidden = false;
    return;
  }
  start(v);
});

$('stop').addEventListener('click', async () => {
  $('stop').disabled = true;
  $('stop').textContent = 'Stopping after the post being saved now…';
  await chrome.runtime.sendMessage({ type: 'stop' }).catch(() => null);
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.lastJob) {
    $('step').hidden = false;
    render(changes.lastJob.newValue);
  }
});

$('copy').addEventListener('click', async () => {
  if (!current?.path) return;
  try {
    await navigator.clipboard.writeText(current.path);
    $('copy').textContent = 'Copied ✓';
  } catch {
    $('copy').textContent = 'Copy failed: select the path above';
  }
});
$('show').addEventListener('click', () => {
  if (current?.downloadId != null) chrome.downloads.show(current.downloadId);
});
$('again').addEventListener('click', () => (sub ? showSubForm() : start()));

const justSavedHere = current && current.status !== 'running' && tab && current.url === tab.url &&
  Date.now() - (current.finishedAt || 0) < 60_000;
if (current?.status === 'running' || justSavedHere) render(current);
else if (sub) showSubForm();
else start();
