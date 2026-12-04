/**
 * Google One Expand — 正規APIキャプチャ＋DOM二重抽出コンテンツスクリプト (v2.4.0)
 *
 * network-hook.js (MAIN world) から届く本物の API JSON レスポンスと、
 * 描画済み DOM の両方から実測残高・未請求特典を抽出し、background.js へ返します。
 */

const capturedByNetwork = {};
let lastSentSignature = '';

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
  if (!obj || typeof obj !== 'object' || depth > 7) return null;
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
 * network-hook.js がページ正規通信から読み取ったレスポンスを解析する
 */
function handleCapturedNetworkPayload(url, body) {
  const host = location.hostname;
  const json = parseGoogleJson(body);

  // 1. Colab GPU 残 CU
  if (host.includes('colab.research.google.com')) {
    let balance = json
      ? findNumericField(json, [
          'currentBalance',
          'computeUnitsBalance',
          'remainingComputeUnits',
          'ccuBalance',
          'availableComputeUnits',
        ])
      : null;

    if (balance === null) {
      const m = body.match(/"(?:currentBalance|computeUnitsBalance|remainingComputeUnits|ccuBalance)"\s*:\s*(\d+(?:\.\d+)?)/i);
      if (m) balance = parseFloat(m[1]);
    }

    if (balance !== null && balance >= 0 && balance <= 100000) {
      const remaining = Math.round(balance * 10) / 10;
      const rate = json ? findNumericField(json, ['consumptionRateHourly', 'hourlyRate']) || 0 : 0;
      const activeCount = json ? findNumericField(json, ['assignmentsCount', 'activeAssignments']) || 0 : 0;
      capturedByNetwork['colab-gpu'] = {
        benefitId: 'colab-gpu',
        status: remaining < 30 ? 'expiring' : 'claimed',
        remaining,
        noteLeft:
          rate > 0
            ? `消費 ${rate.toFixed(2)} CU/時 • 稼働 ${activeCount}`
            : `稼働ランタイム ${activeCount} 件`,
      };
      notifyPassiveUpdateIfChanged();
    }
  }

  // 2. Google Flow AI クレジット
  if (host.includes('flow.google.com') || host.includes('labs.google')) {
    let credits = json
      ? findNumericField(json, [
          'remainingCredits',
          'creditsRemaining',
          'availableCredits',
          'creditBalance',
          'credits',
        ])
      : null;

    if (credits === null) {
      const m = body.match(/"(?:remainingCredits|creditsRemaining|availableCredits|creditBalance|credits)"\s*:\s*(\d+(?:\.\d+)?)/i);
      if (m) credits = parseFloat(m[1]);
    }

    if (credits !== null && credits >= 0 && credits <= 500000) {
      capturedByNetwork['google-flow-credits'] = {
        benefitId: 'google-flow-credits',
        status: 'claimed',
        remaining: Math.round(credits),
        noteLeft: 'Google Flow 実測残高',
      };
      notifyPassiveUpdateIfChanged();
    }
  }

  // 3. Developer Program 月次クレジット
  if (host.includes('developers.google.com')) {
    const creditMatches =
      body.match(/\$(\d+(?:\.\d+)?)\s*(?:monthly\s*Gen\s*AI|monthly\s*Google\s*Cloud|月額)/gi) || [];
    if (creditMatches.length > 0) {
      const unitAmount = parseFloat(creditMatches[0].replace(/[^0-9.]/g, '')) || 10;
      const claimableCount = (body.match(/"(?:CLAIMABLE|UNCLAIMED|AVAILABLE|ELIGIBLE)"/gi) || []).length;
      const appliedCount = (body.match(/"(?:CLAIMED|APPLIED|REDEEMED|ACTIVE)"/gi) || []).length;
      if (claimableCount > 0 || appliedCount > 0) {
        capturedByNetwork['dev-genai-cloud-credit'] = {
          benefitId: 'dev-genai-cloud-credit',
          status: claimableCount > 0 ? 'partial' : 'claimed',
          unclaimedUsd: claimableCount * unitAmount,
        };
        notifyPassiveUpdateIfChanged();
      }
    }
  }
}

window.addEventListener('message', (event) => {
  if (event.source !== window || !event.data || event.data.type !== 'GOE_NET_CAPTURE') return;
  handleCapturedNetworkPayload(event.data.url, event.data.body);
});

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

function extractFromDom() {
  const host = location.hostname;
  const bodyText = document.body ? document.body.innerText : '';
  const items = [];
  let detectedPlan = null;

  // 1. Developer Program (me.developers.google.com/benefits)
  if (host.includes('developers.google.com')) {
    const matches =
      bodyText.match(/\$(\d+(?:\.\d+)?)\s*(?:monthly\s*Gen\s*AI|monthly\s*Google\s*Cloud|月額|毎月)/gi) || [];
    const applyButtons = Array.from(document.querySelectorAll('button, a[role="button"]')).filter((btn) => {
      const txt = (btn.textContent || '').trim();
      return /^(apply|適用|適用する|claim|受け取る|特典を適用|クレジットを適用)$/i.test(txt) && !btn.disabled;
    });
    const hasAppliedText = /(?:適用済み|受取済み|利用中|Applied|Claimed|Redeemed)/i.test(bodyText);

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
      } else if (hasAppliedText) {
        items.push({
          benefitId: 'dev-genai-cloud-credit',
          status: 'claimed',
          unclaimedUsd: 0,
        });
      }
    }

    if (/Google\s*Skills|Cloud\s*Innovators/i.test(bodyText) && /35/.test(bodyText)) {
      const skillsClaimed = /(?:Google\s*Skills|Cloud\s*Innovators)[\s\S]{0,120}(?:適用済み|参加済み|利用中|Active|Joined|Claimed)/i.test(
        bodyText
      );
      items.push({
        benefitId: 'google-cloud-bonus',
        status: skillsClaimed ? 'claimed' : 'unclaimed',
      });
    }
  }

  // 2. Google Colab (colab.research.google.com)
  if (host.includes('colab.research.google.com')) {
    const patterns = [
      /(?:利用可能|残り|残高|Available|Balance)[^\d\n]{0,20}(\d+(?:\.\d+)?)\s*(?:コンピューティング\s*ユニット|compute\s*units?|CU|CCU)?/i,
      /(\d+(?:\.\d+)?)\s*(?:\/\s*\d+)?\s*(?:コンピューティング\s*ユニット|compute\s*units?|CU|CCU)\s*(?:利用可能|残り|available|remaining)/i,
      /(\d+(?:\.\d+)?)\s*(?:コンピューティング\s*ユニット|compute\s*units?)/i,
    ];
    for (const re of patterns) {
      const m = bodyText.match(re);
      if (m) {
        const val = parseFloat(m[1]);
        if (!Number.isNaN(val) && val >= 0 && val <= 100000) {
          // 料金表の定数（100, 500等）だけの誤爆を避け、「利用可能/残り/残高/available/balance」とセットのものを優先
          if (re === patterns[2] && !/(?:利用可能|残り|残高|available|balance|remaining)/i.test(bodyText)) {
            continue;
          }
          items.push({
            benefitId: 'colab-gpu',
            status: val < 30 ? 'expiring' : 'claimed',
            remaining: Math.round(val * 10) / 10,
            noteLeft: 'Colab 画面実測',
          });
          break;
        }
      }
    }
  }

  // 3. Google Flow (flow.google.com / labs.google)
  if (host.includes('flow.google.com') || host.includes('labs.google')) {
    const flowPatterns = [
      /(?:AI\s*クレジット|クレジット残高|残りクレジット|Credits?\s*(?:left|remaining|balance)?)[^\d\n]{0,16}(\d[\d,]*)/i,
      /(\d[\d,]*)\s*(?:AI\s*)?(?:credits?|クレジット)\s*(?:残り|left|remaining|利用可能)?/i,
    ];
    for (const re of flowPatterns) {
      const m = bodyText.match(re);
      if (m) {
        const val = parseInt(m[1].replace(/,/g, ''), 10);
        if (!Number.isNaN(val) && val >= 0 && val <= 500000) {
          items.push({
            benefitId: 'google-flow-credits',
            status: 'claimed',
            remaining: val,
            noteLeft: 'Google Flow 実測残高',
          });
          break;
        }
      }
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
    }
  }

  return { items, detectedPlan };
}

function buildMergedPayload() {
  const domResult = extractFromDom();
  const mergedMap = {};
  for (const item of domResult.items) {
    mergedMap[item.benefitId] = item;
  }
  // ネットワークキャプチャ由来の生 JSON を優先マージ
  for (const [id, item] of Object.entries(capturedByNetwork)) {
    mergedMap[id] = { ...(mergedMap[id] || {}), ...item };
  }
  return {
    source: `Chrome拡張 (裏タブ実測: ${location.hostname})`,
    url: location.href,
    profile: extractGoogleAccountProfile(),
    plan: domResult.detectedPlan,
    items: Object.values(mergedMap),
    collectedAt: new Date().toISOString(),
  };
}

function notifyPassiveUpdateIfChanged() {
  const payload = buildMergedPayload();
  if (payload.items.length === 0 && !payload.plan) return;
  const sig = JSON.stringify({ plan: payload.plan, items: payload.items });
  if (sig === lastSentSignature) return;
  lastSentSignature = sig;
  chrome.runtime.sendMessage({ type: 'CONTENT_PASSIVE_UPDATE', payload }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'EXTRACT_NOW') {
    try {
      const payload = buildMergedPayload();
      sendResponse({ ok: true, payload });
    } catch (err) {
      sendResponse({ ok: false, error: err.message });
    }
    return true;
  }
});

// 通常の閲覧時にもパッシブ回収
setTimeout(notifyPassiveUpdateIfChanged, 2500);
setTimeout(notifyPassiveUpdateIfChanged, 6000);
