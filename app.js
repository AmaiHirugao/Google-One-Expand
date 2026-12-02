/**
 * Google One — AI 特典統合ダッシュボード
 * カタログ (data/benefits.json) と個人のローカル状態 (localStorage) を統合して表示します。
 */

const STORAGE_KEY = 'google_one_expand_user_state_v1';

const state = {
  catalog: null,
  plan: 'ai-pro',
  category: 'all',
  statusFilter: 'all',
  sortBy: 'expiry',
  userOverrides: {}, // { [benefitId]: { status, remaining } }
  selectedBenefitId: null,
};

// DOM 要素参照
const els = {
  planBtns: document.querySelectorAll('.plan-btn'),
  lastUpdatedLabel: document.getElementById('lastUpdatedLabel'),
  pageTitle: document.getElementById('pageTitle'),
  pageSubtitle: document.getElementById('pageSubtitle'),
  totalSummaryBadge: document.getElementById('totalSummaryBadge'),
  kpiUnclaimedCard: document.getElementById('kpiUnclaimedCard'),
  kpiUnclaimedCount: document.getElementById('kpiUnclaimedCount'),
  kpiUnclaimedAmount: document.getElementById('kpiUnclaimedAmount'),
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
  benefitsGrid: document.getElementById('benefitsGrid'),
  syncBtn: document.getElementById('syncBtn'),
  resetStateBtn: document.getElementById('resetStateBtn'),
  detailModal: document.getElementById('detailModal'),
  closeModalBtn: document.getElementById('closeModalBtn'),
  modalBadges: document.getElementById('modalBadges'),
  modalTitle: document.getElementById('modalTitle'),
  modalProvider: document.getElementById('modalProvider'),
  modalDesc: document.getElementById('modalDesc'),
  modalHowTo: document.getElementById('modalHowTo'),
  modalStatusSelect: document.getElementById('modalStatusSelect'),
  modalResourceRow: document.getElementById('modalResourceRow'),
  modalResourceUnit: document.getElementById('modalResourceUnit'),
  modalRemainingInput: document.getElementById('modalRemainingInput'),
  modalResourceMax: document.getElementById('modalResourceMax'),
  modalDocsLink: document.getElementById('modalDocsLink'),
  modalClaimLink: document.getElementById('modalClaimLink'),
};

function loadUserState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed.plan) state.plan = parsed.plan;
    if (parsed.userOverrides) state.userOverrides = parsed.userOverrides;
  } catch (e) {
    console.warn('ローカル状態の読み込みに失敗しました:', e);
  }
}

function saveUserState() {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        plan: state.plan,
        userOverrides: state.userOverrides,
      })
    );
  } catch (e) {
    console.warn('ローカル状態の保存に失敗しました:', e);
  }
}

function getEffectiveBenefit(benefit) {
  const override = state.userOverrides[benefit.id] || {};
  const status = override.status || benefit.defaultStatus;
  const resource = benefit.resource
    ? {
        ...benefit.resource,
        remaining:
          typeof override.remaining === 'number'
            ? override.remaining
            : benefit.resource.remaining,
      }
    : null;
  return { ...benefit, status, resource };
}

function getPlanBenefits() {
  if (!state.catalog) return [];
  return state.catalog.benefits
    .filter((b) => b.plans.includes(state.plan))
    .map(getEffectiveBenefit);
}

function renderSummary(planBenefits) {
  const planInfo = state.catalog.plans.find((p) => p.id === state.plan);
  if (planInfo) {
    els.pageTitle.textContent = `ホーム（${planInfo.name} 概要）`;
    els.pageSubtitle.textContent = `現在のプラン: ${planInfo.name}（月額 ¥${planInfo.priceJpy.toLocaleString()}）— 未受取特典や期限間近のクレジットを一目で確認`;
  }

  const unclaimed = planBenefits.filter((b) => b.status === 'unclaimed');
  const claimedOrActive = planBenefits.filter((b) => b.status !== 'unclaimed');

  els.totalSummaryBadge.textContent = `利用可能な特典 ${planBenefits.length} 個（未受取 ${unclaimed.length} 件）`;

  const unclaimedUsd = unclaimed.reduce((sum, b) => {
    if (b.resource && b.resource.currency === '$') {
      return sum + b.resource.remaining;
    }
    return sum;
  }, 0);
  els.kpiUnclaimedCount.textContent = `${unclaimed.length}件`;
  els.kpiUnclaimedAmount.textContent = `$${unclaimedUsd.toFixed(2)}`;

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
    planBenefits.length > 0
      ? Math.round((claimedOrActive.length / planBenefits.length) * 100)
      : 0;
  els.kpiClaimedPercent.textContent = `${claimedPct}%`;
  els.kpiClaimedValue.textContent = claimedOrActive.length;
  els.kpiClaimedTotal.textContent = `/ ${planBenefits.length} 件`;
  els.kpiClaimedBar.style.width = `${claimedPct}%`;
}

function getStatusMeta(status) {
  switch (status) {
    case 'unclaimed':
      return { label: '● 未受取', cls: 'status-unclaimed' };
    case 'active':
      return { label: '● 利用中', cls: 'status-active' };
    case 'claimed':
    default:
      return { label: '✓ 受取済', cls: 'status-claimed' };
  }
}

function renderGrid(planBenefits) {
  let list = planBenefits.filter((b) => {
    if (state.category !== 'all' && b.category !== state.category) return false;
    if (state.statusFilter !== 'all' && b.status !== state.statusFilter) return false;
    return true;
  });

  if (state.sortBy === 'expiry') {
    list.sort((a, b) => (a.expiryDays ?? 999) - (b.expiryDays ?? 999));
  } else if (state.sortBy === 'hidden') {
    list.sort((a, b) => Number(b.isHidden) - Number(a.isHidden));
  }

  els.benefitsGrid.innerHTML = '';

  if (list.length === 0) {
    els.benefitsGrid.innerHTML =
      '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #5f6368;">該当する特典がありません。フィルタを変更してください。</div>';
    return;
  }

  list.forEach((b) => {
    const card = document.createElement('article');
    card.className = 'benefit-card';
    card.tabIndex = 0;

    const statusMeta = getStatusMeta(b.status);
    let meterHtml = '';
    if (b.resource) {
      const pct = Math.min(100, Math.round((b.resource.remaining / b.resource.total) * 100));
      const prefix = b.resource.currency || '';
      meterHtml = `
        <div class="card-meter">
          <div class="meter-row">
            <span>残量</span>
            <span>${prefix}${b.resource.remaining} / ${prefix}${b.resource.total} ${b.resource.unit}</span>
          </div>
          <div class="progress-track">
            <div class="progress-fill ${b.status === 'unclaimed' ? 'fill-amber' : 'fill-blue'}" style="width: ${pct}%"></div>
          </div>
        </div>
      `;
    }

    const expiryText =
      typeof b.expiryDays === 'number' ? `残り ${b.expiryDays} 日` : '期限なし';
    const bannerStyle = b.image ? `style="background-image: url('${b.image}')"` : '';
    const bannerClass = `card-banner banner-${b.category || 'standard'}`;

    card.innerHTML = `
      <div class="${bannerClass}" ${bannerStyle}>
        <div class="card-top">
          <span class="status-badge ${statusMeta.cls}">${statusMeta.label}</span>
          ${b.isHidden ? '<span class="hidden-badge">隠れ特典</span>' : ''}
        </div>
        ${!b.image ? `<span class="card-banner-label">${b.provider}</span>` : ''}
      </div>
      <div class="card-body">
        <div>
          <h2 class="card-title">${b.title}</h2>
          <p class="card-sub">${b.subtitle}</p>
          <p class="card-desc" style="margin-top: 4px;">${b.description}</p>
        </div>
        <div>
          ${meterHtml}
          <div class="card-footer" style="margin-top: 6px;">
            <span>${expiryText}</span>
            <span class="card-action">詳細 →</span>
          </div>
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
  els.planBtns.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.plan === state.plan);
  });
  const planBenefits = getPlanBenefits();
  renderSummary(planBenefits);
  renderGrid(planBenefits);
}

function openModal(benefitId) {
  const b = getPlanBenefits().find((item) => item.id === benefitId);
  if (!b) return;
  state.selectedBenefitId = benefitId;

  const statusMeta = getStatusMeta(b.status);
  els.modalBadges.innerHTML = `
    <span class="status-badge ${statusMeta.cls}">${statusMeta.label}</span>
    ${b.isHidden ? '<span class="hidden-badge">隠れ特典</span>' : ''}
  `;
  els.modalTitle.textContent = b.title;
  els.modalProvider.textContent = `${b.provider} • ${b.subtitle}`;
  els.modalDesc.textContent = b.description;
  els.modalHowTo.textContent = b.howToClaim;
  els.modalStatusSelect.value = b.status;

  if (b.resource) {
    els.modalResourceRow.hidden = false;
    els.modalResourceUnit.textContent = b.resource.unit;
    els.modalRemainingInput.max = b.resource.total;
    els.modalRemainingInput.value = b.resource.remaining;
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

function updateSelectedOverride() {
  if (!state.selectedBenefitId) return;
  const current = state.userOverrides[state.selectedBenefitId] || {};
  current.status = els.modalStatusSelect.value;
  if (!els.modalResourceRow.hidden) {
    const val = parseFloat(els.modalRemainingInput.value);
    if (!Number.isNaN(val) && val >= 0) {
      current.remaining = val;
    }
  }
  state.userOverrides[state.selectedBenefitId] = current;
  saveUserState();
  renderAll();
}

async function init() {
  loadUserState();

  els.planBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.plan = btn.dataset.plan;
      saveUserState();
      renderAll();
    });
  });

  els.categoryPills.addEventListener('click', (e) => {
    const btn = e.target.closest('.pill');
    if (!btn) return;
    state.category = btn.dataset.category;
    els.categoryPills.querySelectorAll('.pill').forEach((p) => p.classList.remove('active'));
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
  });

  els.kpiExpiringCard.addEventListener('click', () => {
    state.sortBy = 'expiry';
    els.sortSelect.value = 'expiry';
    state.statusFilter = 'all';
    els.statusFilter.value = 'all';
    renderAll();
  });

  els.syncBtn.addEventListener('click', async () => {
    els.syncBtn.disabled = true;
    await loadCatalog();
    els.syncBtn.disabled = false;
  });

  els.resetStateBtn.addEventListener('click', () => {
    state.userOverrides = {};
    saveUserState();
    renderAll();
  });

  els.closeModalBtn.addEventListener('click', closeModal);
  els.detailModal.addEventListener('click', (e) => {
    if (e.target === els.detailModal) closeModal();
  });
  els.modalStatusSelect.addEventListener('change', updateSelectedOverride);
  els.modalRemainingInput.addEventListener('input', updateSelectedOverride);

  await loadCatalog();
}

async function loadCatalog() {
  try {
    const res = await fetch(`data/benefits.json?t=${Date.now()}`);
    state.catalog = await res.json();
    const dt = new Date(state.catalog.lastUpdated);
    els.lastUpdatedLabel.textContent = `カタログ更新: ${dt.toLocaleDateString('ja-JP')}`;
    renderAll();
  } catch (err) {
    console.error('カタログの読み込みに失敗しました:', err);
    els.benefitsGrid.innerHTML =
      '<div style="grid-column: 1 / -1; text-align: center; padding: 40px; color: #c5221f;">data/benefits.json の読み込みに失敗しました。</div>';
  }
}

init();
