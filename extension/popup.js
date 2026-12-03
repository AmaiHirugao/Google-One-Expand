const serverUrlInput = document.getElementById('serverUrl');
const accountEmailInput = document.getElementById('accountEmail');
const scanBtn = document.getElementById('scanBtn');
const statusBox = document.getElementById('statusBox');

chrome.storage.local.get(['serverUrl', 'accountEmail'], (res) => {
  serverUrlInput.value = res.serverUrl || 'http://localhost:8787';
  accountEmailInput.value = res.accountEmail || '';
});

function saveConfig() {
  chrome.storage.local.set({
    serverUrl: serverUrlInput.value.trim() || 'http://localhost:8787',
    accountEmail: accountEmailInput.value.trim(),
  });
}

serverUrlInput.addEventListener('change', saveConfig);
accountEmailInput.addEventListener('change', saveConfig);

scanBtn.addEventListener('click', async () => {
  saveConfig();
  statusBox.textContent = 'ページをスキャンして同期中...';
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    statusBox.textContent = 'アクティブなタブを取得できませんでした。';
    return;
  }

  chrome.tabs.sendMessage(tab.id, { type: 'SCAN_AND_SYNC' }, (resp) => {
    if (chrome.runtime.lastError) {
      statusBox.textContent =
        '対象外のページです。Google One / Developer Program / Colab / AI Studio 上で実行してください。';
      return;
    }
    if (!resp?.ok) {
      statusBox.textContent = `同期失敗: ${resp?.error || 'サーバーに接続できません'}`;
      return;
    }
    const count = resp.payload?.items?.length || 0;
    statusBox.textContent =
      count > 0
        ? `同期完了: ${count} 件の特典・残高データを Google Drive ストアへ反映しました。`
        : 'このページからは特典データを検出できませんでした。';
  });
});
