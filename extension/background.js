/**
 * Google One Expand — バックグラウンド全自動収集 Service Worker
 *
 * ユーザーが各サービスを手動で開く必要なく、現在のタブを切り替えないまま
 * 裏側（非アクティブタブ）で各ポータルを並列巡回して契約プラン・残高・受取状況を抽出し、
 * 抽出完了と同時に裏タブを自動で閉じてダッシュボードへ即時反映します。
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';
const GITHUB_PAGES_URL = 'https://amaihirugao.github.io/Google-One-Expand/';

const SCAN_TARGETS = [
  {
    id: 'one-benefits',
    label: 'Google One 特典',
    url: 'https://one.google.com/benefits',
    waitMs: 3200,
  },
  {
    id: 'one-storage',
    label: 'Google One ストレージ',
    url: 'https://one.google.com/storage',
    waitMs: 3000,
  },
  {
    id: 'dev-benefits',
    label: 'Developer Program',
    url: 'https://me.developers.google.com/benefits',
    waitMs: 3500,
  },
  {
    id: 'colab',
    label: 'Google Colab',
    url: 'https://colab.research.google.com/',
    waitMs: 3200,
  },
  {
    id: 'ai-studio',
    label: 'Google AI Studio',
    url: 'https://aistudio.google.com/',
    waitMs: 3000,
  },
];

let activeScan = {
  running: false,
  startedAt: null,
  completedAt: null,
  steps: {},
};

/**
 * 進捗・結果をポップアップと開いているダッシュボードタブへ配信する
 */
async function broadcastState(type, payload) {
  chrome.runtime.sendMessage({ type, payload }).catch(() => {});

  const dashboardTabs = await chrome.tabs.query({
    url: [
      'http://localhost:8787/*',
      'http://127.0.0.1:8787/*',
      'https://amaihirugao.github.io/Google-One-Expand/*',
    ],
  });
  for (const tab of dashboardTabs) {
    if (tab.id) {
      chrome.tabs.sendMessage(tab.id, { type, payload }).catch(() => {});
    }
  }
}

/**
 * タブの読み込み完了を待機する（最大タイムアウト付き）
 */
function waitForTabComplete(tabId, timeoutMs = 12000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (updatedTabId, changeInfo) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };
    chrome.tabs.onUpdated.addListener(listener);
    const timer = setTimeout(finish, timeoutMs);

    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        finish();
      } else if (tab.status === 'complete') {
        finish();
      }
    });
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 対象タブへ抽出メッセージを送り、SPA描画待ちを含めて最大2回リトライする
 */
async function requestExtractionFromTab(tabId, waitMs) {
  await sleep(Math.min(waitMs, 2200));

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const resp = await chrome.tabs.sendMessage(tabId, {
        type: 'EXTRACT_ONLY',
      });
      if (resp?.ok && resp.payload) {
        const hasSignal =
          resp.payload.plan ||
          (resp.payload.items && resp.payload.items.length > 0) ||
          resp.payload.profile?.email;
        if (hasSignal || attempt === 2) {
          return resp.payload;
        }
      }
    } catch {
      // content script 未準備なら動的注入を試す
      try {
        await chrome.scripting.executeScript({
          target: { tabId },
          files: ['content.js'],
        });
      } catch {
        // ログイン画面へリダイレクトされた場合など
      }
    }
    await sleep(1400);
  }
  return null;
}

/**
 * 1つのサービスを裏ウィンドウ内のタブで開いて抽出し、完了後に自動で閉じる
 */
async function scanSingleTarget(target, workerWindowId) {
  activeScan.steps[target.id] = {
    id: target.id,
    label: target.label,
    status: 'scanning',
    summary: '取得中...',
  };
  await broadcastState('SCAN_PROGRESS', activeScan);

  let tabId = null;
  try {
    const createOpts = {
      url: target.url,
      active: false,
    };
    if (workerWindowId) {
      createOpts.windowId = workerWindowId;
    }
    const created = await chrome.tabs.create(createOpts);
    tabId = created.id;
    await waitForTabComplete(tabId, 12000);

    // ログイン画面へ飛ばされたか確認
    const tabInfo = await chrome.tabs.get(tabId).catch(() => null);
    if (tabInfo?.url && /accounts\.google\.com/i.test(tabInfo.url)) {
      activeScan.steps[target.id] = {
        id: target.id,
        label: target.label,
        status: 'needs_login',
        summary: 'Google 未ログイン',
      };
      await broadcastState('SCAN_PROGRESS', activeScan);
      return null;
    }

    const payload = await requestExtractionFromTab(tabId, target.waitMs);
    if (payload) {
      const foundCount = payload.items?.length || 0;
      const parts = [];
      if (payload.plan) parts.push(`プラン: ${payload.plan}`);
      if (foundCount > 0) parts.push(`${foundCount}件検出`);
      activeScan.steps[target.id] = {
        id: target.id,
        label: target.label,
        status: 'done',
        summary: parts.length > 0 ? parts.join(' / ') : '確認完了',
      };
      await broadcastState('SCAN_PROGRESS', activeScan);
      return payload;
    }

    activeScan.steps[target.id] = {
      id: target.id,
      label: target.label,
      status: 'done',
      summary: '該当項目なし',
    };
    await broadcastState('SCAN_PROGRESS', activeScan);
    return null;
  } catch (err) {
    activeScan.steps[target.id] = {
      id: target.id,
      label: target.label,
      status: 'error',
      summary: err.message || '取得エラー',
    };
    await broadcastState('SCAN_PROGRESS', activeScan);
    return null;
  } finally {
    if (tabId) {
      chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

/**
 * 収集結果をローカルキャッシュへ統合保存し、ダッシュボードとローカルサーバーへ配信する
 */
async function mergeAndPersistResults(payloads) {
  const stored = await chrome.storage.local.get(['collectedCache', 'serverUrl']);
  const cache = stored.collectedCache || { plan: null, profile: null, items: {} };

  // プランの優先度判定（具体的な契約名が取れる one.google.com を最優先）
  const planPriority = ['ai-ultra-20x', 'ai-ultra-5x', 'ai-pro', 'ai-plus'];
  let bestPlan = null;

  for (const p of payloads) {
    if (!p) continue;
    if (p.profile?.email) {
      cache.profile = {
        ...(cache.profile || {}),
        ...p.profile,
      };
    }
    if (p.plan) {
      if (!bestPlan) {
        bestPlan = p.plan;
      } else if (p.source?.includes('one.google.com')) {
        bestPlan = p.plan;
      } else if (planPriority.indexOf(p.plan) < planPriority.indexOf(bestPlan)) {
        bestPlan = p.plan;
      }
    }
    for (const item of p.items || []) {
      if (!item.benefitId) continue;
      cache.items[item.benefitId] = {
        ...(cache.items[item.benefitId] || {}),
        ...item,
      };
    }
  }

  if (bestPlan) cache.plan = bestPlan;
  cache.updatedAt = new Date().toISOString();
  cache.source = 'Chrome拡張 (全自動ワンクリック巡回)';

  await chrome.storage.local.set({ collectedCache: cache });

  const itemsList = Object.values(cache.items || {});
  const mergedPayload = {
    plan: cache.plan,
    profile: cache.profile,
    items: itemsList,
    source: cache.source,
    updatedAt: cache.updatedAt,
  };

  // 開いているダッシュボードへ即座に反映
  await broadcastState('EXTENSION_DATA_UPDATED', mergedPayload);

  // ローカルサーバーが生きていれば自動バックアップ（未起動でも無視）
  const serverUrl = (stored.serverUrl || DEFAULT_SERVER_URL).replace(/\/$/, '');
  try {
    await fetch(`${serverUrl}/api/extension/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cache.profile?.email || undefined,
        plan: cache.plan || undefined,
        source: cache.source,
        items: itemsList,
      }),
    });
  } catch {
    // サーバー未起動時は chrome.storage.local と直接ブリッジのみで完結
  }

  return mergedPayload;
}

/**
 * 全サービス並列バックグラウンドスキャンを実行する
 */
async function runFullAutoScan() {
  if (activeScan.running) {
    return { ok: true, alreadyRunning: true, scan: activeScan };
  }

  activeScan = {
    running: true,
    startedAt: new Date().toISOString(),
    completedAt: null,
    steps: Object.fromEntries(
      SCAN_TARGETS.map((t) => [
        t.id,
        { id: t.id, label: t.label, status: 'pending', summary: '待機中' },
      ])
    ),
  };
  await broadcastState('SCAN_PROGRESS', activeScan);

  let workerWindowId = null;
  try {
    // ユーザーのタブバーに見えないよう、最小化された作業ウィンドウを裏で作成
    const win = await chrome.windows.create({
      url: 'about:blank',
      state: 'minimized',
      focused: false,
    }).catch(() => null);
    workerWindowId = win?.id || null;

    // 並列で裏ウィンドウ内を巡回（現在のウィンドウにはタブが一切増えない）
    const results = await Promise.all(
      SCAN_TARGETS.map((target) => scanSingleTarget(target, workerWindowId))
    );
    const merged = await mergeAndPersistResults(results);

    activeScan.running = false;
    activeScan.completedAt = new Date().toISOString();
    await broadcastState('SCAN_PROGRESS', activeScan);

    return { ok: true, data: merged, scan: activeScan };
  } catch (err) {
    activeScan.running = false;
    activeScan.completedAt = new Date().toISOString();
    await broadcastState('SCAN_PROGRESS', activeScan);
    return { ok: false, error: err.message, scan: activeScan };
  } finally {
    if (workerWindowId) {
      chrome.windows.remove(workerWindowId).catch(() => {});
    }
  }
}

/**
 * ダッシュボードタブを開く（すでに開いていればフォーカス）
 */
async function openOrFocusDashboard() {
  const existing = await chrome.tabs.query({
    url: [
      'http://localhost:8787/*',
      'http://127.0.0.1:8787/*',
      'https://amaihirugao.github.io/Google-One-Expand/*',
    ],
  });
  if (existing.length > 0 && existing[0].id) {
    await chrome.tabs.update(existing[0].id, { active: true });
    if (existing[0].windowId) {
      await chrome.windows.update(existing[0].windowId, { focused: true });
    }
    return existing[0];
  }

  // ローカルサーバーが稼働中ならローカルを優先、そうでなければ GitHub Pages を開く
  let targetUrl = GITHUB_PAGES_URL;
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 800);
    const res = await fetch(`${DEFAULT_SERVER_URL}/api/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (res.ok) targetUrl = `${DEFAULT_SERVER_URL}/`;
  } catch {
    targetUrl = GITHUB_PAGES_URL;
  }

  return await chrome.tabs.create({ url: targetUrl, active: true });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'START_FULL_AUTO_SCAN') {
    runFullAutoScan().then(sendResponse);
    return true;
  }

  if (msg?.type === 'GET_SCAN_STATUS') {
    chrome.storage.local.get(['collectedCache'], (res) => {
      sendResponse({
        ok: true,
        scan: activeScan,
        cache: res.collectedCache || null,
      });
    });
    return true;
  }

  if (msg?.type === 'OPEN_DASHBOARD') {
    openOrFocusDashboard().then((tab) => sendResponse({ ok: true, tabId: tab?.id }));
    return true;
  }

  if (msg?.type === 'CONTENT_PASSIVE_UPDATE' && msg.payload) {
    mergeAndPersistResults([msg.payload]).then((data) => sendResponse({ ok: true, data }));
    return true;
  }
});
