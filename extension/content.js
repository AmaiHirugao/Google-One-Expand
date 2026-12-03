/**
 * Google One Expand — ポータル抽出コンテンツスクリプト
 * Google Drive の OAuth 権限を一切要求せず、ユーザーが閲覧している
 * Google One / Developer Program / Colab / AI Studio から契約プランと残高を抽出します。
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';

function detectPlanFromOnePage(bodyText) {
  if (/Google\s*AI\s*Ultra.*20x|30\s*TB/i.test(bodyText)) return 'ai-ultra-20x';
  if (/Google\s*AI\s*Ultra|20\s*TB/i.test(bodyText)) return 'ai-ultra-5x';
  if (/Google\s*AI\s*Pro|AI\s*プレミアム|2\s*TB|5\s*TB/i.test(bodyText)) return 'ai-pro';
  if (/Google\s*AI\s*Plus|400\s*GB/i.test(bodyText)) return 'ai-plus';
  return null;
}

function extractPortalBenefits() {
  const host = location.hostname;
  const bodyText = document.body ? document.body.innerText : '';
  const items = [];
  let detectedPlan = null;

  if (host.includes('developers.google.com')) {
    const matches = bodyText.match(/\$(\d+(?:\.\d+)?)\s*monthly\s*Gen\s*AI/gi) || [];
    const applyButtons = Array.from(document.querySelectorAll('button')).filter(
      (btn) => /apply|適用/i.test(btn.textContent || '') && !btn.disabled
    );
    if (matches.length > 0 || applyButtons.length > 0) {
      const unitAmount = matches[0] ? parseFloat(matches[0].replace(/[^0-9.]/g, '')) : 10;
      if (unitAmount >= 100) detectedPlan = 'ai-ultra-20x';
      else if (unitAmount >= 40) detectedPlan = 'ai-ultra-5x';
      else detectedPlan = 'ai-pro';

      const unclaimedCount = Math.max(applyButtons.length, matches.length);
      items.push({
        benefitId: 'dev-genai-cloud-credit',
        status: unclaimedCount > 0 ? 'partial' : 'claimed',
        unclaimedUsd: unclaimedCount * unitAmount,
      });
    }
  }

  if (host.includes('colab.research.google.com')) {
    const cuMatch = bodyText.match(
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

  if (host.includes('aistudio.google.com')) {
    const usdMatch = bodyText.match(/\$(\d+(?:\.\d+)?)\s*(?:remaining|残り|credit)/i);
    if (usdMatch) {
      items.push({
        benefitId: 'ai-studio-gemini-api',
        status: 'expiring',
        remaining: parseFloat(usdMatch[1]),
      });
    }
  }

  if (host.includes('one.google.com')) {
    detectedPlan = detectPlanFromOnePage(bodyText);

    if (/YouTube\s*Premium/i.test(bodyText)) {
      const active = /有効化済み|利用中|Active/i.test(bodyText);
      items.push({
        benefitId: 'youtube-premium-lite',
        status: active ? 'claimed' : 'unclaimed',
      });
    }
    if (/Google\s*Health/i.test(bodyText)) {
      items.push({ benefitId: 'google-health-premium', status: 'claimed' });
    }
    if (/Google\s*Home/i.test(bodyText)) {
      items.push({ benefitId: 'google-home-premium', status: 'claimed' });
    }
  }

  return {
    source: `Chrome拡張 (${host})`,
    url: location.href,
    plan: detectedPlan,
    items,
    collectedAt: new Date().toISOString(),
  };
}

async function saveAndPush(payload) {
  if (!payload.items.length && !payload.plan) {
    return { ok: true, mergedCount: 0, skipped: true };
  }

  const stored = await chrome.storage.local.get(['serverUrl', 'accountEmail', 'collectedCache']);
  const cache = stored.collectedCache || { plan: null, items: {} };
  if (payload.plan) cache.plan = payload.plan;
  for (const item of payload.items) {
    cache.items[item.benefitId] = item;
  }
  cache.updatedAt = payload.collectedAt;
  cache.source = payload.source;
  await chrome.storage.local.set({ collectedCache: cache });

  const serverUrl = (stored.serverUrl || DEFAULT_SERVER_URL).replace(/\/$/, '');
  try {
    const res = await fetch(`${serverUrl}/api/extension/collect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: stored.accountEmail || undefined,
        plan: payload.plan || cache.plan || undefined,
        source: payload.source,
        items: payload.items,
      }),
    });
    return await res.json();
  } catch {
    return { ok: true, cachedOnly: true, mergedCount: payload.items.length };
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'SCAN_AND_SYNC') {
    const payload = extractPortalBenefits();
    saveAndPush(payload)
      .then((result) => sendResponse({ ok: true, payload, result }))
      .catch((err) => sendResponse({ ok: false, error: err.message, payload }));
    return true;
  }
});

setTimeout(() => {
  const payload = extractPortalBenefits();
  if (payload.items.length > 0 || payload.plan) {
    saveAndPush(payload).catch(() => {});
  }
}, 2500);
