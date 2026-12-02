/**
 * Google AI 特典ページの差分監視スクリプト
 * 監視対象URLのテキストハッシュを比較し、変更があれば通知・更新候補を出力します。
 */

import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

const WATCH_URLS = [
  'https://one.google.com/about/google-ai-plans/',
  'https://developers.google.com/profile/help/benefits?hl=ja',
  'https://gemini.google/jp/subscriptions/?hl=ja',
];

const HASH_FILE = path.resolve('data/hashes.json');

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function stripHtml(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function main() {
  let prevHashes = {};
  try {
    prevHashes = JSON.parse(await fs.readFile(HASH_FILE, 'utf8'));
  } catch {
    // 初回実行時は空オブジェクト
  }

  const nextHashes = { ...prevHashes };
  let changed = false;

  for (const url of WATCH_URLS) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': 'Google-One-Expand-Monitor/1.0' },
      });
      if (!res.ok) {
        console.warn(`[WARN] ${url} returned ${res.status}`);
        continue;
      }
      const text = stripHtml(await res.text());
      const hash = sha256(text);
      if (prevHashes[url] !== hash) {
        console.log(`[CHANGED] ${url}`);
        nextHashes[url] = hash;
        changed = true;
      } else {
        console.log(`[UNCHANGED] ${url}`);
      }
    } catch (err) {
      console.warn(`[ERROR] Failed to fetch ${url}:`, err.message);
    }
  }

  if (changed) {
    await fs.writeFile(HASH_FILE, JSON.stringify(nextHashes, null, 2) + '\n', 'utf8');
    console.log('ハッシュファイルを更新しました。');
  } else {
    console.log('すべての監視対象ページに変更はありませんでした。');
  }
}

main();
