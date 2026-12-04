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

/**
 * Google Drive 保存先ディレクトリを初期化する
 */
async function ensureStoreDir() {
  await fs.mkdir(DRIVE_STORE_DIR, { recursive: true });
}

/**
 * メールアドレスから安全なファイル名を生成する
 */
function getAccountFilePath(email) {
  const hash = crypto.createHash('sha256').update(String(email).toLowerCase()).digest('hex').slice(0, 16);
  return path.join(DRIVE_STORE_DIR, `account_${hash}.json`);
}

/**
 * Google Drive のストレージ上限（バイト数）から Google AI プランを推定する
 */
function inferPlanFromQuotaBytes(limitBytes) {
  const gb = Number(limitBytes || 0) / (1024 ** 3);
  if (gb >= 25000) return 'ai-ultra-20x'; // 30 TB 相当
  if (gb >= 15000) return 'ai-ultra-5x';  // 20 TB 相当
  if (gb >= 1500) return 'ai-pro';        // 2 TB 〜 5 TB 相当
  if (gb >= 200) return 'ai-plus';        // 400 GB 相当
  return 'ai-pro';
}

/**
 * アカウントデータを Google Drive フォルダから読み込む
 */
async function loadAccountRecord(email) {
  try {
    const raw = await fs.readFile(getAccountFilePath(email), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * アカウントデータを Google Drive フォルダへ保存する
 */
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
  // 拡張機能などからメール未指定時に参照できる最新アカウント情報も記録
  await fs.writeFile(
    path.join(DRIVE_STORE_DIR, 'latest-session.json'),
    JSON.stringify({ email: updated.profile.email, updatedAt: updated.updatedAt }, null, 2) + '\n',
    'utf8'
  );
  return updated;
}

/**
 * リクエストボディを JSON として読み込む
 */
async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

/**
 * JSON レスポンスを送信する（動作確認優先のため CORS を広く許可）
 */
function sendJson(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  });
  res.end(JSON.stringify(data));
}

/**
 * Google OAuth アクセストークンで実アカウント情報＋Driveストレージ容量を取得する
 */
/**
 * Google OAuth アクセストークンで実アカウント情報（プロフィールのみ・最小権限）を取得する
 * ※ ユーザーの不安を避けるため、Google Drive API のアクセス権限は一切要求しません。
 */
async function fetchGoogleProfileOnly(accessToken) {
  const userRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!userRes.ok) {
    throw new Error(`Google UserInfo API error: HTTP ${userRes.status}`);
  }
  const userInfo = await userRes.json();

  return {
    sub: userInfo.sub,
    name: userInfo.name || userInfo.email,
    email: userInfo.email,
    picture: userInfo.picture || null,
  };
}

/**
 * API ルーティング処理
 */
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

  // 1. ヘルスチェック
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

  // 2. Google OAuth 認証（プロフィールのみ取得・Drive権限不要）
  if (req.method === 'POST' && pathname === '/api/auth/google') {
    try {
      const body = await readJsonBody(req);
      let profile;
      let authMode = 'google_oauth';
      let requestedPlan = null;

      if (body.accessToken) {
        profile = await fetchGoogleProfileOnly(body.accessToken);
      } else if (body.demoProfile && body.demoProfile.email) {
        authMode = 'demo_auth';
        requestedPlan = body.demoProfile.plan || null;
        profile = {
          sub: 'demo-' + crypto.createHash('md5').update(body.demoProfile.email).digest('hex').slice(0, 8),
          name: body.demoProfile.name || 'Google AI 検証ユーザー',
          email: body.demoProfile.email,
          picture: null,
        };
      } else {
        sendJson(res, 400, { ok: false, error: 'accessToken または demoProfile が必要です' });
        return;
      }

      const existing = await loadAccountRecord(profile.email);
      const activePlan = requestedPlan || existing?.plan || null;

      const record = await saveAccountRecord({
        profile,
        authMode,
        plan: activePlan,
        overrides: { ...(existing?.overrides || {}) },
        collectionLog: [
          ...(existing?.collectionLog || []).slice(-19),
          {
            source: authMode === 'google_oauth' ? 'Google OAuth (最小権限)' : 'ローカル検証認証',
            summary: `ワンクリックログイン完了（Drive権限要求なし / プラン: ${activePlan}）`,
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

  // 3. 保存済みアカウントデータ取得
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

  // 4. ダッシュボードからの状態保存（Google Drive フォルダへ永続化）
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

  // 5. Chrome 拡張機能からのポータル実データ収集エンドポイント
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

      const plan = body.plan || existing.plan || null;
      const overrides = { ...(existing.overrides || {}) };
      const items = Array.isArray(body.items) ? body.items : [];

      if (plan) {
        for (const item of items) {
          if (!item.benefitId) continue;
          const key = `${plan}:${item.benefitId}`;
          overrides[key] = {
            ...(overrides[key] || {}),
            status: item.status || overrides[key]?.status,
            remaining: typeof item.remaining === 'number' ? item.remaining : overrides[key]?.remaining,
            total: typeof item.total === 'number' ? item.total : overrides[key]?.total,
            noteLeft: typeof item.noteLeft === 'string' ? item.noteLeft : overrides[key]?.noteLeft,
            unclaimedUsd: typeof item.unclaimedUsd === 'number' ? item.unclaimedUsd : overrides[key]?.unclaimedUsd,
            collectedSource: body.source || 'Chrome Extension',
            collectedAt: new Date().toISOString(),
          };
        }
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

  // 6. ログアウト時のサーバー側キャッシュ完全削除エンドポイント
  if (req.method === 'POST' && pathname === '/api/account/logout') {
    try {
      const body = await readJsonBody(req);
      if (body.email) {
        await fs.unlink(getAccountFilePath(body.email)).catch(() => {});
      }
      await fs.unlink(path.join(DRIVE_STORE_DIR, 'latest-session.json')).catch(() => {});
      sendJson(res, 200, { ok: true });
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err.message });
    }
    return;
  }

  sendJson(res, 404, { ok: false, error: 'API endpoint not found' });
}

/**
 * 静的ファイル配信 (Drop/ 配下)
 */
async function handleStatic(req, res, parsedUrl) {
  let reqPath = parsedUrl.pathname === '/' ? '/index.html' : parsedUrl.pathname;
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  const fullPath = path.join(DROP_DIR, safePath);

  // server/drive-store への直接アクセスのみ簡易保護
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
