/**
 * Google One Expand — 正規APIレスポンス読み取り専用フック (v2.4.0 / MAIN world)
 *
 * ページ自身が正規の認証で取得した残高・特典 JSON レスポンスだけを非破壊（clone）で読み取り、
 * content.js へ転送します。ページの通信・動作には一切変更を加えません。
 */
(function () {
  if (window.__GOE_NET_HOOK_INSTALLED__) return;
  window.__GOE_NET_HOOK_INSTALLED__ = true;

  const KEYWORDS = /currentBalance|remainingCredits|computeUnits|monthly\s*Gen\s*AI|userPaygateTier|creditBalance|creditsRemaining|ccu|benefits|entitlement/i;

  function inspectText(url, text) {
    if (!text || text.length > 500000) return;
    if (!KEYWORDS.test(text)) return;
    try {
      window.postMessage(
        {
          type: 'GOE_NET_CAPTURE',
          url: String(url || ''),
          body: text,
        },
        '*'
      );
    } catch {
      // 無視
    }
  }

  // 1. window.fetch を非破壊で監視
  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (...args) {
      const url = typeof args[0] === 'string' ? args[0] : args[0]?.url || '';
      const promise = origFetch.apply(this, args);
      promise
        .then((res) => {
          if (!res || !res.ok) return;
          const ct = res.headers?.get('content-type') || '';
          if (!/json|text|javascript|protobuf/i.test(ct) && !/ccu|credit|benefit|trpc|clients6/i.test(url)) {
            return;
          }
          res
            .clone()
            .text()
            .then((text) => inspectText(url, text))
            .catch(() => {});
        })
        .catch(() => {});
      return promise;
    };
  }

  // 2. XMLHttpRequest を非破壊で監視
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__goeUrl = url;
    return origOpen.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (...args) {
    this.addEventListener('load', function () {
      try {
        if (this.status >= 200 && this.status < 300 && typeof this.responseText === 'string') {
          inspectText(this.__goeUrl || this.responseURL, this.responseText);
        }
      } catch {
        // 無視
      }
    });
    return origSend.apply(this, args);
  };
})();
