# hankolab-theme

国内向けオンライン限定の **印鑑専門店** を想定した Shopify テーマです（ポートフォリオ）。
Shopify 公式テーマ「Horizon」をベースに、**有料アプリを使わず**、テーマの Liquid / JavaScript と Line Item Properties だけで、印鑑ならではの注文フローを実装しています。

- 商品: 実印・銀行印・認印・個人用3本セット
- 素材: 本柘・黒水牛・白水牛・縞水牛
- 対象: スマホからの購入が中心の日本の個人客（税込表記・姓→名の順・特定商取引法に配慮）

## 機能

| 機能 | 状態 | 主なファイル | プルリクエスト |
|---|---|---|---|
| トップ「用途から選ぶ」「お祝いから選ぶ」 | ✅ 完了 | `sections/hl-usage-picker.liquid`、`sections/hl-scene-picker.liquid` | [#1](https://github.com/kumahero/hankolab-theme/pull/1) |
| 印鑑情報入力フォーム（単品・3本セット） | ✅ 完了 | `blocks/hl-engraving-form.liquid`、`assets/hl-engraving-form.js` | [#2](https://github.com/kumahero/hankolab-theme/pull/2) |
| 3本セットの個別指定・ケース／朱肉／ギフト包装の追加料金と合計のリアルタイム表示 | ✅ 完了 | `blocks/hl-addon-picker.liquid`、`assets/hl-addon-picker.js`、`assets/hl-cart-add.js` | [#5](https://github.com/kumahero/hankolab-theme/pull/5) |
| カートでの彫刻内容の修正 | ✅ 完了 | `snippets/hl-engraving-edit.liquid`、`assets/hl-engraving-edit.js`、`assets/hl-engraving.js` | [#8](https://github.com/kumahero/hankolab-theme/pull/8) |
| カートでのギフト包装・熨斗の追加・内容変更 | ✅ 完了 | `blocks/hl-gift-wrap.liquid`、`assets/hl-gift-wrap.js`、`snippets/hl-engraving-edit.liquid` | [#8](https://github.com/kumahero/hankolab-theme/pull/8) |
| カートで印鑑を削除・数量変更したときのケースの連動 | ✅ 完了 | `assets/hl-case-sync.js`、`snippets/hl-cart-scripts.liquid` | [#9](https://github.com/kumahero/hankolab-theme/pull/9)、[#10](https://github.com/kumahero/hankolab-theme/pull/10) |
| 商品ページの素材比較表 | ✅ 完了 | `blocks/hl-material-compare.liquid`、`blocks/_hl-material-compare-item.liquid`、`assets/hl-material-compare.js` | [#13](https://github.com/kumahero/hankolab-theme/pull/13) |
| カートにケース・朱肉だけがあるときの案内 | ✅ 完了 | `snippets/hl-addon-only-notice.liquid` | [#15](https://github.com/kumahero/hankolab-theme/pull/15) |
| セール中の価格の表示（合計欄・オプション・素材比較表・トップ） | ✅ 完了 | `snippets/hl-sale-price.liquid`、`assets/hl-addon-picker.js` | [#17](https://github.com/kumahero/hankolab-theme/pull/17) |
| 商品ページの合計を「目安」と明記（割引コード・送料を含まない） | ✅ 完了 | `blocks/hl-addon-picker.liquid` | [#18](https://github.com/kumahero/hankolab-theme/pull/18) |
| 購入前の案内（特定商取引法・返品と交換・配送と送料・支払い方法） | ✅ 完了 | `snippets/hl-purchase-links.liquid`、`blocks/hl-purchase-links.liquid`、`templates/product.json` | [#24](https://github.com/kumahero/hankolab-theme/pull/24) |
| 追従カートバーに合計の目安（税込）を表示 | ✅ 完了 | `snippets/hl-sticky-total.liquid`、`assets/hl-addon-picker.js` | [#21](https://github.com/kumahero/hankolab-theme/pull/21) |
| 戻る・再読み込みでの入力内容の復元（カート追加後は消去） | ✅ 完了 | `assets/hl-engraving-form.js` | [#19](https://github.com/kumahero/hankolab-theme/pull/19) |
| カートでのお届け希望日・時間帯の指定（営業日・休業日の判定、注文の「追加の詳細」に保存） | ✅ 完了 | `snippets/hl-delivery-datetime-picker.liquid`、`assets/hl-delivery-datetime.js`、`config/settings_schema.json` | （このプルリクエスト） |
| 日本語フォント（端末のフォント）と文字組み（行間・改行） | ✅ 完了 | `snippets/hl-japanese-typography.liquid`、`config/settings_data.json` | [#29](https://github.com/kumahero/hankolab-theme/pull/29) |

### CRM（Klaviyo 連携）

カゴ落ちフォローと購入後フォローの Flow 設計書、Klaviyo に貼り付ける HTML メール 8種（2つの Flow のすべてのメール）、Klaviyo の API で Flow を下書きで自動作成するスクリプトを [`klaviyo/`](klaviyo/README.md) にまとめています。テーマのファイルは変更していません。

### 実装の見どころ

- **アプリなしの注文カスタマイズ**: 彫刻文字・書体・希望運気などを Line Item Properties で注文に残す。3本セットは1本ごとに指定できる。
- **入力チェック**: ブラウザ標準の制約検証（`setCustomValidity`）を使い、Horizon のコードを書き換えずに、不正な入力ではカートに追加されないようにした。
- **追加料金の扱い**: Properties では価格を変えられないため、ケース・朱肉・ギフト包装は別商品として印鑑と一緒に `/cart/add.js` で一括追加し、非表示の `_hl_group`（UUID）で結びつける。追加料金と税込合計は選択・数量・バリエーションの変更に合わせてその場で計算する。
- **印鑑とケースの連動**: カートで印鑑を削除・数量変更すると、同じ `_hl_group` のケースも削除・同じ数量になる（3本セットは3つのケースそれぞれ）。Horizon のカートが発行する標準イベントを受け取って `/cart/update.js` で合わせるため、数量変更の処理（標準ファイル）は変更していない。Ajax で描き直したカートの中の `<script>` は実行されないため、JS は全ページで読み込む。ケースだけの削除・数量変更は印鑑に連動しない。カートに印鑑が1本もなくなったら、印鑑と一緒に追加した朱肉・ギフト包装の行も削除する（単独で追加した朱肉は残す）。ケース・朱肉は単独でも買えるが、カートに印鑑がないときは「カートに印鑑が入っていません」と案内する。
- **カートでの修正**: 素材・サイズを選び直さずに、カート上のダイアログで彫刻内容・熨斗だけを変更できる。入力欄とチェックのルールは商品ページと同じ部品を使い回し、`/cart/change.js` で非表示の項目も含めて properties を丸ごと送り直す。Horizon 標準ファイルへの変更は1行だけ。
- **素材比較表**: 素材ごとの違いを、置いた場所の幅に合わせて表（PC・全幅）と素材ごとのカード（スマホ・商品情報の列）に切り替えて表示する（コンテナクエリ＋ subgrid）。選択中の素材に印を付け、単品では素材ごとの最安値（税込）も出す。印鑑ではない商品には表示しない。
- **ノーコード編集**: 文言・画像・配色・余白・PC/スマホ別の画像と文字サイズを、すべてテーマエディタから変更できる。画像が未設定でも、同梱のイラスト（SVG）で崩れない。
- **モバイルファースト**: 幅 375px を基準に CSS を設計。タップ領域 44px 以上、入力欄 16px 以上。

## ディレクトリ

Horizon 標準のファイルは極力変更せず、追加したファイルには接頭辞 `hl-` を付けています。

```
sections/hl-*.liquid   カスタムセクション
blocks/hl-*.liquid     カスタムブロック
snippets/hl-*.liquid   カスタムスニペット
assets/hl-*            JS・イラスト（SVG）
docs/plan.md           実装計画と決定事項
docs/products-import.* 商品の一括登録用 CSV と手順（テーマには含まれない）
CLAUDE.md              開発ルール（AI エージェント向けを兼ねる）
.claude/skills/        セクション構築・スマホ UI 最適化・カート属性・Klaviyo のメールと Flow 設計の作業手順
klaviyo/               Klaviyo 連携の CRM 設計書・メールの HTML（テーマには含まれない）
```

## 開発の進め方

機能ごとにブランチを切り、プルリクエストで説明・確認結果を残してから `main` にマージしています。開発の流れは [プルリクエスト一覧](https://github.com/kumahero/hankolab-theme/pulls?q=is%3Apr) から追えます。

- ブランチ: `feature/…`・`fix/…`・`docs/…` など
- コミット: `feat: …`・`fix: …`・`docs: …` ＋ 日本語の要約
- 詳細: [CLAUDE.md の「Git・ブランチ運用」](CLAUDE.md)

設計の判断と経緯は [docs/plan.md](docs/plan.md) にまとめています。

## ローカル開発

[Shopify CLI](https://shopify.dev/docs/api/shopify-cli) が必要です。

```bash
shopify theme dev      # ローカルでプレビュー
shopify theme check    # Liquid・スキーマのチェック
```

## ベースのテーマ

[Horizon](https://themes.shopify.com/themes/horizon) by Shopify
