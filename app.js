/**
 * Google One — AI 特典統合ダッシュボード (v3: Zero-Mock / Fact-Based Architecture)
 *
 * - カタログ (data/benefits.json) は客観的な公式プラン仕様のみを保持し、個人の初期値は一切持ちません。
 * - 未ログイン・未同期時は特定のプランや受取ステータスを決めつけず、公式仕様のみを表示します。
 * - ログイン＆同期後も、拡張機能が実際に取得できた実測データのみを表示し、未取得項目は正直に「未確認」と表示します。
 */

const STORAGE_KEY = 'google_one_expand_state_v3';

const state = {
  catalog: null,
  plan: 'all', // 'all' (プラン未同期) | 'ai-plus' | 'ai-pro' | 'ai-ultra-5x' | 'ai-ultra-20x'
  nav: 'benefits', // 'home' | 'storage' | 'benefits' | 'family' | 'google-ai'
  category: 'all',
  statusFilter: 'all',
  sortBy: 'recommend',
  userOverrides: {}, // { ["plan:benefitId"]: { status, remaining, total, noteLeft, unclaimedUsd } }
  selectedBenefitId: null,
};

const els = {
  planSelect: document.getElementById('planSelect'),
  planBadgePill: document.getElementById('planBadgePill'),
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
  kpiUnclaimedHint: document.getElementById('kpiUnclaimedHint'),
  kpiColabCard: document.getElementById('kpiColabCard'),
  kpiColabPercent: document.getElementById('kpiColabPercent'),
  kpiColabValue: document.getElementById('kpiColabValue'),
  kpiColabUnit: document.getElementById('kpiColabUnit'),
  kpiColabBar: document.getElementById('kpiColabBar'),
  kpiExpiringCard: document.getElementById('kpiExpiringCard'),
  kpiExpiringChip: document.getElementById('kpiExpiringChip'),
  kpiExpiringCount: document.getElementById('kpiExpiringCount'),
  kpiExpiringHint: document.getElementById('kpiExpiringHint'),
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
  modalManualOverrideBox: document.getElementById('modalManualOverrideBox'),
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

function isPersonalDataSynced() {
  return Boolean(window.GoogleOneAuthSync && window.GoogleOneAuthSync.hasSyncedData());
}

function loadUserState() {
  try {
    // 旧スキーマのキャッシュが残っていれば除去
    localStorage.removeItem('google_one_expand_state_v2');
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.plan) {
      state.plan = parsed.plan === 'ai-ultra' ? 'ai-ultra-20x' : parsed.plan;
    }
    if (parsed.userOverrides && typeof parsed.userOverrides === 'object') {
      state.userOverrides = parsed.userOverrides;
    }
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
    if (!skipRemoteSync && window.GoogleOneAuthSync && state.plan !== 'all') {
      window.GoogleOneAuthSync.pushDashboardState(state.plan, state.userOverrides);
    }
  } catch (e) {
    console.warn('ローカル状態の保存に失敗:', e);
  }
}

function getOverrideKey(benefitId, planId = state.plan) {
  return `${planId}:${benefitId}`;
}

/**
 * カタログ仕様と実測オーバーライドのみを合成する（架空の初期値は一切当てはめない）
 */
function getEffectiveBenefit(rawBenefit) {
  const synced = isPersonalDataSynced();
  const isAllPlansMode = state.plan === 'all';

  // 1. プラン別の公式仕様を解決
  const planOv =
    !isAllPlansMode && rawBenefit.planOverrides ? rawBenefit.planOverrides[state.plan] || {} : {};

  const spec = rawBenefit.spec
    ? { ...rawBenefit.spec, ...(planOv.spec || {}) }
    : planOv.spec || null;

  const b = {
    ...rawBenefit,
    ...planOv,
    spec,
  };

  if (isAllPlansMode) {
    b.title = rawBenefit.neutralTitle || rawBenefit.title;
    b.bannerTitle = rawBenefit.neutralBannerTitle || rawBenefit.bannerTitle;
  }

  // 2. 未同期時は個人のステータス・残高を一切決めつけない
  if (!synced || isAllPlansMode) {
    return {
      ...b,
      status: null, // 個人ステータスピル非表示
      unclaimedUsd: 0,
      measuredResource: null,
      ctaLabel: '詳細を見る',
      ctaPrimary: false,
    };
  }

  // 3. 同期済み時：実測データ (ov) があるかどうかで正直に判定
  const ov = state.userOverrides[getOverrideKey(b.id)] || null;
  let status = ov?.status || null;

  // 数値残高を持たないプラン自動付帯機能（Gemini上限拡大・AI Studio上限拡大・Antigravity等）は、
  // 契約プラン自体が実測確認された時点でプラン付帯として有効確定
  if (!status) {
    if (b.grantType === 'automatic' && (!spec || spec.total === null)) {
      status = 'claimed';
    } else {
      status = 'unknown';
    }
  }

  const isUnclaimedGroup = status === 'unclaimed' || status === 'partial';
  const unclaimedUsd =
    isUnclaimedGroup && typeof ov?.unclaimedUsd === 'number' ? ov.unclaimedUsd : 0;

  // 実測残量がある場合のみプログレスバー用のリソースオブジェクトを生成
  let measuredResource = null;
  if (ov && typeof ov.remaining === 'number' && spec && typeof spec.total === 'number') {
    const total = typeof ov.total === 'number' && ov.total > 0 ? ov.total : spec.total;
    measuredResource = {
      label: '実測残高',
      unit: spec.unit,
      currency: spec.currency || null,
      total,
      remaining: ov.remaining,
      noteLeft: typeof ov.noteLeft === 'string' ? ov.noteLeft : spec.cycleNote || '',
      noteRight: spec.displayTotal || '',
    };

    // 実契約のストレージ容量がカタログ標準と異なる場合（例: レガシー 2TB や追加オプション等）も実測値に合わせる
    if (b.id === 'cloud-storage-2tb' && measuredResource.unit === 'GB') {
      const tb = Math.round((measuredResource.total / 1024) * 10) / 10;
      if (tb >= 1) {
        b.title = `Google One クラウド ストレージ（${tb} TB）`;
        b.bannerTitle = `${tb} TB ストレージ`;
      }
    }
  }

  let ctaLabel = '詳細';
  let ctaPrimary = false;
  if (isUnclaimedGroup) {
    ctaLabel = unclaimedUsd > 0 ? '未請求分を適用' : '受け取る';
    ctaPrimary = true;
  } else if (status === 'unknown') {
    ctaLabel = '確認する';
    ctaPrimary = false;
  }

  return {
    ...b,
    status,
    unclaimedUsd,
    measuredResource,
    ctaLabel,
    ctaPrimary,
  };
}

function getPlanBenefits() {
  if (!state.catalog) return [];
  return state.catalog.benefits
    .filter((b) => state.plan === 'all' || b.plans.includes(state.plan))
    .map(getEffectiveBenefit);
}

function getStatusMeta(status, grantType) {
  if (!status) return null;
  switch (status) {
    case 'partial':
      return { label: '一部未請求', cls: 'status-partial' };
    case 'expiring':
      return { label: '利用中', cls: 'status-claimed' };
    case 'unclaimed':
      return { label: '未受取', cls: 'status-unclaimed' };
    case 'claimed':
      return {
        label: grantType === 'automatic' ? 'プラン付帯・有効' : '適用済み・利用中',
        cls: 'status-claimed',
      };
    case 'unknown':
    default:
      return { label: '未確認', cls: 'status-unknown' };
  }
}

/**
 * サービス固有の 16:9 バナーHTMLを生成する
 */
function buildBannerInner(b) {
  if (b.image) return '';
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
          <div>
            <div class="bv-title" style="color:#202124;">${title}</div>
            ${sub ? `<div class="bv-sub" style="color:#5f6368;">${sub}</div>` : ''}
          </div>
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
  const statusMeta = getStatusMeta(b.status, b.grantType);
  const leftPill = statusMeta
    ? `<span class="status-pill ${statusMeta.cls}">
         <span class="status-dot"></span>
         ${statusMeta.label}
       </span>`
    : '';
  const rightTag = b.isHidden
    ? '<span class="tag-hidden">隠れ特典</span>'
    : b.isNew
      ? '<span class="tag-new">NEW</span>'
      : '';
  const badgeRowCls = leftPill ? 'banner-badges' : 'banner-badges only-right';
  const bgStyle = b.image
    ? `style="background-image:url('${b.image}');background-size:cover;background-position:center;"`
    : '';
  return `
    <div class="card-banner banner-${b.bannerType || 'storage'}" ${bgStyle}>
      <div class="${badgeRowCls}">
        ${leftPill}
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
  const synced = isPersonalDataSynced();
  const planInfo = state.catalog.plans.find((p) => p.id === state.plan) || null;
  const unclaimed = synced
    ? planBenefits.filter((b) => b.status === 'unclaimed' || b.status === 'partial')
    : [];

  els.planSelect.value = state.plan;
  if (els.planBadgeLabel) {
    if (state.plan === 'all') {
      els.planBadgeLabel.textContent = 'プラン未同期';
    } else if (!synced && planInfo) {
      els.planBadgeLabel.textContent = `${planInfo.badge}（仕様表示）`;
    } else if (planInfo) {
      els.planBadgeLabel.textContent = planInfo.badge;
    }
  }
  if (els.planBadgePill) {
    els.planBadgePill.classList.toggle('unsynced', !synced && state.plan === 'all');
  }

  // 未同期時は未受取バッジを絶対に出さない
  els.navUnclaimedBadge.textContent = unclaimed.length;
  els.navUnclaimedBadge.hidden = !synced || unclaimed.length === 0;

  els.navItems.forEach((item) => {
    item.classList.toggle('active', item.dataset.nav === state.nav);
  });

  const planDisplayName = planInfo ? planInfo.name : 'Google AI 全プラン';

  if (state.nav === 'home') {
    els.pageTitle.textContent = planInfo
      ? `ホーム（${planInfo.name}）`
      : 'ホーム（Google AI プラン概要）';
    els.pageSubtitle.textContent = planInfo
      ? `${planInfo.name}（月額 ¥${planInfo.priceJpy.toLocaleString()}）の対象特典と同期状況`
      : 'Google ログインで契約中プランと各特典の利用・残高状況を自動同期できます';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      'ホームビュー：契約プランの対象特典と未確認クレジットを一目で把握できます。';
  } else if (state.nav === 'google-ai') {
    els.pageTitle.textContent = 'Google AI クレジット・開発者特典';
    els.pageSubtitle.textContent =
      'Google One 標準画面では見落としやすい月次クレジット・GPU ユニット・開発者枠の一覧';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      '隠れ特典ビュー：Developer Program、Colab、Flow、AI Studio、Antigravity などの特典に絞り込んでいます。';
  } else if (state.nav === 'storage') {
    els.pageTitle.textContent = 'ストレージ・クラウド容量特典';
    els.pageSubtitle.textContent =
      'Google One クラウド ストレージおよび Google Cloud クレジット特典';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      'ストレージビュー：クラウド ストレージと Google Cloud 関連特典を表示しています。';
  } else if (state.nav === 'family') {
    els.pageTitle.textContent = 'メンバーの管理・共有可能特典';
    els.pageSubtitle.textContent =
      'ファミリー共有（最大 5 人）に対応する Google One 標準特典';
    els.contextBanner.hidden = false;
    els.contextBannerText.textContent =
      'ファミリー共有ビュー：標準特典を中心に表示しています。';
  } else {
    els.pageTitle.textContent = synced ? '現在利用可能な特典' : 'Google AI プラン特典一覧';
    els.pageSubtitle.textContent = planInfo
      ? `Google One 標準特典に加え、${planDisplayName} に含まれる開発者・クレジット系特典を一括管理`
      : 'Google One 標準特典に加え、Google AI Plus / Pro / Ultra に含まれる開発者・クレジット系特典を一括可視化';
    els.contextBanner.hidden = true;
  }

  els.totalSummaryText.textContent = synced
    ? `対象特典 ${planBenefits.length} 件（実測未請求 ${unclaimed.length} 件）`
    : state.plan === 'all'
      ? `全プラン収録特典 ${planBenefits.length} 件（ログインで個人状況を同期）`
      : `${planDisplayName} 対象特典 ${planBenefits.length} 件（未同期・仕様プレビュー）`;
}

function renderSummary(planBenefits) {
  const synced = isPersonalDataSynced();
  if (!synced || state.plan === 'all') {
    els.kpiUnclaimedCount.textContent = '未同期';
    els.kpiUnclaimedAmount.textContent = '--';
    if (els.kpiUnclaimedHint) els.kpiUnclaimedHint.textContent = 'ログインで個人状況を取得';

    els.kpiColabPercent.textContent = '--';
    els.kpiColabValue.textContent = '--';
    els.kpiColabUnit.textContent = '/ 未同期';
    els.kpiColabBar.style.width = '0%';

    if (els.kpiExpiringChip) els.kpiExpiringChip.hidden = true;
    els.kpiExpiringCount.textContent = '--';
    if (els.kpiExpiringHint) els.kpiExpiringHint.textContent = 'ログインで対象枠を確認';

    els.kpiClaimedPercent.textContent = '--';
    els.kpiClaimedValue.textContent = '--';
    els.kpiClaimedTotal.textContent = `/ ${planBenefits.length} 件`;
    els.kpiClaimedBar.style.width = '0%';
    return;
  }

  // 1. 実測で確認された未請求クレジットのみを集計（架空値はゼロ）
  const unclaimed = planBenefits.filter(
    (b) => b.status === 'unclaimed' || b.status === 'partial'
  );
  const unknownCredits = planBenefits.filter(
    (b) => b.status === 'unknown' && (b.grantType === 'claimable' || b.grantType === 'metered')
  );
  const totalUnclaimedUsd = unclaimed.reduce((sum, b) => sum + (b.unclaimedUsd || 0), 0);

  els.kpiUnclaimedCount.textContent = `${unclaimed.length}件`;
  els.kpiUnclaimedAmount.textContent = `$${totalUnclaimedUsd.toFixed(2)}`;
  if (els.kpiUnclaimedHint) {
    els.kpiUnclaimedHint.textContent =
      unknownCredits.length > 0
        ? `他に未確認のクレジット枠 ${unknownCredits.length} 件 →`
        : 'クリックで未請求を表示 →';
  }

  // 2. Colab GPU 残量（実測値がある場合のみ数値を出し、未取得なら正直に「未取得」と出す）
  const colab = planBenefits.find((b) => b.id === 'colab-gpu');
  if (!colab) {
    els.kpiColabPercent.textContent = '--';
    els.kpiColabValue.textContent = '対象外';
    els.kpiColabUnit.textContent = '';
    els.kpiColabBar.style.width = '0%';
  } else if (colab.measuredResource) {
    const pct = Math.round(
      (colab.measuredResource.remaining / colab.measuredResource.total) * 100
    );
    els.kpiColabPercent.textContent = `${pct}%`;
    els.kpiColabValue.textContent = colab.measuredResource.remaining.toLocaleString();
    els.kpiColabUnit.textContent = `/ ${colab.measuredResource.total.toLocaleString()} CU`;
    els.kpiColabBar.style.width = `${Math.min(100, pct)}%`;
  } else {
    els.kpiColabPercent.textContent = '未取得';
    els.kpiColabValue.textContent = '--';
    els.kpiColabUnit.textContent = `/ ${(colab.spec?.total || 200).toLocaleString()} CU 枠`;
    els.kpiColabBar.style.width = '0%';
  }

  // 3. 月次クレジット・要確認枠（毎月付与されるクレジット系特典のうち未請求または未確認の件数）
  const monthlyNeedsCheck = planBenefits.filter(
    (b) =>
      b.resetCycle === 'monthly' &&
      (b.status === 'unknown' || b.status === 'unclaimed' || b.status === 'partial')
  );
  els.kpiExpiringCount.textContent = `${monthlyNeedsCheck.length} 件`;
  if (els.kpiExpiringChip) {
    els.kpiExpiringChip.hidden = monthlyNeedsCheck.length === 0;
  }
  if (els.kpiExpiringHint) {
    els.kpiExpiringHint.textContent =
      monthlyNeedsCheck.length > 0
        ? '月次付与枠の残高・適用を確認 →'
        : 'すべての月次枠を確認済み';
  }

  // 4. 有効確認済みの特典数
  const confirmedActive = planBenefits.filter(
    (b) => b.status === 'claimed' || b.status === 'expiring'
  ).length;
  const claimedPct =
    planBenefits.length > 0 ? Math.round((confirmedActive / planBenefits.length) * 100) : 0;
  els.kpiClaimedPercent.textContent = `${claimedPct}%`;
  els.kpiClaimedValue.textContent = confirmedActive;
  els.kpiClaimedTotal.textContent = `/ ${planBenefits.length} 件`;
  els.kpiClaimedBar.style.width = `${claimedPct}%`;
}

function renderGrid(planBenefits) {
  let list = planBenefits.filter((b) => {
    if (state.nav === 'google-ai' && !b.isHidden) return false;
    if (
      state.nav === 'storage' &&
      b.id !== 'cloud-storage-2tb' &&
      b.id !== 'google-cloud-bonus' &&
      b.id !== 'dev-genai-cloud-credit'
    ) {
      return false;
    }
    if (state.nav === 'family' && b.category !== 'standard') return false;

    if (state.category !== 'all' && b.category !== state.category) return false;
    if (state.statusFilter === 'unclaimed') {
      if (b.status !== 'unclaimed' && b.status !== 'partial') return false;
    } else if (state.statusFilter === 'unknown') {
      if (b.status !== 'unknown') return false;
    } else if (state.statusFilter === 'claimed') {
      if (b.status !== 'claimed' && b.status !== 'expiring') return false;
    }
    return true;
  });

  if (state.sortBy === 'expiry') {
    const cycleScore = (b) => (b.resetCycle === 'monthly' ? 0 : 1);
    list.sort((a, b) => cycleScore(a) - cycleScore(b) || a.recommendOrder - b.recommendOrder);
  } else if (state.sortBy === 'unclaimed') {
    const score = (s) =>
      s === 'partial' || s === 'unclaimed' ? 0 : s === 'unknown' ? 1 : 2;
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

  const synced = isPersonalDataSynced();
  const isAllPlansMode = state.plan === 'all';

  list.forEach((b) => {
    const card = document.createElement('article');
    card.className = 'benefit-card';
    card.tabIndex = 0;

    let meterHtml = '';
    if (!synced || isAllPlansMode) {
      // 未同期時：個人の状態は一切出さず、客観的な公式プラン仕様のみを表示
      const specText = isAllPlansMode
        ? b.spec?.neutralDisplay || b.spec?.displayTotal || 'プラン別特典'
        : b.spec?.displayTotal || '対象プラン付帯';
      const specLabel = isAllPlansMode ? 'プラン別仕様' : '公式付与仕様';
      meterHtml = `
        <div class="status-only-box">
          <span class="meter-label">${specLabel}</span>
          <span class="meter-value">${specText}</span>
        </div>
      `;
    } else if (b.measuredResource) {
      // 同期済み かつ 実測残量データがある場合のみプログレスバーを描画
      const pct = Math.min(
        100,
        Math.round((b.measuredResource.remaining / b.measuredResource.total) * 100)
      );
      meterHtml = `
        <div class="meter-box">
          <div class="meter-row">
            <span class="meter-label">${b.measuredResource.label}</span>
            <span class="meter-value">${formatResourceAmount(b.measuredResource)}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill fill-blue" style="width: ${pct}%"></div>
          </div>
          <div class="meter-foot">
            <span>${b.measuredResource.noteLeft}</span>
            <span>${b.measuredResource.noteRight}</span>
          </div>
        </div>
      `;
    } else if (b.status === 'partial' || b.status === 'unclaimed') {
      const rightVal =
        b.unclaimedUsd > 0 ? `未請求 $${b.unclaimedUsd.toFixed(2)}` : '未有効化（利用可能）';
      meterHtml = `
        <div class="status-only-box">
          <span class="meter-label">検出ステータス</span>
          <span class="meter-value">${rightVal}</span>
        </div>
      `;
    } else if (b.status === 'claimed') {
      const specRight = b.spec?.displayTotal ? `${b.spec.displayTotal}（有効）` : '有効';
      meterHtml = `
        <div class="status-only-box">
          <span class="meter-label">${b.spec?.label || 'ステータス'}</span>
          <span class="meter-value">${specRight}</span>
        </div>
      `;
    } else {
      // 実測値が未取得の項目：勝手に初期値を入れず、公式付与枠＋未取得であることを明示
      const specInfo = b.spec?.displayTotal || '要確認';
      meterHtml = `
        <div class="status-only-box">
          <span class="meter-label">付与枠: ${specInfo}</span>
          <span class="meter-value" style="color:#5f6368;font-weight:500;">残高未取得</span>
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

  const synced = isPersonalDataSynced() && state.plan !== 'all';

  els.modalBannerSlot.innerHTML = renderBannerHtml(b);
  els.modalSubline.textContent = b.subline;
  els.modalTitle.textContent = b.title;
  els.modalDesc.textContent = b.description;
  els.modalHowTo.textContent = b.howToClaim;

  // 未同期時は個人メモ・一括適用ボックスを隠して純粋な公式仕様モーダルにする
  if (els.modalManualOverrideBox) {
    els.modalManualOverrideBox.hidden = !synced;
  }

  if (synced && (b.status === 'partial' || b.status === 'unclaimed')) {
    els.modalQuickClaimBox.hidden = false;
    if (b.unclaimedUsd > 0) {
      els.modalQuickClaimTitle.textContent = `検出された未請求クレジット $${b.unclaimedUsd.toFixed(2)}`;
      els.modalQuickClaimDesc.textContent =
        '公式ページで適用したあと、ここをクリックすると「適用済み」として記録できます。';
      els.modalQuickClaimBtn.textContent = '適用済みにする';
    } else {
      els.modalQuickClaimTitle.textContent = 'この特典を適用済みにする';
      els.modalQuickClaimDesc.textContent = '有効化が完了したらステータスを更新できます。';
      els.modalQuickClaimBtn.textContent = '適用済みにする';
    }
  } else {
    els.modalQuickClaimBox.hidden = true;
  }

  if (synced) {
    els.modalStatusSelect.value = b.status || 'unknown';
    if (b.spec && typeof b.spec.total === 'number') {
      const maxTotal = b.measuredResource?.total || b.spec.total;
      const currentVal =
        typeof b.measuredResource?.remaining === 'number' ? b.measuredResource.remaining : '';
      els.modalResourceRow.hidden = false;
      els.modalResourceUnit.textContent = b.spec.unit || '';
      const step = b.spec.currency === '$' ? '0.1' : '1';
      els.modalRemainingInput.step = step;
      els.modalRemainingRange.step = step;
      els.modalRemainingInput.max = maxTotal;
      els.modalRemainingRange.max = maxTotal;
      els.modalRemainingInput.value = currentVal;
      els.modalRemainingRange.value = currentVal !== '' ? currentVal : 0;
      els.modalResourceMax.textContent = `/ ${maxTotal.toLocaleString()} ${b.spec.unit || ''}`;
    } else {
      els.modalResourceRow.hidden = true;
    }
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
  if (!state.selectedBenefitId || state.plan === 'all') return;
  const key = getOverrideKey(state.selectedBenefitId);
  const ov = { ...(state.userOverrides[key] || {}) };

  if (newStatus) {
    if (newStatus === 'unknown') {
      delete ov.status;
      delete ov.unclaimedUsd;
    } else {
      ov.status = newStatus;
      if (newStatus === 'claimed') {
        ov.unclaimedUsd = 0;
      }
    }
  }

  if (typeof newRemaining === 'number' && !Number.isNaN(newRemaining) && newRemaining >= 0) {
    ov.remaining = newRemaining;
    if (!ov.status) ov.status = 'claimed';
  }

  if (Object.keys(ov).length === 0) {
    delete state.userOverrides[key];
  } else {
    state.userOverrides[key] = ov;
  }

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
      if (!triggered) showToast('最新の特典カタログを更新しました');
      return;
    }
    renderAll();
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
    const label = e.target.options[e.target.selectedIndex].text;
    showToast(`表示を「${label}」に切り替えました`);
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
    if (!isPersonalDataSynced()) {
      window.GoogleOneAuthSync?.openAuthModal();
      return;
    }
    state.sortBy = 'unclaimed';
    els.sortSelect.value = 'unclaimed';
    renderAll();
    showToast('未請求・未確認の特典を優先表示しました');
  });

  els.kpiColabCard.addEventListener('click', () => {
    const colab = getPlanBenefits().find((b) => b.id === 'colab-gpu');
    if (colab) openModal(colab.id);
  });

  els.kpiExpiringCard.addEventListener('click', () => {
    if (!isPersonalDataSynced()) {
      window.GoogleOneAuthSync?.openAuthModal();
      return;
    }
    state.sortBy = 'expiry';
    els.sortSelect.value = 'expiry';
    state.statusFilter = 'all';
    els.statusFilter.value = 'all';
    renderAll();
    showToast('月次付与クレジット枠を優先表示しました');
  });

  els.syncBtn.addEventListener('click', () => loadCatalog(true));

  els.closeModalBtn.addEventListener('click', closeModal);
  els.detailModal.addEventListener('click', (e) => {
    if (e.target === els.detailModal) closeModal();
  });

  els.modalQuickClaimBtn.addEventListener('click', () => {
    els.modalStatusSelect.value = 'claimed';
    applyOverrideFromModal('claimed');
    showToast('特典を適用済みに更新しました');
  });

  els.modalStatusSelect.addEventListener('change', (e) => {
    applyOverrideFromModal(e.target.value);
  });

  els.modalRemainingInput.addEventListener('input', (e) => {
    const val = parseFloat(e.target.value);
    if (!Number.isNaN(val)) {
      els.modalRemainingRange.value = val;
      applyOverrideFromModal(null, val);
    }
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
    state.plan = 'all';
    state.userOverrides = {};
    localStorage.removeItem(STORAGE_KEY);
    renderAll();
    els.settingsModal.hidden = true;
    showToast('同期データと手動メモをすべて消去しました');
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
    return state.plan === 'all' ? null : state.plan;
  },
  refreshView() {
    renderAll();
  },
  resetState() {
    state.plan = 'all';
    state.userOverrides = {};
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem('google_one_expand_state_v2');
    renderAll();
  },
  applyCollectedAccount(account) {
    if (!account) return;
    if (account.plan && account.plan !== 'all') {
      state.plan = account.plan;
    } else if (!isPersonalDataSynced()) {
      state.plan = 'all';
    }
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
