// hankolab: Shopify 商品インポート用 CSV（公式テンプレートの最新ヘッダー 61 列）を生成する
// 使い方: node docs/make-products-csv.mjs docs/products-import.csv
// 価格・素材・サイズを変えるときは、このスクリプトを直して CSV を作り直す（CSV を手で直さない）
import fs from 'node:fs';

const HEADERS = [
  'Title', 'URL handle', 'Description', 'Vendor', 'Product category', 'Type', 'Tags',
  'Published on online store', 'Status', 'SKU', 'Variant Barcodes',
  'Option1 name', 'Option1 value', 'Option1 Linked To',
  'Option2 name', 'Option2 value', 'Option2 Linked To',
  'Option3 name', 'Option3 value', 'Option3 Linked To',
  'Price', 'Compare-at price', 'Cost per item', 'Charge tax', 'Tax code',
  'Unit price total measure', 'Unit price total measure unit', 'Unit price base measure', 'Unit price base measure unit',
  'Inventory tracker', 'Inventory quantity', 'Continue selling when out of stock',
  'Weight value (grams)', 'Weight unit for display', 'Requires shipping', 'Fulfillment service',
  'Product image URL', 'Image position', 'Image alt text', 'Variant image URL', 'Gift card',
  'SEO title', 'SEO description', 'Color (product.metafields.shopify.color-pattern)',
  'Google Shopping / Google product category', 'Google Shopping / Gender', 'Google Shopping / Age group',
  'Google Shopping / Manufacturer part number (MPN)', 'Google Shopping / Ad group name', 'Google Shopping / Ads labels',
  'Google Shopping / Condition', 'Google Shopping / Custom product',
  'Google Shopping / Custom label 0', 'Google Shopping / Custom label 1', 'Google Shopping / Custom label 2',
  'Google Shopping / Custom label 3', 'Google Shopping / Custom label 4',
  'Packed product length', 'Packed product width', 'Packed product height', 'Packed product dimension unit',
];

const VENDOR = 'hankolab';

/** 素材（docs/plan.md 決定事項13）: [表示名, SKU コード] */
const MATERIALS = [
  ['本柘', 'TSG'],
  ['黒水牛', 'KRO'],
  ['白水牛', 'SIR'],
  ['縞水牛', 'SHM'],
];

/** 印鑑本体の価格表（税込・円）: 最小サイズの素材別価格 ＋ サイズが 1 段上がるごとの加算 */
const SEALS = {
  jitsuin: { sizes: ['13.5mm', '15.0mm', '16.5mm', '18.0mm'], base: { 本柘: 8800, 黒水牛: 13200, 白水牛: 16500, 縞水牛: 15400 }, step: 2200 },
  ginkouin: { sizes: ['12.0mm', '13.5mm', '15.0mm'], base: { 本柘: 6600, 黒水牛: 9900, 白水牛: 12100, 縞水牛: 11000 }, step: 1650 },
  mitomein: { sizes: ['10.5mm', '12.0mm'], base: { 本柘: 4400, 黒水牛: 6600, 白水牛: 8800, 縞水牛: 7700 }, step: 1100 },
};
const sealPrice = (type, material, size) => SEALS[type].base[material] + SEALS[type].step * SEALS[type].sizes.indexOf(size);

/** 3本セットの固定サイズ（docs/plan.md 決定事項7）とセット割引率 */
const SET_SIZES = { jitsuin: '15.0mm', ginkouin: '13.5mm', mitomein: '12.0mm' };
const SET_DISCOUNT = 0.9;

const rows = [];
const row = (values) => rows.push(HEADERS.map((h) => values[h] ?? ''));
const sizeCode = (size) => size.replace('.', '').replace('mm', '');

/**
 * 1 商品分の行を追加する。product は 1 行目だけ、variant は全行に出力する（公式テンプレートと同じ配置）
 * @param {object} product
 * @param {object[]} variants
 */
function addProduct(product, variants) {
  variants.forEach((variant, index) => {
    const common = {
      'URL handle': product.handle,
      SKU: variant.sku,
      'Option1 name': product.options[0] ?? 'Title',
      'Option1 value': variant.values[0] ?? 'Default Title',
      'Option2 name': product.options[1] ?? '',
      'Option2 value': variant.values[1] ?? '',
      'Option3 name': product.options[2] ?? '',
      'Option3 value': variant.values[2] ?? '',
      Price: String(variant.price),
      'Charge tax': 'true',
      'Inventory tracker': '', // 在庫を追跡しない（テスト購入がすぐできる）
      'Continue selling when out of stock': 'deny',
      'Weight value (grams)': String(product.grams),
      'Weight unit for display': 'g',
      'Requires shipping': product.requiresShipping === false ? 'false' : 'true',
      'Fulfillment service': 'manual',
    };
    if (index === 0) {
      Object.assign(common, {
        Title: product.title,
        Description: product.description,
        Vendor: VENDOR,
        Type: product.type,
        Tags: product.tags,
        'Published on online store': 'true',
        Status: 'active',
        'Gift card': 'false',
        'SEO title': product.seoTitle ?? '',
        'SEO description': product.seoDescription ?? '',
      });
    }
    row(common);
  });
}

// ---------------------------------------------------------------- 印鑑本体（単品）
const singles = [
  {
    type: 'jitsuin', handle: 'kojin-jitsuin', title: '個人用 実印', productType: '実印', tag: 'hl-jitsuin', code: 'JIT', grams: 40,
    description: '<p>役所に登録し、不動産の契約や公正証書など人生の大切な場面で使う実印です。職人が一本ずつ手作業で仕上げます。</p><p>彫刻文字・書体・希望運気は商品ページでご指定ください。</p>',
  },
  {
    type: 'ginkouin', handle: 'kojin-ginkouin', title: '個人用 銀行印', productType: '銀行印', tag: 'hl-ginkouin', code: 'GIN', grams: 35,
    description: '<p>金融機関に届け出て、口座の開設や引き出しに使う銀行印です。「名のみ」の横彫りにも対応します。</p><p>彫刻文字・書体・希望運気は商品ページでご指定ください。</p>',
  },
  {
    type: 'mitomein', handle: 'kojin-mitomein', title: '個人用 認印', productType: '認印', tag: 'hl-mitomein', code: 'MIT', grams: 30,
    description: '<p>宅配便の受け取りや書類の確認など、毎日使う認印です。</p><p>彫刻文字・書体・希望運気は商品ページでご指定ください。</p>',
  },
];

for (const seal of singles) {
  const variants = [];
  for (const [material, mcode] of MATERIALS) {
    for (const size of SEALS[seal.type].sizes) {
      variants.push({
        values: [material, size],
        sku: `HL-${seal.code}-${mcode}-${sizeCode(size)}`,
        price: sealPrice(seal.type, material, size),
      });
    }
  }
  addProduct(
    {
      handle: seal.handle, title: seal.title, description: seal.description, type: seal.productType,
      tags: `${seal.tag}, 印鑑, 個人用`, options: ['素材', 'サイズ'], grams: seal.grams,
    },
    variants
  );
}

// ---------------------------------------------------------------- 3本セット（サイズ固定・素材を1本ずつ選ぶ）
{
  const variants = [];
  for (const [jm, jc] of MATERIALS) {
    for (const [gm, gc] of MATERIALS) {
      for (const [mm, mc] of MATERIALS) {
        const sum = sealPrice('jitsuin', jm, SET_SIZES.jitsuin) + sealPrice('ginkouin', gm, SET_SIZES.ginkouin) + sealPrice('mitomein', mm, SET_SIZES.mitomein);
        variants.push({
          values: [jm, gm, mm],
          sku: `HL-SET-${jc}-${gc}-${mc}`,
          price: Math.floor((sum * SET_DISCOUNT) / 100) * 100,
        });
      }
    }
  }
  addProduct(
    {
      handle: 'kojin-3hon-set', title: '個人用 印鑑3本セット', type: '印鑑セット', tags: 'hl-set, 印鑑, 個人用, セット', grams: 120,
      options: ['実印の素材', '銀行印の素材', '認印の素材'],
      description: '<p>実印（15.0mm）・銀行印（13.5mm）・認印（12.0mm）の3本セットです。素材は1本ずつお選びいただけます。</p><p>3本それぞれの彫刻文字・書体・希望運気・ケースは商品ページでご指定ください。単品でそろえるより10%お得です。</p>',
    },
    variants
  );
}

// ---------------------------------------------------------------- 印鑑ケース（素材 × 対応サイズ）
{
  const caseMaterials = [['布張り', 'CLO', 1100], ['本革', 'LEA', 3300]];
  const caseSizes = ['10.5mm', '12.0mm', '13.5mm', '15.0mm', '16.5mm', '18.0mm'];
  const variants = [];
  for (const [material, code, price] of caseMaterials) {
    for (const size of caseSizes) {
      variants.push({ values: [material, size], sku: `HL-CASE-${code}-${sizeCode(size)}`, price });
    }
  }
  addProduct(
    {
      handle: 'inkan-case', title: '印鑑ケース', type: 'オプション', tags: 'hl-option, ケース', grams: 50,
      options: ['素材', '対応サイズ'],
      description: '<p>印鑑のサイズに合わせた専用ケースです。印鑑の商品ページで、印鑑と一緒にお選びください。</p>',
    },
    variants
  );
}

// ---------------------------------------------------------------- 朱肉・ギフト包装（単品・バリエーションなし）
addProduct(
  {
    handle: 'neri-shuniku', title: '高級練り朱肉', type: 'オプション', tags: 'hl-option, 朱肉', grams: 80, options: [],
    description: '<p>にじみにくく、くっきりとした印影を残す練り朱肉です。ご注文全体で1つお付けできます。</p>',
  },
  [{ values: [], sku: 'HL-INK-NERI', price: 1650 }]
);
addProduct(
  {
    handle: 'gift-wrap', title: 'ギフト包装・熨斗', type: 'オプション', tags: 'hl-option, ギフト', grams: 0, options: [], requiresShipping: false,
    description: '<p>ギフト包装と熨斗（のし）を無料で承ります。表書き・名入れ・内のし／外のしは商品ページでご指定ください。</p>',
  },
  [{ values: [], sku: 'HL-GIFT', price: 0 }]
);

// ---------------------------------------------------------------- 書き出し（UTF-8・BOM なし・LF 改行: Shopify の指定どおり）
const escape = (value) => (/[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
const csv = [HEADERS, ...rows].map((r) => r.map(escape).join(',')).join('\n') + '\n';
fs.writeFileSync(process.argv[2], csv, 'utf8');
console.log(`rows: ${rows.length}（ヘッダー除く）, columns: ${HEADERS.length}`);
