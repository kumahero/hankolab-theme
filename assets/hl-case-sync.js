/**
 * hankolab: カートで印鑑の行を削除・数量変更したときのケースの連動（docs/plan.md 決定事項28・29）
 *
 * 印鑑の行を削除・数量変更したときに、同じ _hl_group（UUID）を持つケースの行（_hl_addon: 'case'）を合わせる。
 *
 * - Horizon のカート（component-cart-items.js）は数量を変えるたびに CartLinesUpdateEvent を発行するので、
 *   標準ファイルを書き換えずに document で受け取る。変更された行が「印鑑の行」のときだけ動く。
 * - Horizon の /cart/change.js が終わってから /cart.js を読み直して印鑑の今の数量を確かめ、
 *   ケースの行を /cart/update.js でまとめて「印鑑と同じ数量」（印鑑がなくなっていれば 0 = 削除）にする。
 *   ケースは1行が印鑑1本分（3本セットは実印用・銀行印用・認印用の3行）なので、どの行も印鑑の数量にそろえれば、
 *   セットの構成ケース数との比率（1セットにつき3つ）も保たれる。
 * - 合わせるのは印鑑の数量が実際に変わったときだけ。彫刻内容の修正（数量はそのまま）では、
 *   お客様がケースだけ減らした・消した状態をそのまま残す。
 * - 印鑑を減らした・消した結果、カートに印鑑が1本もなくなったら、印鑑の付属品として追加した
 *   朱肉・ギフト包装の行（_hl_addon: 'inkpad' / 'gift'）も同じ /cart/update.js で削除する（docs/plan.md 決定事項31）。
 *   朱肉の商品ページから単独で追加した行は _hl_addon を持たないので消さない（朱肉だけの購入はできる）。
 * - ケースの行だけを変えた場合は印鑑の行ではないので何もしない（ケースだけを削除・数量変更できる）。
 *   このファイルが発行したイベントにも反応しないので、連動が連鎖（無限ループ）することはない。
 * - カートドロワーの HTML は Ajax で描き直されると中の <script> が実行されない（Horizon の morph.js）。
 *   カートの行の中から読み込むと、商品ページで追加してからドロワーを開いた場合などに動かないため、
 *   snippets/hl-cart-scripts.liquid から全ページで読み込む。
 */
import { CartLinesUpdateEvent, CartErrorEvent, StandardEvents } from '@shopify/events';
import { cartSectionIds, announce, fetchJson } from '@theme/hl-engraving';

const CASE_SYNC_SOURCE = 'hl-case-sync';

/** 印鑑がなくなったら一緒に削除する付属品（_hl_addon の値 → 案内での呼び名） */
const ACCESSORY_ADDONS = new Map([
  ['inkpad', '朱肉'],
  ['gift', 'ギフト包装'],
]);

/** 印鑑の行か（_hl_group を持ち、_hl_addon を持たない） @param {any} item */
const isSealLine = (item) => Boolean(item?.properties?._hl_group) && !item.properties._hl_addon;

/**
 * 最後に分かっているカートの印鑑の行（_hl_group を持ち、_hl_addon を持たない行だけ）
 * @type {Map<string, { group: string, quantity: number }>} 行のキー → グループ ID と数量
 */
let sealLines = new Map();
let sealLinesKnown = false;

/** このファイルが発行したイベント（連動の連鎖を防ぐ） @type {WeakSet<Event>} */
const ownEvents = new WeakSet();

/** 連動は1つずつ順番に行う（数量を続けて変えたときに、古い数量で上書きしないため） */
let syncQueue = Promise.resolve();

/** @param {any[] | undefined} items /cart.js の items */
function rememberSealLines(items) {
  if (!Array.isArray(items)) return;
  sealLinesKnown = true;
  sealLines = new Map();
  for (const item of items) {
    const group = item?.properties?._hl_group;
    if (group && !item.properties._hl_addon) {
      sealLines.set(String(item.key), { group: String(group), quantity: Number(item.quantity) || 0 });
    }
  }
}

/** イベントの行 ID から行のキーを取り出す（GID 形式で届いた場合にも対応） @param {unknown} id */
const lineKeyOf = (id) =>
  String(id ?? '')
    .replace(/^gid:\/\/shopify\/CartLine\//, '')
    .split('?')[0] ?? '';

/**
 * 行のキーから印鑑のグループ ID を探す。覚えている内容になければ、その行の「彫刻内容を変更」ボタンから読む
 * @param {string} key
 */
function sealGroupOf(key) {
  const known = sealLines.get(key)?.group;
  if (known) return known;
  if (!key) return '';
  const row = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
  const host = row?.querySelector('hl-engraving-edit[data-kind="seal"][data-group]');
  return host instanceof HTMLElement ? host.dataset.group ?? '' : '';
}

/** 覚えている内容での、グループの印鑑の数量（覚えていなければ null） @param {string} group */
function sealQuantityBefore(group) {
  let quantity = null;
  for (const line of sealLines.values()) {
    if (line.group === group) quantity = (quantity ?? 0) + line.quantity;
  }
  return quantity;
}

/** @param {Event} event */
function onCartLinesUpdate(event) {
  const cartEvent = /** @type {any} */ (event);
  if (ownEvents.has(event)) return;

  // 商品ページからの追加では連動しない（追加は hl-cart-add.js が印鑑とケースを同じ数量で一括で行う）。
  // 削除では行が描き直されて消える前に、ここで（同期的に）グループ ID と変更前の数量を読んでおく
  /** @type {Map<string, number | null>} グループ ID → 変更前の印鑑の数量（分からなければ null） */
  const groups = new Map();
  /** グループ ID が分からなかった行のキー */
  const unknownKeys = [];
  if (cartEvent.action !== 'add') {
    for (const line of cartEvent.lines ?? []) {
      const key = lineKeyOf(line?.id);
      const group = sealGroupOf(key);
      if (!group) unknownKeys.push(key);
      else if (!groups.has(group)) groups.set(group, sealQuantityBefore(group));
    }
  }

  Promise.resolve(cartEvent.promise)
    .then((/** @type {any} */ result) => {
      const items = result?.detail?.items;
      // 数量の変更なら行は変更後のカートにも残っているので、そこから印鑑の行かどうかを判断する（変更前の数量は不明）
      for (const key of unknownKeys) {
        const item = Array.isArray(items) ? items.find((entry) => String(entry?.key) === key) : null;
        const group = item?.properties?._hl_group;
        if (group && !item.properties._hl_addon && !groups.has(group)) groups.set(String(group), null);
      }
      rememberSealLines(items);
      if (groups.size === 0 || result?.detail?.didError) return;
      syncQueue = syncQueue.then(() => syncCases(groups)).catch((error) => console.error(error));
    })
    // 失敗した変更（在庫切れなど）では連動しない。エラーの表示は Horizon が行う
    .catch(() => {});
}

/** @param {Map<string, number | null>} groups 変更された印鑑のグループ ID → 変更前の数量 */
async function syncCases(groups) {
  // 続けて変更された場合に備え、今のカートを読み直してから合わせる
  const { data: cart } = await fetchJson(`${Theme.routes.cart_url}.js`);
  const items = /** @type {any[]} */ (cart.items ?? []);
  rememberSealLines(items);

  /** @type {Record<string, number>} */
  const updates = {};
  let casesRemoved = false;
  let sealDecreased = false;
  for (const [group, quantityBefore] of groups) {
    const sealQuantity = items
      .filter((item) => item.properties?._hl_group === group && isSealLine(item))
      .reduce((sum, item) => sum + item.quantity, 0);
    // 印鑑の数量が変わっていなければ（彫刻内容の修正など）、ケースはお客様の選んだ数量のまま
    if (quantityBefore !== null && sealQuantity === quantityBefore) continue;
    // 変更前の数量が分からない場合も、印鑑がなくなったかどうかは下で今のカートから判断する
    if (quantityBefore === null || sealQuantity < quantityBefore) sealDecreased = true;
    for (const item of items) {
      if (item.properties?._hl_group !== group || item.properties?._hl_addon !== 'case') continue;
      if (item.quantity === sealQuantity) continue;
      updates[item.key] = sealQuantity;
      if (sealQuantity === 0) casesRemoved = true;
    }
  }

  // 印鑑を減らした結果、カートに印鑑が1本もなくなったら、付属品として追加した朱肉・ギフト包装の行も消す
  /** @type {Set<string>} 削除した付属品の呼び名 */
  const removedAccessories = new Set();
  if (sealDecreased && !items.some(isSealLine)) {
    for (const item of items) {
      const name = ACCESSORY_ADDONS.get(item.properties?._hl_addon);
      if (!name || item.quantity === 0) continue;
      updates[item.key] = 0;
      removedAccessories.add(name);
    }
  }
  const removed = casesRemoved || removedAccessories.size > 0;
  const keys = Object.keys(updates);
  if (keys.length === 0) return;

  const sections = cartSectionIds();
  const { ok, data: result } = await fetchJson(`${Theme.routes.cart_update_url}.js`, {
    method: 'POST',
    body: JSON.stringify({ updates, sections: sections.join(','), sections_url: window.location.pathname }),
  });

  if (!ok || result.status || result.errors) {
    console.error('[hl-case-sync]', result);
    announce(
      removedAccessories.size > 0
        ? '印鑑ケース・朱肉・ギフト包装の行を更新できませんでした。カートの内容をご確認ください。'
        : '印鑑ケースの数量を合わせられませんでした。ケースの数量をご確認ください。'
    );
    document.dispatchEvent(new CartErrorEvent({ error: String(result.message || 'Case sync failed'), code: 'INVALID' }));
    return;
  }

  rememberSealLines(result.items);

  // Horizon のカート（ページ・ドロワー）・カートアイコンに知らせ、返ってきた HTML で描き直してもらう
  const deferred = CartLinesUpdateEvent.createPromise();
  const event = new CartLinesUpdateEvent({
    action: removed ? 'remove' : 'update',
    context: 'cart',
    lines: keys.map((key) => ({ id: key, quantity: updates[key] ?? 0 })),
    promise: deferred.promise,
  });
  ownEvents.add(event);
  document.body.dispatchEvent(event);
  deferred.resolve({
    cart: CartLinesUpdateEvent.createCartFromAjaxResponse(result),
    detail: {
      sections: result.sections ?? undefined,
      items: result.items,
      itemCount: result.item_count,
      source: CASE_SYNC_SOURCE,
      didError: false,
    },
  });

  announce(syncMessage(casesRemoved, removedAccessories, removed));
}

/**
 * 連動の結果を読み上げる文言
 * @param {boolean} casesRemoved ケースを削除したか
 * @param {Set<string>} removedAccessories 削除した付属品の呼び名
 * @param {boolean} removed 何かを削除したか（false ならケースの数量を合わせただけ）
 */
function syncMessage(casesRemoved, removedAccessories, removed) {
  if (!removed) return '印鑑ケースの数量を、印鑑の数量に合わせました。';
  const names = [...(casesRemoved ? ['印鑑ケース'] : []), ...removedAccessories].join('・');
  if (removedAccessories.size === 0) return `印鑑と一緒に、${names}もカートから削除しました。`;
  return `カートに印鑑がなくなったため、一緒に追加した${names}も削除しました。`;
}

// カートページ・ドロワーどちらの変更も、ここ1か所で受け取る。
// URL の違い（?v= の有無など）で2回読み込まれても、受け口が2つにならないようにする
const READY_FLAG = '__hlCaseSyncReady';
if (!(/** @type {any} */ (globalThis)[READY_FLAG])) {
  /** @type {any} */ (globalThis)[READY_FLAG] = true;
  document.addEventListener(StandardEvents.cartLinesUpdate, onCartLinesUpdate);
  fetchJson(`${Theme.routes.cart_url}.js`)
    .then(({ data }) => {
      // 読み込みの間に届いた変更で覚えた内容があれば、そちらを優先する
      if (!sealLinesKnown) rememberSealLines(data.items);
    })
    .catch(() => {});
}
