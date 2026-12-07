/**
 * hankolab: 有料オプション（朱肉・ギフト包装・熨斗）と合計金額のリアルタイム表示（blocks/hl-addon-picker.liquid）
 *
 * 合計の目安（税込）=（印鑑本体 ＋ ケース）× 数量 ＋ 朱肉 ＋ ギフト包装（割引コード・送料は含まない）
 * - 印鑑本体の価格: 選択中のバリエーション（Horizon の商品フォームの hidden id）
 * - ケース: 印鑑情報入力フォーム（hl-engraving-form）が選択内容を通知する
 * - 朱肉・ギフト包装: ご注文全体で1つ。すでにカートにあれば加算も追加もしない
 * 金額は最小通貨単位で計算し、表示はテーマの formatMoney（Liquid の money と同じ書式）を使う。
 */
import { StandardEvents } from '@shopify/events';
import { ThemeEvents } from '@theme/events';
import { formatMoney } from '@theme/money-formatting';
import { registerCartProvider, readQuantity } from '@theme/hl-cart-add';
import { syncNoshiFields, handleNoshiEvent, readNoshiProperties, applyScene } from '@theme/hl-engraving';

/**
 * セールでの値引き額（通常価格 − 価格。セールでなければ 0）
 * @param {{ price: number, comparePrice?: number } | null} item
 */
/** 合計が変わったことを追従カートバーに知らせるイベント */
const TOTAL_CHANGE_EVENT = 'hl:total-change';

/**
 * 商品フォームごとの最後の合計（書式済み）。追従カートバーが後から描かれた・置き換わった場合に入れ直すのに使う
 * @type {Map<string, string>}
 */
const lastTotals = new Map();

const savingOf = (item) => (item && (item.comparePrice ?? 0) > item.price ? (item.comparePrice ?? 0) - item.price : 0);

/**
 * 「通常価格（取り消し線）＋セール価格」の表示。snippets/hl-sale-price.liquid と同じ組み立て・クラス名
 * @param {string} regularText 通常価格（書式済み）
 * @param {string} saleText セール価格（書式済み）
 */
function salePrice(regularText, saleText) {
  const wrapper = document.createElement('span');
  wrapper.className = 'hl-sale';
  const hidden = (/** @type {string} */ text) => {
    const span = document.createElement('span');
    span.className = 'visually-hidden';
    span.textContent = text;
    return span;
  };
  const regular = document.createElement('s');
  regular.className = 'hl-sale__regular';
  regular.textContent = regularText;
  const sale = document.createElement('span');
  sale.className = 'hl-sale__price';
  sale.textContent = saleText;
  wrapper.append(hidden('通常価格'), regular, hidden('セール価格'), sale);
  return wrapper;
}

class HlAddonPicker extends HTMLElement {
  /** @type {HTMLFormElement | null} */
  form = null;

  /** @type {Record<string, number>} */
  variantPrices = {};

  /** バリエーションごとの通常価格（セールでなければ 0） @type {Record<string, number>} */
  variantComparePrices = {};

  inkpadInCart = false;
  giftInCart = false;

  #abortController = new AbortController();

  /** @type {(() => void) | null} */
  #unregister = null;

  connectedCallback() {
    const formId = this.dataset.formId ?? '';
    this.form = /** @type {HTMLFormElement | null} */ (document.getElementById(formId));
    this.variantPrices = this.#readJson('script[data-variant-prices]');
    this.variantComparePrices = this.#readJson('script[data-variant-compare-prices]');

    const { signal } = this.#abortController;
    this.addEventListener('change', this.#onChange, { signal });
    this.addEventListener('input', this.#onInput, { signal });
    this.addEventListener('invalid', this.#onInvalid, { capture: true, signal });

    // ケースの変更（印鑑情報入力フォームから）
    document.addEventListener('hl:options-change', this.#onOptionsChange, { signal });
    // 数量の変更（＋／−ボタンと直接入力）
    document.addEventListener(ThemeEvents.quantitySelectorUpdate, this.#onQuantityChange, { signal });
    this.form?.addEventListener('input', this.#onQuantityChange, { signal });
    this.form?.addEventListener('change', this.#onQuantityChange, { signal });
    // バリエーション（素材・サイズ）の変更
    this.closest('.shopify-section')?.addEventListener(StandardEvents.productSelect, this.#onProductSelect, { signal });
    // カートの変更（朱肉・ギフト包装が追加済みかを更新）
    document.addEventListener(StandardEvents.cartLinesUpdate, this.#onCartUpdate, { signal });

    this.#unregister = registerCartProvider(formId, {
      getExtraItems: this.#getExtraItems,
      onError: this.#onCartError,
    });

    applyScene(this, this.dataset);
    this.#syncGiftFields();
    this.#render();
    this.#refreshCartState();
  }

  disconnectedCallback() {
    this.#abortController.abort();
    this.#unregister?.();
  }

  /* ---------------------------------------------------------------- イベント */

  /** @param {Event} event */
  #onChange = (event) => {
    const target = /** @type {HTMLInputElement} */ (event.target);
    // ギフト包装のオン・オフも熨斗の欄の表示に関わるため、ギフト包装・熨斗・表書きの変更はまとめて切り替える
    if (['gift', 'noshi', 'omote'].includes(target.dataset.role ?? '')) this.#syncGiftFields();
    else handleNoshiEvent(this, event);
    this.#render();
  };

  /** @param {Event} event */
  #onInput = (event) => {
    handleNoshiEvent(this, event);
  };

  /** @param {Event} event */
  #onInvalid = (event) => {
    handleNoshiEvent(this, event);
  };

  /** @param {Event} event */
  #onOptionsChange = (event) => {
    const detail = /** @type {CustomEvent} */ (event).detail;
    if (detail?.formId === this.dataset.formId) this.#render();
  };

  /** @param {Event} event */
  #onQuantityChange = (event) => {
    const target = /** @type {Element | null} */ (event.target instanceof Element ? event.target : null);
    // 数量の入力欄（このフォームのもの）の変更だけを拾う
    if (event.type === ThemeEvents.quantitySelectorUpdate) {
      if (target && this.form && !this.form.contains(target)) return;
    } else if (!(target instanceof HTMLInputElement) || target.name !== 'quantity') {
      return;
    }
    // 入力欄の値はイベントの時点で更新済みなので、すぐに計算し直す
    this.#render();
  };

  /** @param {Event} event */
  #onProductSelect = async (event) => {
    const promise = /** @type {any} */ (event).promise;
    if (promise) {
      try {
        await promise;
      } catch {
        return;
      }
    }
    // Horizon の商品フォームが同じ Promise の後で hidden の id を更新するため、次のタスクで読む
    setTimeout(() => this.#render(), 0);
  };

  /** @param {Event} event */
  #onCartUpdate = async (event) => {
    const promise = /** @type {any} */ (event).promise;
    try {
      const result = promise ? await promise : null;
      const items = result?.detail?.items;
      if (Array.isArray(items)) this.#applyCartItems(items);
      else await this.#refreshCartState();
    } catch {
      // 追加に失敗した場合もカートの状態を読み直す
      await this.#refreshCartState();
    }
  };

  /* ---------------------------------------------------------------- カートの状態 */

  async #refreshCartState() {
    try {
      const cart = await fetch(`${Theme.routes.cart_url}.js`, { headers: { Accept: 'application/json' } }).then((res) =>
        res.json()
      );
      this.#applyCartItems(cart.items ?? []);
    } catch (error) {
      console.error(error);
    }
  }

  /** @param {{ product_id: number }[]} items */
  #applyCartItems(items) {
    const productIds = new Set(items.map((item) => String(item.product_id)));
    this.inkpadInCart = Boolean(this.dataset.inkpadProductId && productIds.has(this.dataset.inkpadProductId));
    this.giftInCart = Boolean(this.dataset.giftProductId && productIds.has(this.dataset.giftProductId));

    // 追加済みなら選択欄を隠し、選択を解除する（重ねて追加しない）
    const inkpadOptions = this.querySelector('[data-inkpad-options]');
    const inkpadNote = this.querySelector('[data-inkpad-in-cart]');
    if (inkpadOptions instanceof HTMLElement) inkpadOptions.hidden = this.inkpadInCart;
    if (inkpadNote instanceof HTMLElement) inkpadNote.hidden = !this.inkpadInCart;
    if (this.inkpadInCart) {
      const none = /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="inkpad"][value=""]'));
      if (none) none.checked = true;
    }

    const giftOption = this.querySelector('[data-gift-option]');
    const giftNote = this.querySelector('[data-gift-in-cart]');
    if (giftOption instanceof HTMLElement) giftOption.hidden = this.giftInCart;
    if (giftNote instanceof HTMLElement) giftNote.hidden = !this.giftInCart;
    if (this.giftInCart) {
      const gift = this.#giftBox();
      if (gift) gift.checked = false;
    }

    this.#syncGiftFields();
    this.#render();
  }

  /* ---------------------------------------------------------------- ギフト包装・熨斗 */

  /**
   * ギフト包装・熨斗の入力欄の表示と、入力チェックの対象を切り替える。
   * 熨斗の欄（表書き・名入れ・のしの掛け方）の切り替えと入力チェックは hl-engraving.js（カートと共通）
   */
  #syncGiftFields() {
    const giftOn = Boolean(this.#giftBox()?.checked) && !this.giftInCart;
    this.#toggle('[data-gift-fields]', giftOn);
    syncNoshiFields(this, giftOn);
  }

  /* ---------------------------------------------------------------- 合計 */

  #render() {
    const variantId = /** @type {HTMLInputElement | null} */ (this.form?.querySelector('input[name="id"]'))?.value ?? '';
    const unitPrice = this.variantPrices[variantId] ?? 0;
    const quantity = this.form ? readQuantity(this.form) : 1;

    const engraving = /** @type {any} */ (
      document.querySelector(`hl-engraving-form[data-form-id="${this.dataset.formId}"]`)
    );
    const caseUnit = typeof engraving?.getCaseUnitTotal === 'function' ? engraving.getCaseUnitTotal() : 0;
    /** @type {{ price: number, comparePrice?: number }[]} */
    const cases = typeof engraving?.getSelectedCases === 'function' ? engraving.getSelectedCases() : [];
    const caseCount = cases.length;

    const inkpad = this.#selectedInkpad();
    const gift = this.#selectedGift();

    const base = unitPrice * quantity;
    const caseTotal = caseUnit * quantity;
    const inkpadTotal = inkpad ? inkpad.price : 0;
    const giftTotal = gift ? gift.price : 0;
    const total = base + caseTotal + inkpadTotal + giftTotal;

    // セール中なら、商品代に通常価格（取り消し線）を添え、通常価格との差額を出す（決定事項33）
    const unitCompare = this.variantComparePrices[variantId] ?? 0;
    const unitRegular = unitCompare > unitPrice ? unitCompare : 0;
    const saving =
      (unitRegular ? (unitRegular - unitPrice) * quantity : 0) +
      cases.reduce((sum, item) => sum + savingOf(item), 0) * quantity +
      savingOf(inkpad) +
      savingOf(gift);

    const quantityLabel = this.querySelector('[data-quantity-label]');
    if (quantityLabel) quantityLabel.textContent = quantity > 1 ? `（${this.#money(unitPrice)} × ${quantity}）` : '';

    this.#setAmount('base', base, true, undefined, unitRegular * quantity);
    this.#setAmount('case', caseTotal, caseCount > 0, quantity > 1 ? `${caseCount}点 × ${quantity}` : `${caseCount}点`);
    this.#setAmount('inkpad', inkpadTotal, Boolean(inkpad));
    this.#setAmount('gift', giftTotal, Boolean(gift));
    this.#setAmount('total', total, true);

    // 追従カートバー（snippets/hl-sticky-total.liquid）にも同じ合計を出す（決定事項37）
    const formId = this.dataset.formId ?? '';
    lastTotals.set(formId, this.#money(total));
    document.dispatchEvent(new CustomEvent(TOTAL_CHANGE_EVENT, { detail: { formId } }));

    const saleNote = this.querySelector('[data-sale-note]');
    if (saleNote instanceof HTMLElement) saleNote.hidden = saving <= 0;
    const savingCell = this.querySelector('[data-sale-saving]');
    if (savingCell) savingCell.textContent = this.#money(saving);
  }

  /**
   * @param {string} key
   * @param {number} amount
   * @param {boolean} visible
   * @param {string} [note]
   * @param {number} [regular] セール中の通常価格（取り消し線で添える。セールでなければ 0 または省略）
   */
  #setAmount(key, amount, visible, note, regular = 0) {
    const row = this.querySelector(`[data-row="${key}"]`);
    if (row instanceof HTMLElement) row.hidden = !visible;
    const cell = this.querySelector(`[data-amount="${key}"]`);
    if (!cell) return;
    const text = key === 'gift' && amount === 0 ? '無料' : this.#money(amount);
    const label = note ? `${text}（${note}）` : text;
    if (regular > amount) {
      cell.replaceChildren(salePrice(this.#money(regular), label));
    } else {
      cell.textContent = label;
    }
  }

  /** @param {number} amount */
  #money(amount) {
    return formatMoney(amount, this.dataset.moneyFormat || '{{amount}}', this.dataset.currency || 'JPY');
  }

  /* ---------------------------------------------------------------- カート追加（hl-cart-add.js の provider） */

  /** 朱肉・ギフト包装は数量にかかわらず1つ。追加済みなら送らない */
  #getExtraItems = () => {
    /** @type {import('./hl-cart-add.js').CartItem[]} */
    const items = [];
    const inkpad = this.#selectedInkpad();
    if (inkpad) items.push({ id: inkpad.id, quantity: 1, properties: { _hl_addon: 'inkpad' } });

    const gift = this.#selectedGift();
    if (gift) {
      items.push({ id: gift.id, quantity: 1, properties: { _hl_addon: 'gift', ...readNoshiProperties(this) } });
    }
    return items;
  };

  /** @param {string} message */
  #onCartError = (message) => {
    const element = this.querySelector('[data-submit-error]');
    if (!(element instanceof HTMLElement)) return false;
    element.textContent = message;
    element.hidden = false;
    return true;
  };

  /* ---------------------------------------------------------------- 共通 */

  /** @returns {{ id: number, price: number, comparePrice: number } | null} */
  #selectedInkpad() {
    if (this.inkpadInCart) return null;
    const radio = /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="inkpad"]:checked'));
    if (!radio || radio.value === '') return null;
    return {
      id: Number(radio.value),
      price: Number(radio.dataset.price) || 0,
      comparePrice: Number(radio.dataset.comparePrice) || 0,
    };
  }

  /** @returns {{ id: number, price: number, comparePrice: number } | null} */
  #selectedGift() {
    if (this.giftInCart) return null;
    const box = this.#giftBox();
    if (!box?.checked) return null;
    return { id: Number(box.value), price: Number(box.dataset.price) || 0, comparePrice: Number(box.dataset.comparePrice) || 0 };
  }

  #giftBox() {
    return /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="gift"]'));
  }

  /** @param {string} selector @param {boolean} show */
  #toggle(selector, show) {
    const element = this.querySelector(selector);
    if (element instanceof HTMLElement) element.hidden = !show;
  }

  /** @param {string} selector */
  #readJson(selector) {
    try {
      return JSON.parse(this.querySelector(selector)?.textContent || '{}');
    } catch {
      return {};
    }
  }
}

if (!customElements.get('hl-addon-picker')) {
  customElements.define('hl-addon-picker', HlAddonPicker);
}

/**
 * 追従カートバーの「合計の目安（税込）」（snippets/hl-sticky-total.liquid。決定事項37）
 *
 * 合計欄（hl-addon-picker）が計算した合計を、同じ商品フォームのものだけ受け取って表示する。
 * 追従カートバーはバリエーションを変えるたびにサーバーの HTML で置き換わり（assets/sticky-add-to-cart.js の morph）、
 * この要素も初期の状態（隠した状態・金額なし）に戻るため、置き換えの後に最後の合計を入れ直す。
 */
class HlStickyTotal extends HTMLElement {
  /** @type {AbortController | null} */
  #abortController = null;

  connectedCallback() {
    this.#abortController = new AbortController();
    const { signal } = this.#abortController;
    document.addEventListener(TOTAL_CHANGE_EVENT, this.#onTotalChange, { signal });
    this.closest('.shopify-section')?.addEventListener(StandardEvents.productSelect, this.#onProductSelect, { signal });
    this.#apply();
  }

  disconnectedCallback() {
    this.#abortController?.abort();
  }

  /** @param {Event} event */
  #onTotalChange = (event) => {
    if (/** @type {CustomEvent} */ (event).detail?.formId === this.dataset.formId) this.#apply();
  };

  /** バーの置き換え（同じ Promise の後に Horizon が行う）が終わってから入れ直す @param {Event} event */
  #onProductSelect = async (event) => {
    try {
      await /** @type {any} */ (event).promise;
    } catch {
      // 失敗した場合も、今の表示に入れ直しておく
    }
    setTimeout(() => this.#apply(), 0);
  };

  /** 最後の合計を表示する。まだなければ隠したまま（Horizon の単価の表示が残る） */
  #apply() {
    const text = lastTotals.get(this.dataset.formId ?? '');
    const amount = this.querySelector('[data-sticky-total]');
    if (!text || !amount) {
      this.hidden = true;
      return;
    }
    amount.textContent = text;
    this.hidden = false;
  }
}

if (!customElements.get('hl-sticky-total')) {
  customElements.define('hl-sticky-total', HlStickyTotal);
}
