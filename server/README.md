# Google 認証・Drive 同期サーバー (`Drop/server`)

`certification` ブランチで追加された、Google 認証およびアカウント別特典・残高データの収集・永続化を行う軽量サーバーです。

## 特徴
- **依存パッケージなし**: Node.js 標準モジュールのみで動作します。
- **Google Drive 保存先**: アカウントごとの同期データは、この Google Drive ワークスペース配下の `Drop/server/drive-store/` に JSON として自動保存されます（Google Drive デスクトップ同期によりクラウド側にも反映されます）。
- **Google Drive API v3 直接同期にも対応**: ブラウザ上で Google OAuth 認証を行った場合、Google Drive API 経由で実際のストレージ使用量・契約容量を取得し、契約プランを自動推定するほか、ユーザーの Google Drive 上の `Google-One-Expand-State.json` へ直接保存できます。

## 起動方法
```bash
node Drop/server/sync-server.mjs
```
起動後、ブラウザで `http://localhost:8787` を開きます。

## API エンドポイント
- `GET /api/health` — サーバー稼働状況と Drive 保存先パス確認
- `POST /api/auth/google` — Google OAuth `accessToken`（または検証用 `demoProfile`）でアカウント取得・プラン自動推定
- `GET /api/account?email=...` — 保存済みアカウント・残高・収集履歴を取得
- `POST /api/account/sync` — ダッシュボードの変更を Drive ストアへ保存
- `POST /api/extension/collect` — Chrome 拡張機能（`Drop/extension/`）から収集した Colab CU / Developer Program クレジット / Google One 特典の受取状況を受信・マージ
