/**
 * Google One Expand — スリム化・画面ゼロ高速同期 Service Worker (v2.5.0)
 *
 * 確実に実測できる 2 系統のみへ極限までスリム化しました（タブ・ウィンドウ 0）：
 * 1. Google One ストレージ (https://one.google.com/storage) — 契約プラン＋実使用容量
 * 2. Google Colab 公式 CLI (http://localhost:8787/api/colab/usage) — 実測残 CU・稼働数
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';
const FETCH_TIMEOUT_MS = 6000;

const SCAN_TARGETS = [
  { id: 'one-storage', label: 'Google One（プラン・容量）' },
  { id: 'colab-cli', label: 'Colab GPU（公式 CLI）' },
];

let activeScan = {
  running: false,
  startedAt: null,
  completedAt: null,
  steps: {},
};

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
 * ① Google One ストレージ（契約プラン＋実使用容量を画面ゼロ 1 リクエストで取得）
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
      source: 'Chrome拡張 (Google One 裏通信)',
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

/**
 * ② Google Colab 公式 CLI (`colab usage`) をローカル同期サーバー経由で照会
 */
async function scanColabCli(target, serverUrl) {
  await setStep(target.id, target.label, 'scanning', 'CLI 照会中...');
  try {
    const res = await fetchWithTimeout(`${serverUrl}/api/colab/usage`, {}, 8000);
    if (!res.ok) {
      await setStep(target.id, target.label, 'idle', 'ローカル未接続');
      return null;
    }
    const data = await res.json();
    if (data.ok && data.colab) {
      const c = data.colab;
      await setStep(target.id, target.label, 'done', `残 ${c.remaining.toLocaleString()} CU`);
      return {
        source: 'Colab 公式 CLI',
        profile: null,
        plan: null,
        items: [
          {
            benefitId: 'colab-gpu',
            status: c.status,
            remaining: c.remaining,
            noteLeft: c.noteLeft,
          },
        ],
        collectedAt: c.collectedAt || new Date().toISOString(),
      };
    }
    if (data.needsAuth) {
      await setStep(target.id, target.label, 'needs_login', 'CLI 未認証');
    } else if (data.installed === false) {
      await setStep(target.id, target.label, 'idle', 'CLI 未導入');
    } else {
      await setStep(target.id, target.label, 'idle', '未取得');
    }
    return null;
  } catch {
    await setStep(target.id, target.label, 'idle', 'ローカル未起動');
    return null;
  }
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
      if (!bestPlan || p.source?.includes('Google One')) {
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
  cache.source = 'Chrome拡張 + Colab CLI';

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

  const stored = await chrome.storage.local.get(['serverUrl']);
  const serverUrl = (stored.serverUrl || DEFAULT_SERVER_URL).replace(/\/$/, '');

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
    const results = await Promise.all([
      scanOneStorage(SCAN_TARGETS[0]),
      scanColabCli(SCAN_TARGETS[1], serverUrl),
    ]);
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
