// Klaviyo の HTML テンプレート（klaviyo/emails/*.html）に、サンプルのプロフィール・イベントを流し込み、
// ブラウザで直接開けるプレビュー（klaviyo/preview/*.html）を作る。
//
// 使い方: node klaviyo/tools/build-preview.mjs
//
// - Klaviyo の書き方のうち、このリポジトリのテンプレートで使うものだけを再現する簡易版。
//   {{ 変数|フィルター }}、{% if %}{% else %}{% endif %}、{% for x in y %}{% endfor %}、
//   {% unsubscribe %}・{% manage_preferences %}・{% web_view %}
// - 使えるフィルター: default・floatformat・lookup。知らないフィルター・タグはエラーにする
//   （本番の Klaviyo で動かない書き方に気づけるようにするため）。
// - 依存パッケージなし（Node.js 18 以上）。

import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const emailsDir = join(root, 'emails');
const previewDir = join(root, 'preview');

// ---------------------------------------------------------------
// サンプルのデータ（Shopify 連携のイベントと同じ形）
// ---------------------------------------------------------------

const dummyImage = (label) => `https://placehold.co/176x176/F5EFE4/B7282E/png?text=${encodeURIComponent(label)}&font=playfair-display`;

const organization = {
  name: 'HANKOLAB 印鑑専門店',
  full_address: '〒100-0005 東京都千代田区丸の内1-1-1 サンプルビル 5F',
  url: 'https://hankolab.myshopify.com/',
};

const person = { first_name: '太郎', last_name: '山田', email: 'sample@example.com' };

const checkoutUrl = 'https://hankolab.myshopify.com/cart';

/** プレビューごとのデータ。key はテンプレートのファイル名 */
const samples = {
  '01_abandoned_checkout_1.html': {
    note: 'Checkout Started（10,000円以上・送料無料の例）。2行目は商品画像がないときの表示',
    event: {
      $value: 12650,
      extra: {
        responsive_checkout_url: checkoutUrl,
        line_items: [
          { product: { title: '個人用 銀行印', images: [{ src: dummyImage('Ginkouin') }] }, variant_title: '黒水牛 / 13.5mm', quantity: 1, line_price: 11550 },
          { product: { title: '印鑑ケース', images: [] }, variant_title: '布張り / 13.5mm', quantity: 1, line_price: 1100 },
        ],
      },
    },
  },
  '02_abandoned_checkout_2_high_value.html': {
    note: 'Checkout Started（Trigger Split の Yes 側：$value 10,000円以上）',
    event: {
      $value: 22000,
      extra: {
        responsive_checkout_url: checkoutUrl,
        line_items: [
          { product: { title: '個人用 実印', images: [{ src: dummyImage('Jitsuin') }] }, variant_title: '白水牛 / 15.0mm', quantity: 1, line_price: 18700 },
          { product: { title: '印鑑ケース', images: [{ src: dummyImage('Case') }] }, variant_title: '本革 / 15.0mm', quantity: 1, line_price: 3300 },
        ],
      },
    },
  },
  '03_post_purchase_care_and_crosssell.html': {
    note: 'Placed Order（注文から14日後・発送済み）',
    event: {
      $value: 25800,
      extra: {
        name: '#1024',
        line_items: [
          { product: { title: '個人用 印鑑3本セット', images: [{ src: dummyImage('Set') }] }, variant_title: '黒水牛 / 黒水牛 / 本柘', quantity: 1, line_price: 24150 },
          { product: { title: '高級練り朱肉', images: [] }, variant_title: '', quantity: 1, line_price: 1650 },
        ],
      },
    },
  },
  '04_abandoned_checkout_2_standard.html': {
    note: 'Checkout Started（Trigger Split の No 側：$value 10,000円未満）',
    event: {
      $value: 8250,
      extra: {
        responsive_checkout_url: checkoutUrl,
        line_items: [
          { product: { title: '個人用 銀行印', images: [{ src: dummyImage('Ginkouin') }] }, variant_title: '本柘 / 12.0mm', quantity: 1, line_price: 6600 },
          { product: { title: '高級練り朱肉', images: [{ src: dummyImage('Shuniku') }] }, variant_title: '', quantity: 1, line_price: 1650 },
        ],
      },
    },
  },
  '05_post_purchase_production_schedule.html': {
    note: 'Placed Order（注文から3日後）',
    event: {
      $value: 18700,
      extra: {
        name: '#1031',
        order_status_url: 'https://hankolab.myshopify.com/account',
        line_items: [
          { product: { title: '個人用 実印', images: [] }, variant_title: '黒水牛 / 15.0mm', quantity: 1, line_price: 15400 },
          { product: { title: '印鑑ケース', images: [] }, variant_title: '本革 / 15.0mm', quantity: 1, line_price: 3300 },
        ],
      },
    },
  },
  '06_lifecycle_jitsuin.html': {
    note: 'Placed Order（注文から180日後・自分用・実印なし → Email 3B）',
    event: { $value: 6600, extra: { name: '#0874', line_items: [] } },
  },
  '07_lifecycle_business_seal.html': {
    note: 'Placed Order（注文から180日後・自分用・実印あり → Email 3A）',
    event: { $value: 15400, extra: { name: '#0861', line_items: [] } },
  },
  '08_lifecycle_gift.html': {
    note: 'Placed Order（注文から180日後・ギフト包装あり → Email 3G）',
    event: { $value: 9900, extra: { name: '#0869', line_items: [] } },
  },
};

// ---------------------------------------------------------------
// 簡易テンプレートエンジン
// ---------------------------------------------------------------

/** テンプレートを {{ }} / {% %} / 文字列 に分けて、入れ子の木にする */
function parse(source, file) {
  const tokens = source.split(/({{[\s\S]*?}}|{%[\s\S]*?%})/);
  const rootNode = { type: 'root', children: [] };
  // stack の各要素: { node, list }。list は子を追加していく配列（if の {% else %} 以降は elseChildren）
  const stack = [{ node: rootNode, list: rootNode.children }];
  const top = () => stack[stack.length - 1];

  for (const token of tokens) {
    if (!token) continue;
    if (token.startsWith('{{')) {
      top().list.push({ type: 'var', expr: token.slice(2, -2).trim() });
      continue;
    }
    if (!token.startsWith('{%')) {
      top().list.push({ type: 'text', value: token });
      continue;
    }
    const tag = token.slice(2, -2).trim();
    const [name] = tag.split(/\s+/);
    const rest = tag.slice(name.length).trim();

    if (name === 'if') {
      const node = { type: 'if', cond: rest, children: [], elseChildren: [] };
      top().list.push(node);
      stack.push({ node, list: node.children });
    } else if (name === 'else') {
      if (top().node.type !== 'if') throw new Error(`${file}: {% else %} の位置が不正です`);
      top().list = top().node.elseChildren;
    } else if (name === 'endif') {
      if (top().node.type !== 'if') throw new Error(`${file}: {% endif %} に対応する {% if %} がありません`);
      stack.pop();
    } else if (name === 'for') {
      const m = rest.match(/^(\w+)\s+in\s+(.+)$/);
      if (!m) throw new Error(`${file}: {% for %} の書き方が不正です: ${tag}`);
      const node = { type: 'for', varName: m[1], listExpr: m[2].trim(), children: [] };
      top().list.push(node);
      stack.push({ node, list: node.children });
    } else if (name === 'endfor') {
      if (top().node.type !== 'for') throw new Error(`${file}: {% endfor %} に対応する {% for %} がありません`);
      stack.pop();
    } else if (['unsubscribe', 'manage_preferences', 'web_view'].includes(name)) {
      top().list.push({ type: 'link', name, label: unquote(rest) });
    } else {
      throw new Error(`${file}: このプレビューでは使えないタグです: {% ${tag} %}`);
    }
  }
  if (stack.length !== 1) throw new Error(`${file}: 閉じていない {% ${top().node.type} %} があります`);
  return rootNode;
}

function unquote(value) {
  const v = value.trim();
  if (/^'.*'$|^".*"$/.test(v)) return v.slice(1, -1);
  return v;
}

/** a.b.0.c の形の名前を値にする。Klaviyo の省略形（first_name など）はプロフィールから探す */
function resolvePath(path, scope) {
  const parts = path.split('.');
  let value = parts[0] in scope ? scope[parts[0]] : scope.person?.[parts[0]];
  for (const part of parts.slice(1)) {
    if (value == null) return undefined;
    value = value[part];
  }
  return value;
}

const filters = {
  default: (value, arg) => (value === undefined || value === null || value === '' ? arg : value),
  floatformat: (value, arg) => {
    const n = Number(value);
    if (Number.isNaN(n)) return value;
    const digits = Number(arg ?? 1);
    return n.toLocaleString('ja-JP', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  },
  lookup: (value, arg) => (value == null ? undefined : value[arg]),
};

/** 変数|フィルター:引数|… を評価する */
function evaluate(expr, scope, file) {
  const [head, ...filterParts] = expr.split('|').map((s) => s.trim());
  let value = /^'.*'$/.test(head) ? head.slice(1, -1) : /^-?\d+(\.\d+)?$/.test(head) ? Number(head) : resolvePath(head, scope);
  for (const part of filterParts) {
    const idx = part.indexOf(':');
    const name = idx === -1 ? part : part.slice(0, idx);
    const arg = idx === -1 ? undefined : unquote(part.slice(idx + 1));
    if (!filters[name]) throw new Error(`${file}: このプレビューでは使えないフィルターです: |${name}`);
    value = filters[name](value, arg);
  }
  return value;
}

function evaluateCondition(cond, scope, file) {
  const m = cond.match(/^(.+?)\s*(>=|<=|==|!=|>|<)\s*(.+)$/);
  if (!m) {
    const negate = cond.startsWith('not ');
    const v = evaluate(negate ? cond.slice(4) : cond, scope, file);
    const truthy = Array.isArray(v) ? v.length > 0 : Boolean(v);
    return negate ? !truthy : truthy;
  }
  const left = evaluate(m[1], scope, file);
  const right = evaluate(m[3], scope, file);
  switch (m[2]) {
    case '>=': return Number(left) >= Number(right);
    case '<=': return Number(left) <= Number(right);
    case '>': return Number(left) > Number(right);
    case '<': return Number(left) < Number(right);
    case '==': return left == right;
    case '!=': return left != right;
  }
}

const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function render(node, scope, file) {
  switch (node.type) {
    case 'root':
      return node.children.map((c) => render(c, scope, file)).join('');
    case 'text':
      return node.value;
    case 'var': {
      const v = evaluate(node.expr, scope, file);
      return v == null ? '' : escapeHtml(v);
    }
    case 'if': {
      const branch = evaluateCondition(node.cond, scope, file) ? node.children : node.elseChildren;
      return branch.map((c) => render(c, scope, file)).join('');
    }
    case 'for': {
      const list = evaluate(node.listExpr, scope, file) ?? [];
      return list.map((item) => node.children.map((c) => render(c, { ...scope, [node.varName]: item }, file)).join('')).join('');
    }
    case 'link':
      return `<a href="#" style="color:inherit;text-decoration:underline;">${escapeHtml(node.label)}</a>`;
  }
  return '';
}

// ---------------------------------------------------------------
// 書き出し
// ---------------------------------------------------------------

mkdirSync(previewDir, { recursive: true });
const files = readdirSync(emailsDir).filter((f) => f.endsWith('.html')).sort();
const built = [];

for (const file of files) {
  const sample = samples[file];
  if (!sample) throw new Error(`${file}: サンプルのデータがありません（samples に追加してください）`);
  const source = readFileSync(join(emailsDir, file), 'utf8');
  const scope = { event: sample.event, person, organization, ...person };
  let html = render(parse(source, file), scope, file);
  html = html.replace(
    '<body',
    `<!-- プレビュー用（node klaviyo/tools/build-preview.mjs で自動生成。Klaviyo には emails/${file} を貼り付ける） -->\n<body`,
  );
  if (/{{|{%/.test(html)) throw new Error(`${file}: 変換されずに残った Klaviyo のタグがあります`);
  writeFileSync(join(previewDir, file), html);
  built.push({ file, note: sample.note, title: (source.match(/<title>(.*?)<\/title>/) ?? [])[1] ?? file });
  console.log(`作成: klaviyo/preview/${file}`);
}

// 一覧ページ（スマホ 375px と PC 幅を並べて見る）
const index = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HANKOLAB Klaviyo メール プレビュー</title>
<style>
  body{margin:0;padding:24px;background:#EDEAE3;font-family:-apple-system,BlinkMacSystemFont,'Hiragino Sans','Hiragino Kaku Gothic ProN','Noto Sans JP',Meiryo,sans-serif;color:#333;}
  h1{font-size:20px;margin:0 0 4px;color:#000;}
  p.lead{margin:0 0 24px;font-size:14px;line-height:1.8;}
  section{margin:0 0 48px;}
  h2{font-size:17px;margin:0 0 4px;color:#000;}
  h2 span{display:inline-block;margin-right:8px;padding:2px 8px;border-radius:4px;background:#B7282E;color:#fff;font-size:12px;vertical-align:2px;}
  .note{margin:0 0 12px;font-size:13px;color:#666;}
  .frames{display:flex;gap:24px;align-items:flex-start;overflow-x:auto;}
  figure{margin:0;}
  figcaption{font-size:12px;color:#666;margin-bottom:6px;}
  iframe{border:1px solid #CFC6B4;background:#fff;border-radius:8px;height:1400px;}
  a{color:#000;}
</style>
</head>
<body>
<h1>HANKOLAB × Klaviyo メール プレビュー</h1>
<p class="lead">サンプルのデータ（山田 太郎 様）を流し込んだ表示です。Klaviyo には <code>klaviyo/emails/</code> の HTML を貼り付けてください。<br>作り直し: <code>node klaviyo/tools/build-preview.mjs</code></p>
${built.map((b, i) => `<section>
  <h2><span>${String(i + 1).padStart(2, '0')}</span>${escapeHtml(b.title)}</h2>
  <p class="note">${escapeHtml(b.note)}／<a href="${b.file}" target="_blank">単体で開く</a></p>
  <div class="frames">
    <figure><figcaption>スマホ（375px）</figcaption><iframe src="${b.file}" width="375" title="${escapeHtml(b.title)}（スマホ）"></iframe></figure>
    <figure><figcaption>PC（680px）</figcaption><iframe src="${b.file}" width="680" title="${escapeHtml(b.title)}（PC）"></iframe></figure>
  </div>
</section>`).join('\n')}
</body>
</html>
`;
writeFileSync(join(previewDir, 'index.html'), index);
console.log('作成: klaviyo/preview/index.html');
