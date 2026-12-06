// Runs in MAIN world on lineageclassic.plaync.com at document_start.
// Passively observes JSON responses from PlayNC character APIs without modifying requests.
(function installCircusHook() {
  if (window.__CIRCUS_COLLECTOR_HOOKED__) return;
  window.__CIRCUS_COLLECTOR_HOOKED__ = true;

  const MESSAGE_SOURCE = 'circus-collector-page-hook';
  const TARGET_PATHS = [
    '/api/character/list',
    '/api/character/profile',
    '/api/character/equipment',
    '/api/character/warehouse',
  ];

  function matchEndpoint(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return '';
    try {
      const parsed = new URL(rawUrl, window.location.origin);
      const host = parsed.hostname.toLowerCase();
      if (!(host === 'plaync.com' || host.endsWith('.plaync.com'))) return '';
      const pathLower = parsed.pathname.toLowerCase();
      for (const target of TARGET_PATHS) {
        if (pathLower.includes(target)) return target;
      }
      return '';
    } catch {
      return '';
    }
  }

  function detectActiveTabHint() {
    try {
      const active = document.querySelector(
        '[aria-selected="true"], .tab.active, .is-active, button.active'
      );
      return active ? String(active.textContent || '').trim().slice(0, 40) : '';
    } catch {
      return '';
    }
  }

  function emitCapture(endpoint, url, data) {
    if (!data || typeof data !== 'object') return;
    try {
      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          endpoint,
          url: String(url || ''),
          pageUrl: window.location.href,
          tabHint: detectActiveTabHint(),
          capturedAt: new Date().toISOString(),
          data,
        },
        window.location.origin
      );
    } catch {
      // Ignore postMessage serialization errors
    }
  }

  // Wrap window.fetch
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = async function wrappedFetch(input, init) {
      const url = typeof input === 'string' ? input : input?.url || '';
      const endpoint = matchEndpoint(url);
      const res = await origFetch.apply(this, arguments);
      if (endpoint && res && res.ok) {
        try {
          const clone = res.clone();
          const ct = String(clone.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('json')) {
            clone.json().then((json) => emitCapture(endpoint, url, json)).catch(() => {});
          }
        } catch {
          // Never interfere with the page's own fetch
        }
      }
      return res;
    };
  }

  // Wrap XMLHttpRequest
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function wrappedOpen(method, url) {
    this.__circusUrl = typeof url === 'string' ? url : String(url || '');
    this.__circusEndpoint = matchEndpoint(this.__circusUrl);
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function wrappedSend() {
    if (this.__circusEndpoint) {
      this.addEventListener('load', function onLoad() {
        try {
          if (this.status >= 200 && this.status < 300) {
            const text = typeof this.responseText === 'string' ? this.responseText : '';
            if (text && (text.startsWith('{') || text.startsWith('['))) {
              emitCapture(this.__circusEndpoint, this.__circusUrl, JSON.parse(text));
            }
          }
        } catch {
          // Ignore malformed JSON
        }
      });
    }
    return origSend.apply(this, arguments);
  };
})();
