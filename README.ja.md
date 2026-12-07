<p align="center">
  <img src="docs/assets/readme/logo.svg" width="96" alt="Ocean のロゴ">
</p>

# Ocean

<!-- USER_LANGUAGES_START -->
[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md) | 日本語 | [Español](README.es.md) | [Français](README.fr.md) | [Deutsch](README.de.md) | [Português](README.pt.md) | [한국어](README.ko.md)
<!-- USER_LANGUAGES_END -->

AI エージェントのためのデスクトップ作業空間です。

[![Release](https://img.shields.io/github/v/release/Ryltsevmg/Ocean)](https://github.com/Ryltsevmg/Ocean/releases/latest) [![License: MIT](https://img.shields.io/github/license/Ryltsevmg/Ocean)](LICENSE) ![Platforms](https://img.shields.io/badge/platforms-macOS%20%7C%20Windows%20%7C%20Linux-blue)

[ウェブサイト](https://oceanharness.com/ja/) · [ダウンロード](https://github.com/Ryltsevmg/Ocean/releases/latest) · [プラグイン](https://oceanharness.com/ja/plugins/) · [ユーザーガイド](docs/user/index.ja.md) · [English](README.md)

![Ocean のメインウィンドウ](docs/assets/readme/hero.png)

プレースホルダー: 上の画像は製品のスクリーンショットではありません。メインウィンドウのキャプチャは、このリポジトリにはまだありません。

Ocean は、あなたのコンピュータで AI エージェントを動かします。タスクとファイルを渡し、何を読み、計画し、実行するかを一つのチャットで追います。モデルは自分で用意します。選んだプロバイダーのアカウントまたは API キーです。それ以外はプラグインから来ます。

Ocean は developer preview です。実行前に[安全上の注意](SAFETY.md)を読んでください。

<a id="what-ocean-does"></a>

## Ocean ができること

- 望む結果を説明し、ファイルやリンクを添え、あとから保存したセッションに戻ります。
- 「設定 → モデル」でプロバイダーを追加します。モデルを使えるか、その価格は、選んだプロバイダーが決めます。
- カタログからプラグインをインストールします。公開インデックスには 76 個のプラグインがあり、Super Agent と Browser control を含みます。[プラグインのページ](https://oceanharness.com/ja/plugins/)。
- Ocean が到達できるサイトとアプリは、あなたが選びます。ログインとその他の手作業は、あなたのままです。

<a id="install"></a>

## インストール

| システム | [最新リリース](https://github.com/Ryltsevmg/Ocean/releases/latest)のファイル | 署名 |
|---|---|---|
| macOS、Apple silicon | `ocean-<version>-mac-arm64.dmg` | Developer ID、公証済み |
| Windows x64 | `ocean-<version>-win-x64-unsigned.exe` | なし。Windows SmartScreen が警告を表示します |
| Linux x64 と arm64 | `ocean-linux-x86_64.AppImage`, `ocean-linux-arm64.AppImage`, `ocean-<version>-linux-x64.tar.gz`, `ocean-<version>-linux-arm64.tar.gz` | なし |

Intel Mac 向けのビルドはまだありません。同じリリースの `SHA256SUMS` とダウンロードを照合してください。同じリリースには、Microsoft Store への提出用 `ocean-<version>-store-x64.appx` もあります。このパッケージはローカルでは署名されておらず、このコンピュータ用のインストーラーではありません。

<a id="first-run"></a>

## 最初の起動

1. アプリをインストールして開きます。
2. 「設定 → モデル」を開き、プロバイダーを追加します。
3. セッションを作り、最初のタスクを説明します。

手順: [クイックスタート](https://oceanharness.com/ja/start/)。

<a id="ocean-pass"></a>

## Ocean Pass

Ocean Pass は、Ocean の作者による別の有料サービスです。OpenAI 互換の API キーを一つ提供し、ルーブルで支払い、ロシアの個人事業主と会社向けの証憑を出します。

Ocean は、他の OpenAI 互換プロバイダーと同じようにこれを使います。「設定 → モデル」で「モデルプロバイダーを追加」を選び、次に「カスタムモデル API」を選んで、ベース URL `https://oceanpass.ru/v1` と自分のキーを入力します。Ocean Pass は Ocean に組み込まれておらず、Ocean は他のどのプロバイダーでも動きます。[oceanpass.ru](https://oceanpass.ru/?utm_source=github&utm_medium=readme&utm_campaign=ocean-readme)

プレースホルダー: そのフォームを開いた「設定 → モデル」のキャプチャは、このリポジトリにはまだありません。

<a id="where-ocean-comes-from"></a>

## Ocean の由来

Ocean は、もともと DeepSeek が開発した [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) を独立して保守している派生版です。変更は上流の承認を意味しません。著作権表示と依存関係のライセンスは [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) にあります。

<a id="documentation"></a>

## ドキュメント

- [ユーザーガイド](docs/user/index.ja.md)
- [アーキテクチャ](docs/architecture.md)
- [貢献方法](CONTRIBUTING.md)
- [安全性](SAFETY.md)
- [ブランドガイドライン](docs/brand-guidelines.md)

[GitHub Actions](.github/workflows/) の検証ワークフローは、pull request と main への push で実行されます。リリースには `ocean-v<version>` というタグが付きます。パッケージングはパッケージングマシンの構成に依存する手動の工程です。macOS パッケージは Developer ID で署名されて公証され、Linux の AppImage は [ocean-release-linux](.github/workflows/ocean-release-linux.yml) ワークフローが作成し、各プラットフォームの手順は [Desktop パッケージングガイド](apps/desktop/packaging/README.md) が管理します。パッケージは明示的なアップロードによってのみ更新フィードに載るため、ローカルビルドが更新チャネルになることはありません。

<a id="feedback"></a>

## フィードバック

再現可能な不具合は、リポジトリにアクセスできる場合は [Ocean issues](https://github.com/Ryltsevmg/Ocean/issues) に報告するか、[Ocean サポート](mailto:support@oceanharness.com)にご連絡ください。[Telegram サポートボット](https://t.me/oceanchatsupportbot)も利用できます。トークン、非公開のセッションログ、個人情報を公開の issue に投稿しないでください。

<a id="license-and-acknowledgements"></a>

## ライセンスと謝辞

[MIT](LICENSE)。ソースの出自、保持されている著作権表示、依存関係の利用条件は、[サードパーティーに関する通知](THIRD_PARTY_NOTICES.md)に記載されています。
