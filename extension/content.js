/**
 * Google One Expand — ポータル自動抽出コンテンツスクリプト (v2.0.0)
 *
 * Google Drive の OAuth 権限を一切要求せず、ログイン中の Google ポータル
 * （Google One / Developer Program / Colab / AI Studio）の画面から
 * プロフィール・契約プラン・ストレージ残量・クレジット残高を自動抽出します。
 */

/**
 * ページヘッダーの Google アカウントボタンからプロフィール（名前・メール・アイコン）を抽出する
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
    // "Google アカウント: 山田太郎 (taro@gmail.com)" のような形式から名前を抽出
    let name = email.split('@')[0];
    const nameMatch = label.match(/(?:Google\s*(?:アカウント|Account)\s*[:：]\s*)([^\n(（]+)/i);
    if (nameMatch && nameMatch[1]) {
      name = nameMatch[1].trim();
    }

    const img = el.querySelector('img');
    const picture = img?.src && /^https?:\/\//i.test(img.src) ? img.src : null;

    return { name, email, picture };
  }
  return null;
}

/**
 * Google One ページの「現在のプラン」表記のみから契約プランを検出する
 * （ページ内のアップセル広告「Google AI Ultra にアップグレード」等による誤認を防止）
 */
function detectPlanFromOnePage(bodyText) {
  const currentPlanMatch = bodyText.match(
    /(?:現在のプラン|ご利用中のプラン|Current\s*plan|Your\s*plan)[\s:：\n]{0,30}([^\n]{1,60})/i
  );
  if (currentPlanMatch) {
    const snippet = currentPlanMatch[1];
    if (/Google\s*AI\s*Ultra.*20x|30\s*TB/i.test(snippet)) return 'ai-ultra-20x';
    if (/Google\s*AI\s*Ultra|20\s*TB/i.test(snippet)) return 'ai-ultra-5x';
    if (/Google\s*AI\s*Pro|AI\s*プレミアム|Google\s*One\s*AI\s*Premium|2\s*TB|5\s*TB/i.test(snippet)) {
      return 'ai-pro';
    }
    if (/Google\s*AI\s*Plus|400\s*GB/i.test(snippet)) return 'ai-plus';
  }
  return null;
}

/**
 * 容量表記を GB 単位へ換算する
 */
function toGigabytes(value, unit) {
  const v = parseFloat(value);
  if (Number.isNaN(v)) return null;
  const u = (unit || '').toUpperCase();
  if (u === 'TB') return v * 1024;
  if (u === 'MB') return v / 1024;
  return v;
}

/**
 * Google One ストレージ画面から使用量・総容量を抽出する
 */
function extractStorageUsage(bodyText) {
  // 日本語例: "2 TB 中 428.5 GB を使用中" / "200 GB 中 15.2 GB を使用中"
  const jpMatch = bodyText.match(
    /(\d+(?:\.\d+)?)\s*(TB|GB)\s*中\s*(\d+(?:\.\d+)?)\s*(TB|GB|MB)/i
  );
  if (jpMatch) {
    const totalGb = toGigabytes(jpMatch[1], jpMatch[2]);
    const usedGb = toGigabytes(jpMatch[3], jpMatch[4]);
    if (totalGb && usedGb !== null) {
      return { totalGb, usedGb, remainingGb: Math.max(0, totalGb - usedGb) };
    }
  }

  // 英語・スラッシュ例: "428.5 GB of 2 TB used" / "428 GB / 2 TB"
  const enMatch = bodyText.match(
    /(\d+(?:\.\d+)?)\s*(TB|GB|MB)\s*(?:of|\/)\s*(\d+(?:\.\d+)?)\s*(TB|GB)/i
  );
  if (enMatch) {
    const usedGb = toGigabytes(enMatch[1], enMatch[2]);
    const totalGb = toGigabytes(enMatch[3], enMatch[4]);
    if (totalGb && usedGb !== null) {
      return { totalGb, usedGb, remainingGb: Math.max(0, totalGb - usedGb) };
    }
  }

  return null;
}

/**
 * 現在のページから特典・残高・プラン・プロフィールを抽出する
 */
function extractPortalBenefits() {
  const host = location.hostname;
  const bodyText = document.body ? document.body.innerText : '';
  const items = [];
  let detectedPlan = null;
  const profile = extractGoogleAccountProfile();

  // 1. Google Developer Program (me.developers.google.com/benefits)
  if (host.includes('developers.google.com')) {
    const matches = bodyText.match(/\$(\d+(?:\.\d+)?)\s*monthly\s*Gen\s*AI/gi) || [];
    const applyButtons = Array.from(document.querySelectorAll('button, a[role="button"]')).filter(
      (btn) => /^\s*(apply|適用|claim|受け取る)\s*$/i.test((btn.textContent || '').trim()) && !btn.disabled
    );
    if (matches.length > 0 || applyButtons.length > 0) {
      const unitAmount = matches[0] ? parseFloat(matches[0].replace(/[^0-9.]/g, '')) : 10;
      if (unitAmount >= 100) detectedPlan = 'ai-ultra-20x';
      else if (unitAmount >= 40) detectedPlan = 'ai-ultra-5x';
      else detectedPlan = 'ai-pro';

      const unclaimedCount = applyButtons.length > 0 ? applyButtons.length : matches.length;
      items.push({
        benefitId: 'dev-genai-cloud-credit',
        status: unclaimedCount > 0 ? 'partial' : 'claimed',
        unclaimedUsd: unclaimedCount * unitAmount,
      });
    }
  }

  // 2. Google Colab (colab.research.google.com)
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

  // 3. Google AI Studio (aistudio.google.com)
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

  // 4. Google One ページ (one.google.com/benefits, /storage)
  if (host.includes('one.google.com')) {
    const storage = extractStorageUsage(bodyText);
    if (storage) {
      if (storage.totalGb >= 28000) detectedPlan = 'ai-ultra-20x';
      else if (storage.totalGb >= 18000) detectedPlan = 'ai-ultra-5x';
      else if (storage.totalGb >= 1800) detectedPlan = 'ai-pro';
      else if (storage.totalGb >= 350) detectedPlan = 'ai-plus';

      // Ultraプランは TB 単位表示、Pro/Plus は GB 単位表示に合わせる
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
    } else {
      detectedPlan = detectPlanFromOnePage(bodyText);
    }

    if (/YouTube\s*Premium/i.test(bodyText)) {
      const explicitlyUnclaimed = /YouTube\s*Premium[\s\S]{0,120}(?:未有効化|今すぐ有効化|利用を開始|Activate|Redeem)/i.test(
        bodyText
      );
      items.push({
        benefitId: 'youtube-premium-lite',
        status: explicitlyUnclaimed ? 'unclaimed' : 'claimed',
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
    profile,
    plan: detectedPlan,
    items,
    collectedAt: new Date().toISOString(),
  };
}

// バックグラウンド Service Worker からの抽出要求に応答
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'EXTRACT_ONLY' || msg?.type === 'SCAN_AND_SYNC') {
    try {
      const payload = extractPortalBenefits();
      if (msg.type === 'SCAN_AND_SYNC') {
        chrome.runtime.sendMessage({ type: 'CONTENT_PASSIVE_UPDATE', payload }, (res) => {
          sendResponse({ ok: true, payload, result: res });
        });
        return true;
      }
      sendResponse({ ok: true, payload });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
    return true;
  }
});

// ユーザーが通常閲覧した際も自動で最新情報をバックグラウンドキャッシュへ反映
setTimeout(() => {
  const payload = extractPortalBenefits();
  if (payload.items.length > 0 || payload.plan || payload.profile?.email) {
    chrome.runtime.sendMessage({ type: 'CONTENT_PASSIVE_UPDATE', payload }).catch(() => {});
  }
}, 2800);
