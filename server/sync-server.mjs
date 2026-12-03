/**
 * Google One Expand — Google認証・データ収集＆Google Drive同期サーバー
 *
 * 動作確認を最優先した最小構成のローカルサーバーです（外部パッケージ不要・Node.js標準モジュールのみ）。
 * 1. Drop/ の静的ファイル配信 (http://localhost:8787)
 * 2. Google OAuth アクセストークンを用いた実アカウント＆実ストレージ容量の取得 (Google API v3)
 * 3. この Google Drive フォルダ内 (Drop/server/drive-store/) へのアカウント別特典・残高データの永続保存
 * 4. Chrome拡張機能 (Drop/extension/) から収集されたポータル実データの受信・マージ
 */

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DROP_DIR = path.resolve(__dirname, '..');
const DRIVE_STORE_DIR = path.join(__dirname, 'drive-store');
const PORT = Number(process.env.PORT || 8787);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

async function ensureStoreDir() {
  await fs.mkdir(DRIVE_STORE_DIR, { recursive: true });
}

function getAccountFilePath(email) {
  const hash = crypto.createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(DRIVE_STORE_DIR, `account_${hash}.json`);
}

function inferPlanFromQuotaBytes(limitBytes) {
  const gb = Number(limitBytes || 0) / (1024 ** 3);
  if (gb >= 25000) return 'ai-ultra-20x';
  if (gb >= 15000) return 'ai-ultra-5x';
  if (gb >= 1500) return 'ai-pro';
  if (gb >= 200) return 'ai-plus';
  return 'ai-pro';
}

async function loadAccountRecord(email) {
  try {
    const raw = await fs.readFile(getAccountFilePath(email), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function saveAccountRecord(record) {
  await ensureStoreDir();
  const updated = {
    ...record,
    updatedAt: new Date().toISOString(),
  };
  await fs.writeFile(
    getAccountFilePath(updated.profile.email),
    JSON.stringify(updated, null, 2) + '\n',
    'utf8'
  );
  await fs.writeFile(
    path.join(DRIVE_STORE_DIR, 'latest-session.json'),
    JSON.stringify({ email: updated.profile.email, updatedAt: updated.updatedAt }, null, 2) + '\n',
    'utf8'
  );
  return updated;
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(data));
}

async function fetchGoogleAccountAndQuota(accessToken) {
  const headers = { Authorization: `Bearer ${accessToken}` };

  const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers });
  if (!userRes.ok) {
    throw new Error(`Google UserInfo API error: HTTP ${userRes.status}`);
  }
  const userInfo = await userRes.json();

  let storageQuota = null;
  try {
    const driveRes = await fetch(
      'https://www.googleapis.com/drive/v3/about?fields=user,storageQuota',
      { headers }
    );
    if (driveRes.ok) {
      const about = await driveRes.json();
      storageQuota = about.storageQuota || null;
    }
  } catch (err) {
    console.warn('[WARN] Drive storageQuota 取得スキップ:', err.message);
  }

  return {
    profile: {
      sub: userInfo.sub,
      name: userInfo.name || userInfo.email,
      email: userInfo.email,
      picture: userInfo.picture || null,
    },
    storageQuota,
  };
}

async function handleApi(req, res, parsedUrl) {
  const { pathname, searchParams } = parsedUrl;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
    res.end();
    return;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    await ensureStoreDir();
    sendJson(res, 200, {
      ok: true,
      service: 'google-one-expand-sync-server',
      driveStoreDir: DRIVE_STORE_DIR,
      timestamp: new Date().toISOString(),
    });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/auth/google') {
    try {
      const body = await readJsonBody(req);
      let profile;
      let storageQuota = null;
      let authMode = 'google_oauth';

      if (body.accessToken) {
        const fetched = await fetchGoogleAccountAndQuota(body.accessToken);
        profile = fetched.profile;
        storageQuota = fetched.storageQuota;
      } else if (body.demoProfile && body.demoProfile.email) {
        authMode = 'demo_auth';
        profile = {
          sub: 'demo-' + crypto.createHash('md5').update(body.demoProfile.email).digest('hex').slice(0, 8),
          name: body.demoProfile.name || 'Google AI 検証ユーザー',
          email: body.demoProfile.email,
          picture: null,
        };
        storageQuota = body.demoProfile.storageQuota || {
          limit: String(2048 * 1024 ** 3),
          usage: String(428 * 1024 ** 3),
        };
      } else {
        sendJson(res, 400, { ok: false, error: 'accessToken または demoProfile が必要です' });
        return;
      }

      const existing = await loadAccountRecord(profile.email);
      const detectedPlan = storageQuota?.limit
        ? inferPlanFromQuotaBytes(storageQuota.limit)
        : existing?.plan || 'ai-pro';

      const overrides = { ...(existing?.overrides || {}) };
      if (storageQuota?.limit && storageQuota?.usage) {
        const limitGb = Math.round(Number(storageQuota.limit) / (1024 ** 3));
        const usedGb = Math.round(Number(storageQuota.usage) / (1024 ** 3));
        const remainingGb = Math.max(0, limitGb - usedGb);
        const isTbUnit = detectedPlan.startsWith('ai-ultra');
        overrides[`${detectedPlan}:cloud-storage-2tb`] = {
          status: 'claimed',
          remaining: isTbUnit ? Number((remainingGb / 1024).toFixed(1)) : remainingGb,
          collectedSource: 'Google Drive API v3',
          collectedAt: new Date().toISOString(),
        };
      }

      const record = await saveAccountRecord({
        profile,
        authMode,
        plan: existing?.plan || detectedPlan,
        detectedPlan,
        storageQuota,
        overrides,
        collectionLog: [
          ...(existing?.collectionLog || []).slice(-19),
          {
            source: authMode === 'google_oauth' ? 'Google OAuth + Drive API' : 'ローカル検証認証',
            summary: `アカウント認証完了 (推定プラン: ${detectedPlan})`,
            at: new Date().toISOString(),
          },
        ],
      });

      sendJson(res, 200, { ok: true, account: record });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'GET' && pathname === '/api/account') {
    let email = searchParams.get('email');
    if (!email) {
      try {
        const latest = JSON.parse(await fs.readFile(path.join(DRIVE_STORE_DIR, 'latest-session.json'), 'utf8'));
        email = latest.email;
      } catch {
        sendJson(res, 200, { ok: true, account: null });
        return;
      }
    }
    const record = await loadAccountRecord(email);
    if (!record) {
      sendJson(res, 200, { ok: true, account: null });
      return;
    }
    sendJson(res, 200, { ok: true, account: record });
    return;
  }

  if (req.method === 'POST' && pathname === '/api/account/sync') {
    try {
      const body = await readJsonBody(req);
      if (!body.email) {
        sendJson(res, 400, { ok: false, error: 'email が必要です' });
        return;
      }
      const existing = await loadAccountRecord(body.email);
      if (!existing) {
        sendJson(res, 404, { ok: false, error: '先に Google 認証を行ってください' });
        return;
      }
      const saved = await saveAccountRecord({
        ...existing,
        plan: body.plan || existing.plan,
        overrides: body.overrides || existing.overrides,
      });
      sendJson(res, 200, { ok: true, account: saved });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  if (req.method === 'POST' && pathname === '/api/extension/collect') {
    try {
      const body = await readJsonBody(req);
      let email = body.email;
      if (!email) {
        try {
          const latest = JSON.parse(await fs.readFile(path.join(DRIVE_STORE_DIR, 'latest-session.json'), 'utf8'));
          email = latest.email;
        } catch {
          sendJson(res, 400, { ok: false, error: '先にダッシュボードで Google 認証を行ってください' });
          return;
        }
      }

      const existing = await loadAccountRecord(email);
      if (!existing) {
        sendJson(res, 404, { ok: false, error: '対象アカウントが見つかりません' });
        return;
      }

      const plan = body.plan || existing.plan || 'ai-pro';
      const overrides = { ...(existing.overrides || {}) };
      const items = Array.isArray(body.items) ? body.items : [];

      for (const item of items) {
        if (!item.benefitId) continue;
        const key = `${plan}:${item.benefitId}`;
        overrides[key] = {
          ...(overrides[key] || {}),
          status: item.status || overrides[key]?.status,
          remaining: typeof item.remaining === 'number' ? item.remaining : overrides[key]?.remaining,
          unclaimedUsd: typeof item.unclaimedUsd === 'number' ? item.unclaimedUsd : overrides[key]?.unclaimedUsd,
          collectedSource: body.source || 'Chrome Extension',
          collectedAt: new Date().toISOString(),
        };
      }

      const saved = await saveAccountRecord({
        ...existing,
        plan,
        overrides,
        collectionLog: [
          ...(existing.collectionLog || []).slice(-19),
          {
            source: body.source || 'Chrome Extension',
            summary: `${items.length} 件の実データを収集 (${items.map((i) => i.benefitId).join(', ')})`,
            at: new Date().toISOString(),
          },
        ],
      });

      sendJson(res, 200, { ok: true, mergedCount: items.length, account: saved });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'API endpoint not found' });
}

async function handleStatic(req, res, parsedUrl) {
  let reqPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(DROP_DIR, safePath);

  if (fullPath.startsWith(DRIVE_STORE_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  try {
    const stat = await fs.stat(fullPath);
    if (stat.isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    const content = await fs.readFile(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
  }
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://localhost:${PORT}`);
  if (parsedUrl.pathname.startsWith('/api/')) {
    await handleApi(req, res, parsedUrl);
  } else {
    await handleStatic(req, res, parsedUrl);
  }
});

ensureStoreDir().then(() => {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`[Google One Expand Sync Server] http://localhost:${PORT}`);
    console.log(`[Google Drive Store] ${DRIVE_STORE_DIR}`);
  });
});
