---
name: shopify-cart-attributes
description: Shopify テーマ（Horizon ベース）のカートに、注文全体にかかる入力欄（配送希望日・時間帯、領収書の宛名、アンケートなど）を追加するときに使う。cart.attributes に保存して注文管理画面の「追加の詳細」へ確実に引き継ぎ、数量変更・カートの描き直し・ページ移動でも入力値が消えないよう、/cart/update.js へ非同期で即時保存する実装パターンを定める。「カートに入力欄を追加」「配送日時の指定」「注文に情報を残したい」「cart attributes」などの依頼で使う。
---

# カート属性（cart.attributes）実装スキル

カートに「注文全体で1つ」の入力欄を追加するときは、このスキルに従う。
商品ごとの情報（彫刻文字など）は Line Item Properties（`item.properties`）を使い、このスキルの対象外とする。

| 情報の単位 | 使うもの | 例 |
|---|---|---|
| 注文全体で1つ | **`cart.attributes`**（このスキル） | 配送希望日・時間帯、領収書の宛名、どこで知ったか |
| カートの行（商品）ごと | `item.properties` | 彫刻文字・書体・希望運気・熨斗 |
| 自由記述のメモ | `cart.note`（Horizon 標準の「注文メモ」） | ご要望 |

## 1. 注文に確実に引き継ぐための規約

`cart.attributes` は、購入手続きを終えると注文の **「追加の詳細」**（Admin API では `note_attributes` / `customAttributes`）に、キーと値の組でそのまま表示される。

- **キーは日本語のまま、意味の分かる名前にする**（例: `配送希望日`・`配送希望時間帯`）。注文管理画面・納品書・Klaviyo などの連携先で、スタッフがそのまま読む。英語の内部名や略語にしない。
- **値は人が読める形で保存する**。日付は `2026-12-24（木）` のように「機械で読める ISO 形式＋曜日」にする（先頭10文字で復元でき、曜日で読み間違いも防げる）。
- **「指定なし」は空文字で保存する**。空文字を送るとその属性は削除され、注文に「指定なし」の行が並ばない。画面では、属性がないこと＝「指定なし」として表示する。
- **キーの名前を途中で変えない**。変えると、変更前に入れたカートの値が残り、注文に古いキーと新しいキーの両方が載る。変える場合は、古いキーに空文字を送って消す処理も入れる。
- **キーの先頭に `_` を付けない**。Shopify では `_` で始まる名前は「内部用（お客様に見せない）」として扱う慣習があり（Line Item Properties では購入手続きの画面に出ない）、スタッフに読ませる値には向かない。
- 入力値は **画面に出す前に必ず `escape`** する（`{{ cart.attributes['配送希望日'] | escape }}`）。誰でも `/cart/update.js` で任意の文字列を入れられるため。

## 2. 保存のパターン（即時保存 ＋ 購入手続きでの送信）

次の2つを **両方** 入れる。どちらか一方が失敗しても注文に値が残る。

### (1) 選んだ瞬間に `/cart/update.js` へ保存する

```js
// 送信は1つずつ順番に行う（前の保存が終わる前に次を送ると、遅れて届いた古い値で上書きされる）
let queue = Promise.resolve();

function saveAttributes(attributes) {
  queue = queue
    .catch(() => {})
    .then(() =>
      fetch(`${window.Shopify?.routes?.root ?? '/'}cart/update.js`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ attributes }), // 例: { '配送希望日': '2026-12-24（木）', '配送希望時間帯': '' }
      }).then((res) => {
        if (!res.ok) throw new Error(`cart/update.js ${res.status}`);
        return res.json();
      }),
    );
  return queue;
}
```

- **関係する属性はまとめて送る**（日付だけ変えたときも、時間帯も一緒に送る）。片方だけ古い値が残るのを防ぐ。
- `change` イベントで送る（`input` ごとに送らない）。`<select>`・ラジオ・`<input type="date">` は、選び終えたときに `change` が起きる。
- 保存中・保存済み・失敗を、`aria-live="polite"` の欄に短く出す（「保存しました」「保存できませんでした。もう一度お選びください」）。
- `/cart/update.js` はカートの行を変えないので、Horizon のカートの描き直しイベントを発行する必要はない。

### (2) 購入手続きボタンを押したときにも送る

Horizon の購入手続きボタンは `<button name="checkout" form="cart-form">`（`snippets/cart-summary.liquid`）。
同じフォームに属する `name="attributes[キー]"` の入力欄は、ボタンを押したときに一緒に送られ、Shopify が属性を更新してから購入手続きに進む。

```liquid
<input type="hidden" form="cart-form" name="attributes[配送希望日]" value="{{ cart.attributes['配送希望日'] | escape }}" data-skip-node-update>
```

- 画面の入力欄（日付・ラジオなど）には `name` を付けず、**保存する形に整えた値を hidden の欄に入れて送る**（入力途中の値や不正な値を送らない）。
- 入れられない値のとき（休業日など）は、購入手続きに進む前に止めて、理由を表示し、入力欄にフォーカスを移す（`submit` イベントを `capture` で受け、`event.submitter.name === 'checkout'` を確かめる）。
- **Shop Pay などの「すばやい購入ボタン」（`additional-checkout-buttons`）は、フォームを送らずに購入手続きに進む**。そのため (1) の即時保存が必須。

## 3. 描き直し・ページ移動で値を消さない

| 場面 | 起きること | 対策 |
|---|---|---|
| 数量変更・削除 | Horizon がカートの HTML を描き直し、`assets/morph.js` で差分を反映する。入力欄の値はサーバーの HTML の値に戻る | 入力欄・`<details>` に **`data-skip-node-update`** を付ける（morph がその要素の値・属性を書き換えない。Horizon の注文メモと同じ方法） |
| 描き直し後のエラー表示・開閉 | 表示用の文字や `hidden` はサーバーの状態に戻る | JS の状態から画面を作り直す関数を用意し、`MutationObserver` で描き直しを検知して呼ぶ（書き換えは値が違うときだけにして、無限ループを防ぐ） |
| ドロワーに後から現れる | 描き直しで入った `<script>` は実行されない | JS は `snippets/hl-cart-scripts.liquid` から **全ページで** 読み込み、カスタム要素（`connectedCallback`）で動かす |
| ページ移動・再読み込み | JS の状態は消える | 初期表示は **サーバーの `cart.attributes` から復元** する（JS の状態や sessionStorage に頼らない。別の端末・タブで変えた値も正しく出る） |
| ページとドロワーの両方にある | 同じ入力欄が2つ存在する | 保存したら `document` にイベントを発行し、もう一方の値も合わせる。`id` は `section_id` を付けて重複させない |

## 4. 設定と表示の規約

- 運用で変わる値（日数・曜日・選択肢・注意書き）は、**テーマ設定（`config/settings_schema.json`）** に置く。カートページとドロワーの両方で同じ値を使うため、ブロックの設定ではなくテーマ設定にする。設定名は `hl_` で始める。
- 選択肢の一覧は `textarea`（1行に1つ）にし、空行は無視する。
- 機能の有効／無効の `checkbox` を必ず用意する。無効のときは何も出力しない（hidden の欄も出さない。前に保存した値は注文に残るので、無効にしたら運用で確認する）。
- 日付は **日本時間（`Asia/Tokyo`）で計算** する。端末の時計の時差や、Liquid の `'now'`（ページのキャッシュで古くなる）に頼らず、JS で `Intl.DateTimeFormat` に `timeZone: 'Asia/Tokyo'` を渡して今日の日付を出す。
- 見た目は既存の `hl-addon`（`snippets/hl-gift-fields.liquid`）に合わせる: 朱 `#b7282e` はラベル・選択中・エラーだけ、枠線 `rgb(var(--color-foreground-rgb) / 0.35)`・角丸 6px、入力欄は高さ 44px 以上・文字 16px（iOS で拡大されない）。詳細は `mobile-first-cro` スキル。

## 5. 確認

1. 入力 → 再読み込み → 値が戻る。
2. 入力 → 数量を変更（カートページ・ドロワーの両方）→ 値もエラー表示も消えない。
3. 入力 → 購入手続き → テスト注文の「追加の詳細」にキーと値が出る。
4. 「指定なし」に戻す → 属性が消える（`/cart.js` の `attributes` で確認）。
5. 入れられない値 → 購入手続きに進めず、理由が表示される。
6. `shopify theme check` でエラーがない。
