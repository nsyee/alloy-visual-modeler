# Alloy ビジュアルモデラー (Alloy Visual Modeler)

スマートフォン上で [Alloy](https://alloytools.org/) のモデルを、タップやドラッグなどの GUI 操作中心に作成し、実行結果（インスタンス）をグラフで可視化するアプリです。テキスト入力は sig やフィールドの名前など、識別子のみに抑えています。

Muse のスペース（Web アプリ）として作成されたプロジェクトのソースコード一式です。

## できること

- キャンバス上で sig ノードをドラッグ配置・タップ選択して編集
- 多重度（one / lone / some / set）、abstract、extends、フィールドをチップやピッカーで選択
- 制約はテンプレート 9 種（自分を指さない／循環しない／対称／推移的／単射など）を fact / assert として適用
- お手本テンプレート 4 種（友人関係、ファイルシステム、本と著者、家系図）
- モデルから Alloy コード（`.als`）を自動生成し、コピー／ダウンロード
- 作成したモデルの保存・一覧・削除

## 実行（ソルバー）について — 本物の Alloy Analyzer ではありません

「実行」は本物の Alloy Analyzer / Kodkod ではなく、ブラウザ内 JavaScript（`client/src/alloy.ts`）による**小スコープ全探索の簡易ソルバー**です。

- スコープ 1〜4 で sig ごとにアトムを固定生成し、フィールドごとに関係の候補を多重度で絞って列挙
- 深さ優先バックトラッキングで割り当て、9 種のテンプレート制約だけを照合
- Run = fact + assert を満たすインスタンス探し、Check = assert を破る反例探し

限界:

- テンプレート外の制約、複数フィールドにまたがる制約、任意の一階述語論理式・量化子・pred/fun・整数・Alloy 6 の時間論理は扱えません
- 探索の打ち切り時は、真に解がない場合と区別されません

厳密な検証には、生成した `.als` を公式の Alloy Analyzer（https://alloytools.org/）で実行してください。

## 構成

| パス | 内容 |
| --- | --- |
| `client/src/App.tsx` | 画面・操作まわり（モデル作成キャンバス、実行タブ、結果グラフ） |
| `client/src/alloy.ts` | 簡易ソルバーと `.als` コード生成 |
| `client/src/api.ts` | サーバー処理の呼び出し |
| `server/src/actions.ts` | モデルの保存・読み込み・削除 |
| `server/src/schema.ts` | DB スキーマ |
| `drizzle/` | DB マイグレーション |
| `space.json` | Muse スペースとしての定義 |
| `DATA-PLAN.md` | データの扱いと設計判断の記録 |
| `AGENTS.md` | スペースとしてビルドする際のルール（Muse 向け） |

技術スタック: TypeScript / React 19 / Bun / Drizzle ORM / Tailwind CSS 4

## GitHub に置くときの注意

- このプロジェクトは Muse スペース専用の仕組み（`@hatch/space-sdk` など、ローカルパス参照を含む）に依存しています。GitHub はソースの保管・履歴管理・共同編集用であり、**clone しただけでは単独で起動・デプロイできません**。スペースとして公開・更新する作業は Muse 側で行います。
- 保存したモデルが入る `app.db`、ビルド生成物、`node_modules/` などは `.gitignore` で除外済みです。コミット前に `git status` で混入がないか確認してください。
- ライセンスは未設定です。公開リポジトリにする場合は、必要に応じてライセンスファイルを追加してください。

### このリポジトリについて

- GitHub: https://github.com/nsyee/alloy-visual-modeler （public）
- push は、このリポジトリ専用の Deploy Key（書き込み可）で行います。アカウント全体へのアクセス権は付与していません。

## エクスポート情報

- 元スペース: 「Alloy ビジュアルモデラー」（slug: `alloy-biziyuarumodera`、2026-11-12 作成）
- このエクスポート: 2026-11-20 時点のソース（ビルド生成物と実行データは含みません）
