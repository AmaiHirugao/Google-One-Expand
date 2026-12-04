/**
 * Google One Expand — 画面ゼロ・SAPISIDHASH 高速裏通信 Service Worker (v2.3.0)
 *
 * タブもウィンドウも一切開かず、chrome.cookies から SAPISIDHASH 認証ヘッダーを生成し、
 * declarativeNetRequest で正規 Origin / Referer を付与して Google 内部 JSON API を直接照会します。
 *
 * ロールバック基準コミット (v2.2.0): 63ac64d540756af6a30426ebad2918a7659df92bfadb47468d61e74acb39bf6e
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';
const FETCH_TIMEOUT_MS = 6500;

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

let originRulesReady = false;

/**
 * MV3 Service Worker からの fetch では Origin が chrome-extension:// になり
 * Google 側の SAPISIDHASH 検証で弾かれるため、対象 API への Origin / Referer を正規値に揃える
 */
async function ensureOriginRewriteRules() {
  if (originRulesReady || !chrome.declarativeNetRequest?.updateSessionRules) return;
  const rules = [
    {
      id: 101,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Origin', operation: 'set', value: 'https://colab.research.google.com' },
          { header: 'Referer', operation: 'set', value: 'https://colab.research.google.com/' },
        ],
      },
      condition: {
        urlFilter: '||colab.research.google.com/tun/',
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
    {
      id: 102,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Origin', operation: 'set', value: 'https://me.developers.google.com' },
          { header: 'Referer', operation: 'set', value: 'https://me.developers.google.com/' },
        ],
      },
      condition: {
        urlFilter: '||developerprofiles-pa.clients6.google.com/',
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
    {
      id: 103,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Origin', operation: 'set', value: 'https://me.developers.google.com' },
          { header: 'Referer', operation: 'set', value: 'https://me.developers.google.com/' },
        ],
      },
      condition: {
        urlFilter: '||developers-pa.clients6.google.com/',
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
    {
      id: 104,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Origin', operation: 'set', value: 'https://labs.google' },
          { header: 'Referer', operation: 'set', value: 'https://labs.google/fx' },
        ],
      },
      condition: {
        urlFilter: '||labs.google/fx/api/',
        resourceTypes: ['xmlhttprequest', 'other'],
      },
    },
  ];

  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: rules.map((r) => r.id),
      addRules: rules,
    });
    originRulesReady = true;
  } catch (err) {
    console.warn('[GOE] DNR rule setup failed:', err);
  }
}

async function sha1Hex(text) {
  const buf = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-1', buf);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function getCookieValue(url, name) {
  if (!chrome.cookies?.get) return null;
  try {
    const c = await chrome.cookies.get({ url, name });
    return c?.value || null;
  } catch {
    return null;
  }
}

/**
 * Google 内部 API 用の SAPISIDHASH / SAPISID1PHASH / SAPISID3PHASH 認証ヘッダーを生成する
 */
async function buildGoogleAuthHeaders(origin, authUser = '0') {
  const [sapisid, p1, p3] = await Promise.all([
    getCookieValue('https://google.com', 'SAPISID'),
    getCookieValue('https://google.com', '__Secure-1PAPISID'),
    getCookieValue('https://google.com', '__Secure-3PAPISID'),
  ]);

  const ts = Math.floor(Date.now() / 1000);
  const parts = [];
  const mainSid = sapisid || p3 || p1;
  if (mainSid) {
    parts.push(`SAPISIDHASH ${ts}_${await sha1Hex(`${ts} ${mainSid} ${origin}`)}`);
  }
  if (p1) {
    parts.push(`SAPISID1PHASH ${ts}_${await sha1Hex(`${ts} ${p1} ${origin}`)}`);
  }
  if (p3) {
    parts.push(`SAPISID3PHASH ${ts}_${await sha1Hex(`${ts} ${p3} ${origin}`)}`);
  }

  const headers = {
    'X-Origin': origin,
    'X-Goog-AuthUser': String(authUser),
    Accept: 'application/json, text/plain, */*',
  };
  if (parts.length > 0) {
    headers.Authorization = parts.join(' ');
  }
  return { headers, hasAuth: parts.length > 0 };
}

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

function findNumericField(obj, candidateKeys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 6) return null;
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

    const summary = detectedPlan ? `プラン: ${detectedPlan}` : `確認完了 (HTTP ${res.status})`;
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
 * ② Google Colab 内部 JSON API (/tun/m/ccu-info) へ SAPISIDHASH + X-Colab-Tunnel で直接照会
 */
async function scanColabCcu(target) {
  await setStep(target.id, target.label, 'scanning', 'SAPISIDHASH 照会中...');
  try {
    const { headers, hasAuth } = await buildGoogleAuthHeaders('https://colab.research.google.com', '0');
    headers['X-Colab-Tunnel'] = 'Google';

    const urls = [
      'https://colab.research.google.com/tun/m/ccu-info?authuser=0',
      'https://colab.research.google.com/tun/m/ccu-info',
    ];

    let lastStatus = 0;
    let lastPreview = '';
    for (const url of urls) {
      const res = await fetchWithTimeout(url, {
        credentials: 'include',
        redirect: 'follow',
        headers,
      });
      lastStatus = res.status;
      if (res.url && /accounts\.google\.com/i.test(res.url)) {
        await setStep(target.id, target.label, 'needs_login', 'Google 未ログイン');
        return null;
      }

      const raw = await res.text();
      lastPreview = raw.slice(0, 40).replace(/\s+/g, ' ');
      if (!res.ok) continue;

      const json = parseGoogleJson(raw);
      const balance = json
        ? findNumericField(json, ['currentBalance', 'balance', 'remainingComputeUnits', 'computeUnits'])
        : null;

      if (balance !== null) {
        const remaining = Math.round(balance * 10) / 10;
        const rate = findNumericField(json, ['consumptionRateHourly', 'hourlyRate']) || 0;
        const activeCount = findNumericField(json, ['assignmentsCount', 'activeAssignments']) || 0;
        const noteLeft =
          rate > 0
            ? `消費 ${rate.toFixed(2)} CU/時 • 稼働 ${activeCount}`
            : `稼働ランタイム ${activeCount} 件`;

        await setStep(target.id, target.label, 'done', `残 ${remaining.toLocaleString()} CU`);
        return {
          source: 'Chrome拡張 (SAPISIDHASH API: colab-ccu)',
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
      }
    }

    const reason = !hasAuth
      ? 'SAPISID Cookie なし'
      : lastStatus === 401 || lastStatus === 403
        ? `認証拒否 (HTTP ${lastStatus})`
        : `未応答 (HTTP ${lastStatus})`;
    console.info('[GOE] Colab ccu-info debug:', { lastStatus, hasAuth, lastPreview });
    await setStep(target.id, target.label, lastStatus === 401 || lastStatus === 403 ? 'needs_login' : 'done', reason);
    return null;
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
      await setStep(target.id, target.label, 'needs_login', `Flow 未サインイン (${sessionRes.status})`);
      return null;
    }

    const sessionData = parseGoogleJson(await sessionRes.text());
    const token = sessionData?.access_token || sessionData?.accessToken || null;
    let credits = null;
    let paygateTier = null;
    let lastStatus = sessionRes.status;

    if (token) {
      try {
        const creditRes = await fetchWithTimeout('https://aisandbox-pa.googleapis.com/v1/credits', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
        });
        lastStatus = creditRes.status;
        if (creditRes.ok) {
          const creditJson = parseGoogleJson(await creditRes.text());
          credits = findNumericField(creditJson, ['credits', 'remainingCredits', 'availableCredits', 'balance']);
          paygateTier = creditJson?.userPaygateTier || null;
        }
      } catch {
        // 下段の tRPC フォールバックへ
      }
    }

    if (credits === null) {
      try {
        const trpcRes = await fetchWithTimeout(
          'https://labs.google/fx/api/trpc/videoFx.getVideoModelConfig',
          {
            credentials: 'include',
            headers: { Accept: 'application/json' },
          }
        );
        lastStatus = trpcRes.status;
        if (trpcRes.ok) {
          const trpcJson = parseGoogleJson(await trpcRes.text());
          credits = findNumericField(trpcJson, ['remainingCredits', 'credits', 'availableCredits']);
        }
      } catch {
        // 取得不可
      }
    }

    if (credits === null) {
      await setStep(
        target.id,
        target.label,
        token ? 'done' : 'needs_login',
        token ? `残高未応答 (${lastStatus})` : 'Flow 未サインイン'
      );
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
 * ④ Developer Program 特典: HTML から API Key を抽出し、SAPISIDHASH で内部 clients6 API を直接照会
 */
async function scanDevBenefits(target) {
  await setStep(target.id, target.label, 'scanning', 'SAPISIDHASH 照会中...');
  try {
    const pageRes = await fetchWithTimeout('https://me.developers.google.com/benefits', {
      credentials: 'include',
      redirect: 'follow',
    });
    if (pageRes.url && /accounts\.google\.com/i.test(pageRes.url)) {
      await setStep(target.id, target.label, 'needs_login', 'Google 未ログイン');
      return null;
    }

    const html = await pageRes.text();
    const profile = extractProfileFromHtml(html);
    const apiKeyMatch = html.match(/AIza[0-9A-Za-z_-]{35}/);
    const apiKey = apiKeyMatch ? apiKeyMatch[0] : null;
    const { headers, hasAuth } = await buildGoogleAuthHeaders('https://me.developers.google.com', '0');
    const items = [];
    let detectedPlan = null;
    let lastApiStatus = 0;

    // 1) clients6 内部 API 候補を SAPISIDHASH + API Key で照会
    if (apiKey && hasAuth) {
      const endpoints = [
        `https://developerprofiles-pa.clients6.google.com/v1/users/me/benefits?key=${encodeURIComponent(apiKey)}`,
        `https://developerprofiles-pa.clients6.google.com/v1/benefits?key=${encodeURIComponent(apiKey)}`,
        `https://developers-pa.clients6.google.com/v1/users/me/benefits?key=${encodeURIComponent(apiKey)}`,
      ];

      for (const ep of endpoints) {
        try {
          const apiRes = await fetchWithTimeout(ep, {
            credentials: 'include',
            headers,
          });
          lastApiStatus = apiRes.status;
          if (!apiRes.ok) continue;

          const rawJson = await apiRes.text();
          const data = parseGoogleJson(rawJson);
          if (!data) continue;

          const serialized = JSON.stringify(data);
          const creditMatches =
            serialized.match(/\$(\d+(?:\.\d+)?)\s*(?:monthly\s*Gen\s*AI|monthly\s*Google\s*Cloud)/gi) || [];
          if (creditMatches.length > 0) {
            const unitAmount = parseFloat(creditMatches[0].replace(/[^0-9.]/g, '')) || 10;
            if (unitAmount >= 100) detectedPlan = 'ai-ultra-20x';
            else if (unitAmount >= 40) detectedPlan = 'ai-ultra-5x';
            else detectedPlan = 'ai-pro';

            const unclaimedCount = (serialized.match(/"(?:CLAIMABLE|UNCLAIMED|AVAILABLE|ELIGIBLE)"/gi) || []).length;
            items.push({
              benefitId: 'dev-genai-cloud-credit',
              status: unclaimedCount > 0 ? 'partial' : 'claimed',
              unclaimedUsd: unclaimedCount * unitAmount,
            });
            break;
          }
        } catch {
          // 次の候補へ
        }
      }
    }

    // 2) HTML テキストフォールバック
    if (items.length === 0) {
      const text = stripHtmlToText(html);
      const claimableHits = text.match(/\$(\d+(?:\.\d+)?)\s*monthly\s*Gen\s*AI/gi) || [];
      if (claimableHits.length > 0) {
        const unitAmount = parseFloat(claimableHits[0].replace(/[^0-9.]/g, '')) || 10;
        items.push({
          benefitId: 'dev-genai-cloud-credit',
          status: 'partial',
          unclaimedUsd: claimableHits.length * unitAmount,
        });
      }
    }

    const summary =
      items.length > 0
        ? `${items.length}件検出`
        : !apiKey
          ? 'APIキー未埋込 (SPA)'
          : lastApiStatus
            ? `API未応答 (${lastApiStatus})`
            : '確認完了';
    console.info('[GOE] Dev benefits debug:', { hasApiKey: Boolean(apiKey), hasAuth, lastApiStatus });
    await setStep(target.id, target.label, 'done', summary);
    return {
      source: 'Chrome拡張 (SAPISIDHASH: dev-benefits)',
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
  cache.source = 'Chrome拡張 (SAPISIDHASH 裏通信)';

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

  await ensureOriginRewriteRules();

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

chrome.runtime.onInstalled.addListener(() => {
  ensureOriginRewriteRules();
});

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
