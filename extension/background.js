/**
 * Google One Expand — ハイブリッド高速同期 Service Worker (v2.4.0 / 案3)
 *
 * - Google One ストレージ: 画面ゼロの裏 fetch で最速取得（タブを開かない）
 * - クレジット系 3 サービス（Colab / Google Flow / Developer Program）:
 *   現在のウィンドウに active: false の非アクティブタブを一瞬だけ開いて
 *   正規ブラウザ描画＋APIキャプチャで実残高を取得し、取得完了と同時に即クローズします。
 *   ※フォーカスは一切奪わず、エラー時も finally で必ずタブを閉じます。
 *
 * ロールバック基準コミット (v2.2.0): 63ac64d540756af6a30426ebad2918a7659df92bfadb47468d61e74acb39bf6e
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';
const FETCH_TIMEOUT_MS = 6000;
const TAB_MAX_WAIT_MS = 9000;
const TAB_POLL_INTERVAL_MS = 600;

const SCAN_TARGETS = [
  { id: 'one-storage', label: 'Google One（画面ゼロ）', mode: 'fetch' },
  {
    id: 'colab-tab',
    label: 'Colab GPU（裏タブ）',
    mode: 'tab',
    url: 'https://colab.research.google.com/signup/pricing',
    matchUrls: ['https://colab.research.google.com/*'],
    targetBenefitId: 'colab-gpu',
  },
  {
    id: 'flow-tab',
    label: 'Google Flow（裏タブ）',
    mode: 'tab',
    url: 'https://flow.google.com/',
    matchUrls: ['https://flow.google.com/*', 'https://labs.google/fx*'],
    targetBenefitId: 'google-flow-credits',
  },
  {
    id: 'dev-tab',
    label: 'Developer Program（裏タブ）',
    mode: 'tab',
    url: 'https://me.developers.google.com/benefits',
    matchUrls: ['https://me.developers.google.com/benefits*'],
    targetBenefitId: 'dev-genai-cloud-credit',
  },
];

let activeScan = {
  running: false,
  startedAt: null,
  completedAt: null,
  steps: {},
};

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function setStep(id, label, status, summary) {
  activeScan.steps[id] = { id, label, status, summary };
  await broadcastState('SCAN_PROGRESS', activeScan);
}

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function stripHtmlToText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function toGigabytes(value, unit) {
  const v = parseFloat(value);
  if (Number.isNaN(v)) return null;
  const u = (unit || '').toUpperCase();
  if (u === 'TB') return v * 1024;
  if (u === 'MB') return v / 1024;
  return v;
}

function extractStorageUsage(text) {
  const jpMatch = text.match(/(\d+(?:\.\d+)?)\s*(TB|GB)\s*中\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB)/i);
  if (jpMatch) {
    const totalGb = toGigabytes(jpMatch[1], jpMatch[2]);
    const usedGb = toGigabytes(jpMatch[3], jpMatch[4]);
    if (totalGb && usedGb !== null) {
      return { totalGb, usedGb, remainingGb: Math.max(0, totalGb - usedGb) };
    }
  }
  const enMatch = text.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)\s*(?:of|\/)\s*(\d+(?:\.\d+)?)\s*(TB|GB)/i);
  if (enMatch) {
    const usedGb = toGigabytes(enMatch[1], enMatch[2]);
    const totalGb = toGigabytes(enMatch[3], enMatch[4]);
    if (totalGb && usedGb !== null) {
      return { totalGb, usedGb, remainingGb: Math.max(0, totalGb - usedGb) };
    }
  }
  return null;
}

function extractProfileFromHtml(html) {
  const emailMatch = html.match(/([a-zA-Z0-9._%+-]+@gmail\.com)/i);
  if (!emailMatch) return null;
  return {
    email: emailMatch[1],
    name: emailMatch[1].split('@')[0],
    picture: null,
  };
}

/**
 * ① Google One ストレージ（画面ゼロの裏 fetch で最速取得）
 */
async function scanOneStorage(target) {
  await setStep(target.id, target.label, 'scanning', '取得中...');
  try {
    const res = await fetchWithTimeout('https://one.google.com/storage', {
      credentials: 'include',
      redirect: 'follow',
    });
    if (res.url && /accounts\.google\.com/i.test(res.url)) {
      await setStep(target.id, target.label, 'needs_login', 'Google 未ログイン');
      return null;
    }
    const html = await res.text();
    const text = stripHtmlToText(html);
    const profile = extractProfileFromHtml(html);
    const storage = extractStorageUsage(text);
    const items = [];
    let detectedPlan = null;

    if (storage) {
      if (storage.totalGb >= 28000) detectedPlan = 'ai-ultra-20x';
      else if (storage.totalGb >= 18000) detectedPlan = 'ai-ultra-5x';
      else if (storage.totalGb >= 1800) detectedPlan = 'ai-pro';
      else if (storage.totalGb >= 350) detectedPlan = 'ai-plus';

      const isTbUnit = detectedPlan === 'ai-ultra-5x' || detectedPlan === 'ai-ultra-20x';
      const remainingValue = isTbUnit
        ? Math.round((storage.remainingGb / 1024) * 10) / 10
        : Math.round(storage.remainingGb);
      const totalValue = isTbUnit
        ? Math.round((storage.totalGb / 1024) * 10) / 10
        : Math.round(storage.totalGb);
      const usedPct = storage.totalGb > 0 ? Math.round((storage.usedGb / storage.totalGb) * 100) : 0;
      const usedLabel = isTbUnit
        ? `使用中 ${(storage.usedGb / 1024).toFixed(1)} TB（${usedPct}%）`
        : `使用中 ${Math.round(storage.usedGb).toLocaleString()} GB（${usedPct}%）`;

      items.push({
        benefitId: 'cloud-storage-2tb',
        status: 'claimed',
        remaining: remainingValue,
        total: totalValue,
        noteLeft: usedLabel,
      });
    }

    await setStep(target.id, target.label, 'done', detectedPlan ? `プラン: ${detectedPlan}` : '確認完了');
    return {
      source: 'Chrome拡張 (裏通信: one-storage)',
      profile,
      plan: detectedPlan,
      items,
      collectedAt: new Date().toISOString(),
    };
  } catch (err) {
    await setStep(target.id, target.label, 'error', err.name === 'AbortError' ? 'タイムアウト' : '取得エラー');
    return null;
  }
}

function formatTargetSummary(target, payload) {
  const item = payload?.items?.find((i) => i.benefitId === target.targetBenefitId);
  if (!item) return '取得なし';
  if (target.targetBenefitId === 'colab-gpu' && typeof item.remaining === 'number') {
    return `残 ${item.remaining.toLocaleString()} CU`;
  }
  if (target.targetBenefitId === 'google-flow-credits' && typeof item.remaining === 'number') {
    return `残 ${item.remaining.toLocaleString()}`;
  }
  if (target.targetBenefitId === 'dev-genai-cloud-credit') {
    return item.unclaimedUsd > 0 ? `未請求 $${item.unclaimedUsd}` : '適用済み';
  }
  return `${payload.items.length}件検出`;
}

function sendExtractToTab(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_NOW' }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        resolve(null);
      } else {
        resolve(resp.payload || null);
      }
    });
  });
}

/**
 * ②〜④ 非アクティブタブ (active: false) で正規ページを開き、実測値が取れた瞬間に即クローズする
 */
async function scanViaBackgroundTab(target) {
  await setStep(target.id, target.label, 'scanning', '裏タブ読込中...');
  let createdTabId = null;
  let tabId = null;

  try {
    // すでにユーザーが対象ページを開いていれば再利用（新規タブは作らない・閉じない）
    const existing = await chrome.tabs.query({ url: target.matchUrls });
    if (existing.length > 0 && existing[0].id) {
      tabId = existing[0].id;
    } else {
      const tab = await chrome.tabs.create({ url: target.url, active: false });
      createdTabId = tab.id;
      tabId = tab.id;
    }

    const deadline = Date.now() + TAB_MAX_WAIT_MS;
    let bestPayload = null;

    while (Date.now() < deadline) {
      let tabInfo;
      try {
        tabInfo = await chrome.tabs.get(tabId);
      } catch {
        break;
      }

      if (tabInfo?.url && /accounts\.google\.com/i.test(tabInfo.url)) {
        await setStep(target.id, target.label, 'needs_login', '要ログイン');
        return null;
      }

      if (tabInfo?.status === 'complete' || !createdTabId) {
        const payload = await sendExtractToTab(tabId);
        if (payload) {
          if (payload.items?.length > 0 || payload.plan) {
            bestPayload = payload;
          }
          const hasTarget = payload.items?.some((i) => i.benefitId === target.targetBenefitId);
          if (hasTarget) {
            break;
          }
        }
      }
      await delay(TAB_POLL_INTERVAL_MS);
    }

    if (bestPayload && bestPayload.items?.length > 0) {
      await setStep(target.id, target.label, 'done', formatTargetSummary(target, bestPayload));
      return bestPayload;
    }

    await setStep(target.id, target.label, 'done', '残高表示なし');
    return bestPayload;
  } catch (err) {
    await setStep(target.id, target.label, 'error', err.message ? err.message.slice(0, 18) : '取得エラー');
    return null;
  } finally {
    // 自分が開いた裏タブは結果に関わらず 100% 確実に閉じる
    if (createdTabId !== null) {
      chrome.tabs.remove(createdTabId).catch(() => {});
    }
  }
}

async function scanSingleTarget(target) {
  if (target.mode === 'fetch') return scanOneStorage(target);
  return scanViaBackgroundTab(target);
}

async function mergeAndPersistResults(payloads) {
  const stored = await chrome.storage.local.get(['collectedCache', 'serverUrl']);
  const cache = stored.collectedCache || { plan: null, profile: null, items: {} };

  const planPriority = ['ai-ultra-20x', 'ai-ultra-5x', 'ai-pro', 'ai-plus'];
  let bestPlan = null;

  for (const p of payloads) {
    if (!p) continue;
    if (p.profile?.email) {
      cache.profile = {
        ...(cache.profile || {}),
        ...p.profile,
        picture: p.profile.picture || cache.profile?.picture || null,
      };
    }
    if (p.plan) {
      if (!bestPlan || p.source?.includes('one-')) {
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
  cache.source = 'Chrome拡張 (裏タブ実測同期)';

  await chrome.storage.local.set({ collectedCache: cache });

  const itemsList = Object.values(cache.items || {});
  const mergedPayload = {
    plan: cache.plan,
    profile: cache.profile,
    items: itemsList,
    source: cache.source,
    updatedAt: cache.updatedAt,
  };

  await broadcastState('EXTENSION_DATA_UPDATED', mergedPayload);

  const serverUrl = (stored.serverUrl || DEFAULT_SERVER_URL).replace(/\/$/, '');
  try {
    await fetchWithTimeout(
      `${serverUrl}/api/extension/collect`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: cache.profile?.email || undefined,
          plan: cache.plan || undefined,
          source: cache.source,
          items: itemsList,
        }),
      },
      2500
    );
  } catch {
    // サーバー未起動時は chrome.storage.local と直接ブリッジのみで完結
  }

  return mergedPayload;
}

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

  try {
    const results = await Promise.all(SCAN_TARGETS.map((target) => scanSingleTarget(target)));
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
  }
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

  if (msg?.type === 'CONTENT_PASSIVE_UPDATE' && msg.payload) {
    mergeAndPersistResults([msg.payload]).then((data) => sendResponse({ ok: true, data }));
    return true;
  }
});
