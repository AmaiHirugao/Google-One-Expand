/**
 * Google One Expand — バックグラウンド全自動収集 Service Worker (v2.0.5)
 *
 * タブもウィンドウも一切開かず、拡張機能の Service Worker から
 * ログイン済み Cookie 付き fetch (credentials: 'include') で各ポータルを裏側で取得し、
 * 契約プラン・残高・プロフィールを抽出してダッシュボードへ即時反映します。
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';
const GITHUB_PAGES_URL = 'https://amaihirugao.github.io/Google-One-Expand/';

const SCAN_TARGETS = [
  {
    id: 'one-benefits',
    label: 'Google One 特典',
    url: 'https://one.google.com/benefits',
  },
  {
    id: 'one-storage',
    label: 'Google One ストレージ',
    url: 'https://one.google.com/storage',
  },
  {
    id: 'dev-benefits',
    label: 'Developer Program',
    url: 'https://me.developers.google.com/benefits',
  },
  {
    id: 'colab',
    label: 'Google Colab',
    url: 'https://colab.research.google.com/',
  },
  {
    id: 'ai-studio',
    label: 'Google AI Studio',
    url: 'https://aistudio.google.com/',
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
  const normalized = html.replace(/\\\//g, '/').replace(/\\u002f/gi, '/');
  const emailMatch = normalized.match(/([a-zA-Z0-9._%+-]+@gmail\.com)/i);
  if (!emailMatch) return null;
  const picMatch = normalized.match(
    /https:\/\/lh3\.googleusercontent\.com\/(?:a\/|ogw\/)[A-Za-z0-9_=-]+/
  );
  return {
    email: emailMatch[1],
    name: emailMatch[1].split('@')[0],
    picture: picMatch ? `${picMatch[0]}=s96-c` : null,
  };
}

function extractPayloadFromResponse(target, html) {
  const text = stripHtmlToText(html);
  const items = [];
  let detectedPlan = null;
  const profile = extractProfileFromHtml(html);

  if (target.id === 'dev-benefits') {
    const matches = text.match(/\$(\d+(?:\.\d+)?)\s*monthly\s*Gen\s*AI/gi) || [];
    if (matches.length > 0) {
      const unitAmount = parseFloat(matches[0].replace(/[^0-9.]/g, '')) || 10;
      if (unitAmount >= 100) detectedPlan = 'ai-ultra-20x';
      else if (unitAmount >= 40) detectedPlan = 'ai-ultra-5x';
      else detectedPlan = 'ai-pro';
      items.push({
        benefitId: 'dev-genai-cloud-credit',
        status: 'partial',
        unclaimedUsd: matches.length * unitAmount,
      });
    }
  }

  if (target.id === 'colab') {
    const cuMatch = text.match(
      /(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+))?\s*(?:compute\s*units|コンピューティング\s*ユニット|CU|CCU)/i
    );
    if (cuMatch) {
      const remaining = parseFloat(cuMatch[1]);
      items.push({
        benefitId: 'colab-gpu',
        status: remaining < 30 ? 'expiring' : 'claimed',
        remaining,
      });
    }
  }

  if (target.id === 'ai-studio') {
    const usdMatch = text.match(/\$(\d+(?:\.\d+)?)\s*(?:remaining|残り|credit)/i);
    if (usdMatch) {
      items.push({
        benefitId: 'ai-studio-gemini-api',
        status: 'expiring',
        remaining: parseFloat(usdMatch[1]),
      });
    }
  }

  if (target.id === 'one-benefits' || target.id === 'one-storage') {
    const storage = extractStorageUsage(text);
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

    if (/YouTube\s*Premium/i.test(text)) {
      const explicitlyUnclaimed = /YouTube\s*Premium[\s\S]{0,120}(?:未有効化|今すぐ有効化|利用を開始|Activate|Redeem)/i.test(
        text
      );
      items.push({
        benefitId: 'youtube-premium-lite',
        status: explicitlyUnclaimed ? 'unclaimed' : 'claimed',
      });
    }
    if (/Google\s*Health/i.test(text)) {
      items.push({ benefitId: 'google-health-premium', status: 'claimed' });
    }
    if (/Google\s*Home/i.test(text)) {
      items.push({ benefitId: 'google-home-premium', status: 'claimed' });
    }
  }

  return {
    source: `Chrome拡張 (裏通信: ${target.id})`,
    url: target.url,
    profile,
    plan: detectedPlan,
    items,
    collectedAt: new Date().toISOString(),
  };
}

/**
 * 1つのサービスをタブ・ウィンドウを一切開かずに fetch (Cookie付き) で取得する
 */
async function scanSingleTarget(target) {
  activeScan.steps[target.id] = {
    id: target.id,
    label: target.label,
    status: 'scanning',
    summary: '裏通信中...',
  };
  await broadcastState('SCAN_PROGRESS', activeScan);

  try {
    const res = await fetch(target.url, {
      credentials: 'include',
      redirect: 'follow',
    });

    if (res.url && /accounts\.google\.com/i.test(res.url)) {
      activeScan.steps[target.id] = {
        id: target.id,
        label: target.label,
        status: 'needs_login',
        summary: 'Google 未ログイン',
      };
      await broadcastState('SCAN_PROGRESS', activeScan);
      return null;
    }

    const html = await res.text();
    const payload = extractPayloadFromResponse(target, html);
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
  } catch (err) {
    activeScan.steps[target.id] = {
      id: target.id,
      label: target.label,
      status: 'error',
      summary: err.message || '取得エラー',
    };
    await broadcastState('SCAN_PROGRESS', activeScan);
    return null;
  }
}

/**
 * 収集結果をローカルキャッシュへ統合保存し、ダッシュボードとローカルサーバーへ配信する
 */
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
      };
    }
    if (p.plan) {
      if (!bestPlan) {
        bestPlan = p.plan;
      } else if (p.source?.includes('one-')) {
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
  cache.source = 'Chrome拡張 (完全裏通信)';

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
 * 全サービス並列バックグラウンドスキャンを実行する（ウィンドウ・タブを一切開かない）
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
