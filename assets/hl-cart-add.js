/**
 * hankolab: 商品フォームの「カートに追加」に、有料オプション（ケース・朱肉・ギフト包装）を同乗させる共通モジュール
 *
 * 各ブロックは registerCartProvider(formId, provider) で自分を登録する。
 *   provider.prepare(ctx)        送信直前の準備（hidden 入力の更新など）
 *   provider.getExtraItems(ctx)  印鑑本体と一緒に追加する行の配列（/cart/add.js の items 形式）
 *   provider.onError(message)    追加に失敗したときの表示（true を返したら以降の provider には渡さない）
 *
 * 追加する行がなければ何もせず、Horizon 標準の追加処理に任せる。
 * 追加する行がある場合だけ送信を引き受け、印鑑本体（Line Item Properties 付き）と一緒に
 * Ajax Cart API（/cart/add.js）へ1回で送り、Horizon と同じ CartLinesUpdateEvent を発行して
 * カートドロワー・カートアイコンを更新する。
 */
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';

/**
 * @typedef {{ id: number, quantity: number, properties?: Record<string, string> }} CartItem
 * @typedef {{ form: HTMLFormElement, groupId: string, quantity: number }} CartContext
 * @typedef {{
 *   prepare?: (ctx: CartContext) => void,
 *   getExtraItems?: (ctx: CartContext) => CartItem[],
 *   onError?: (message: string) => boolean | void,
 * }} CartProvider
 */

/** @type {Map<string, Set<CartProvider>>} */
const registry = new Map();
let listening = false;

export const createGroupId = () =>
  globalThis.crypto?.randomUUID?.() ?? `hl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * @param {string} formId
 * @param {CartProvider} provider
 * @returns {() => void} 登録解除の関数
 */
export function registerCartProvider(formId, provider) {
  if (!registry.has(formId)) registry.set(formId, new Set());
  registry.get(formId)?.add(provider);

  if (!listening) {
    // Horizon の送信処理（document のキャプチャ）より先に動かすため window のキャプチャで受ける。
    // submit イベントは入力チェック（制約検証）を通過したときだけ発生する。
    window.addEventListener('submit', onSubmit, { capture: true });
    listening = true;
  }

  return () => registry.get(formId)?.delete(provider);
}

/** @param {HTMLFormElement} form */
export function readQuantity(form) {
  const input = /** @type {HTMLInputElement | null} */ (form.querySelector('input[name="quantity"]'));
  return Math.max(1, Number(input?.value) || 1);
}

/** @param {SubmitEvent} event */
function onSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;

  // 商品フォームには <input name="id">（バリエーション ID）があり、form.id はその input 要素を返してしまう。
  // そのため ID 属性は getAttribute で読む。
  const providers = Array.from(registry.get(form.getAttribute('id') ?? '') ?? []);
  if (providers.length === 0) return;

  /** @type {CartContext} */
  const ctx = { form, groupId: createGroupId(), quantity: readQuantity(form) };
  for (const provider of providers) provider.prepare?.(ctx);

  const extraItems = providers.flatMap((provider) => provider.getExtraItems?.(ctx) ?? []);
  if (extraItems.length === 0) return; // 有料オプションなし → Horizon 標準の追加処理に任せる

  event.preventDefault();
  event.stopImmediatePropagation();
  addToCart(form, extraItems, providers);
}

/**
 * @param {HTMLFormElement} form
 * @param {CartItem[]} extraItems
 * @param {CartProvider[]} providers
 */
async function addToCart(form, extraItems, providers) {
  // FormData は prepare の直後（同じタスク内）に作る。空の任意項目は prepare で一時的に無効化されている
  const formData = new FormData(form);
  const productForm = /** @type {HTMLElement | null} */ (form.closest('product-form-component'));
  const eventTarget = productForm ?? form;

  /** @type {Record<string, string>} */
  const properties = {};
  for (const [key, value] of formData.entries()) {
    const match = key.match(/^properties\[(.+)\]$/);
    if (match && typeof value === 'string' && value !== '') properties[match[1]] = value;
  }

  /** @type {CartItem[]} */
  const items = [
    { id: Number(formData.get('id')), quantity: Number(formData.get('quantity')) || 1, properties },
    ...extraItems,
  ];

  const sectionIds = Array.from(document.querySelectorAll('cart-items-component'))
    .map((element) => /** @type {HTMLElement} */ (element).dataset.sectionId)
    .filter(Boolean);

  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);
  const deferred = CartLinesUpdateEvent.createPromise();
  eventTarget.dispatchEvent(
    new CartLinesUpdateEvent({
      action: 'add',
      context: 'product',
      lines: items.map((item) => ({ merchandiseId: String(item.id), quantity: item.quantity })),
      promise: deferred.promise,
    })
  );

  /** @param {string} message */
  const showError = (message) => {
    for (const provider of providers) {
      if (provider.onError?.(message) === true) break;
    }
  };

  try {
    const response = await fetch(Theme.routes.cart_add_url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ items, sections: sectionIds.join(',') }),
    });
    const result = await response.json();
    const cart = await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } }).then((res) =>
      res.json()
    );

    const detail = {
      items: cart.items,
      source: 'product-form-component',
      sourceId: productForm?.id?.toString() ?? '',
      itemCount,
      productId: productForm?.dataset.productId,
    };

    if (result.status) {
      showError(result.description || result.message || 'カートに追加できませんでした。');
      eventTarget.dispatchEvent(
        new CartErrorEvent({
          error: result.message || 'Add to cart failed',
          code: 'INVALID',
          detail: { description: result.description, errors: result.errors },
        })
      );
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
        detail: { ...detail, didError: true },
      });
      return;
    }

    deferred.resolve({
      cart: CartLinesUpdateEvent.createCartFromAjaxResponse(cart),
      detail: { ...detail, sections: result.sections, didError: false },
    });
  } catch (error) {
    console.error(error);
    deferred.reject(error);
    showError('通信エラーのため、カートに追加できませんでした。時間をおいて再度お試しください。');
    eventTarget.dispatchEvent(
      new CartErrorEvent({
        error: error instanceof Error ? error.message : 'Network error during add to cart',
        code: 'SERVICE_UNAVAILABLE',
      })
    );
  }
}
