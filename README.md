# FitSize — 動画・画像を上限ギリギリまで高画質に圧縮

**https://github30.github.io/opus55-media-compressor/** （[English](https://github30.github.io/opus55-media-compressor/en/) · [简体中文](https://github30.github.io/opus55-media-compressor/zh/) · [한국어](https://github30.github.io/opus55-media-compressor/ko/) · [Tiếng Việt](https://github30.github.io/opus55-media-compressor/vi/)）

アップロード先のサービスを選んでファイルを入れるだけで、**最大ファイルサイズ以内で最も高画質になるように**画像・動画を自動で圧縮／変換するブラウザアプリです。処理はすべてブラウザ内（WebAssembly / WebCodecs）で行われ、ファイルは外部に送信されません。

| やりたいこと | FitSize がやること |
|---|---|
| Qiita に動画を載せたい（動画非対応） | 動画 → **GIF**。10MB に収まる最大の幅・fps を自動探索 |
| GitHub に動画を添付したい（10MB / 有料 100MB） | 動画 → **MP4 (H.264)**。ビットレート・解像度を自動調整 |
| GitHub Social preview を 1MB 未満にしたい | 1280×640 に収め、1MB 未満で最高画質の PNG/JPEG/GIF |
| `.mov` 非対応のサービス | **MOV → MP4**。H.264 かつ上限内なら再エンコードなし（無劣化） |
| `.webp` 非対応のサービス | **WebP → PNG**。ロスレス → 256色減色 → 縮小の順で画質優先 |

対応プリセット: GitHub / GitHub（有料プラン）/ GitHub Social preview / GitLab / Bitbucket / Redmine / Qiita / Zenn / note / はてなブログ / アメーバブログ / ライブドアブログ / カスタム（上限は 2026年11月時点の公式ヘルプで確認。`src/presets.ts` に出典 URL あり）

## 機能

- **自動処理**: ファイル選択・ドラッグ＆ドロップ・貼り付け（Ctrl/⌘+V、クリップボードボタン）・PWA の共有ターゲット／ファイルハンドラで追加すると即座に圧縮開始
- **上限ギリギリの探索**
  - JPEG / WebP / AVIF: 品質を二分探索 → 最低品質でも収まらない場合のみ解像度を探索 → その解像度で品質を再最大化
  - PNG: oxipng によるロスレス最適化 → 高品質減色（median-cut + k-means、ディザリング）→ 縮小
  - GIF: 小さなプローブで全体パレットとサイズモデルを作り、べき乗則のセカント法で最大幅を探索。フレーム差分（変化した画素のみ・矩形切り抜き・同一フレーム結合）で高効率。収まらない場合は fps を自動で下げる
  - 動画: 尺と上限から目標ビットレートを算出し、bits-per-pixel が十分な最大解像度を選択 → エンコード後にサイズを検証して補正再エンコード
  - 元ファイルが既に上限内で形式も同じなら**そのまま出力（無劣化）**
- **パラメータを変えて再変換**: 出力形式・最大サイズ・品質・最低品質・最大幅/高さ・色数・ディザリング・fps・開始/終了・再生速度・差分しきい値・解像度・音声・コーデック・エンジンなど
- **エンジン**: WebCodecs（[Mediabunny](https://mediabunny.dev/)、ハードウェアエンコード）を優先し、デコード／エンコードできない形式（AVI、WMV、一部の HEVC など）は **ffmpeg.wasm**（必要時のみ読み込み）に自動フォールバック。画像は [jSquash](https://github.com/jamsinclair/jSquash)（MozJPEG・libwebp・libavif・oxipng の WebAssembly ビルド）
- **5 言語**: 日本語・English・简体中文・한국어・Tiếng Việt（ドロップダウンで即時切替、各言語は静的ページとしてプリレンダリング）
- **フルスクリーン PWA**: `display: fullscreen` マニフェスト、全画面ボタン、オフライン動作（Service Worker）、共有ターゲット、ファイルハンドラ
- **SEO / AIO / AEO / GEO / LLMO**: 言語別の静的 HTML・canonical・hreflang・OGP / Twitter カード（言語別 OGP 画像）・JSON-LD（WebApplication / FAQPage / HowTo / WebSite）・sitemap.xml（hreflang 付き）・robots.txt（AI クローラー許可）・`llms.txt` / `llms-full.txt`・Agentic Resource Discovery マニフェスト（`ard.json`）とエージェント向け `skill.md`

## Lighthouse

ローカルのビルド（gzip 配信）に対する Lighthouse 13 の結果（モバイル・デスクトップとも）:

| Performance | Accessibility | Best Practices | SEO | Agentic Browsing |
|---|---|---|---|---|
| 100 | 100 | 100 | 100 | 100 |

## 敵対的レビュー

独立した 3 つのレビューエージェント（メディア処理コア / アプリ層・セキュリティ・PWA / SEO・i18n・アクセシビリティ）に「壊すこと」を目的としたレビューを実施し、再現できた指摘はすべて修正しました。詳細は [docs/adversarial-review.md](docs/adversarial-review.md) を参照してください。

## 開発

```bash
npm ci
npm run dev       # http://localhost:5173/opus55-media-compressor/
npm run build     # 型チェック + dist/ を生成（言語別 HTML・マニフェスト・sitemap 等も生成）
npm run preview
node scripts/gen-assets.mjs   # アイコン・OGP 画像の再生成（Playwright が必要）
```

`main` または `claude/**` ブランチへの push で GitHub Actions が GitHub Pages にデプロイします（リポジトリ設定の Pages の Source を「GitHub Actions」にしてください）。別のパスで公開する場合は `BASE_PATH` と `SITE_URL` 環境変数でビルドします。

### 構成

| パス | 役割 |
|---|---|
| `src/main.ts` | UI（設定・ジョブキュー・結果カード・パラメータフォーム・入力受付・言語切替） |
| `src/core/client.ts` | メインスレッド側の実行制御（Worker 管理、エンジンのフォールバック、外部フレーム供給） |
| `src/core/media.worker.ts` | Worker: 解析・画像圧縮・GIF 生成・WebCodecs 動画変換 |
| `src/core/image-engine.ts` | 画像のサイズ目標探索（MozJPEG / WebP / AVIF / PNG / GIF） |
| `src/core/gif-engine.ts`, `gif-writer.ts` | GIF 生成（フレーム差分・LZW） |
| `src/core/quantize.ts`, `png-writer.ts` | 減色・ディザリング・パレット PNG |
| `src/core/video-engine.ts` | Mediabunny による MP4/WebM 変換（リマックス・ビットレート制御） |
| `src/core/ffmpeg-engine.ts` | ffmpeg.wasm フォールバック |
| `src/presets.ts` | サービスごとの上限と出典 |
| `src/i18n/*.ts` | 5 言語の辞書 |
| `build/html-i18n.ts` | 言語別静的 HTML・マニフェスト・sitemap・robots・llms.txt・ard.json の生成 |

## 第三者ライブラリ

- [Mediabunny](https://github.com/Vanilagy/mediabunny) / `@mediabunny/aac-encoder` — MPL-2.0（AAC エンコーダは FFmpeg 由来、LGPL）
- [jSquash](https://github.com/jamsinclair/jSquash)（MozJPEG・libwebp・libavif・oxipng）— Apache-2.0 ほか各コーデックのライセンス
- [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm) — `@ffmpeg/ffmpeg` MIT、`@ffmpeg/core` GPL-2.0-or-later（x264 等を含む。フォールバック時のみ読み込み）
- [fflate](https://github.com/101arrowz/fflate) — MIT
- [Workbox](https://github.com/GoogleChrome/workbox) — MIT
