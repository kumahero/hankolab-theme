/**
 * hankolab: 有料オプション（朱肉・ギフト包装・熨斗）と合計金額のリアルタイム表示（blocks/hl-addon-picker.liquid）
 *
 * 合計（税込）=（印鑑本体 ＋ ケース）× 数量 ＋ 朱肉 ＋ ギフト包装
 * - 印鑑本体の価格: 選択中のバリエーション（Horizon の商品フォームの hidden id）
 * - ケース: 印鑑情報入力フォーム（hl-engraving-form）が選択内容を通知する
 * - 朱肉・ギフト包装: ご注文全体で1つ。すでにカートにあれば加算も追加もしない
 * 金額は最小通貨単位で計算し、表示はテーマの formatMoney（Liquid の money と同じ書式）を使う。
 */
import { StandardEvents } from '@shopify/events';
import { ThemeEvents } from '@theme/events';
import { formatMoney } from '@theme/money-formatting';
import { registerCartProvider, readQuantity } from './hl-cart-add.js';

const SCENES = ['birth', 'celebration', 'wedding'];
const SCENE_STORAGE_KEY = 'hl:scene';

class HlAddonPicker extends HTMLElement {
  /** @type {HTMLFormElement | null} */
  form = null;

  /** @type {Record<string, number>} */
  variantPrices = {};

  inkpadInCart = false;
  giftInCart = false;

  #abortController = new AbortController();

  /** @type {(() => void) | null} */
  #unregister = null;

  connectedCallback() {
    const formId = this.dataset.formId ?? '';
    this.form = /** @type {HTMLFormElement | null} */ (document.getElementById(formId));
    this.variantPrices = this.#readJson('script[data-variant-prices]');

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

    this.#applyScene();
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
    switch (target.dataset.role) {
      case 'gift':
      case 'noshi':
      case 'omote':
        this.#syncGiftFields();
        break;
      case 'omote-custom':
        target.dataset.touched = 'true';
        this.#validateOmoteCustom();
        break;
      default:
        break;
    }
    this.#render();
  };

  /** @param {Event} event */
  #onInput = (event) => {
    const target = /** @type {HTMLInputElement} */ (event.target);
    if (target.dataset.role === 'omote-custom') this.#validateOmoteCustom();
  };

  /** @param {Event} event */
  #onInvalid = (event) => {
    const target = /** @type {HTMLInputElement} */ (event.target);
    if (target.dataset.role !== 'omote-custom') return;
    target.dataset.touched = 'true';
    this.#validateOmoteCustom();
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

  /** ギフト包装・熨斗の入力欄の表示と、入力チェックの対象を切り替える */
  #syncGiftFields() {
    const giftOn = Boolean(this.#giftBox()?.checked) && !this.giftInCart;
    const noshiOn = giftOn && this.#checkedValue('noshi') === 'あり';
    const omote = /** @type {HTMLSelectElement | null} */ (this.querySelector('[data-role="omote"]'));
    const customOn = noshiOn && omote?.value === '__custom';

    this.#toggle('[data-gift-fields]', giftOn);
    this.#toggle('[data-noshi-fields]', noshiOn);
    this.#toggle('[data-omote-custom-field]', customOn);

    // 非表示の入力欄は無効化し、送信時の入力チェックの対象から外す
    if (omote) omote.disabled = !noshiOn;
    const noshiName = /** @type {HTMLInputElement | null} */ (this.querySelector('[data-role="noshi-name"]'));
    if (noshiName) noshiName.disabled = !noshiOn;
    const custom = this.#omoteCustomInput();
    if (custom) {
      custom.disabled = !customOn;
      this.#validateOmoteCustom();
    }
  }

  #validateOmoteCustom() {
    const input = this.#omoteCustomInput();
    if (!input) return;
    const value = input.value.trim();
    let message = '';
    if (!input.disabled && value === '') message = '表書きを入力してください。';
    else if (!input.disabled && /[<>{}]/.test(value)) message = '記号（< > { }）は使えません。';
    input.setCustomValidity(message);

    const show = message !== '' && input.dataset.touched === 'true';
    input.setAttribute('aria-invalid', show ? 'true' : 'false');
    const error = this.querySelector(`#${CSS.escape(input.id)}-error`);
    if (error instanceof HTMLElement) {
      error.textContent = show ? message : '';
      error.hidden = !show;
    }
  }

  /** トップの「お祝いから選ぶ」から来た場合、表書きの初期値をシーンに合わせる */
  #applyScene() {
    let scene = new URLSearchParams(window.location.search).get('scene') ?? '';
    try {
      if (SCENES.includes(scene)) sessionStorage.setItem(SCENE_STORAGE_KEY, scene);
      else scene = sessionStorage.getItem(SCENE_STORAGE_KEY) ?? '';
    } catch {
      // sessionStorage が使えない環境では URL のみで判定する
    }
    if (!SCENES.includes(scene)) return;

    const omoteValue = this.dataset[`scene${scene.charAt(0).toUpperCase()}${scene.slice(1)}`];
    const omote = /** @type {HTMLSelectElement | null} */ (this.querySelector('[data-role="omote"]'));
    if (!omote || !omoteValue) return;

    const option = Array.from(omote.options).find((item) => item.value === omoteValue);
    if (option) {
      omote.value = omoteValue;
    } else {
      omote.value = '__custom';
      const custom = this.#omoteCustomInput();
      if (custom) custom.value = omoteValue;
    }
    // 熨斗は「あり」を初期値にする（ギフト包装自体は有料のため、お客様の操作で選んでもらう）
    const noshiYes = /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="noshi"][value="あり"]'));
    if (noshiYes) noshiYes.checked = true;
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
    const caseCount = typeof engraving?.getSelectedCases === 'function' ? engraving.getSelectedCases().length : 0;

    const inkpad = this.#selectedInkpad();
    const gift = this.#selectedGift();

    const base = unitPrice * quantity;
    const caseTotal = caseUnit * quantity;
    const inkpadTotal = inkpad ? inkpad.price : 0;
    const giftTotal = gift ? gift.price : 0;
    const total = base + caseTotal + inkpadTotal + giftTotal;

    const quantityLabel = this.querySelector('[data-quantity-label]');
    if (quantityLabel) quantityLabel.textContent = quantity > 1 ? `（${this.#money(unitPrice)} × ${quantity}）` : '';

    this.#setAmount('base', base, true);
    this.#setAmount('case', caseTotal, caseCount > 0, quantity > 1 ? `${caseCount}点 × ${quantity}` : `${caseCount}点`);
    this.#setAmount('inkpad', inkpadTotal, Boolean(inkpad));
    this.#setAmount('gift', giftTotal, Boolean(gift));
    this.#setAmount('total', total, true);
  }

  /**
   * @param {string} key
   * @param {number} amount
   * @param {boolean} visible
   * @param {string} [note]
   */
  #setAmount(key, amount, visible, note) {
    const row = this.querySelector(`[data-row="${key}"]`);
    if (row instanceof HTMLElement) row.hidden = !visible;
    const cell = this.querySelector(`[data-amount="${key}"]`);
    if (!cell) return;
    const text = key === 'gift' && amount === 0 ? '無料' : this.#money(amount);
    cell.textContent = note ? `${text}（${note}）` : text;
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
      /** @type {Record<string, string>} */
      const properties = { _hl_addon: 'gift' };
      const noshi = this.#checkedValue('noshi') || 'なし';
      properties['熨斗'] = noshi;
      if (noshi === 'あり') {
        const omote = /** @type {HTMLSelectElement | null} */ (this.querySelector('[data-role="omote"]'));
        const omoteValue = omote?.value === '__custom' ? this.#omoteCustomInput()?.value.trim() : omote?.value;
        const name = /** @type {HTMLInputElement | null} */ (this.querySelector('[data-role="noshi-name"]'))?.value.trim();
        if (omoteValue) properties['表書き'] = omoteValue;
        if (name) properties['名入れ'] = name;
        properties['のしの掛け方'] = this.#checkedValue('noshi-type') || '内のし';
      }
      items.push({ id: gift.id, quantity: 1, properties });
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

  /** @returns {{ id: number, price: number } | null} */
  #selectedInkpad() {
    if (this.inkpadInCart) return null;
    const radio = /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="inkpad"]:checked'));
    if (!radio || radio.value === '') return null;
    return { id: Number(radio.value), price: Number(radio.dataset.price) || 0 };
  }

  /** @returns {{ id: number, price: number } | null} */
  #selectedGift() {
    if (this.giftInCart) return null;
    const box = this.#giftBox();
    if (!box?.checked) return null;
    return { id: Number(box.value), price: Number(box.dataset.price) || 0 };
  }

  #giftBox() {
    return /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="gift"]'));
  }

  #omoteCustomInput() {
    return /** @type {HTMLInputElement | null} */ (this.querySelector('[data-role="omote-custom"]'));
  }

  /** @param {string} role */
  #checkedValue(role) {
    return /** @type {HTMLInputElement | null} */ (this.querySelector(`input[data-role="${role}"]:checked`))?.value ?? '';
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
