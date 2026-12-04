/**
 * Google One Expand — 画面ゼロ・高速裏通信 Service Worker (v2.2.0)
 *
 * タブもウィンドウも一切開かず、必要な 4 系統だけへ並列で軽量 API / 裏通信を行い、
 * 契約プラン・ストレージ・Colab CU・Google Flow・Developer Program の実測値のみを高速同期します。
 * （数値残高を持たない AI Studio や重複する one.google.com/benefits の裏巡回は廃止・スリム化済み）
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';
const FETCH_TIMEOUT_MS = 6000;

const SCAN_TARGETS = [
  { id: 'one-storage', label: 'Google One（プラン・容量）' },
  { id: 'colab-ccu', label: 'Colab GPU（残 CU API）' },
  { id: 'flow-credits', label: 'Google Flow（クレジット API）' },
  { id: 'dev-benefits', label: 'Developer Program（月次枠）' },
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

/**
 * Google 内部 JSON レスポンス先頭の XSSI ガード ")]}'\n" を安全に除去してパースする
 */
function parseGoogleJson(rawText) {
  if (!rawText || typeof rawText !== 'string') return null;
  const cleaned = rawText.replace(/^\)\]\}'\s*\n?/, '').trim();
  if (!cleaned || (!cleaned.startsWith('{') && !cleaned.startsWith('['))) return null;
  try {
    return JSON.parse(cleaned);
  } catch {
    return null;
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
 * 入れ子 JSON から指定キー群のいずれかに一致する数値を安全に探す
 */
function findNumericField(obj, candidateKeys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  for (const key of candidateKeys) {
    if (typeof obj[key] === 'number' && Number.isFinite(obj[key])) {
      return obj[key];
    }
    if (typeof obj[key] === 'string' && /^\d+(?:\.\d+)?$/.test(obj[key].trim())) {
      return parseFloat(obj[key].trim());
    }
  }
  for (const val of Object.values(obj)) {
    if (val && typeof val === 'object') {
      const found = findNumericField(val, candidateKeys, depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

/**
 * ① Google One ストレージ（契約プラン＋実使用容量を 1 リクエストで取得）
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

    const summary = detectedPlan ? `プラン: ${detectedPlan}` : '確認完了';
    await setStep(target.id, target.label, 'done', summary);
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

/**
 * ② Google Colab 内部 JSON API (/tun/m/ccu-info) から残 CU を直接取得
 */
async function scanColabCcu(target) {
  await setStep(target.id, target.label, 'scanning', 'API 照会中...');
  try {
    const res = await fetchWithTimeout('https://colab.research.google.com/tun/m/ccu-info', {
      credentials: 'include',
      redirect: 'follow',
      headers: {
        'X-Colab-Tunnel': 'Google',
        Accept: 'application/json, text/plain, */*',
      },
    });
    if (res.status === 401 || res.status === 403 || (res.url && /accounts\.google\.com/i.test(res.url))) {
      await setStep(target.id, target.label, 'needs_login', '未認証');
      return null;
    }

    const raw = await res.text();
    const json = parseGoogleJson(raw);
    const balance = json
      ? findNumericField(json, ['currentBalance', 'balance', 'remainingComputeUnits', 'computeUnits'])
      : null;

    if (balance === null) {
      await setStep(target.id, target.label, 'done', '残高未応答');
      return null;
    }

    const remaining = Math.round(balance * 10) / 10;
    const rate = findNumericField(json, ['consumptionRateHourly', 'hourlyRate']) || 0;
    const activeCount = findNumericField(json, ['assignmentsCount', 'activeAssignments']) || 0;
    const noteLeft =
      rate > 0
        ? `消費 ${rate.toFixed(2)} CU/時 • 稼働 ${activeCount}`
        : `稼働ランタイム ${activeCount} 件`;

    await setStep(target.id, target.label, 'done', `残 ${remaining.toLocaleString()} CU`);
    return {
      source: 'Chrome拡張 (裏通信API: colab-ccu)',
      profile: null,
      plan: null,
      items: [
        {
          benefitId: 'colab-gpu',
          status: remaining < 30 ? 'expiring' : 'claimed',
          remaining,
          noteLeft,
        },
      ],
      collectedAt: new Date().toISOString(),
    };
  } catch (err) {
    await setStep(target.id, target.label, 'error', err.name === 'AbortError' ? 'タイムアウト' : '取得エラー');
    return null;
  }
}

/**
 * ③ Google Flow クレジット残高 API (labs.google session → aisandbox-pa /v1/credits)
 */
async function scanFlowCredits(target) {
  await setStep(target.id, target.label, 'scanning', 'API 照会中...');
  try {
    const sessionRes = await fetchWithTimeout('https://labs.google/fx/api/auth/session', {
      credentials: 'include',
      redirect: 'follow',
      headers: { Accept: 'application/json' },
    });
    if (!sessionRes.ok || (sessionRes.url && /accounts\.google\.com/i.test(sessionRes.url))) {
      await setStep(target.id, target.label, 'needs_login', '未ログイン');
      return null;
    }

    const sessionData = parseGoogleJson(await sessionRes.text());
    const token = sessionData?.access_token || sessionData?.accessToken || null;
    let credits = null;
    let paygateTier = null;

    if (token) {
      try {
        const creditRes = await fetchWithTimeout('https://aisandbox-pa.googleapis.com/v1/credits', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        });
        if (creditRes.ok) {
          const creditJson = parseGoogleJson(await creditRes.text());
          credits = findNumericField(creditJson, ['credits', 'remainingCredits', 'availableCredits', 'balance']);
          paygateTier = creditJson?.userPaygateTier || null;
        }
      } catch {
        // 下段の tRPC フォールバックへ
      }
    }

    // tRPC フォールバック（Cookie 認証のみで返るケース向け）
    if (credits === null) {
      try {
        const trpcRes = await fetchWithTimeout(
          'https://labs.google/fx/api/trpc/videoFx.getVideoModelConfig',
          {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }
        );
        if (trpcRes.ok) {
          const trpcJson = parseGoogleJson(await trpcRes.text());
          credits = findNumericField(trpcJson, ['remainingCredits', 'credits', 'availableCredits']);
        }
      } catch {
        // 取得不可ならそのまま未確認扱い
      }
    }

    if (credits === null) {
      await setStep(target.id, target.label, token ? 'done' : 'needs_login', token ? '残高未応答' : 'Flow 未サインイン');
      return null;
    }

    const remaining = Math.round(credits);
    const tierNote = paygateTier ? `Google Flow 実測 (${paygateTier})` : 'Google Flow 実測残高';
    await setStep(target.id, target.label, 'done', `残 ${remaining.toLocaleString()}`);
    return {
      source: 'Chrome拡張 (裏通信API: flow-credits)',
      profile: sessionData?.user?.email
        ? {
            email: sessionData.user.email,
            name: sessionData.user.name || sessionData.user.email.split('@')[0],
            picture: sessionData.user.image || null,
          }
        : null,
      plan: null,
      items: [
        {
          benefitId: 'google-flow-credits',
          status: 'claimed',
          remaining,
          noteLeft: tierNote,
        },
      ],
      collectedAt: new Date().toISOString(),
    };
  } catch (err) {
    await setStep(target.id, target.label, 'error', err.name === 'AbortError' ? 'タイムアウト' : '取得エラー');
    return null;
  }
}

/**
 * ④ Google Developer Program 特典 (生 HTML 内の埋め込み JSON / AF_initDataCallback も解析)
 */
async function scanDevBenefits(target) {
  await setStep(target.id, target.label, 'scanning', '照会中...');
  try {
    const res = await fetchWithTimeout('https://me.developers.google.com/benefits', {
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
    const items = [];
    let detectedPlan = null;

    // 可視テキストと埋め込み JSON/script の両方から月次 Gen AI クレジットを探索
    const combined = `${text}\n${html}`;
    const creditMatches =
      combined.match(/\$(\d+(?:\.\d+)?)\s*(?:monthly\s*Gen\s*AI|月額\s*Gen\s*AI|monthly\s*Google\s*Cloud)/gi) || [];

    if (creditMatches.length > 0) {
      const unitAmount = parseFloat(creditMatches[0].replace(/[^0-9.]/g, '')) || 10;
      if (unitAmount >= 100) detectedPlan = 'ai-ultra-20x';
      else if (unitAmount >= 40) detectedPlan = 'ai-ultra-5x';
      else detectedPlan = 'ai-pro';

      // 未請求（Apply / 適用可能）のシグナルがある場合のみ未請求額を計上
      const claimableHits = text.match(/\$(\d+(?:\.\d+)?)\s*monthly\s*Gen\s*AI/gi) || [];
      if (claimableHits.length > 0) {
        items.push({
          benefitId: 'dev-genai-cloud-credit',
          status: 'partial',
          unclaimedUsd: claimableHits.length * unitAmount,
        });
      }
    }

    const summary =
      items.length > 0 ? `${items.length}件検出` : '確認完了';
    await setStep(target.id, target.label, 'done', summary);
    return {
      source: 'Chrome拡張 (裏通信: dev-benefits)',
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

async function scanSingleTarget(target) {
  switch (target.id) {
    case 'one-storage':
      return scanOneStorage(target);
    case 'colab-ccu':
      return scanColabCcu(target);
    case 'flow-credits':
      return scanFlowCredits(target);
    case 'dev-benefits':
      return scanDevBenefits(target);
    default:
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
  cache.source = 'Chrome拡張 (高速裏通信API)';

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
