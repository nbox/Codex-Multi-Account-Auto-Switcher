[English](../../README.md) · [Русский](ru.md) · [简体中文](zh-Hans.md) · [Español](es.md) · [Deutsch](de.md) · [Français](fr.md) · [Português (Brasil)](pt-BR.md) · [हिन्दी](hi.md) · [日本語](ja.md) · [한국어](ko.md)

# Codex Multi-Account Auto-Switcher

macOS と Windows の Codex で複数の ChatGPT アカウントを使えます。Switcher は各アカウントの残り利用枠を表示し、新しい作業に使えるアカウントを選び、一時的な障害が起きたときにリクエストを再試行します。作業はいつもの Codex アプリで続けられます。

**[Switcher をダウンロード](https://github.com/nbox/Codex-Multi-Account-Auto-Switcher/releases/latest)**

![デモアカウントと利用枠を表示したダッシュボード](../assets/screenshots/dashboard.png)

## Switcher でできること

- **アカウントを自動または手動で切り替える。** 優先順位を指定したり、Codex のアカウントを手動で選んだり、新しいチャットだけに使うアカウントを固定したりできます。
- **利用枠を確認する。** アカウントごとに残量とリセット時刻が分かります。OpenAI からリセット枠が付与されていれば、アカウントメニューから使えます。
- **アカウントを追加する。** ブラウザーでログインするか、保存済みの `auth.json` を読み込みます。
- **ディスクを整理する。** 終了したサブエージェントのセッションや古いプラグインカタログのキャッシュを削除できます。アーカイブしていないメインチャットは残ります。
- **Codex の公式版を探す。** インストール済みのバージョンを確認し、利用できる公式ダウンロードを開けます。
- **アカウントをすばやく検索する。** Windows/Linux では **Ctrl+F**、macOS では **Cmd+F** を押すと現在のページを検索できます。Enter/Shift+Enter で一致箇所を移動し、Esc で閉じます。

## ダウンロードとインストール

リリースページから Apple Silicon または Intel 向け DMG（**macOS 26**）、もしくは **Windows 11 x64** 向け EXE を選びます。Mac では Switcher を「アプリケーション」に移動し、Windows では EXE を実行します。[ダウンロードの確認と警告への対処](../installation.md)（英語）。

### Homebrew (macOS)

[Homebrew](https://brew.sh/) がインストール済みなら、ターミナルで次のコマンドを実行し、「アプリケーション」から Switcher を開きます。

```bash
brew install --cask nbox/tap/codex-multi-account-auto-switcher
```

## はじめに

1. [Codex](https://openai.com/codex/) をインストールしてログインします。
2. Switcher で **ダッシュボード → アカウントを追加** を開き、ブラウザーでログインします。追加するアカウントごとに繰り返します。
3. **Codex 連携**で変更を確認し、**Codex を接続**を選びます。Windows でローカルファイルへの保存を求められたら、確認して**設定して接続**を選びます。Codex を再起動する前に作業を一時停止してください。
4. Codex でメッセージを送信します。自動切り替え中は Switcher を起動したままにします。[日本語ガイド](../guides/ja.md)。

## 長時間のタスクを実行する

モデルの混雑、OpenAI のエラー（HTTP 502/503/504 など）、OpenAI への接続の一時中断が起きた場合は、Codex が回答やツールの実行を始める前に再試行します。利用枠を使い切った場合、移せるリクエストは別アカウントに切り替えられます。利用枠のチェックを有効にしていれば、回復が確認されるまで待つこともできます。

夜間に実行する場合は、**ダッシュボード → 選択方法を設定 → 信頼性**を開きます。復旧時間を **8 時間**、試行回数を **リクエストごとに 3,000 回**、間隔を **10 秒**に設定します。Codex と Switcher を起動したまま、パソコンがスリープしないようにしてください。

<details>
<summary>画面例：アカウント選択と設定</summary>

![アカウントの自動選択と再試行の設定](../assets/screenshots/automatic-routing.png)

![言語、更新、互換性の設定](../assets/screenshots/settings.png)

</details>

## Codex が応答しない場合

Switcher を開いてもう一度送信します。直らない場合は連携を解除し、使うアカウントを選んで Codex を再起動します。[インストール方法別の復旧手順](../uninstall-and-recovery.md)（英語）。

<details>
<summary>プライバシーとセキュリティ</summary>

Switcher は保管庫内のログイン情報を暗号化し、テレメトリーを収集しません。Codex 自身の `auth.json` は別に保存され、暗号化されません。共有しないでください。

[Privacy (EN)](../PRIVACY.md) · [Security (EN)](../../.github/SECURITY.md)

</details>

[GPL-3.0-or-later](../../LICENSE). OpenAI とは提携していない独立プロジェクトです。
