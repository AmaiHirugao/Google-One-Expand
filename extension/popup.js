/**
 * Google One Expand — ステータス表示専用ポップアップ (v2.1.1)
 *
 * 操作ボタンは一切置かず、Web ダッシュボードのログインをトリガーとした
 * バックグラウンド同期のステータスのみを表示します。
 */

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
}

function renderCacheSummary(cache) {
  if (!cache || (!cache.plan && !Object.keys(cache.items || {}).length)) return;
  const planName = PLAN_LABELS[cache.plan] || cache.plan || '未判定';
  const count = Object.keys(cache.items || {}).length;
  const email = cache.profile?.email ? `${cache.profile.email} / ` : '';
  const timeStr = cache.updatedAt ? new Date(cache.updatedAt).toLocaleTimeString('ja-JP') : '';
  summaryBox.innerHTML = `<strong>同期済み:</strong> ${email}${planName}（${count}件検出・${timeStr}）`;
}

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

chrome.runtime.sendMessage({ type: 'GET_SCAN_STATUS' }, (resp) => {
  if (chrome.runtime.lastError) {
    renderSteps(null);
    return;
  }
  renderSteps(resp?.scan);
  if (resp?.cache && (resp.cache.plan || Object.keys(resp.cache.items || {}).length > 0)) {
    renderCacheSummary(resp.cache);
  }
});
