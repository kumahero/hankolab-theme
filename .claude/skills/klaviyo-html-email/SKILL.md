---
name: klaviyo-html-email
description: Klaviyo のカスタム HTML エディタ（HTML テンプレート）に貼り付けるメールを作成・修正するときに使う。テーブルレイアウト、インライン CSS、スマホ用メディアクエリ、Klaviyo のテンプレート変数（{{ first_name|default:'お客様' }}・{% for item in event.extra.line_items %}・{% unsubscribe %} など）の書き方、HANKOLAB のブランド（朱色・生成り・端末の日本語フォント）に合わせた見た目のルールを定める。「Klaviyo のメールを作って」「カゴ落ちメールの HTML」「メールテンプレートを直して」などの依頼で使う。
---

# Klaviyo カスタム HTML メール コーディング規約

Klaviyo の「HTML テンプレート（カスタム HTML エディタ）」に貼り付けるメールを作るときは、このスキルに従う。
メールはブラウザではなく **Gmail・iOS メール・Outlook など、CSS の対応がばらばらなメールソフト** で表示される。Web ページ（テーマ）の書き方をそのまま持ち込まない。

置き場所: `klaviyo/emails/*.html`（ファイル名は `連番_フロー名_何通目.html`）

---

## 1. 文書の骨組み

- `<!DOCTYPE html>` ＋ `<html lang="ja">`。`<meta charset="utf-8">`、`<meta name="viewport" content="width=device-width, initial-scale=1">`、`<meta name="x-apple-disable-message-reformatting">`、`<meta name="format-detection" content="telephone=no,address=no,email=no,date=no">` を入れる。
- `<title>` には件名と同じ文言を入れる（Web 表示のタブ名になる）。
- ファイル先頭の HTML コメントに **件名・プレヘッダー・使うフロー・使う変数・差し替えが必要な箇所** を書く。Klaviyo の管理画面で件名を入れるときの控えにする。
- `<body>` の直後に **プレヘッダー**（受信一覧で件名の後ろに出る文）を、見えない `<div>` で置く。後ろに `&#8199;&#847;` などの空白文字を並べ、本文の冒頭が受信一覧に出ないようにする。

## 2. レイアウトはテーブルで組む

- 骨組みは `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">` の入れ子にする。`div` の `flex` / `grid` / `float` / `position` は使わない（Outlook・Gmail で崩れる）。
- 本文の幅は **600px**。外側の100%幅テーブルで背景色を敷き、中に `width="600"` ＋ `style="width:100%;max-width:600px;"` のテーブルを中央寄せで置く。
- Outlook（Windows）向けに、600px の外枠を条件付きコメントで囲む。

  ```html
  <!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
  …本文…
  <!--[if mso]></td></tr></table><![endif]-->
  ```

- 余白は `td` の `padding` で付ける。`margin` は Outlook で効かないので、段落 `<p>` には `margin:0` を指定し、間隔は `padding` か空の行（`height` を指定した `td`）で作る。
- 2列以上の並び（商品カード、ステップ）は、スマホで1列に落とせるよう **`td` に class を付けて、メディアクエリで `display:block; width:100%` にする**（§4）。

## 3. CSS はインラインが基本

- 見た目に関わる指定は **すべて要素の `style` 属性に書く**。Gmail のアプリなどは `<style>` を読まない場合があるため。Klaviyo にも CSS を自動でインライン化する機能はあるが、それに頼らずに書く（インライン化の結果を確認しなくて済むようにする）。
- `<head>` の `<style>` に書いてよいのは、**メディアクエリ・リンクの色のリセット・ダークモードの指定だけ**。
- 使ってよいプロパティ: `background-color`・`color`・`font-*`・`line-height`・`letter-spacing`・`text-align`・`padding`・`border`・`border-radius`（Outlook では角が四角くなるが、崩れはしない）・`width`・`height`・`vertical-align`。
- 使わない: `flex`・`grid`・`position`・`float`・`box-shadow`（崩れの元になる）、`background-image` だけに頼った文字の表示、CSS 変数（`var()`）、Web フォント。
- 色は `#RRGGBB` の6桁で書く（3桁・`rgb()`・`rgba()` は対応がばらつく）。
- 画像は `<img src="…" width="数値" alt="…" style="display:block;width:100%;max-width:数値px;height:auto;border:0;">`。**`width` 属性は必ず数値で** 入れる（Outlook は CSS の幅を見ない）。

## 4. スマホ用のメディアクエリ

- スマホの基準は幅 375px。`@media only screen and (max-width:620px)` の中で、次の class を使い回す。

  | class | 用途 |
  |---|---|
  | `.hl-container` | 600px の外枠を `width:100% !important` にする |
  | `.hl-px` | 左右の余白を 20px にする（PC は 40px） |
  | `.hl-stack` | 横並びの `td` を `display:block !important; width:100% !important` にして縦に積む |
  | `.hl-stack-gap` | 縦に積んだときに上下の間隔を足す |
  | `.hl-h1` | 見出しを 22px にする（PC は 26px） |
  | `.hl-hide-sp` | スマホで隠す |
  | `.hl-btn` | ボタンを幅いっぱいにする |

- メディアクエリの中の指定には `!important` を付ける（インラインの指定に勝たせるため）。
- 文字サイズ: 本文 **15〜16px**（14px 未満は注記だけ）、行間は本文 **1.8**、見出し 1.4。テーマの `.claude/skills/mobile-first-cro` の基準に合わせる。
- ボタン（CTA）は **高さ 48px 以上**、スマホでは幅いっぱい。

## 5. ブランドの見た目（HANKOLAB のテーマに合わせる）

テーマ（`config/settings_data.json`・`snippets/hl-japanese-typography.liquid`・`sections/hl-*.liquid`）の値をメールでも使う。

| 役割 | 値 | テーマでの使われ方 |
|---|---|---|
| 朱色（アクセント） | `#B7282E` | `--hl-accent`。選択中の印・セール価格・印影のイラスト |
| 墨（文字・メインボタン） | `#000000` / 本文 `#333333` | `color_palette.foreground` / `color1` |
| 罫線 | `#DFDFDF` | `color_palette.color2` |
| 生成り（背景） | `#F5EFE4` / `#F1ECE0` | イラストの背景・白水牛の色見本 |
| 金（飾り） | `#D9B77A` | 本柘の色見本 |
| 白（本文の地） | `#FFFFFF` | `color_palette.background` |

- **フォント**: テーマと同じく端末のフォントを使い、Web フォントは読み込まない。
  - 本文・見出し: `-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans JP',Meiryo,sans-serif`
  - 印影・ロゴなど和の飾りだけ明朝: `'Hiragino Mincho ProN','Yu Mincho','Noto Serif JP',serif`
- **ボタン**: メインはテーマのメインボタンと同じ **墨地に白文字・角丸 14px**。サブは白地に墨の 1px 枠。朱色はラベル・印・強調だけに使い、ボタンの地には使わない（テーマと同じ使い分け）。
- 角丸はカード 4px・ボタン 14px（テーマの `card_corner_radius`・`button_border_radius_primary`）。
- **ロゴ**: ヘッダーには、ストアのロゴ画像（テーマ設定の `logo` と同じ、Shopify の「ファイル」の `HANKO_LAB_LOGO_….png`）を使う。
  - URL: `https://hankolab.myshopify.com/cdn/shop/files/HANKO_LAB_LOGO_848e31f2-3e54-45e4-8bc6-3f8a8c2062b9.png?width=240`（表示幅の2倍で読み込む）
  - `width="120" height="80"`（元画像の縦横比 3:2）、`style="display:block;width:120px;max-width:120px;height:auto;margin:0 auto;border:0;"`
  - 画像がブロックされても名前が分かるよう、`alt="HANKOLAB"` を付け、img の style に文字のフォント・大きさ・色（20px・太字・墨）も書く。
  - ロゴを差し替えたら、8通の URL をまとめて置き換える（ファイル名が変わるため）。
- 価格は **税込** と書く。テーマと同じく「11,000円（税込）以上で送料無料」「ご注文確定後 7〜14営業日以内に発送」の表記に合わせる。

### ボタンの書き方（Outlook でも押せる形）

```html
<table role="presentation" cellpadding="0" cellspacing="0" border="0" class="hl-btn" style="margin:0 auto;">
  <tr>
    <td align="center" bgcolor="#000000" style="border-radius:14px;">
      <a href="{{ event.extra.responsive_checkout_url }}" target="_blank"
         style="display:block;padding:16px 40px;font-size:16px;line-height:1.2;font-weight:bold;color:#FFFFFF;text-decoration:none;border-radius:14px;">
        ご注文手続きに戻る
      </a>
    </td>
  </tr>
</table>
```

## 6. Klaviyo のテンプレート変数

Klaviyo の変数は Django テンプレートに近い書き方。**Shopify 連携のイベントで実際に届く値の名前** を使う。新しい変数を使うときは、Klaviyo の「Preview & Test」でプロフィールとイベントを選んで値が出ることを確かめる。

### 宛名

- 名前がない人に向けて **必ず `default` を付ける**: `{{ first_name|default:'お客様' }}`
- 日本語の宛名は **「姓 名 様」**（CLAUDE.md の「姓 → 名」）。Shopify の `last_name` が姓、`first_name` が名。`default` の「お客様」に「様」を重ねないよう、次の形を使う。

  ```django
  {% if person.last_name %}{{ person.last_name }} {{ first_name|default:'' }} 様{% else %}{{ first_name|default:'お客様' }}{% if person.first_name %} 様{% endif %}{% endif %}
  ```

### カート・注文の中身（Checkout Started / Placed Order）

```django
{% for item in event.extra.line_items %}
  {{ item.product.title }}          {# 商品名 #}
  {{ item.variant_title }}          {# バリエーション（素材 / サイズ） #}
  {{ item.quantity }}               {# 数量 #}
  {{ item.line_price|floatformat:0 }}円  {# 行の金額（税込） #}
  {{ item.product.images.0.src }}   {# 商品画像 #}
{% endfor %}
```

- 合計金額: `{{ event|lookup:'$value'|floatformat:0 }}`（`$` で始まる名前は `event.$value` と書けないので `lookup` を使う）
- カートに戻るリンク: `{{ event.extra.responsive_checkout_url }}`（Checkout Started）
- 注文番号: `{{ event.extra.name|default:'' }}`（Placed Order。`#1001` の形）
- 金額は `floatformat:0` で小数を消す。桁区切りの出方は Klaviyo のプレビューで確認する。
- 商品画像は無い場合があるので、必ず `{% if item.product.images.0.src %}…{% else %}代わりの表示{% endif %}` で分ける。代わりは画像ではなく、生成り地に朱色の「印」の文字を置いたセルにする（画像がブロックされても崩れない）。
- 彫刻文字などの Line Item Properties（`item.properties`）はメールに出さない。非表示の `_hl_group` も含まれ、3本セットでは項目数が多くなるため。内容の確認はカート・注文詳細に任せる。
- 条件分岐は `{% if … %}{% else %}{% endif %}` を使う。数値の比較は `{% if event|lookup:'$value' >= 11000 %}`。

### 必ず入れるもの（フッター）

- 配信停止: `{% unsubscribe 'メールの配信停止' %}`（**これがないと Klaviyo は保存・送信できない**）
- 配信設定の変更: `{% manage_preferences 'メールの受け取り設定' %}`
- 送信者の住所: `{{ organization.name }}`・`{{ organization.full_address }}`（特定電子メール法の表示義務）
- ブラウザで見る: `{% web_view 'ブラウザで表示' %}`（ヘッダーの上の小さな文字）

### 書いてはいけないもの

- `<script>`・`<form>`・`<iframe>`・`<video>`（メールソフトで消されるか、迷惑メール判定の原因になる）
- Shopify の Liquid（`{{ product.title }}`・`| money` など）。Klaviyo では動かない
- 外部 CSS ファイルの読み込み（`<link rel="stylesheet">`）

## 7. 画像・リンク

- 画像の URL は Klaviyo の画像ライブラリ（または Shopify の CDN）の **https の絶対 URL**。
- このリポジトリのテンプレートでは、まだ用意していない画像に **ダミー画像（placehold.co）** を入れ、HTML コメント `<!-- 差し替え: … -->` で差し替える場所を示す。ダミー画像は背景色・文字色をブランドカラーにしておき、読み込めないときのために **`alt` の文字にも色と大きさを指定** する（画像がブロックされても、何の画像か読める）。
- 商品ページへのリンクは `https://hankolab.myshopify.com/products/ハンドル`（ハンドルは `docs/products-import.md` と同じ）。独自ドメインにしたら置き換える。UTM は Klaviyo の「UTM tracking」で自動で付くので手で書かない。

## 8. ダークモード

- `<meta name="color-scheme" content="light">` と `<meta name="supported-color-schemes" content="light">` を入れ、明るい配色のまま表示させる（色を反転されると朱色の印影が読みにくくなるため）。
- 白い文字を画像に重ねない。文字は HTML の文字で書く。

## 9. 文章

- 件名は **全角25文字前後**、プレヘッダーは40文字前後。件名とプレヘッダーで同じことを言わない。
- 1通で伝えることは1つにし、メインのボタンは1つにする（2つ目以降はテキストリンク）。
- 不安をあおる表現や、根拠のない数字（「◯◯％の方が満足」など）は書かない。
- 自然な日本語にする。英語の UI 文言（Shop now など）は使わない。飾りの英字（ロゴ・小さな見出しの添え字）は可。

## 10. 確認

1. `klaviyo/tools/build-preview.mjs` でサンプルのデータを流し込んだプレビュー（`klaviyo/preview/*.html`）を作り、ブラウザで開いて 375px と PC 幅で崩れがないか見る。

   ```bash
   node klaviyo/tools/build-preview.mjs
   ```

2. Klaviyo に貼り付けたら「Preview & Test」で実際のプロフィール・イベントを選び、変数が空になる箇所がないか確認する。
3. テスト送信で Gmail（アプリ・Web）と iOS メールの表示を見る。Outlook はボタンと2列の並びが崩れていないかだけ確認する。
