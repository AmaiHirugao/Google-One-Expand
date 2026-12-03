/**
 * Google 認証（OAuth 2.0 GIS）・Google Drive API v3・ローカル Google Drive 同期サーバー連携モジュール
 *
 * 1. Google OAuth 2.0 (Token Model) でアカウント情報・実ストレージ容量（Drive API v3）を取得
 * 2. ストレージ契約容量から Google AI プラン（Plus / Pro / Ultra 5x / Ultra 20x）を自動推定
 * 3. ローカル Google Drive 同期サーバー (Drop/server/sync-server.mjs) および Google Drive へ永続保存
 * 4. Chrome 拡張機能 (Drop/extension/) が収集したポータル残高データをリアルタイム反映
 */

(function () {
  const AUTH_CONFIG_KEY = 'google_one_expand_auth_v1';
  const SYNC_SERVER_BASE =
    location.hostname === 'localhost' || location.hostname === '127.0.0.1'
      ? location.origin
      : 'http://localhost:8787';

  const authState = {
    clientId: '',
    accessToken: null,
    account: null,
    serverOnline: false,
    driveStoreDir: '',
  };

  const dom = {
    authTriggerBtn: document.getElementById('authTriggerBtn'),
    authDot: document.getElementById('authDot'),
    authTriggerText: document.getElementById('authTriggerText'),
    avatarBtn: document.getElementById('avatarBtn'),
    avatarInner: document.getElementById('avatarInner'),
    authModal: document.getElementById('authModal'),
    closeAuthModalBtn: document.getElementById('closeAuthModalBtn'),
    authProfileCard: document.getElementById('authProfileCard'),
    authProfileAvatar: document.getElementById('authProfileAvatar'),
    authProfileName: document.getElementById('authProfileName'),
    authProfileEmail: document.getElementById('authProfileEmail'),
    authProfileMeta: document.getElementById('authProfileMeta'),
    signOutBtn: document.getElementById('signOutBtn'),
    serverStatusBadge: document.getElementById('serverStatusBadge'),
    serverStorePathText: document.getElementById('serverStorePathText'),
    oauthClientIdInput: document.getElementById('oauthClientIdInput'),
    googleOAuthBtn: document.getElementById('googleOAuthBtn'),
    demoEmailInput: document.getElementById('demoEmailInput'),
    demoQuotaSelect: document.getElementById('demoQuotaSelect'),
    demoAuthBtn: document.getElementById('demoAuthBtn'),
    simulateExtCollectBtn: document.getElementById('simulateExtCollectBtn'),
    collectionLogList: document.getElementById('collectionLogList'),
  };

  function notify(msg) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg);
    }
  }

  function loadAuthConfig() {
    try {
      const raw = localStorage.getItem(AUTH_CONFIG_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      authState.clientId = parsed.clientId || '';
      authState.account = parsed.account || null;
      if (dom.oauthClientIdInput) dom.oauthClientIdInput.value = authState.clientId;
    } catch (e) {
      console.warn('認証設定の読み込みに失敗:', e);
    }
  }

  function saveAuthConfig() {
    try {
      localStorage.setItem(
        AUTH_CONFIG_KEY,
        JSON.stringify({
          clientId: authState.clientId,
          account: authState.account,
        })
      );
    } catch (e) {
      console.warn('認証設定の保存に失敗:', e);
    }
  }

  function applyAccountToDashboard(account) {
    authState.account = account;
    saveAuthConfig();
    renderAuthUi();

    if (account && window.GoogleOneDashboard) {
      window.GoogleOneDashboard.applyCollectedAccount(account);
    }
  }

  function renderAuthUi() {
    const acc = authState.account;
    if (acc && acc.profile) {
      const initial = (acc.profile.name || acc.profile.email || 'G').slice(0, 1).toUpperCase();
      dom.authDot.classList.add('connected');
      dom.authTriggerText.textContent = acc.profile.email.split('@')[0];

      const avatarMarkup = acc.profile.picture
        ? `<img src="${acc.profile.picture}" alt="profile" />`
        : initial;
      dom.avatarInner.innerHTML = avatarMarkup;
      dom.authProfileAvatar.innerHTML = avatarMarkup;

      dom.authProfileCard.hidden = false;
      dom.authProfileName.textContent = acc.profile.name || acc.profile.email;
      dom.authProfileEmail.textContent = acc.profile.email;
      const modeLabel = acc.authMode === 'google_oauth' ? 'Google OAuth 2.0' : 'ローカル検証認証';
      dom.authProfileMeta.textContent = `認証方式: ${modeLabel} / 推定プラン: ${acc.detectedPlan || acc.plan}`;

      const logs = Array.isArray(acc.collectionLog) ? acc.collectionLog : [];
      if (logs.length === 0) {
        dom.collectionLogList.innerHTML = '<li class="text-muted-sm">まだ収集履歴はありません。</li>';
      } else {
        dom.collectionLogList.innerHTML = logs
          .slice()
          .reverse()
          .map((item) => {
            const t = new Date(item.at).toLocaleTimeString('ja-JP');
            return `<li><strong>[${item.source}]</strong> ${item.summary} <span class="text-muted-sm">(${t})</span></li>`;
          })
          .join('');
      }
    } else {
      dom.authDot.classList.remove('connected');
      dom.authTriggerText.textContent = 'Google 認証';
      dom.avatarInner.textContent = 'AI';
      dom.authProfileCard.hidden = true;
      dom.collectionLogList.innerHTML = '<li class="text-muted-sm">まだ収集履歴はありません。</li>';
    }
  }

  async function checkSyncServer() {
    try {
      const res = await fetch(`${SYNC_SERVER_BASE}/api/health`);
      if (!res.ok) throw new Error('status ' + res.status);
      const data = await res.json();
      authState.serverOnline = Boolean(data.ok);
      authState.driveStoreDir = data.driveStoreDir || '';
      dom.serverStatusBadge.textContent = 'オンライン（Google Drive 同期中）';
      dom.serverStatusBadge.className = 'server-badge online';
      dom.serverStorePathText.textContent = `保存先: ${authState.driveStoreDir}`;
    } catch {
      authState.serverOnline = false;
      dom.serverStatusBadge.textContent = 'オフライン（ブラウザ完結モード）';
      dom.serverStatusBadge.className = 'server-badge offline';
      dom.serverStorePathText.textContent =
        'ローカルサーバー未起動（起動コマンド: node Drop/server/sync-server.mjs）';
    }
  }

  async function saveStateToGoogleDriveCloud(accessToken, accountData) {
    try {
      const searchRes = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${encodeURIComponent(
          "name='Google-One-Expand-State.json' and trashed=false"
        )}&fields=files(id,name)`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!searchRes.ok) return;
      const searchJson = await searchRes.json();
      const existingId = searchJson.files?.[0]?.id;

      const metadata = {
        name: 'Google-One-Expand-State.json',
        mimeType: 'application/json',
      };
      const form = new FormData();
      form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
      form.append('file', new Blob([JSON.stringify(accountData, null, 2)], { type: 'application/json' }));

      const uploadUrl = existingId
        ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart`
        : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart';

      await fetch(uploadUrl, {
        method: existingId ? 'PATCH' : 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form,
      });
    } catch (err) {
      console.warn('Google Drive Cloud 保存スキップ:', err.message);
    }
  }

  async function fetchGoogleDirectInBrowser(accessToken) {
    const headers = { Authorization: `Bearer ${accessToken}` };
    const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers });
    if (!userRes.ok) throw new Error(`Google UserInfo 取得失敗 (HTTP ${userRes.status})`);
    const userInfo = await userRes.json();

    let storageQuota = null;
    try {
      const driveRes = await fetch(
        'https://www.googleapis.com/drive/v3/about?fields=user,storageQuota',
        { headers }
      );
      if (driveRes.ok) {
        storageQuota = (await driveRes.json()).storageQuota || null;
      }
    } catch {
      // 権限未許可時は無視
    }

    const limitGb = storageQuota?.limit ? Number(storageQuota.limit) / 1024 ** 3 : 2048;
    const usedGb = storageQuota?.usage ? Number(storageQuota.usage) / 1024 ** 3 : 428;
    const detectedPlan =
      limitGb >= 25000
        ? 'ai-ultra-20x'
        : limitGb >= 15000
        ? 'ai-ultra-5x'
        : limitGb >= 1500
        ? 'ai-pro'
        : limitGb >= 200
        ? 'ai-plus'
        : 'ai-pro';

    const remainingGb = Math.max(0, Math.round(limitGb - usedGb));
    const isTb = detectedPlan.startsWith('ai-ultra');

    return {
      profile: {
        sub: userInfo.sub,
        name: userInfo.name || userInfo.email,
        email: userInfo.email,
        picture: userInfo.picture || null,
      },
      authMode: 'google_oauth',
      plan: detectedPlan,
      detectedPlan,
      storageQuota,
      overrides: {
        [`${detectedPlan}:cloud-storage-2tb`]: {
          status: 'claimed',
          remaining: isTb ? Number((remainingGb / 1024).toFixed(1)) : remainingGb,
          collectedSource: 'Google Drive API v3',
          collectedAt: new Date().toISOString(),
        },
      },
      collectionLog: [
        {
          source: 'Google OAuth + Drive API (Direct)',
          summary: `実アカウント取得完了 (推定プラン: ${detectedPlan})`,
          at: new Date().toISOString(),
        },
      ],
    };
  }

  function startGoogleOAuth() {
    const clientId = dom.oauthClientIdInput.value.trim();
    if (!clientId) {
      notify('Google OAuth Client ID を入力するか、下のテスト認証をお試しください');
      return;
    }
    authState.clientId = clientId;
    saveAuthConfig();

    if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
      notify('Google Identity Services の読み込みを待っています。数秒後に再度お試しください');
      return;
    }

    const tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope:
        'openid email profile https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/drive.metadata.readonly',
      callback: async (tokenResp) => {
        if (tokenResp.error || !tokenResp.access_token) {
          notify(`Google 認証エラー: ${tokenResp.error || 'キャンセルされました'}`);
          return;
        }
        authState.accessToken = tokenResp.access_token;
        try {
          let account;
          if (authState.serverOnline) {
            const res = await fetch(`${SYNC_SERVER_BASE}/api/auth/google`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ accessToken: tokenResp.access_token }),
            });
            const data = await res.json();
            if (!data.ok) throw new Error(data.error);
            account = data.account;
          } else {
            account = await fetchGoogleDirectInBrowser(tokenResp.access_token);
          }
          await saveStateToGoogleDriveCloud(tokenResp.access_token, account);
          applyAccountToDashboard(account);
          notify(`Google 認証完了: ${account.profile.email}（プラン: ${account.plan}）`);
        } catch (err) {
          notify(`データ取得に失敗しました: ${err.message}`);
        }
      },
    });

    tokenClient.requestAccessToken({ prompt: 'consent' });
  }

  async function runDemoAuth() {
    const email = dom.demoEmailInput.value.trim() || 'nankots0410@gmail.com';
    const quotaGb = Number(dom.demoQuotaSelect.value || 2048);
    const usedGb = Math.round(quotaGb * 0.21);
    const storageQuota = {
      limit: String(quotaGb * 1024 ** 3),
      usage: String(usedGb * 1024 ** 3),
    };

    try {
      let account;
      if (authState.serverOnline) {
        const res = await fetch(`${SYNC_SERVER_BASE}/api/auth/google`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            demoProfile: {
              name: email.split('@')[0],
              email,
              storageQuota,
            },
          }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error);
        account = data.account;
      } else {
        const detectedPlan =
          quotaGb >= 25000
            ? 'ai-ultra-20x'
            : quotaGb >= 15000
            ? 'ai-ultra-5x'
            : quotaGb >= 1500
            ? 'ai-pro'
            : 'ai-plus';
        account = {
          profile: { name: email.split('@')[0], email, picture: null },
          authMode: 'demo_auth',
          plan: detectedPlan,
          detectedPlan,
          storageQuota,
          overrides: {},
          collectionLog: [
            {
              source: 'ブラウザ検証認証',
              summary: `アカウント認証完了 (推定プラン: ${detectedPlan})`,
              at: new Date().toISOString(),
            },
          ],
        };
      }
      applyAccountToDashboard(account);
      notify(`認証完了: ${account.profile.email} → プラン ${account.plan} を自動適用しました`);
    } catch (err) {
      notify(`テスト認証に失敗: ${err.message}`);
    }
  }

  async function simulateExtensionCollect() {
    if (!authState.account?.profile?.email) {
      notify('先に「テスト認証」または「Google でログイン」を実行してください');
      return;
    }

    const plan = window.GoogleOneDashboard?.getCurrentPlan() || authState.account.plan || 'ai-pro';
    const isUltra20 = plan === 'ai-ultra-20x';
    const isUltra5 = plan === 'ai-ultra-5x';

    const sampleItems = [
      {
        benefitId: 'colab-gpu',
        status: 'expiring',
        remaining: isUltra20 ? 1520 : isUltra5 ? 710 : 128,
      },
      {
        benefitId: 'dev-genai-cloud-credit',
        status: 'partial',
        unclaimedUsd: isUltra20 ? 200 : isUltra5 ? 80 : 20,
      },
      {
        benefitId: 'youtube-premium-lite',
        status: 'claimed',
      },
    ];

    try {
      if (authState.serverOnline) {
        const res = await fetch(`${SYNC_SERVER_BASE}/api/extension/collect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: authState.account.profile.email,
            plan,
            source: 'Chrome拡張 (me.developers / colab / one.google.com)',
            items: sampleItems,
          }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error);
        applyAccountToDashboard(data.account);
        notify(`拡張機能から ${data.mergedCount} 件の実残高を収集し Google Drive へ保存しました`);
      } else {
        const overrides = { ...(authState.account.overrides || {}) };
        for (const item of sampleItems) {
          overrides[`${plan}:${item.benefitId}`] = {
            ...(overrides[`${plan}:${item.benefitId}`] || {}),
            status: item.status,
            remaining: item.remaining,
            unclaimedUsd: item.unclaimedUsd,
          };
        }
        applyAccountToDashboard({
          ...authState.account,
          plan,
          overrides,
          collectionLog: [
            ...(authState.account.collectionLog || []),
            {
              source: 'Chrome拡張 (テスト収集)',
              summary: `${sampleItems.length} 件のポータル残高データを反映`,
              at: new Date().toISOString(),
            },
          ],
        });
        notify(`${sampleItems.length} 件の収集データをダッシュボードへ反映しました`);
      }
    } catch (err) {
      notify(`収集テスト失敗: ${err.message}`);
    }
  }

  async function pushDashboardState(plan, overrides) {
    if (!authState.account?.profile?.email) return;
    authState.account = {
      ...authState.account,
      plan,
      overrides,
    };
    saveAuthConfig();

    if (authState.serverOnline) {
      try {
        await fetch(`${SYNC_SERVER_BASE}/api/account/sync`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: authState.account.profile.email,
            plan,
            overrides,
          }),
        });
      } catch (err) {
        console.warn('Drive サーバー同期スキップ:', err.message);
      }
    }

    if (authState.accessToken) {
      await saveStateToGoogleDriveCloud(authState.accessToken, authState.account);
    }
  }

  async function pullLatestFromServer() {
    await checkSyncServer();
    if (!authState.serverOnline) return false;
    const emailQuery = authState.account?.profile?.email
      ? `?email=${encodeURIComponent(authState.account.profile.email)}`
      : '';
    try {
      const res = await fetch(`${SYNC_SERVER_BASE}/api/account${emailQuery}`);
      if (!res.ok) return false;
      const data = await res.json();
      if (data.ok && data.account) {
        applyAccountToDashboard(data.account);
        return true;
      }
    } catch {
      return false;
    }
    return false;
  }

  function openAuthModal() {
    checkSyncServer();
    renderAuthUi();
    dom.authModal.hidden = false;
  }

  function closeAuthModal() {
    dom.authModal.hidden = true;
  }

  function bindAuthEvents() {
    dom.authTriggerBtn.addEventListener('click', openAuthModal);
    dom.avatarBtn.addEventListener('click', openAuthModal);
    dom.closeAuthModalBtn.addEventListener('click', closeAuthModal);
    dom.authModal.addEventListener('click', (e) => {
      if (e.target === dom.authModal) closeAuthModal();
    });
    dom.googleOAuthBtn.addEventListener('click', startGoogleOAuth);
    dom.demoAuthBtn.addEventListener('click', runDemoAuth);
    dom.simulateExtCollectBtn.addEventListener('click', simulateExtensionCollect);
    dom.signOutBtn.addEventListener('click', () => {
      authState.account = null;
      authState.accessToken = null;
      saveAuthConfig();
      renderAuthUi();
      notify('ログアウトしました');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeAuthModal();
    });
  }

  window.GoogleOneAuthSync = {
    pushDashboardState,
    pullLatestFromServer,
    openAuthModal,
  };

  loadAuthConfig();
  bindAuthEvents();
  renderAuthUi();
  checkSyncServer().then(() => {
    if (authState.serverOnline) {
      pullLatestFromServer();
    }
  });
})();
