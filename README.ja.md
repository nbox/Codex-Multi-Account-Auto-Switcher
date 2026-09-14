[English](README.md) · [Русский](README.ru.md) · [简体中文](README.zh-Hans.md) · [Español](README.es.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Português (Brasil)](README.pt-BR.md) · [हिन्दी](README.hi.md) · [日本語](README.ja.md) · [한국어](README.ko.md)

<p align="center"><img src="apps/desktop/build/icon.png" width="112" alt="Codex Multi-Account Auto-Switcher アイコン" /></p>
<h1 align="center">Codex Multi-Account Auto-Switcher</h1>
<p align="center">OpenAI Codex 向けのローカルデスクトップ・アカウント管理とクォータールーター。</p>

<p align="center">
  <a href="../../releases/latest"><img src="https://img.shields.io/badge/download-latest%20release-2563eb" alt="最新リリース" /></a>
  <img src="https://img.shields.io/badge/macOS-26%20Tahoe-111827" alt="macOS 26 Tahoe" />
  <img src="https://img.shields.io/badge/Windows-11-0078d4" alt="Windows 11" />
  <img src="https://img.shields.io/badge/local--only-no%20telemetry-16a34a" alt="ローカルのみ" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0--or--later-6b7280" alt="GNU GPL v3 またはそれ以降" /></a>
</p>

Codex Multi-Account Auto-Switcher は、複数の ChatGPT アカウントで OpenAI Codex を使うための
オープンソースのデスクトップアプリです。アカウント管理、5 時間および週間クォータの表示、
モデル対応の自動切り替え、安全なフェイルオーバー、トークン使用量、`auth.json` のインポート、
Codex のローカルストレージ整理を macOS と Windows で一つにまとめます。

機能的には、Codex 向けのローカルな Sub2API スタイルのアカウントルーターと説明できます。
アカウントプール、クォータに応じたルーティング、フェイルオーバーはホスト型 gateway ではなく
自分のコンピューター上で動作します。本アプリは Codex に特化した独立プロジェクトであり、
Sub2API そのものではありません。

[最新リリース](../../releases/latest) · [インストール](docs/installation.md) · [はじめに](docs/getting-started.md) · [復旧](docs/uninstall-and-recovery.md)

> 本プロジェクトは独立したコミュニティプロジェクトです。OpenAI との提携、承認、サポートはありません。インストール前にセキュリティと配布について確認してください。

## スクリーンショット

最終ビルドのスクリーンショット用に 2 つの場所を用意しています。ビジュアル確認が終わったら、下の説明を `docs/assets/screenshots/` の画像に置き換えてください。

| Dashboard                                                              | 自動切り替え                                                                           |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| アカウント名、プラン、5 時間・週間クォータ、リセット、アカウント操作。 | アカウントプール、モデル互換性、リトライ予算、ルーター状態、実際に使用中のアカウント。 |

## このプロジェクトについて

通常 Codex は一度に 1 つのネイティブサインインを使います。本アプリはユーザーの複数アカウントを暗号化したローカル保管庫に保存し、元に戻せる統合レイヤーを追加します。手動切り替えを続けることも、新しいセッションごとに互換性のあるアカウントをローカルルーターに選ばせることもできます。継続リクエストは受け入れたアカウントに残ります。

## 機能

- **アカウント管理：** ブラウザー OAuth、明示的な `auth.json` と Sub2API OAuth のインポート、暗号化保存、ワークスペース単位のアカウント識別、再認証、有効/無効、トークン更新、安全な資格情報ローテーション。
- **クォータダッシュボード：** 5 時間・週間ウィンドウ、リセットまでの時間、プランと残りの契約期間、リセットクレジット、プール合計、状態、並べ替え。
- **2 つのモード：** 管理された loopback ルーターによる自動切り替え、または Codex を安全に再起動する Native manual。
- **自動ルーティング：** 利用不可まで使用、確認済み残量の最大、均等配分、互換アカウント、無料を優先して有料をフォールバック、有料のみ/Free のみ、選択アカウント、P1–P5 優先度、モデルアクセス確認。
- **安全な復旧：** リクエスト/アカウントごとの有限リトライ、固定間隔、クォータ冷却、モデル検証、セッション固定、表示後や副作用後のリプレイ禁止。
- **使用量：** 保存済み全アカウントの上流アクティビティと、自動ルーターで観測したリクエスト、failover、アカウント変更、input、cached input、output、reasoning トークン。
- **Codex バージョン：** プラットフォームで取得できる現行・過去の公式リリース、インストール済みバージョン、ダウンロードリンク。
- **ストレージ整理：** ローカル履歴の確認、アクティブチャットの保護、検証済み復旧スナップショット、選択した subagent/アーカイブセッションの削除。
- **診断：** オプトイン詳細ログ、秘匿化された診断出力、ルーター状態、トレイメニュー、通知、ログイン時起動、手動更新確認、`codex-routerctl`。
- **互換モード：** WebSocket Responses やバックグラウンドのクォータ確認に問題がある Codex ビルド用の HTTP-only fallback。
- **言語：** English、Русский、简体中文、Español、Deutsch、Français、Português (Brasil)、हिन्दी、日本語、한국어。

## ダウンロードとインストール

[最新リリース](../../releases/latest) を開き、環境に合うファイルをダウンロードして、起動前に `SHA256SUMS.txt` を確認してください。

| プラットフォーム    | ファイル                                                            |
| ------------------- | ------------------------------------------------------------------- |
| macOS Apple Silicon | `codex-multi-account-auto-switcher-<version>-macos-arm64.dmg`       |
| macOS Intel         | `codex-multi-account-auto-switcher-<version>-macos-x64.dmg`         |
| Windows 11 x64      | `codex-multi-account-auto-switcher-<version>-windows-x64-setup.exe` |

### Homebrew

公開 tap はリリースページから案内します。tap を追加した後、Cask をインストールします。

```sh
brew install --cask codex-multi-account-auto-switcher
```

アプリと Homebrew のデータを削除する場合：

```sh
brew uninstall --cask --zap codex-multi-account-auto-switcher
```

Homebrew には `codex-routerctl` 復旧コマンドも含まれます。Cask はインストールしたアプリの quarantine を外すだけで、信頼済み署名は作りません。

### 署名と初回起動

リリースには信頼済み発行者証明書がなく、notarization も行いません。macOS バンドルは ad-hoc 整合性署名のみです。まず checksum を確認してください。macOS では Gatekeeper、Windows では SmartScreen が表示される場合があります。詳しくは[インストール](docs/installation.md)を参照してください。

## はじめに

1. **Codex Multi-Account Auto-Switcher** を起動します。
2. **Dashboard → Add account** を開き、ブラウザーで認証を完了します。
3. 所有しているアカウントを追加するか、`auth.json` を明示的にインポートします。
4. クォータを更新してプールを選びます。
5. **Integration** で **Automatic switching** または **Native manual** を選びます。
6. Codex を起動し、Switcher をトレイで動かしたままにします。

1 つのアカウントに固定するには Dashboard の **Use only this account** を使います。Native manual の **Use and restart Codex** は Codex 停止中に資格情報を変更します。モード変更は元に戻せ、他の Codex 設定を保持します。

## 自動切り替えの仕組み

- **Use until unavailable：** プロバイダーがクォータまたは rate limit エラーを確認するまで、正常なアカウントを使います。
- **Highest verified balance：** 確認済み容量が最大の互換アカウントを選びます。ウィンドウが異なる場合は、既知の低い割合を優先します。
- **Distribute evenly：** 新しいセッションを利用可能なアカウントに分散します。
- **Compatible accounts**、**Free accounts first, paid fallback**、**Paid accounts only**、**Free accounts only**、**Selected accounts** でプールを定義します。不明なプランは推測しません。
- アカウントはメールアドレスだけでなくワークスペースまたは entitlement の範囲でも分離されます。同じメールの個人 Plus と Team・教育用ワークスペースを、別のクォータと優先度で管理できます。
- 各アカウントには **P1** から **P5** のルーティング優先度があります。自動ルーティングは、
  現在利用可能な最も高い優先度を先に選び、そのレベル内で選択中の方式を適用します。
  高優先度のアカウントが利用できなくても、低いレベルはブロックされません。
- 選択モデルを黙って変更しません。確認を有効にすると、アカウントがそのモデルへのアクセスを示す必要があります。
- セッションは受け入れたアカウントに固定され、アカウント所有の anchor を持つ continuation は移動しません。

復旧には上限があります。既定値はリクエスト 100 回、アカウント 5 回、10 分、固定 5 秒間隔です。設定では最大 200 回、アカウント 10 回、30 分、1〜15 秒間隔を選べます。プロバイダーの制限付き `Retry-After` により個別の待機が延びる場合があります。ネットワーク、timeout、5xx、capacity は再試行します。無効な認証情報、確認済みクォータ切れ、未対応モデルは直ちに除外します。出力やツールイベントが表示された後は別アカウントで replay しません。

## クォータと使用量

Dashboard にはネイティブアカウントのクォータと、Automatic モードでは別の **Pool** 行が表示されます。プールの割合は加算され、`200%` は選択プールに 2 アカウント分のクォータが残っていることを意味します。5 時間データがない場合は 0 ではなく不明として表示します。

Usage では 2 つのデータを分けています。

- **All accounts：** Codex が保存済み各アカウントについて報告する遅延アクティビティ。両モードで利用でき、Native manual の利用も含む場合がありますが、遅延やカテゴリ不足があります。
- **Local router history：** Automatic で観測した正確なリクエスト、failover、アカウント変更、モデル、日別、input、cached input、output、reasoning。prompt と回答は保存しません。Native manual では詳細収集だけ停止します。

## ストレージ整理と復旧

**Storage** はアクティブチャット、subagent セッション、アーカイブ、統合バックアップ、復旧スナップショットを計測します。アクティブなトップレベルチャットと不明なレコードは保護されます。整理前に検証済みスナップショットを作成できます。UI が起動しない場合は `codex-routerctl doctor` と `codex-routerctl disconnect` を使います。[アンインストールと復旧](docs/uninstall-and-recovery.md)を参照してください。

## 復旧

アンインストール前に **Integration → Disconnect / restore native** を開き、**Not connected** を待ちます。UI が起動しない場合、同梱の `codex-routerctl` で `status`、`doctor`、`disconnect`、履歴の確認・プレビュー・復元・取り消しを実行できます。Homebrew では直接使用でき、macOS の直接インストールではアプリバンドル内にあります。

## プライバシーとセキュリティ

- 資格情報は OS の安全な保管領域で暗号化され、main process 内だけで使われます。
- ルーターと OAuth callback は loopback のみで待ち受け、ローカル capability を使います。
- Renderer IPC、ログ、診断出力にトークン、prompt、回答は含まれません。詳細ログは任意で時間制限があります。
- 分析、telemetry、広告 SDK、クラウド DB、自動 crash アップロードはありません。
- 自動 failover は表示済み出力や副作用の境界を越えません。

実際のアカウントを使う前に [PRIVACY.md](PRIVACY.md) と [SECURITY.md](SECURITY.md) を読んでください。

## 対応プラットフォーム

- macOS 26 Tahoe：Apple Silicon と Intel
- Windows 11：x64
- OS がサポートする現在の Codex リリース

Linux と Windows arm64 は version 1 の対象外です。Codex の各ビルドの互換性は release notes に記載します。

## ドキュメント

- [インストールと checksum](docs/installation.md)
- [はじめに](docs/getting-started.md)
- [手動更新](docs/updates.md)
- [Codex ストレージ整理](docs/storage-cleanup.md)
- [アンインストールと復旧](docs/uninstall-and-recovery.md)
- [開発診断](docs/development-diagnostics.md)
- [コントリビューション](CONTRIBUTING.md)
- [変更履歴](CHANGELOG.md)

## 開発

Git と Corepack 付き Node.js `22.20.0` が必要です。

```sh
nvm install
nvm use
npm run bootstrap
npm run dev
```

検証：

```sh
npm run format:check
npm run lint
npm run typecheck
npm test
npm run build
```

パッケージ、smoke test、診断、リリースについては [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## ライセンスと非提携

このプロジェクトは [GNU GPL v3 またはそれ以降](LICENSE) で公開されています。Codex、ChatGPT、OpenAI は各所有者の商標です。本プロジェクトは OpenAI と提携、承認、支援されていません。
