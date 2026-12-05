/**
 * Google One Expand — 軽量パッシブ抽出コンテンツスクリプト (v2.5.0)
 *
 * ユーザーが通常操作で Google One または Developer Program を開いた際に、
 * 描画済み画面からプラン・ストレージ・未請求クレジットを自動回収します。
 */

function extractGoogleAccountProfile() {
  const candidates = document.querySelectorAll(
    'a[aria-label*="@"], button[aria-label*="@"], [aria-label*="Google アカウント"], [aria-label*="Google Account"]'
  );
  for (const el of candidates) {
    const label = el.getAttribute('aria-label') || '';
    const emailMatch = label.match(/([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
    if (!emailMatch) continue;

    const email = emailMatch[1];
    let name = email.split('@')[0];
    const nameMatch = label.match(/(?:Google\s*(?:アカウント|Account)\s*[:：]\s*)([^\n(（]+)/i);
    if (nameMatch && nameMatch[1]) name = nameMatch[1].trim();

    const img = el.querySelector('img');
    const picture = img?.src && /^https?:\/\//i.test(img.src) ? img.src : null;
    return { name, email, picture };
  }
  return null;
}

function toGigabytes(value, unit) {
  const v = parseFloat(value);
  if (Number.isNaN(v)) return null;
  const u = (unit || '').toUpperCase();
  if (u === 'TB') return v * 1024;
  if (u === 'MB') return v / 1024;
  return v;
}

function extractStorageUsage(bodyText) {
  const jpMatch = bodyText.match(/(\d+(?:\.\d+)?)\s*(TB|GB)\s*中\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB)/i);
  if (jpMatch) {
    const totalGb = toGigabytes(jpMatch[1], jpMatch[2]);
    const usedGb = toGigabytes(jpMatch[3], jpMatch[4]);
    if (totalGb && usedGb !== null) {
      return { totalGb, usedGb, remainingGb: Math.max(0, totalGb - usedGb) };
    }
  }
  const enMatch = bodyText.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)\s*(?:of|\/)\s*(\d+(?:\.\d+)?)\s*(TB|GB)/i);
  if (enMatch) {
    const usedGb = toGigabytes(enMatch[1], enMatch[2]);
    const totalGb = toGigabytes(enMatch[3], enMatch[4]);
    if (totalGb && usedGb !== null) {
      return { totalGb, usedGb, remainingGb: Math.max(0, totalGb - usedGb) };
    }
  }
  return null;
}

function extractPortalBenefits() {
  const host = location.hostname;
  const bodyText = document.body ? document.body.innerText : '';
  const items = [];
  let detectedPlan = null;
  const profile = extractGoogleAccountProfile();

  // 1. Google One (one.google.com)
  if (host.includes('one.google.com')) {
    const storage = extractStorageUsage(bodyText);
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
  }

  // 2. Google Developer Program (me.developers.google.com)
  if (host.includes('developers.google.com')) {
    const matches = bodyText.match(/\$(\d+(?:\.\d+)?)\s*(?:monthly\s*Gen\s*AI|月額)/gi) || [];
    const applyButtons = Array.from(document.querySelectorAll('button, a[role="button"]')).filter(
      (btn) => /^\s*(apply|適用|適用する|claim|受け取る)\s*$/i.test((btn.textContent || '').trim()) && !btn.disabled
    );
    if (matches.length > 0 || applyButtons.length > 0) {
      const unitAmount = matches[0] ? parseFloat(matches[0].replace(/[^0-9.]/g, '')) : 10;
      if (unitAmount >= 100) detectedPlan = 'ai-ultra-20x';
      else if (unitAmount >= 40) detectedPlan = 'ai-ultra-5x';
      else detectedPlan = 'ai-pro';

      if (applyButtons.length > 0) {
        items.push({
          benefitId: 'dev-genai-cloud-credit',
          status: 'partial',
          unclaimedUsd: applyButtons.length * unitAmount,
        });
      }
    }
  }

  return {
    source: `Chrome拡張 (ページ自動回収: ${host})`,
    url: location.href,
    profile,
    plan: detectedPlan,
    items,
    collectedAt: new Date().toISOString(),
  };
}

function runPassiveSync() {
  const payload = extractPortalBenefits();
  if (payload.items.length > 0 || payload.plan || payload.profile?.email) {
    chrome.runtime.sendMessage({ type: 'CONTENT_PASSIVE_UPDATE', payload }).catch(() => {});
  }
}

setTimeout(runPassiveSync, 2500);
if (location.hostname.includes('developers.google.com')) {
  setTimeout(runPassiveSync, 6000);
}
