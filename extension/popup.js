/**
 * Google One Expand — ゼロ設定ワンクリック ポップアップ制御 (v2.0.0)
 *
 * URLやメールアドレスの手動入力を一切廃止し、ワンクリックで全サービスの
 * バックグラウンド自動巡回を開始して進捗をリアルタイム表示します。
 */

const autoSyncBtn = document.getElementById('autoSyncBtn');
const openDashboardBtn = document.getElementById('openDashboardBtn');
const stepList = document.getElementById('stepList');
const summaryBox = document.getElementById('summaryBox');

const DEFAULT_STEPS = [
  { id: 'one-benefits', label: 'Google One 特典', status: 'idle', summary: '待機中' },
  { id: 'one-storage', label: 'Google One ストレージ', status: 'idle', summary: '待機中' },
  { id: 'dev-benefits', label: 'Developer Program', status: 'idle', summary: '待機中' },
  { id: 'colab', label: 'Google Colab', status: 'idle', summary: '待機中' },
  { id: 'ai-studio', label: 'Google AI Studio', status: 'idle', summary: '待機中' },
];

const PLAN_LABELS = {
  'ai-plus': 'Google AI Plus',
  'ai-pro': 'Google AI Pro',
  'ai-ultra-5x': 'Google AI Ultra (5x)',
  'ai-ultra-20x': 'Google AI Ultra (20x)',
};

function renderSteps(scan) {
  const stepsObj = scan?.steps || {};
  const list = DEFAULT_STEPS.map((def) => stepsObj[def.id] || def);
  stepList.innerHTML = list
    .map((step) => {
      const icon =
        step.status === 'done'
          ? '✓ '
          : step.status === 'scanning'
            ? '⟳ '
            : step.status === 'needs_login'
              ? '⚠ '
              : '';
      return `
        <li class="step-item">
          <span class="step-name">${step.label}</span>
          <span class="step-state ${step.status}">${icon}${step.summary}</span>
        </li>
      `;
    })
    .join('');

  autoSyncBtn.disabled = Boolean(scan?.running);
  autoSyncBtn.textContent = scan?.running
    ? '全サービスを裏側で自動収集中...'
    : 'ワンクリックで全特典を自動同期';
}

function renderCacheSummary(cache) {
  if (!cache || (!cache.plan && !Object.keys(cache.items || {}).length)) return;
  const planName = PLAN_LABELS[cache.plan] || cache.plan || '未判定';
  const count = Object.keys(cache.items || {}).length;
  const email = cache.profile?.email ? `${cache.profile.email} / ` : '';
  const timeStr = cache.updatedAt ? new Date(cache.updatedAt).toLocaleTimeString('ja-JP') : '';
  summaryBox.innerHTML = `<strong>同期済み:</strong> ${email}${planName}（${count}件検出・${timeStr}）`;
}

function triggerFullAutoSync() {
  summaryBox.textContent = '現在のタブを切り替えず、裏側で全サービスを確認しています...';
  autoSyncBtn.disabled = true;
  autoSyncBtn.textContent = '全サービスを裏側で自動収集中...';

  chrome.runtime.sendMessage({ type: 'START_FULL_AUTO_SCAN' }, (resp) => {
    if (chrome.runtime.lastError) {
      summaryBox.textContent = `エラー: ${chrome.runtime.lastError.message}`;
      autoSyncBtn.disabled = false;
      return;
    }
    if (resp?.scan) renderSteps(resp.scan);
    if (resp?.ok && resp.data) {
      const itemsMap = Object.fromEntries((resp.data.items || []).map((i) => [i.benefitId, i]));
      renderCacheSummary({
        plan: resp.data.plan,
        profile: resp.data.profile,
        items: itemsMap,
        updatedAt: resp.data.updatedAt,
      });
    } else if (!resp?.ok) {
      summaryBox.textContent = `同期中にエラーが発生しました: ${resp?.error || '不明なエラー'}`;
    }
  });
}

autoSyncBtn.addEventListener('click', triggerFullAutoSync);

openDashboardBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'SCAN_PROGRESS' && msg.payload) {
    renderSteps(msg.payload);
  }
  if (msg?.type === 'EXTENSION_DATA_UPDATED' && msg.payload) {
    const itemsMap = Object.fromEntries((msg.payload.items || []).map((i) => [i.benefitId, i]));
    renderCacheSummary({
      plan: msg.payload.plan,
      profile: msg.payload.profile,
      items: itemsMap,
      updatedAt: msg.payload.updatedAt,
    });
  }
});

// 初期表示：最新状態を読み込み、まだ一度も同期していなければ自動で即スキャン開始
chrome.runtime.sendMessage({ type: 'GET_SCAN_STATUS' }, (resp) => {
  if (chrome.runtime.lastError) {
    renderSteps(null);
    return;
  }
  renderSteps(resp?.scan);
  if (resp?.cache && (resp.cache.plan || Object.keys(resp.cache.items || {}).length > 0)) {
    renderCacheSummary(resp.cache);
  } else if (!resp?.scan?.running) {
    // 初回ポップアップを開いた瞬間に自動スキャンをスタート
    triggerFullAutoSync();
  }
});
