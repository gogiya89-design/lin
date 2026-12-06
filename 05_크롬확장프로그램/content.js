// Isolated-world bridge forwarding verified PlayNC API captures to the MV3 service worker.
(function installCircusBridge() {
  const MESSAGE_SOURCE = 'circus-collector-page-hook';

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || msg.source !== MESSAGE_SOURCE || !msg.endpoint || !msg.data) return;

    try {
      chrome.runtime.sendMessage(
        {
          type: 'PLAYNC_API_CAPTURE',
          endpoint: msg.endpoint,
          url: msg.url,
          pageUrl: msg.pageUrl,
          tabHint: msg.tabHint,
          capturedAt: msg.capturedAt,
          data: msg.data,
        },
        () => {
          // Suppress expected "Receiving end does not exist" when worker restarts
          void chrome.runtime.lastError;
        }
      );
    } catch {
      // Extension context may be invalidated during update/reload
    }
  });

  // Allow background worker to trigger lightweight DOM-level warehouse tab click if open
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'PING_CONTENT') {
      const isLogin = window.location.href.toLowerCase().includes('login');
      sendResponse({ ok: true, url: window.location.href, isLogin });
      return true;
    }
    if (msg?.type === 'CLICK_STORAGE_TAB') {
      const targetLabel = String(msg.label || '').trim();
      let clicked = false;
      if (targetLabel) {
        const buttons = document.querySelectorAll('button, a, [role="tab"]');
        for (const el of buttons) {
          const txt = String(el.textContent || '').trim();
          if (txt === targetLabel || (txt.startsWith(targetLabel) && txt.length <= targetLabel.length + 6)) {
            el.click();
            clicked = true;
            break;
          }
        }
      }
      sendResponse({ ok: clicked });
      return true;
    }
    return false;
  });
})();
