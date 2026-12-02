---
name: shopify-section-builder
description: Shopify テーマ（Horizon ベース）で新しいセクションやブロックを作成・改修するときに使う。文言・画像・配色・余白をすべて {% schema %} に定義してテーマエディタからノーコードで編集できるようにし、PC/スマホ別の画像・文字サイズ設定と、空欄時にも崩れない条件分岐を標準で入れる。「セクションを作って」「ブロックを追加」「バナーを作りたい」「セクションを改修」などの依頼で使う。
---

# セクション・ブロック構築スキル

新しいセクション／ブロックの作成、または既存のものの改修を頼まれたときに、このスキルに従う。

## 0. 着手前の確認

1. 似た機能の Horizon 標準セクション・ブロックがないか `sections/`・`blocks/` を確認する。設定を足すだけで済むなら新規作成しない。
2. 新規作成する場合は、接頭辞 `hl-` を付けたファイルとして追加する（例: `sections/hl-campaign-banner.liquid`）。
3. schema の設定タイプや Liquid の構文に迷ったら、shopify-dev-mcp で公式仕様を確認する。

## 1. 編集できる項目はすべて {% schema %} に定義する

ショップ運営者がテーマエディタからノーコードで変更できるよう、次のものを Liquid にハードコードしない。

| 対象 | 使う設定タイプの例 |
|---|---|
| 見出し・本文・ボタン文言 | `text` / `inline_richtext` / `richtext` |
| リンク先 | `url` |
| 画像 | `image_picker` |
| 動画 | `video` / `video_url` |
| 配色 | `color`（id は `background_color`）。文字色は `contrast-override` で背景に合わせて自動調整される |
| 上下の余白 | `range`（id は `padding-block-start` / `padding-block-end`、0〜100px） |
| レイアウト・揃え | `select` / `text_alignment` / `checkbox` |

- 余白は Horizon 標準の `snippets/spacing-style.liquid`、背景色は `snippets/contrast-override.liquid` を使って出力する（実例: `sections/hl-usage-picker.liquid`）。

  ```liquid
  {%- if section.settings.background_color != blank -%}
    {%- render 'contrast-override', background_color: section.settings.background_color, section_id: section.id -%}
  {%- endif -%}
  {%- assign color_class = '' -%}
  {%- if section.settings.background_color != blank -%}
    {%- assign color_class = ' color-custom-' | append: section.id -%}
  {%- endif -%}
  <div class="section-background{{ color_class }}"></div>
  <div class="section section--page-width spacing-style hl-xxx{{ color_class }}"
       style="{% render 'spacing-style', settings: section.settings %}">
  ```

- 設定の `label` / `info` は日本語で書く。カスタムセクションは日本語の文字列を直接書いてよい（Horizon 標準の locale ファイルを編集せずに済むため）。
- 設定は `header` で「コンテンツ」「画像」「文字サイズ」「配色」「余白」のようにまとめ、テーマエディタで探しやすくする。
- `presets` を必ず用意し、追加した直後から見本が表示されるデフォルト値を入れる。
- 条件によって不要な設定は `visible_if` で隠す。

## 2. PC 用とスマホ用を個別に設定できるようにする

標準で次の設定を用意する。

- **画像**: `image_desktop`（PC 用）と `image_mobile`（スマホ用・任意）。スマホ用が空なら PC 用を使う。
- **文字サイズ**: 見出し・本文それぞれに `heading_size_desktop` / `heading_size_mobile`、`text_size_desktop` / `text_size_mobile`（`range`、単位 px）。
- 必要に応じて余白・揃え位置・表示/非表示も PC/スマホ別にする。

画像の出し分けは `<picture>` で書き、どちらか一方しか読み込まれないようにする（ブレークポイントは Horizon に合わせて 750px）。

```liquid
{%- liquid
  assign img_pc = section.settings.image_desktop
  assign img_sp = section.settings.image_mobile | default: img_pc
-%}
{%- if img_pc != blank or img_sp != blank -%}
  <picture class="hl-xxx__media">
    {%- if img_pc != blank -%}
      <source media="(min-width: 750px)"
              srcset="{{ img_pc | image_url: width: 1500 }} 1500w, {{ img_pc | image_url: width: 2400 }} 2400w"
              sizes="100vw">
    {%- endif -%}
    {{ img_sp | default: img_pc | image_url: width: 750 | image_tag:
        widths: '375, 550, 750, 1100',
        sizes: '100vw',
        loading: 'lazy',
        alt: img_sp.alt | default: section.settings.heading | escape }}
  </picture>
{%- endif -%}
```

文字サイズは CSS 変数で渡し、CSS 側はモバイルファーストで書く。

```liquid
<div class="hl-xxx"
     style="--hl-heading-size-sp: {{ section.settings.heading_size_mobile }}px;
            --hl-heading-size-pc: {{ section.settings.heading_size_desktop }}px;">
```

```css
.hl-xxx__heading { font-size: var(--hl-heading-size-sp); }
@media screen and (min-width: 750px) {
  .hl-xxx__heading { font-size: var(--hl-heading-size-pc); }
}
```

ファーストビューに出るメイン画像は `loading: 'lazy'` ではなく `fetchpriority: 'high'` にする（`section.index == 1` などで判定）。

## 3. 設定が空でもレイアウトを崩さない

- 見出し・本文・ボタン・画像など、**要素ごとに `{% if ... != blank %}` で囲み**、空なら要素（ラッパーの `div` を含む）ごと出力しない。
- ボタンは「文言」と「リンク」が両方あるときだけ表示する。

  ```liquid
  {%- if section.settings.button_label != blank and section.settings.button_link != blank -%}
    <a href="{{ section.settings.button_link }}" class="button">{{ section.settings.button_label | escape }}</a>
  {%- endif -%}
  ```

- 画像が未設定のときは、テーマエディタ内（`request.design_mode`）でのみ `placeholder_svg_tag` を表示し、公開ページでは画像エリアを出さないか、テキストのみのレイアウトに切り替える。
- 中身がすべて空のときにセクション全体が空白の帯にならないよう、全体の表示条件も入れる。
- 数値設定は `| default:` で既定値を持たせ、`style` に空の値が出力されないようにする。
- ユーザー入力のテキストは必要に応じて `| escape` する（`richtext` / `inline_richtext` は除く）。

## 4. CSS・JS

- CSS は `assets/hl-*.css` に分けるか、セクション内の `{% stylesheet %}` に書く。クラス名は `hl-` で始め、標準のクラスと衝突させない。
- CSS の書き方は `mobile-first-cro` スキルに従う（375px 基準のモバイルファースト、タップ領域 44px 以上など）。
- JS が必要な場合は最小限にし、`defer` で読み込む。

## 5. 完了前のチェックリスト

- [ ] 文言・画像・配色・上下の余白がすべてテーマエディタから変更できる
- [ ] PC/スマホ別の画像・文字サイズ設定がある（スマホ用が空なら PC 用で代用される）
- [ ] すべての設定を空にしても崩れない・空白の帯が出ない
- [ ] `presets` があり、追加直後に見本が表示される
- [ ] 設定ラベルが日本語で、分かりやすくまとまっている
- [ ] Horizon 標準ファイルを直接編集していない（した場合は理由をコメントに残した）
- [ ] 可能であれば `shopify theme check` でエラーがない
