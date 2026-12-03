/**
 * Google One Expand — ダッシュボード直接連携ブリッジ
 * ダッシュボード（localhost / GitHub Pages）上でログインが完了すると、
 * 拡張機能が収集・キャッシュしている契約プランと残高をワンクリックで自動流し込みします。
 */

function sendCachedDataToDashboard() {
  chrome.storage.local.get(['collectedCache'], (res) => {
    const cache = res.collectedCache;
    if (!cache) return;
    const items = Object.values(cache.items || {});
    if (!cache.plan && items.length === 0) return;

    window.postMessage(
      {
        type: 'GOE_EXTENSION_DATA',
        payload: {
          plan: cache.plan,
          items,
          source: cache.source || 'Chrome拡張 (自動ブリッジ)',
        },
      },
      '*'
    );
  });
}

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data) return;
  if (event.data.type === 'GOE_REQUEST_EXTENSION_SYNC') {
    sendCachedDataToDashboard();
  }
});
