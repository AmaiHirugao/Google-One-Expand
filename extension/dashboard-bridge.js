/**
 * Google One Expand — ダッシュボード直接連携ブリッジ (v2.0.6)
 *
 * ダッシュボード（localhost / GitHub Pages）と拡張機能の background.js を接続し、
 * ワンクリック全自動巡回の起動・進捗表示・結果の即時流し込みを行います。
 */

function isExtensionContextValid() {
  try {
    return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

function safeSendRuntimeMessage(message) {
  if (!isExtensionContextValid()) return;
  try {
    const p = chrome.runtime.sendMessage(message);
    if (p && typeof p.catch === 'function') {
      p.catch(() => {});
    }
  } catch {
    // 拡張機能リロード直後の古いタブでは無視
  }
}

function safeGetCache(callback) {
  if (!isExtensionContextValid()) return;
  try {
    chrome.storage.local.get(['collectedCache'], (res) => {
      if (!isExtensionContextValid()) return;
      callback(res);
    });
  } catch {
    // 拡張機能リロード直後の古いタブでは無視
  }
}

function postCacheToDashboard(cache) {
  if (!cache) return;
  const items = Object.values(cache.items || {});
  if (!cache.plan && items.length === 0 && !cache.profile?.email) return;

  window.postMessage(
    {
      type: 'GOE_EXTENSION_DATA',
      payload: {
        plan: cache.plan,
        profile: cache.profile || null,
        items,
        source: cache.source || 'Chrome拡張 (完全裏通信)',
        updatedAt: cache.updatedAt || new Date().toISOString(),
      },
    },
    '*'
  );
}

// 1. ダッシュボード起動時に拡張機能が有効であることを即通知＆キャッシュがあれば即時反映
window.postMessage({ type: 'GOE_EXTENSION_READY', version: '2.4.0' }, '*');
safeGetCache((res) => {
  if (res?.collectedCache) {
    postCacheToDashboard(res.collectedCache);
  }
});

// 2. background.js からのリアルタイム進捗・更新結果をダッシュボードへ転送
if (isExtensionContextValid()) {
  try {
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg?.type === 'SCAN_PROGRESS' && msg.payload) {
        window.postMessage({ type: 'GOE_SCAN_PROGRESS', payload: msg.payload }, '*');
      }
      if (msg?.type === 'EXTENSION_DATA_UPDATED' && msg.payload) {
        window.postMessage({ type: 'GOE_EXTENSION_DATA', payload: msg.payload }, '*');
      }
      if (msg?.type === 'TRIGGER_AUTO_AUTH') {
        window.postMessage({ type: 'GOE_TRIGGER_AUTO_AUTH' }, '*');
      }
    });
  } catch {
    // 無視
  }
}

// 3. ダッシュボードからのハンドシェイク・自動スキャン・同期リクエストを受け付けて background.js を起動
window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data) return;

  if (event.data.type === 'GOE_PING_EXTENSION') {
    window.postMessage({ type: 'GOE_EXTENSION_READY', version: '2.4.0' }, '*');
    safeGetCache((res) => {
      if (res?.collectedCache) {
        postCacheToDashboard(res.collectedCache);
      }
    });
    return;
  }

  if (event.data.type === 'GOE_REQUEST_EXTENSION_SYNC') {
    const forceScan = Boolean(event.data.forceScan);
    safeGetCache((res) => {
      const cache = res?.collectedCache;
      const hasCache = Boolean(
        cache && (cache.plan || Object.keys(cache.items || {}).length > 0)
      );

      if (hasCache) {
        postCacheToDashboard(cache);
      }
      if (forceScan || !hasCache) {
        safeSendRuntimeMessage({ type: 'START_FULL_AUTO_SCAN' });
      }
    });
  }

  if (event.data.type === 'GOE_TRIGGER_AUTO_SCAN') {
    safeSendRuntimeMessage({ type: 'START_FULL_AUTO_SCAN' });
  }

  if (event.data.type === 'GOE_CLEAR_EXTENSION_CACHE') {
    if (isExtensionContextValid()) {
      try {
        chrome.storage.local.remove(['collectedCache']);
      } catch {
        // 無視
      }
    }
  }
});
