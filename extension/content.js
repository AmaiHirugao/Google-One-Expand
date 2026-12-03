/**
 * Google One Expand — コンテンツスクリプト（テキストパターン抽出）
 * Google側の難読化CSSクラスに依存せず、ページ本文のテキストパターンから
 * 未請求クレジット額・Colab残CU・標準特典の受取状態を抽出して同期サーバーへ送信します。
 */

const DEFAULT_SERVER_URL = 'http://localhost:8787';

function extractPortalBenefits() {
  const host = location.hostname;
  const bodyText = document.body ? document.body.innerText : '';
  const items = [];

  if (host.includes('developers.google.com')) {
    const matches = bodyText.match(/\$(\d+(?:\.\d+)?)\s*monthly\s*Gen\s*AI/gi) || [];
    const applyButtons = Array.from(document.querySelectorAll('button')).filter(
      (btn) => /apply|適用/i.test(btn.textContent || '') && !btn.disabled
    );
    if (matches.length > 0 || applyButtons.length > 0) {
      const unitAmount = matches[0] ? parseFloat(matches[0].replace(/[^0-9.]/g, '')) : 10;
      const unclaimedCount = Math.max(applyButtons.length, matches.length);
      items.push({
        benefitId: 'dev-genai-cloud-credit',
        status: unclaimedCount > 0 ? 'partial' : 'claimed',
        unclaimedUsd: unclaimedCount * unitAmount,
      });
    }
  }

  if (host.includes('colab.research.google.com')) {
    const cuMatch = bodyText.match(/(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+))?\s*(?:compute\s*units|コンピューティング\s*ユニット|CU|CCU)/i);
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
    items,
  };
}

async function pushToSyncServer(payload) {
  if (!payload.items.length) return { ok: true, mergedCount: 0, skipped: true };
  const stored = await chrome.storage.local.get(['serverUrl', 'accountEmail']);
  const serverUrl = (stored.serverUrl || DEFAULT_SERVER_URL).replace(/\/$/, '');

  const res = await fetch(`${serverUrl}/api/extension/collect`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: stored.accountEmail || undefined,
      source: payload.source,
      items: payload.items,
    }),
  });
  return res.json();
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'SCAN_AND_SYNC') {
    const payload = extractPortalBenefits();
    pushToSyncServer(payload)
      .then((result) => sendResponse({ ok: true, payload, result }))
      .catch((err) => sendResponse({ ok: false, error: err.message, payload }));
    return true;
  }
});

setTimeout(() => {
  const payload = extractPortalBenefits();
  if (payload.items.length > 0) {
    pushToSyncServer(payload).catch(() => {});
  }
}, 2500);
