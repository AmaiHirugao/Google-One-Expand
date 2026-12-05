/**
 * Google 認証（最小権限 OAuth 2.0: openid email profile のみ）＆データ収集ブリッジ連携モジュール
 *
 * - Google Drive へのアクセス権限は一切要求しません（1ステップ・ワンクリック認証）。
 * - 認証で取得するのはユーザープロフィール（名前・メール・アイコン）のみ。
 * - 契約プラン・残高・受取状況は Chrome 拡張機能ブリッジ（window.postMessage またはローカル同期サーバー）から取得します。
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
    extensionReady: false,
    extensionScanning: false,
    hasSyncedData: false,
  };

  const dom = {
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
    extInstallModal: document.getElementById('extInstallModal'),
    closeExtInstallModalBtn: document.getElementById('closeExtInstallModalBtn'),
    dismissExtInstallBtn: document.getElementById('dismissExtInstallBtn'),
    recheckExtBtn: document.getElementById('recheckExtBtn'),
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
      if (dom.oauthClientIdInput) dom.oauthClientIdInput.value = authState.clientId;
      if (parsed.savedAccount && parsed.savedAccount.profile) {
        authState.account = parsed.savedAccount;
        authState.hasSyncedData = Boolean(parsed.hasSyncedData);
      }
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
          savedAccount: authState.account,
          hasSyncedData: authState.hasSyncedData,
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
      const avatarMarkup = acc.profile.picture
        ? `<img src="${acc.profile.picture}" alt="profile" />`
        : initial;
      dom.avatarInner.innerHTML = avatarMarkup;
      dom.authProfileAvatar.innerHTML = avatarMarkup;

      dom.authProfileCard.hidden = false;
      dom.authProfileName.textContent = acc.profile.name || acc.profile.email;
      dom.authProfileEmail.textContent = acc.profile.email;
      const modeLabel =
        acc.authMode === 'google_oauth'
          ? 'Google OAuth (最小権限)'
          : acc.authMode === 'extension_auto'
            ? 'Chrome拡張 (全自動同期)'
            : 'ローカル検証認証';
      dom.authProfileMeta.textContent = `認証方式: ${modeLabel} / プラン: ${acc.plan || '未収集'}`;

      if (dom.collectionLogList) {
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
      }
    } else {
      dom.avatarInner.textContent = 'AI';
      dom.authProfileCard.hidden = true;
      if (dom.collectionLogList) {
        dom.collectionLogList.innerHTML = '<li class="text-muted-sm">まだ収集履歴はありません。</li>';
      }
    }
  }

  async function checkSyncServer() {
    try {
      const res = await fetch(`${SYNC_SERVER_BASE}/api/health`);
      if (!res.ok) throw new Error('status ' + res.status);
      const data = await res.json();
      authState.serverOnline = Boolean(data.ok);
      authState.driveStoreDir = data.driveStoreDir || '';
      if (dom.serverStatusBadge) {
        dom.serverStatusBadge.textContent = 'オンライン（同期準備完了）';
        dom.serverStatusBadge.className = 'server-badge online';
      }
      if (dom.serverStorePathText) {
        dom.serverStorePathText.textContent = `ローカル保存先: ${authState.driveStoreDir}`;
      }
    } catch {
      authState.serverOnline = false;
      if (dom.serverStatusBadge) {
        dom.serverStatusBadge.textContent = 'オフライン（ブラウザ完結モード）';
        dom.serverStatusBadge.className = 'server-badge offline';
      }
      if (dom.serverStorePathText) {
        dom.serverStorePathText.textContent =
          'ローカルサーバー未起動（起動コマンド: node Drop/server/sync-server.mjs）';
      }
    }
  }

  /**
   * ブラウザのみで Google UserInfo（プロフィールのみ）を取得
   */
  async function fetchGoogleProfileDirect(accessToken) {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) throw new Error(`Google UserInfo 取得失敗 (HTTP ${res.status})`);
    const userInfo = await res.json();

    return {
      profile: {
        sub: userInfo.sub,
        name: userInfo.name || userInfo.email,
        email: userInfo.email,
        picture: userInfo.picture || null,
      },
      authMode: 'google_oauth',
      plan: null,
      overrides: {},
      collectionLog: [
        {
          source: 'Google OAuth (最小権限)',
          summary: 'ワンクリック認証完了（Drive権限要求なし）',
          at: new Date().toISOString(),
        },
      ],
    };
  }

  /**
   * ① ワンクリック Google ログイン（openid email profile のみ・Drive権限要求なし）
   */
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
      scope: 'openid email profile',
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
            account = await fetchGoogleProfileDirect(tokenResp.access_token);
          }
          applyAccountToDashboard(account);
          // Page First トリガー：ログイン完了と同時に拡張機能の裏通信スキャンを強制発動
          if (authState.extensionReady) {
            closeExtInstallModal();
            window.postMessage(
              { type: 'GOE_REQUEST_EXTENSION_SYNC', email: account.profile.email, forceScan: true },
              '*'
            );
            notify(`ログイン完了: プランと残高を自動取得しています...`);
          } else {
            closeAuthModal();
            openExtInstallModal();
            notify(`ログイン完了: 拡張機能を追加するとプラン・残高が自動取得されます`);
          }
        } catch (err) {
          notify(`ログインに失敗しました: ${err.message}`);
        }
      },
    });

    tokenClient.requestAccessToken({ prompt: '' });
  }

  /**
   * ② テスト認証
   */
  async function runDemoAuth() {
    const email = dom.demoEmailInput.value.trim() || 'nankots0410@gmail.com';
    const selectedPlan = dom.demoQuotaSelect.value || 'ai-pro';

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
              plan: selectedPlan,
            },
          }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error);
        account = data.account;
      } else {
        account = {
          profile: { name: email.split('@')[0], email, picture: null },
          authMode: 'demo_auth',
          plan: selectedPlan,
          overrides: {},
          collectionLog: [
            {
              source: 'ブラウザ検証認証',
              summary: `ワンクリック検証ログイン完了 (${selectedPlan})`,
              at: new Date().toISOString(),
            },
          ],
        };
      }
      applyAccountToDashboard(account);
      notify(`ログイン完了: ${account.profile.email}`);
    } catch (err) {
      notify(`テスト認証に失敗: ${err.message}`);
    }
  }

  /**
   * 拡張機能ブリッジからの一括収集テスト（契約プラン＋未受取クレジット＋Colab残CU）
   */
  async function simulateExtensionCollect() {
    if (!authState.account?.profile?.email) {
      notify('先にログインを実行してください');
      return;
    }

    const plan = dom.demoQuotaSelect.value || window.GoogleOneDashboard?.getCurrentPlan() || 'ai-pro';
    const isUltra20 = plan === 'ai-ultra-20x';
    const isUltra5 = plan === 'ai-ultra-5x';
    const isPlus = plan === 'ai-plus';

    const sampleItems = isPlus
      ? [
          { benefitId: 'google-flow-credits', status: 'claimed', remaining: 200 },
          { benefitId: 'cloud-storage-2tb', status: 'claimed', remaining: 310 },
        ]
      : [
          {
            benefitId: 'colab-gpu',
            status: 'expiring',
            remaining: isUltra20 ? 2000 : isUltra5 ? 1000 : 200,
          },
          {
            benefitId: 'dev-genai-cloud-credit',
            status: 'partial',
            unclaimedUsd: isUltra20 ? 300 : isUltra5 ? 120 : 30,
          },
          {
            benefitId: 'youtube-premium-lite',
            status: 'unclaimed',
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
            source: 'Chrome拡張ブリッジ (one.google / developers / colab)',
            items: sampleItems,
          }),
        });
        const data = await res.json();
        if (!data.ok) throw new Error(data.error);
        applyAccountToDashboard(data.account);
        notify(`拡張機能から ${data.mergedCount} 件を一括収集しました (${plan})`);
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
              source: 'Chrome拡張ブリッジ (直接受信)',
              summary: `${sampleItems.length} 件の契約プラン・残高データを反映`,
              at: new Date().toISOString(),
            },
          ],
        });
        notify(`${sampleItems.length} 件の収集データを反映しました`);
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
        console.warn('ローカルサーバー同期スキップ:', err.message);
      }
    }
  }

  /**
   * ローカル同期サーバー経由で Google Colab 公式 CLI (`colab usage`) の実測 CU 残高を取得して反映する
   */
  async function pullColabUsageFromCli() {
    if (!authState.serverOnline || !authState.account?.profile?.email) return false;
    const targetPlan = authState.account.plan || window.GoogleOneDashboard?.getCurrentPlan();
    if (!targetPlan) return false;
    try {
      const res = await fetch(
        `${SYNC_SERVER_BASE}/api/colab/usage?email=${encodeURIComponent(authState.account.profile.email)}`
      );
      if (!res.ok) return false;
      const data = await res.json();
      if (!data.ok || !data.colab) return false;

      const c = data.colab;
      const overrides = { ...(authState.account.overrides || {}) };
      overrides[`${targetPlan}:colab-gpu`] = {
        ...(overrides[`${targetPlan}:colab-gpu`] || {}),
        status: c.status,
        remaining: c.remaining,
        noteLeft: c.noteLeft,
      };
      authState.hasSyncedData = true;
      applyAccountToDashboard({
        ...authState.account,
        plan: targetPlan,
        overrides,
        collectionLog: [
          ...(authState.account.collectionLog || []).slice(-19),
          {
            source: 'Colab 公式 CLI',
            summary: `残 ${c.remaining} CU を実測取得`,
            at: c.collectedAt || new Date().toISOString(),
          },
        ],
      });
      return true;
    } catch {
      return false;
    }
  }

  async function pullLatestFromServer() {
    await checkSyncServer();
    if (!authState.serverOnline || !authState.account?.profile?.email) return false;
    let updated = false;
    try {
      const res = await fetch(
        `${SYNC_SERVER_BASE}/api/account?email=${encodeURIComponent(authState.account.profile.email)}`
      );
      if (res.ok) {
        const data = await res.json();
        if (data.ok && data.account) {
          if (authState.account?.profile?.picture && !data.account.profile?.picture) {
            data.account.profile = {
              ...(data.account.profile || {}),
              picture: authState.account.profile.picture,
            };
          }
          if (
            data.account.plan ||
            (data.account.overrides && Object.keys(data.account.overrides).length > 0)
          ) {
            authState.hasSyncedData = true;
          }
          applyAccountToDashboard(data.account);
          updated = true;
        }
      }
    } catch {
      // 続行して Colab CLI も確認
    }
    const colabUpdated = await pullColabUsageFromCli();
    return updated || colabUpdated;
  }

  /**
   * Chrome 拡張機能へ全自動バックグラウンドスキャンを依頼する
   */
  function triggerExtensionAutoScan() {
    if (!authState.extensionReady) return false;
    authState.extensionScanning = true;
    const syncBtn = document.getElementById('syncBtn');
    if (syncBtn) syncBtn.classList.add('syncing');
    window.postMessage({ type: 'GOE_TRIGGER_AUTO_SCAN' }, '*');
    notify('全サービスを裏側で自動巡回しています...');
    return true;
  }

  /**
   * Chrome 拡張機能からの直接メッセージ (window.postMessage) を受信して即時反映する
   */
  function bindExtensionMessageBridge() {
    window.addEventListener('message', (event) => {
      if (event.source !== window || !event.data) return;

      if (event.data.type === 'GOE_TRIGGER_AUTO_AUTH') {
        if (authState.clientId && (!authState.account || !authState.account.profile?.picture)) {
          startGoogleOAuth();
        }
        return;
      }

      if (event.data.type === 'GOE_EXTENSION_READY') {
        authState.extensionReady = true;
        closeExtInstallModal();
        return;
      }

      if (event.data.type === 'GOE_SCAN_PROGRESS' && event.data.payload) {
        const scan = event.data.payload;
        authState.extensionReady = true;
        authState.extensionScanning = Boolean(scan.running);
        const syncBtn = document.getElementById('syncBtn');
        if (syncBtn) syncBtn.classList.toggle('syncing', authState.extensionScanning);
        return;
      }

      if (event.data.type === 'GOE_EXTENSION_DATA' && event.data.payload) {
        authState.extensionReady = true;
        const { plan, profile, items, source } = event.data.payload;
        if (!plan && (!items || items.length === 0)) return;
        authState.hasSyncedData = true;

        // 未ログイン状態でも、拡張機能がログイン済み Google アカウントを検出していれば自動認証反映
        let baseAccount = authState.account;
        if (!baseAccount) {
          if (!profile?.email && !plan && (!items || items.length === 0)) return;
          baseAccount = {
            profile: {
              name: profile?.name || profile?.email || 'Google ユーザー',
              email: profile?.email || 'chrome-session@google.com',
              picture: profile?.picture || null,
            },
            authMode: 'extension_auto',
            plan: plan || null,
            overrides: {},
            collectionLog: [],
          };
        } else if (profile?.picture && !baseAccount.profile?.picture) {
          baseAccount = {
            ...baseAccount,
            profile: {
              ...baseAccount.profile,
              picture: profile.picture,
            },
          };
        }

        const targetPlan = plan || baseAccount.plan || null;
        const overrides = { ...(baseAccount.overrides || {}) };
        if (targetPlan) {
          for (const item of items || []) {
            if (!item.benefitId) continue;
            overrides[`${targetPlan}:${item.benefitId}`] = {
              ...(overrides[`${targetPlan}:${item.benefitId}`] || {}),
              status: item.status,
              remaining: item.remaining,
              total: item.total,
              noteLeft: item.noteLeft,
              unclaimedUsd: item.unclaimedUsd,
            };
          }
        }
        applyAccountToDashboard({
          ...baseAccount,
          plan: targetPlan,
          overrides,
          collectionLog: [
            ...(baseAccount.collectionLog || []).slice(-19),
            {
              source: source || 'Chrome拡張 (全自動ワンクリック巡回)',
              summary: `${(items || []).length} 件を自動同期 (${targetPlan})`,
              at: new Date().toISOString(),
            },
          ],
        });
        notify(`最新データを自動同期しました (${targetPlan})`);
        pullColabUsageFromCli();
      }
    });
  }

  function openAuthModal() {
    checkSyncServer();
    renderAuthUi();
    dom.authModal.hidden = false;
  }

  function closeAuthModal() {
    dom.authModal.hidden = true;
  }

  function openExtInstallModal() {
    if (dom.extInstallModal) dom.extInstallModal.hidden = false;
  }

  function closeExtInstallModal() {
    if (dom.extInstallModal) dom.extInstallModal.hidden = true;
  }

  function bindAuthEvents() {
    dom.avatarBtn.addEventListener('click', openAuthModal);
    dom.closeAuthModalBtn.addEventListener('click', closeAuthModal);
    dom.authModal.addEventListener('click', (e) => {
      if (e.target === dom.authModal) closeAuthModal();
    });
    dom.googleOAuthBtn.addEventListener('click', startGoogleOAuth);
    if (dom.demoAuthBtn) dom.demoAuthBtn.addEventListener('click', runDemoAuth);
    if (dom.simulateExtCollectBtn) {
      dom.simulateExtCollectBtn.addEventListener('click', simulateExtensionCollect);
    }
    if (dom.closeExtInstallModalBtn) {
      dom.closeExtInstallModalBtn.addEventListener('click', closeExtInstallModal);
    }
    if (dom.dismissExtInstallBtn) {
      dom.dismissExtInstallModalBtn.addEventListener('click', closeExtInstallModal);
    }
    if (dom.extInstallModal) {
      dom.extInstallModal.addEventListener('click', (e) => {
        if (e.target === dom.extInstallModal) closeExtInstallModal();
      });
    }
    if (dom.recheckExtBtn) {
      dom.recheckExtBtn.addEventListener('click', () => {
        window.postMessage({ type: 'GOE_PING_EXTENSION' }, '*');
        setTimeout(() => {
          if (authState.extensionReady) {
            closeExtInstallModal();
            window.postMessage({ type: 'GOE_REQUEST_EXTENSION_SYNC', forceScan: true }, '*');
            notify('拡張機能を検出しました！プランと残高を自動取得しています...');
          } else {
            sessionStorage.setItem('goe_auto_sync_after_reload', '1');
            notify('拡張機能を読み込むためページを再読み込みします...');
            location.reload();
          }
        }, 250);
      });
    }
    dom.signOutBtn.addEventListener('click', () => {
      const prevEmail = authState.account?.profile?.email;
      authState.account = null;
      authState.accessToken = null;
      authState.hasSyncedData = false;
      saveAuthConfig();
      renderAuthUi();
      window.postMessage({ type: 'GOE_CLEAR_EXTENSION_CACHE' }, '*');
      if (authState.serverOnline && prevEmail) {
        fetch(`${SYNC_SERVER_BASE}/api/account/logout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: prevEmail }),
        }).catch(() => {});
      }
      if (window.GoogleOneDashboard) {
        window.GoogleOneDashboard.resetState();
      }
      notify('ログアウトし、キャッシュをすべて消去しました');
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeAuthModal();
        closeExtInstallModal();
      }
    });
  }

  window.GoogleOneAuthSync = {
    pushDashboardState,
    pullLatestFromServer,
    triggerExtensionAutoScan,
    openAuthModal,
    isExtensionReady() {
      return authState.extensionReady;
    },
    isAuthenticated() {
      return Boolean(authState.account && authState.account.profile);
    },
    hasSyncedData() {
      return Boolean(authState.account && authState.account.profile && authState.hasSyncedData);
    },
  };

  authState.account = null;
  authState.accessToken = null;
  loadAuthConfig();
  bindAuthEvents();
  bindExtensionMessageBridge();
  window.postMessage({ type: 'GOE_PING_EXTENSION' }, '*');
  renderAuthUi();
  checkSyncServer();

  if (sessionStorage.getItem('goe_auto_sync_after_reload') === '1') {
    sessionStorage.removeItem('goe_auto_sync_after_reload');
    setTimeout(() => {
      if (authState.extensionReady) {
        closeExtInstallModal();
        window.postMessage({ type: 'GOE_REQUEST_EXTENSION_SYNC', forceScan: true }, '*');
        notify('拡張機能を検出しました！プランと残高を自動取得しています...');
      }
    }, 350);
  }

  // 拡張の「ダッシュボードを開く」から起動された場合は自動で Google 認証を実行
  if (new URLSearchParams(location.search).get('autoAuth') === '1') {
    const cleanUrl = `${location.pathname}${location.hash || ''}`;
    history.replaceState(null, '', cleanUrl);
    if (authState.clientId) {
      const waitGisAndAuth = (retries = 12) => {
        if (window.google?.accounts?.oauth2) {
          startGoogleOAuth();
        } else if (retries > 0) {
          setTimeout(() => waitGisAndAuth(retries - 1), 250);
        }
      };
      waitGisAndAuth();
    }
  }
})();
