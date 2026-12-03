/**
 * Google One — AI 特典統合ダッシュボード
 * カタログ (data/benefits.json) とローカル状態 (localStorage) を統合し、
 * モックアップ準拠の 16:9 バナーカード・KPIサマリー・詳細モーダルを連動描画します。
 */

const STORAGE_KEY = 'google_one_expand_state_v2';

const state = {
  catalog: null,
  plan: 'ai-pro',
  nav: 'benefits', // 'home' | 'storage' | 'benefits' | 'family' | 'google-ai'
  category: 'all',
  statusFilter: 'all',
  sortBy: 'recommend',
  userOverrides: {}, // { [id]: { status, remaining, unclaimedUsd } }
  selectedBenefitId: null,
};

const els = {
  planSelect: document.getElementById('planSelect'),
  planBadgeLabel: document.getElementById('planBadgeLabel'),
  mobileMenuBtn: document.getElementById('mobileMenuBtn'),
  sidebar: document.getElementById('sidebar'),
  navItems: document.querySelectorAll('.nav-item'),
  navUnclaimedBadge: document.getElementById('navUnclaimedBadge'),
  pageTitle: document.getElementById('pageTitle'),
  pageSubtitle: document.getElementById('pageSubtitle'),
  totalSummaryText: document.getElementById('totalSummaryText'),
  kpiUnclaimedCard: document.getElementById('kpiUnclaimedCard'),
  kpiUnclaimedCount: document.getElementById('kpiUnclaimedCount'),
  kpiUnclaimedAmount: document.getElementById('kpiUnclaimedAmount'),
  kpiColabCard: document.getElementById('kpiColabCard'),
  kpiColabPercent: document.getElementById('kpiColabPercent'),
  kpiColabValue: document.getElementById('kpiColabValue'),
  kpiColabUnit: document.getElementById('kpiColabUnit'),
  kpiColabBar: document.getElementById('kpiColabBar'),
  kpiExpiringCard: document.getElementById('kpiExpiringCard'),
  kpiExpiringCount: document.getElementById('kpiExpiringCount'),
  kpiClaimedPercent: document.getElementById('kpiClaimedPercent'),
  kpiClaimedValue: document.getElementById('kpiClaimedValue'),
  kpiClaimedTotal: document.getElementById('kpiClaimedTotal'),
  kpiClaimedBar: document.getElementById('kpiClaimedBar'),
  categoryPills: document.getElementById('categoryPills'),
  statusFilter: document.getElementById('statusFilter'),
  sortSelect: document.getElementById('sortSelect'),
  contextBanner: document.getElementById('contextBanner'),
  contextBannerText: document.getElementById('contextBannerText'),
  backToAllBtn: document.getElementById('backToAllBtn'),
  benefitsGrid: document.getElementById('benefitsGrid'),
  syncBtn: document.getElementById('syncBtn'),
  helpBtn: document.getElementById('helpBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  detailModal: document.getElementById('detailModal'),
  closeModalBtn: document.getElementById('closeModalBtn'),
  modalBannerSlot: document.getElementById('modalBannerSlot'),
  modalSubline: document.getElementById('modalSubline'),
  modalTitle: document.getElementById('modalTitle'),
  modalDesc: document.getElementById('modalDesc'),
  modalQuickClaimBox: document.getElementById('modalQuickClaimBox'),
  modalQuickClaimTitle: document.getElementById('modalQuickClaimTitle'),
  modalQuickClaimDesc: document.getElementById('modalQuickClaimDesc'),
  modalQuickClaimBtn: document.getElementById('modalQuickClaimBtn'),
  modalHowTo: document.getElementById('modalHowTo'),
  modalStatusSelect: document.getElementById('modalStatusSelect'),
  modalResourceRow: document.getElementById('modalResourceRow'),
  modalResourceUnit: document.getElementById('modalResourceUnit'),
  modalRemainingInput: document.getElementById('modalRemainingInput'),
  modalRemainingRange: document.getElementById('modalRemainingRange'),
  modalResourceMax: document.getElementById('modalResourceMax'),
  modalDocsLink: document.getElementById('modalDocsLink'),
  modalClaimLink: document.getElementById('modalClaimLink'),
  settingsModal: document.getElementById('settingsModal'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),
  catalogMetaText: document.getElementById('catalogMetaText'),
  resetStateBtn: document.getElementById('resetStateBtn'),
  toast: document.getElementById('toast'),
};

let toastTimer = null;

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
}
window.showToast = showToast;

function loadUserState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.plan) {
      state.plan = parsed.plan === 'ai-ultra' ? 'ai-ultra-20x' : parsed.plan;
    }
    if (parsed.userOverrides) state.userOverrides = parsed.userOverrides;
  } catch (e) {
    console.warn('ローカル状態の読み込みに失敗:', e);
  }
}

function saveUserState(skipRemoteSync = false) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ plan: state.plan, userOverrides: state.userOverrides })
    );
    if (!skipRemoteSync && window.GoogleOneAuthSync) {
      window.GoogleOneAuthSync.pushDashboardState(state.plan, state.userOverrides);
    }
  } catch (e) {
    console.warn('ローカル状態の保存に失敗:', e);
  }
}

function getOverrideKey(benefitId) {
  return `${state.plan}:${benefitId}`;
}

function getEffectiveBenefit(rawBenefit) {
  const planOv = (rawBenefit.planOverrides && rawBenefit.planOverrides[state.plan]) || {};
  const b = {
    ...rawBenefit,
    ...planOv,
    resource: rawBenefit.resource
      ? { ...rawBenefit.resource, ...(planOv.resource || {}) }
      : planOv.resource || null,
  };

  const ov = state.userOverrides[getOverrideKey(b.id)] || {};
  const status = ov.status || b.defaultStatus;
  const isUnclaimedGroup = status === 'unclaimed' || status === 'partial';
  const unclaimedUsd =
    typeof ov.unclaimedUsd === 'number'
      ? ov.unclaimedUsd
      : isUnclaimedGroup
      ? b.unclaimedUsd || 0
      : 0;

  const resource = b.resource
    ? {
        ...b.resource,
        remaining:
          typeof ov.remaining === 'number' ? ov.remaining : b.resource.remaining,
      }
    : null;

  return {
    ...b,
    status,
    unclaimedUsd,
    resource,
    ctaLabel: isUnclaimedGroup ? b.ctaLabel || '受け取る' : '詳細',
    ctaPrimary: isUnclaimedGroup,
  };
}

function getPlanBenefits() {
  if (!state.catalog) return [];
  return state.catalog.benefits
    .filter((b) => b.plans.includes(state.plan))
    .map(getEffectiveBenefit);
}

function getStatusMeta(status) {
  switch (status) {
    case 'partial':
      return { label: '一部未請求', cls: 'status-partial' };
    case 'expiring':
      return { label: '利用中・期限間近', cls: 'status-expiring' };
    case 'unclaimed':
      return { label: '未受取', cls: 'status-unclaimed' };
    case 'claimed':
    default:
      return { label: '受取済み・利用中', cls: 'status-claimed' };
  }
}

/**
 * サービス固有の 16:9 バナーHTMLを生成する
 */
function buildBannerInner(b) {
  if (b.image) {
    return '';
  }
  const title = b.bannerTitle || b.title;
  const sub = b.bannerSub || '';

  switch (b.bannerType) {
    case 'dev-cloud':
      return `
        <div class="banner-visual-card dark-glass">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none">
            <path d="M6.5 18.5h11a4 4 0 0 0 .8-7.92A5.5 5.5 0 0 0 7.7 8.4 4.5 4.5 0 0 0 6.5 18.5z" fill="#4285f4"/>
            <path d="M12 6.5a5.5 5.5 0 0 1 5.3 4.08A4 4 0 0 1 17.5 18.5H12V6.5z" fill="#ea4335" opacity=".9"/>
            <path d="M6.5 18.5a4.5 4.5 0 0 1-1.2-8.84L12 13v5.5H6.5z" fill="#34a853"/>
            <path d="M12 13l5.5 5.5H12V13z" fill="#fbbc04"/>
          </svg>
          <div>
            <div class="bv-title">${title}</div>
            <div class="bv-sub">${sub}</div>
          </div>
        </div>
      `;
    case 'colab':
      return `
        <div class="banner-visual-plain">
          <svg width="40" height="24" viewBox="0 0 48 28" fill="none">
            <path d="M14 6a8 8 0 1 0 5.66 13.66l-2.83-2.83A4 4 0 1 1 14 10c1.1 0 2.1.45 2.83 1.17l2.83-2.83A7.96 7.96 0 0 0 14 6z" fill="#f9ab00"/>
            <path d="M34 6a7.96 7.96 0 0 0-5.66 2.34l2.83 2.83A4 4 0 1 1 34 18a4 4 0 0 1-2.83-1.17l-2.83 2.83A8 8 0 1 0 34 6z" fill="#e37400"/>
          </svg>
          <div style="color:#5c3d00;">
            <div class="bv-title">${title}</div>
            <div class="bv-sub" style="color:#8c5800;">${sub}</div>
          </div>
        </div>
        <span class="banner-watermark">GPU</span>
      `;
    case 'ai-studio':
      return `
        <div class="banner-visual-card">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="#1a73e8"><path d="M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3L12 2z"/></svg>
          <div>
            <div class="bv-title" style="color:#202124;">${title}</div>
            <div class="bv-sub" style="color:#1a73e8;">${sub}</div>
          </div>
        </div>
      `;
    case 'gcloud':
      return `
        <div class="banner-visual-card">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="#1a73e8"><path d="M19.35 10.04A7.49 7.49 0 0 0 12 4C9.11 4 6.6 5.64 5.35 8.04A5.994 5.994 0 0 0 0 14c0 3.31 2.69 6 6 6h13c2.76 0 5-2.24 5-5 0-2.64-2.05-4.78-4.65-4.96z"/></svg>
          <div>
            <div class="bv-title" style="color:#202124;">${title}</div>
            <div class="bv-sub" style="color:#137333;">${sub}</div>
          </div>
        </div>
      `;
    case 'flow':
      return `
        <div class="banner-visual-card">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#673ab7" stroke-width="2"><polygon points="5 3 19 12 5 21 5 3" fill="#673ab7"/></svg>
          <div>
            <div class="bv-title" style="color:#202124;">${title}</div>
            <div class="bv-sub" style="color:#5e35b1;">${sub}</div>
          </div>
        </div>
      `;
    case 'antigravity':
      return `
        <div class="banner-visual-card dark-glass">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#38bdf8" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 3v18M3 12h18"/></svg>
          <div>
            <div class="bv-title">${title}</div>
            <div class="bv-sub">${sub}</div>
          </div>
        </div>
      `;
    case 'deep-think':
      return `
        <div class="banner-visual-card dark-glass">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="#a78bfa"><path d="M12 2l2.5 7.5L22 12l-7.5 2.5L12 22l-2.5-7.5L2 12l7.5-2.5L12 2z"/></svg>
          <div>
            <div class="bv-title">${title}</div>
            <div class="bv-sub">${sub}</div>
          </div>
        </div>
      `;
    case 'yt-lite':
      return `
        <div class="banner-visual-card">
          <svg width="28" height="20" viewBox="0 0 28 20"><rect width="28" height="20" rx="5" fill="#ff0000"/><polygon points="11,6 19,10 11,14" fill="#fff"/></svg>
          <div>
            <div class="bv-title" style="color:#202124;">${title}</div>
            ${sub ? `<div class="bv-sub" style="color:#5f6368;">${sub}</div>` : ''}
          </div>
        </div>
      `;
    case 'health':
      return `
        <div class="banner-visual-plain" style="color:#fff;">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="#ea4335"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>
          <div class="bv-title" style="font-size:17px;font-weight:500;">${title}</div>
        </div>
      `;
    case 'home':
      return `
        <div class="banner-visual-card">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="#1a73e8"><path d="M12 3L2 12h3v8h14v-8h3L12 3zm0 11.5a2 2 0 1 1 0-4 2 2 0 0 1 0 4z"/></svg>
          <div class="bv-title" style="color:#202124;">${title}</div>
        </div>
      `;
    case 'gemini':
      return `
        <div class="banner-visual-plain" style="color:#fff;">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="#8ab4f8"><path d="M12 2l2.3 7.7L22 12l-7.7 2.3L12 22l-2.3-7.7L2 12l7.7-2.3L12 2z"/></svg>
          <div class="bv-title" style="font-size:20px;font-weight:500;">${title}</div>
        </div>
      `;
    case 'storage':
    default:
      return `
        <div class="banner-visual-card">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#1a73e8" stroke-width="2"><path d="M18 10h-1.26A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/></svg>
          <div class="bv-title" style="color:#202124;">${title}</div>
        </div>
      `;
  }
}

function renderBannerHtml(b) {
  const statusMeta = getStatusMeta(b.status);
  const rightTag = b.isHidden
    ? '<span class="tag-hidden">隠れ特典</span>'
    : b.isNew
    ? '<span class="tag-new">NEW</span>'
    : '';
  const bgStyle = b.image ? `style="background-image:url('${b.image}');background-size:cover;background-position:center;"` : '';
  return `
    <div class="card-banner banner-${b.bannerType || 'storage'}" ${bgStyle}>
      <div class="banner-badges">
        <span class="status-pill ${statusMeta.cls}">
          <span class="status-dot"></span>
          ${statusMeta.label}
        </span>
        ${rightTag}
      </div>
      ${buildBannerInner(b)}
    </div>
  `;
}

function formatResourceAmount(res) {
  if (res.currency === '$') {
    return `$${res.remaining.toFixed(2)} / $${res.total.toFixed(2)}`;
  }
  return `${res.remaining.toLocaleString()} / ${res.total.toLocaleString()} ${res.unit}`;
}

function renderHeaderAndNav(planBenefits) {
  const planInfo = state.catalog.plans.find((p) => p.id === state.plan);
  const unclaimed = planBenefits.filter(
    (b) => b.status === 'unclaimed' || b.status === 'partial'
  );

  els.planSelect.value = state.plan;
  if (els.planBadgeLabel && els.planSelect.selectedIndex >= 0) {
    els.planBadgeLabel.textContent = els.planSelect.options[els.planSelect.selectedIndex].text;
  }
  els.navUnclaimedBadge.textContent = unclaimed.length;
  els.navUnclaimedBadge.hidden = unclaimed.length === 0;

  els.navItems.forEach((item) => {
    item.classList.toggle('active', item.dataset.nav === state.nav);
  });

  if (state.nav === 'home') {
    els.pageTitle.textContent = `ホーム（${planInfo.name} 概要）`;
    els.pageSubtitle.textContent = `現在のプラン: ${planInfo.name}（月額 ¥${planInfo.priceJpy.toLocaleString()}）— 未受取特典や期限間近のクレジットを確認できます`;
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      '「ホーム」プレビュー：Google Oneホーム画面からも未受取クレジットを即確認できる構成案です。';
  } else if (state.nav === 'google-ai') {
    els.pageTitle.textContent = 'Google AI クレジット・開発者特典';
    els.pageSubtitle.textContent =
      'Google One標準画面では見落としやすい隠れクレジット・GPU利用枠をまとめて管理';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      '隠れ特典ビュー：Colab GPU、Developer Program 月$10クレジット、AI Studio枠に絞り込んで表示しています。';
  } else if (state.nav === 'storage') {
    els.pageTitle.textContent = 'ストレージ・クラウド容量特典';
    els.pageSubtitle.textContent =
      'Google One 2 TB ストレージおよび Google Cloud リソース関連の特典状況';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      'ストレージビュー：クラウドストレージおよび Google Cloud クレジット枠を表示しています。';
  } else if (state.nav === 'family') {
    els.pageTitle.textContent = 'メンバーの管理・共有可能特典';
    els.pageSubtitle.textContent =
      '最大5人のファミリーメンバーと共有できる Google One 特典を確認';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      'ファミリー共有ビュー：家族と共有できる標準特典を中心に表示しています。';
  } else {
    els.pageTitle.textContent = '現在利用可能な特典';
    els.pageSubtitle.textContent = `Google One標準特典に加え、${planInfo.name}に含まれる開発者・クレジット系特典を一括管理`;
    els.contextBanner.hidden = true;
  }

  els.totalSummaryText.textContent = isUserAuthenticated()
    ? `利用可能な特典 ${planBenefits.length} 個（未受取 ${unclaimed.length} 件）`
    : `カタログ上の特典 ${planBenefits.length} 個（Google 認証で個人状況を同期）`;
}

function isUserAuthenticated() {
  return Boolean(window.GoogleOneAuthSync && window.GoogleOneAuthSync.isAuthenticated());
}

function renderSummary(planBenefits) {
  if (!isUserAuthenticated()) {
    els.kpiUnclaimedCount.textContent = '未認証';
    els.kpiUnclaimedAmount.textContent = '--';
    els.kpiColabPercent.textContent = '--';
    els.kpiColabValue.textContent = '--';
    els.kpiColabUnit.textContent = '/ 認証後に取得';
    els.kpiColabBar.style.width = '0%';
    els.kpiExpiringCount.textContent = '-- 件';
    els.kpiClaimedPercent.textContent = '--';
    els.kpiClaimedValue.textContent = '--';
    els.kpiClaimedTotal.textContent = `/ ${planBenefits.length} 件`;
    els.kpiClaimedBar.style.width = '0%';
    return;
  }

  const unclaimed = planBenefits.filter(
    (b) => b.status === 'unclaimed' || b.status === 'partial'
  );
  const claimedCount = planBenefits.length - unclaimed.length;

  const totalUnclaimedUsd = unclaimed.reduce((sum, b) => sum + (b.unclaimedUsd || 0), 0);
  els.kpiUnclaimedCount.textContent = `${unclaimed.length}件`;
  els.kpiUnclaimedAmount.textContent = `$${totalUnclaimedUsd.toFixed(2)}`;

  const colab = planBenefits.find((b) => b.id === 'colab-gpu');
  if (colab && colab.resource) {
    const pct = Math.round((colab.resource.remaining / colab.resource.total) * 100);
    els.kpiColabPercent.textContent = `${pct}%`;
    els.kpiColabValue.textContent = colab.resource.remaining;
    els.kpiColabUnit.textContent = `/ ${colab.resource.total} ${colab.resource.unit}`;
    els.kpiColabBar.style.width = `${Math.min(100, pct)}%`;
  } else {
    els.kpiColabPercent.textContent = '--';
    els.kpiColabValue.textContent = '対象外';
    els.kpiColabUnit.textContent = '';
    els.kpiColabBar.style.width = '0%';
  }

  const expiring = planBenefits.filter(
    (b) => typeof b.expiryDays === 'number' && b.expiryDays <= 30
  );
  els.kpiExpiringCount.textContent = `${expiring.length} 件`;

  const claimedPct =
    planBenefits.length > 0 ? Math.round((claimedCount / planBenefits.length) * 100) : 0;
  els.kpiClaimedPercent.textContent = `${claimedPct}%`;
  els.kpiClaimedValue.textContent = claimedCount;
  els.kpiClaimedTotal.textContent = `/ ${planBenefits.length} 件`;
  els.kpiClaimedBar.style.width = `${claimedPct}%`;
}

function renderGrid(planBenefits) {
  let list = planBenefits.filter((b) => {
    if (state.nav === 'google-ai' && !b.isHidden) return false;
    if (state.nav === 'storage' && b.id !== 'cloud-storage-2tb' && b.id !== 'google-cloud-bonus' && b.id !== 'dev-genai-cloud-credit') {
      return false;
    }
    if (state.nav === 'family' && b.category !== 'standard') return false;

    if (state.category !== 'all' && b.category !== state.category) return false;
    if (state.statusFilter === 'unclaimed') {
      if (b.status !== 'unclaimed' && b.status !== 'partial') return false;
    } else if (state.statusFilter !== 'all' && b.status !== state.statusFilter) {
      return false;
    }
    return true;
  });

  if (state.sortBy === 'expiry') {
    list.sort((a, b) => (a.expiryDays ?? 999) - (b.expiryDays ?? 999));
  } else if (state.sortBy === 'unclaimed') {
    const score = (s) => (s === 'partial' || s === 'unclaimed' ? 0 : s === 'expiring' ? 1 : 2);
    list.sort((a, b) => score(a.status) - score(b.status) || a.recommendOrder - b.recommendOrder);
  } else {
    list.sort((a, b) => a.recommendOrder - b.recommendOrder);
  }

  els.benefitsGrid.innerHTML = '';

  if (list.length === 0) {
    els.benefitsGrid.innerHTML =
      '<div style="grid-column: 1 / -1; text-align: center; padding: 48px 20px; color: #5f6368; background: #f8f9fa; border-radius: 16px;">該当する特典がありません。フィルタを変更するか「すべて」を選択してください。</div>';
    return;
  }

  list.forEach((b) => {
    const card = document.createElement('article');
    card.className = 'benefit-card';
    card.tabIndex = 0;

    let meterHtml = '';
    if (!isUserAuthenticated()) {
      meterHtml = `
        <div class="status-only-box">
          <span class="meter-label">個人残高・受取状況</span>
          <span class="meter-value">Google 認証後に取得</span>
        </div>
      `;
    } else if (b.resource) {
      const pct = Math.min(100, Math.round((b.resource.remaining / b.resource.total) * 100));
      const fillClass =
        b.resource.barColor === 'red'
          ? 'fill-red'
          : b.resource.barColor === 'amber'
          ? 'fill-amber'
          : 'fill-blue';
      const labelText =
        b.id === 'dev-genai-cloud-credit' && b.status === 'claimed'
          ? '適用済残高（全額適用済）'
          : b.resource.label;
      const leftNote =
        b.id === 'dev-genai-cloud-credit' && b.status === 'claimed'
          ? '未請求分はすべて適用済み'
          : b.resource.noteLeft;

      meterHtml = `
        <div class="meter-box">
          <div class="meter-row">
            <span class="meter-label">${labelText}</span>
            <span class="meter-value">${formatResourceAmount(b.resource)}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${fillClass}" style="width: ${pct}%"></div>
          </div>
          <div class="meter-foot">
            <span>${leftNote}</span>
            <span class="${b.resource.noteRightUrgent ? 'meter-urgent' : ''}">${b.resource.noteRight}</span>
          </div>
        </div>
      `;
    } else {
      const statusText =
        b.status === 'unclaimed'
          ? b.statusBoxText || '未有効化（今すぐ利用可）'
          : '有効化済み・プラン継続中有効';
      meterHtml = `
        <div class="status-only-box">
          <span class="meter-label">ステータス</span>
          <span class="meter-value">${statusText}</span>
        </div>
      `;
    }

    const btnClass = b.ctaPrimary ? 'btn-blue-pill' : 'btn-outline-pill';

    card.innerHTML = `
      ${renderBannerHtml(b)}
      <div class="card-body">
        <div>
          <p class="card-subline">${b.subline}</p>
          <h2 class="card-title">${b.title}</h2>
          <p class="card-desc">${b.description}</p>
        </div>
        ${meterHtml}
        <div class="card-actions">
          <button class="${btnClass}" type="button">${b.ctaLabel}</button>
          <span class="card-provider">${b.provider}</span>
        </div>
      </div>
    `;

    card.addEventListener('click', () => openModal(b.id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openModal(b.id);
      }
    });

    els.benefitsGrid.appendChild(card);
  });
}

function renderAll() {
  if (!state.catalog) return;
  const planBenefits = getPlanBenefits();
  renderHeaderAndNav(planBenefits);
  renderSummary(planBenefits);
  renderGrid(planBenefits);
}

function openModal(benefitId) {
  const b = getPlanBenefits().find((item) => item.id === benefitId);
  if (!b) return;
  state.selectedBenefitId = benefitId;

  els.modalBannerSlot.innerHTML = renderBannerHtml(b);
  els.modalSubline.textContent = `${b.subline} • ${b.provider}`;
  els.modalTitle.textContent = b.title;
  els.modalDesc.textContent = b.description;
  els.modalHowTo.textContent = b.howToClaim;
  els.modalStatusSelect.value = b.status;

  if (b.status === 'partial' || b.status === 'unclaimed') {
    els.modalQuickClaimBox.hidden = false;
    if (b.unclaimedUsd > 0) {
      els.modalQuickClaimTitle.textContent = `未請求クレジット $${b.unclaimedUsd.toFixed(2)} を適用`;
      els.modalQuickClaimDesc.textContent = 'クリックすると「受取済み」に更新し、上部の未受取総額へ反映します。';
      els.modalQuickClaimBtn.textContent = '適用済みにする';
    } else {
      els.modalQuickClaimTitle.textContent = 'この特典を受け取り済みにする';
      els.modalQuickClaimDesc.textContent = '有効化が終わったらステータスを更新して管理できます。';
      els.modalQuickClaimBtn.textContent = '受け取り済みにする';
    }
  } else {
    els.modalQuickClaimBox.hidden = true;
  }

  if (b.resource) {
    els.modalResourceRow.hidden = false;
    els.modalResourceUnit.textContent = b.resource.unit;
    const step = b.resource.currency === '$' ? '0.1' : '1';
    els.modalRemainingInput.step = step;
    els.modalRemainingRange.step = step;
    els.modalRemainingInput.max = b.resource.total;
    els.modalRemainingRange.max = b.resource.total;
    els.modalRemainingInput.value = b.resource.remaining;
    els.modalRemainingRange.value = b.resource.remaining;
    els.modalResourceMax.textContent = `/ ${b.resource.total} ${b.resource.unit}`;
  } else {
    els.modalResourceRow.hidden = true;
  }

  els.modalDocsLink.href = b.docsUrl;
  els.modalClaimLink.href = b.claimUrl;
  els.detailModal.hidden = false;
}

function closeModal() {
  els.detailModal.hidden = true;
  state.selectedBenefitId = null;
}

function applyOverrideFromModal(newStatus, newRemaining) {
  if (!state.selectedBenefitId) return;
  const key = getOverrideKey(state.selectedBenefitId);
  const ov = state.userOverrides[key] || {};
  if (newStatus) {
    ov.status = newStatus;
    if (newStatus === 'claimed' || newStatus === 'expiring') {
      ov.unclaimedUsd = 0;
    } else {
      delete ov.unclaimedUsd;
    }
  }
  if (typeof newRemaining === 'number' && !Number.isNaN(newRemaining) && newRemaining >= 0) {
    ov.remaining = newRemaining;
  }
  state.userOverrides[key] = ov;
  saveUserState();
  renderAll();
  const updated = getPlanBenefits().find((item) => item.id === state.selectedBenefitId);
  if (updated) {
    els.modalBannerSlot.innerHTML = renderBannerHtml(updated);
    els.modalQuickClaimBox.hidden = updated.status !== 'unclaimed' && updated.status !== 'partial';
  }
}

async function loadCatalog(isManual = false) {
  if (isManual) els.syncBtn.classList.add('syncing');
  try {
    const res = await fetch(`data/benefits.json?t=${Date.now()}`);
    state.catalog = await res.json();
    const dt = new Date(state.catalog.lastUpdated);
    els.catalogMetaText.textContent = `スキーマ v${state.catalog.schemaVersion} / 最終更新: ${dt.toLocaleString('ja-JP')}`;
    if (isManual && window.GoogleOneAuthSync) {
      const triggered = window.GoogleOneAuthSync.triggerExtensionAutoScan();
      await window.GoogleOneAuthSync.pullLatestFromServer();
      renderAll();
      if (!triggered) showToast('最新の特典カタログと残高を同期しました');
      return;
    }
    renderAll();
    if (isManual) showToast('最新の特典カタログと残高を同期しました');
  } catch (err) {
    console.error('カタログ読込エラー:', err);
    els.benefitsGrid.innerHTML =
      '<div style="grid-column:1/-1;text-align:center;padding:40px;color:#c5221f;">data/benefits.json の読み込みに失敗しました。</div>';
  } finally {
    if (isManual) setTimeout(() => els.syncBtn.classList.remove('syncing'), 400);
  }
}

function bindEvents() {
  els.planSelect.addEventListener('change', (e) => {
    state.plan = e.target.value;
    saveUserState();
    renderAll();
    showToast(`プランを ${e.target.options[e.target.selectedIndex].text} に切り替えました`);
  });

  els.mobileMenuBtn.addEventListener('click', () => {
    els.sidebar.classList.toggle('open');
  });

  els.navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.nav = btn.dataset.nav;
      els.sidebar.classList.remove('open');
      renderAll();
    });
  });

  els.backToAllBtn.addEventListener('click', () => {
    state.nav = 'benefits';
    state.category = 'all';
    state.statusFilter = 'all';
    els.statusFilter.value = 'all';
    els.categoryPills.querySelectorAll('.filter-pill').forEach((p) => {
      p.classList.toggle('active', p.dataset.category === 'all');
    });
    renderAll();
  });

  els.categoryPills.addEventListener('click', (e) => {
    const btn = e.target.closest('.filter-pill');
    if (!btn) return;
    state.category = btn.dataset.category;
    els.categoryPills.querySelectorAll('.filter-pill').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    renderAll();
  });

  els.statusFilter.addEventListener('change', (e) => {
    state.statusFilter = e.target.value;
    renderAll();
  });

  els.sortSelect.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    renderAll();
  });

  els.kpiUnclaimedCard.addEventListener('click', () => {
    state.statusFilter = 'unclaimed';
    els.statusFilter.value = 'unclaimed';
    renderAll();
    showToast('未受取・一部未請求の特典に絞り込みました');
  });

  els.kpiColabCard.addEventListener('click', () => {
    const colab = getPlanBenefits().find((b) => b.id === 'colab-gpu');
    if (colab) openModal(colab.id);
  });

  els.kpiExpiringCard.addEventListener('click', () => {
    state.sortBy = 'expiry';
    els.sortSelect.value = 'expiry';
    state.statusFilter = 'all';
    els.statusFilter.value = 'all';
    renderAll();
    showToast('期限が近い順に並び替えました');
  });

  els.syncBtn.addEventListener('click', () => loadCatalog(true));

  els.closeModalBtn.addEventListener('click', closeModal);
  els.detailModal.addEventListener('click', (e) => {
    if (e.target === els.detailModal) closeModal();
  });

  els.modalQuickClaimBtn.addEventListener('click', () => {
    els.modalStatusSelect.value = 'claimed';
    applyOverrideFromModal('claimed');
    showToast('特典を受取済みに更新しました');
  });

  els.modalStatusSelect.addEventListener('change', (e) => {
    applyOverrideFromModal(e.target.value);
  });

  els.modalRemainingInput.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    els.modalRemainingRange.value = val;
    applyOverrideFromModal(null, val);
  });

  els.modalRemainingRange.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    els.modalRemainingInput.value = val;
    applyOverrideFromModal(null, val);
  });

  const openSettings = () => {
    els.settingsModal.hidden = false;
  };
  els.settingsBtn.addEventListener('click', openSettings);
  els.helpBtn.addEventListener('click', openSettings);
  els.closeSettingsBtn.addEventListener('click', () => {
    els.settingsModal.hidden = true;
  });
  els.settingsModal.addEventListener('click', (e) => {
    if (e.target === els.settingsModal) els.settingsModal.hidden = true;
  });

  els.resetStateBtn.addEventListener('click', () => {
    state.userOverrides = {};
    saveUserState();
    renderAll();
    els.settingsModal.hidden = true;
    showToast('すべての受取状態と残量を初期状態に戻しました');
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeModal();
      els.settingsModal.hidden = true;
    }
  });
}

window.GoogleOneDashboard = {
  getCurrentPlan() {
    return state.plan;
  },
  refreshView() {
    renderAll();
  },
  applyCollectedAccount(account) {
    if (!account) return;
    if (account.plan) state.plan = account.plan;
    if (account.overrides && typeof account.overrides === 'object') {
      state.userOverrides = { ...state.userOverrides, ...account.overrides };
    }
    saveUserState(true);
    renderAll();
  },
};

loadUserState();
bindEvents();
loadCatalog();
