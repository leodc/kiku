import { storeDraft, withProfile } from './lib/session.js';

// Clicking the toolbar button gives activeTab access to this tab only.
// Keep capture and credentials in the visible panel, outside the worker.
chrome.action.onClicked.addListener(tab => {
  chrome.sidePanel.open({ windowId: tab.windowId });
});

// Finish encrypting a pending draft even if the user closes the panel.
// Accept only our bundled panel and a window-scoped draft, never arbitrary storage keys.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || sender.url !== chrome.runtime.getURL('sidepanel.html') ||
      message?.type !== 'storeDraft' || typeof message.id !== 'string' || !/^draft:\d+$/.test(message.id)) return false;
  storeDraft(message.id, message.draft, message.generation, message.expectedEpoch ?? null)
    .then(respond, () => respond(false));
  return true;
});

chrome.windows.onRemoved.addListener(id => {
  withProfile(() => chrome.storage.session.remove('draft:' + id)).catch(() => {});
});

// A local installer can replace the unpacked folder while Chrome is running.
// Check the bundled manifest only at browser startup, never during a call.
async function activateLocalUpdate() {
  if ((await chrome.management.getSelf()).installType !== 'development') return;
  const file = await fetch(chrome.runtime.getURL('manifest.json'), { cache: 'no-store' });
  if (!file.ok) return;
  const { version } = await file.json();
  if (!/^\d+\.\d+\.\d+$/.test(version)) return;
  const current = chrome.runtime.getManifest().version.split('.').map(Number);
  const difference = version.split('.').map((part, i) => Number(part) - current[i]).find(Boolean);
  if (!(difference > 0)) return;
  if ((await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'] })).length) return;
  if (await chrome.storage.session.getBytesInUse(null)) return;
  chrome.runtime.reload();
}

chrome.runtime.onStartup.addListener(() => {
  return activateLocalUpdate().catch(() => {
    // Leave the installed version alone. The next startup retries the local check.
  });
});
