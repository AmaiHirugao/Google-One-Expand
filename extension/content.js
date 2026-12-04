/**
 * Google One Expand — パッシブ実測抽出コンテンツスクリプト (v2.2.0)
 *
 * ユーザーが通常操作で対象ポータル（Google One / Colab / Google Flow / Developer Program）を
 * 開いた際にも、同一オリジン API または描画済み DOM から実測残高を自動回収してキャッシュへ反映します。
 * （不要な AI Studio はスリム化により対象から除外済み）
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

function findNumericField(obj, candidateKeys, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 5) return null;
  for (const key of candidateKeys) {
    if (typeof obj[key] === 'number' && Number.isFinite(obj[key])) return obj[key];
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

async function extractPortalBenefitsAsync() {
  const host = location.hostname;
  const bodyText = document.body ? document.body.innerText : '';
  const items = [];
  let detectedPlan = null;
  const profile = extractGoogleAccountProfile();

  // 1. Google Developer Program (me.developers.google.com/benefits)
  if (host.includes('developers.google.com')) {
    const matches = bodyText.match(/\$(\d+(?:\.\d+)?)\s*(?:monthly\s*Gen\s*AI|月額\s*Gen\s*AI)/gi) || [];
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

  // 2. Google Colab (colab.research.google.com): 同一オリジン API を最優先し、DOM をフォールバック
  if (host.includes('colab.research.google.com')) {
    let colabItem = null;
    try {
      const res = await fetch('/tun/m/ccu-info', {
        credentials: 'include',
        headers: { 'X-Colab-Tunnel': 'Google', Accept: 'application/json' },
      });
      if (res.ok) {
        const json = parseGoogleJson(await res.text());
        const balance = json
          ? findNumericField(json, ['currentBalance', 'balance', 'remainingComputeUnits'])
          : null;
        if (balance !== null) {
          const remaining = Math.round(balance * 10) / 10;
          const rate = findNumericField(json, ['consumptionRateHourly', 'hourlyRate']) || 0;
          const activeCount = findNumericField(json, ['assignmentsCount', 'activeAssignments']) || 0;
          colabItem = {
            benefitId: 'colab-gpu',
            status: remaining < 30 ? 'expiring' : 'claimed',
            remaining,
            noteLeft:
              rate > 0
                ? `消費 ${rate.toFixed(2)} CU/時 • 稼働 ${activeCount}`
                : `稼働ランタイム ${activeCount} 件`,
          };
        }
      }
    } catch {
      // DOM フォールバックへ
    }

    if (!colabItem) {
      const cuMatch = bodyText.match(
        /(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+))?\s*(?:compute\s*units|コンピューティング\s*ユニット|CU|CCU)/i
      );
      if (cuMatch) {
        const remaining = parseFloat(cuMatch[1]);
        colabItem = {
          benefitId: 'colab-gpu',
          status: remaining < 30 ? 'expiring' : 'claimed',
          remaining,
        };
      }
    }
    if (colabItem) items.push(colabItem);
  }

  // 3. Google Flow (labs.google)
  if (host.includes('labs.google')) {
    let remaining = null;
    try {
      const sessionRes = await fetch('/fx/api/auth/session', { credentials: 'include' });
      if (sessionRes.ok) {
        const sessionData = parseGoogleJson(await sessionRes.text());
        const token = sessionData?.access_token || sessionData?.accessToken;
        if (token) {
          const creditRes = await fetch('https://aisandbox-pa.googleapis.com/v1/credits', {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
          });
          if (creditRes.ok) {
            const creditJson = parseGoogleJson(await creditRes.text());
            remaining = findNumericField(creditJson, ['credits', 'remainingCredits', 'availableCredits']);
          }
        }
      }
    } catch {
      // DOM フォールバックへ
    }

    if (remaining === null) {
      const flowMatch = bodyText.match(/(\d[\d,]*)\s*(?:credits?|クレジット)/i);
      if (flowMatch) {
        remaining = parseInt(flowMatch[1].replace(/,/g, ''), 10);
      }
    }
    if (remaining !== null && !Number.isNaN(remaining)) {
      items.push({
        benefitId: 'google-flow-credits',
        status: 'claimed',
        remaining: Math.round(remaining),
        noteLeft: 'Google Flow 実測残高',
      });
    }
  }

  // 4. Google One (one.google.com)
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
    } else {
      detectedPlan = detectPlanFromOnePage(bodyText);
    }

    if (/YouTube\s*Premium/i.test(bodyText)) {
      const explicitlyUnclaimed =
        /YouTube\s*Premium[\s\S]{0,120}(?:未有効化|今すぐ有効化|利用を開始|Activate|Redeem)/i.test(
          bodyText
        );
      items.push({
        benefitId: 'youtube-premium-lite',
        status: explicitlyUnclaimed ? 'unclaimed' : 'claimed',
      });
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
  extractPortalBenefitsAsync()
    .then((payload) => {
      if (payload.items.length > 0 || payload.plan || payload.profile?.email) {
        chrome.runtime.sendMessage({ type: 'CONTENT_PASSIVE_UPDATE', payload }).catch(() => {});
      }
    })
    .catch(() => {});
}

// SPA 描画完了を考慮して 2.5 秒後（＋Developer Program は 6 秒後にも再チェック）にパッシブ回収
setTimeout(runPassiveSync, 2500);
if (location.hostname.includes('developers.google.com')) {
  setTimeout(runPassiveSync, 6000);
}
