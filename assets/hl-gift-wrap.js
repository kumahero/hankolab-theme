/**
 * hankolab: カートページのギフト包装・熨斗（blocks/hl-gift-wrap.liquid）
 *
 * - 「ギフト包装をする」をオンにすると熨斗の入力欄が開く（入力チェックは商品ページと共通: hl-engraving.js）
 * - 追加: /cart/add.js。ただし別のタブなどですでに追加されていれば、その行を /cart/change.js で更新する
 *   （ギフト包装は常に1行・数量1）
 * - 返ってきたセクションの HTML で、Horizon と同じ CartLinesUpdateEvent を通じてカートを描き直す
 *   （このブロックもカートのセクションの中にあるため、追加後は「追加済み」の表示に切り替わる）
 */
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';
import {
  syncNoshiFields,
  handleNoshiEvent,
  readNoshiProperties,
  applyScene,
  markTouched,
  cartSectionIds,
  NOSHI_KEYS,
} from '@theme/hl-engraving';

/** 熨斗の項目を消した properties（「なし」にしたときに表書きなどが残らないように） @param {Record<string, string>} properties */
const withoutNoshi = (properties) =>
  Object.fromEntries(Object.entries(properties).filter(([key]) => !NOSHI_KEYS.includes(key)));

const jsonHeaders = { 'Content-Type': 'application/json', Accept: 'application/json' };

class HlGiftWrap extends HTMLElement {
  #abortController = new AbortController();

  connectedCallback() {
    // Horizon の描き直し（morph）で付け外しされることがあるため、接続のたびに作り直す
    this.#abortController = new AbortController();
    const { signal } = this.#abortController;
    this.addEventListener('change', this.#onChange, { signal });
    this.addEventListener('input', (event) => handleNoshiEvent(this, event), { signal });
    this.addEventListener(
      'invalid',
      (event) => {
        markTouched(/** @type {HTMLElement} */ (event.target));
        handleNoshiEvent(this, event);
      },
      { capture: true, signal }
    );
    this.addEventListener('submit', this.#onSubmit, { signal });

    // 商品ページで「お祝いから選ぶ」から来ていれば、そのシーンの表書きを初期値にする
    applyScene(this, this.dataset, { readUrl: false });
    this.#sync();
  }

  disconnectedCallback() {
    this.#abortController.abort();
  }

  get #form() {
    return /** @type {HTMLFormElement | null} */ (this.querySelector('form[data-gift-form]'));
  }

  #giftOn() {
    return Boolean(/** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="gift"]'))?.checked);
  }

  /** ギフト包装のオン・オフで入力欄を開閉し、熨斗の欄を切り替える */
  #sync() {
    const fields = this.querySelector('[data-gift-fields]');
    if (fields instanceof HTMLElement) fields.hidden = !this.#giftOn();
    syncNoshiFields(this, this.#giftOn());
  }

  /** @param {Event} event */
  #onChange = (event) => {
    const role = /** @type {HTMLElement} */ (event.target).dataset.role ?? '';
    if (['gift', 'noshi', 'omote'].includes(role)) this.#sync();
    else handleNoshiEvent(this, event);
    this.#showError('');
  };

  /** @param {SubmitEvent} event */
  #onSubmit = async (event) => {
    event.preventDefault();
    const form = this.#form;
    if (!form || !this.#giftOn()) return;
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const button = /** @type {HTMLButtonElement | null} */ (form.querySelector('[data-submit]'));
    const label = button?.textContent ?? '';
    const setBusy = (/** @type {boolean} */ busy) => {
      if (!button) return;
      button.disabled = busy;
      button.setAttribute('aria-busy', String(busy));
      button.textContent = busy ? '追加しています…' : label;
    };

    const variantId = Number(this.dataset.variantId);
    const properties = { _hl_addon: 'gift', ...readNoshiProperties(this) };
    const sections = cartSectionIds().join(',');

    setBusy(true);
    this.#showError('');

    try {
      // すでにギフト包装があれば（別のタブで追加した場合など）重ねて追加せず、その行を更新する
      const cart = await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } }).then((res) =>
        res.json()
      );
      const existing = (cart.items ?? []).find(
        (/** @type {any} */ item) =>
          item.properties?._hl_addon === 'gift' || String(item.product_id) === this.dataset.productId
      );

      const response = existing
        ? await fetch(`${Theme.routes.cart_change_url}.js`, {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({
              id: existing.key,
              quantity: 1,
              properties: { ...withoutNoshi(existing.properties ?? {}), ...properties },
              sections,
              sections_url: window.location.pathname,
            }),
          })
        : await fetch(Theme.routes.cart_add_url, {
            method: 'POST',
            headers: jsonHeaders,
            body: JSON.stringify({
              items: [{ id: variantId, quantity: 1, properties }],
              sections,
              sections_url: window.location.pathname,
            }),
          });
      const result = await response.json().catch(() => ({}));

      if (!response.ok || result.status || result.errors) {
        const message = result.description || result.message;
        this.#showError(typeof message === 'string' && message ? message : 'ギフト包装を追加できませんでした。');
        this.dispatchEvent(new CartErrorEvent({ error: String(result.message || 'Gift wrap failed'), code: 'INVALID' }));
        return;
      }

      // add.js の返り値は追加した行だけなので、カート全体を読み直してから知らせる
      const latest = existing
        ? result
        : await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } }).then((res) =>
            res.json()
          );

      const deferred = CartLinesUpdateEvent.createPromise();
      this.dispatchEvent(
        new CartLinesUpdateEvent({
          action: existing ? 'update' : 'add',
          context: 'cart',
          lines: existing ? [{ id: existing.key, quantity: 1 }] : [{ merchandiseId: String(variantId), quantity: 1 }],
          promise: deferred.promise,
        })
      );
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(latest),
        detail: {
          sections: result.sections ?? undefined,
          items: latest.items,
          itemCount: latest.item_count,
          source: 'hl-gift-wrap',
          didError: false,
        },
      });
    } catch (error) {
      console.error(error);
      this.#showError('通信エラーのため、ギフト包装を追加できませんでした。時間をおいて再度お試しください。');
      this.dispatchEvent(
        new CartErrorEvent({
          error: error instanceof Error ? error.message : 'Network error during gift wrap',
          code: 'SERVICE_UNAVAILABLE',
        })
      );
    } finally {
      if (button?.isConnected) setBusy(false);
    }
  };

  /** @param {string} message */
  #showError(message) {
    const element = this.querySelector('[data-submit-error]');
    if (!(element instanceof HTMLElement)) return;
    element.textContent = message;
    element.hidden = message === '';
  }
}

if (!customElements.get('hl-gift-wrap')) {
  customElements.define('hl-gift-wrap', HlGiftWrap);
}
