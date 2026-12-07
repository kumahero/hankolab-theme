/**
 * hankolab: 印鑑情報入力フォーム（blocks/hl-engraving-form.liquid）
 *
 * - 氏名・ふりがなの入力チェックと、Line Item Properties 用の hidden 入力への反映
 * - 彫り方に応じた彫刻文字の自動入力・文字数チェック、横彫りの可否
 * - 希望運気: 最大3つ／「職人におまかせ」との排他選択
 * - ケース: 印鑑のサイズに合うものだけ表示。選んだ場合は hl-cart-add.js が印鑑とまとめてカートに追加する
 * - 入力内容の保存・復元: 戻る・再読み込みで消えないよう sessionStorage に保存し、カートに追加できたら消す（決定事項35）
 *
 * 入力チェックはブラウザ標準の制約検証（setCustomValidity）を使う。
 * 入力欄は form 属性で商品フォームに紐づいているため、未入力・不正があると
 * Horizon の「カートに追加」（追従バーを含む）は送信されない。
 */
import { StandardEvents } from '@shopify/events';
import { registerCartProvider } from '@theme/hl-cart-add';
import {
  KANA_PATTERN,
  NAME_PATTERN,
  hasVariationSelector,
  VARIATION_SELECTOR_MESSAGE,
  removeSpaces,
  toHiragana,
  charLength,
  parseSize,
  markTouched,
  setFieldError,
  engraveInput,
  currentStyle,
  applyStyleRules,
  validateEngraving,
  onFortuneChange,
  syncFortunes,
  initStamp,
} from '@theme/hl-engraving';

class HlEngravingForm extends HTMLElement {
  /** @type {HTMLFormElement | null} */
  form = null;

  /** @type {Record<string, string>} */
  variantSizes = {};

  #abortController = new AbortController();

  /** @type {(() => void) | null} */
  #unregister = null;

  connectedCallback() {
    this.form = /** @type {HTMLFormElement | null} */ (document.getElementById(this.dataset.formId ?? ''));
    this.variantSizes = this.#readVariantSizes();

    const { signal } = this.#abortController;
    this.addEventListener('input', this.#onInput, { signal });
    this.addEventListener('change', this.#onChange, { signal });
    // 上の処理（自動入力・運気の同期など）が終わってから保存するため、後に登録する
    this.addEventListener('input', this.#saveState, { signal });
    this.addEventListener('change', this.#saveState, { signal });
    // カートに追加できたら保存した内容を消す（ケースあり・なしのどちらの追加処理でも同じイベントが届く）
    document.addEventListener(StandardEvents.cartLinesUpdate, this.#onCartLinesUpdate, { signal });
    // invalid はバブリングしないためキャプチャで拾い、エラー表示に切り替える
    this.addEventListener('invalid', this.#onInvalid, { capture: true, signal });
    // 「カートに追加」が押されたら、ブラウザの入力チェックより先にチェックし直す（追従カートバー・Enter キーでの送信も
    // 内部ではボタンのクリックになる）。フォームの外のボタンもあるため document でキャプチャする
    document.addEventListener('click', this.#onSubmitClick, { capture: true, signal });
    this.#unregister = registerCartProvider(this.dataset.formId ?? '', {
      prepare: this.#prepare,
      getExtraItems: this.#getExtraItems,
      onError: this.#onCartError,
    });

    const section = this.closest('.shopify-section');
    section?.addEventListener(StandardEvents.productSelect, this.#onProductSelect, { signal });

    // 保存した入力内容を戻してから、表示・チェックの状態を入力内容に合わせる
    const restored = this.#restoreState();
    for (const stamp of this.#stamps()) initStamp(stamp);
    this.#syncNames();
    this.#updateCaseOptions();
    if (restored) this.#syncRestoredState();
  }

  disconnectedCallback() {
    this.#abortController.abort();
    this.#unregister?.();
  }

  /* ---------------------------------------------------------------- イベント */

  /** @param {Event} event */
  #onInput = (event) => {
    const target = /** @type {HTMLElement} */ (event.target);
    const role = target.dataset.role;

    if (role === 'name') {
      this.#syncNames();
      this.#validateName(/** @type {HTMLInputElement} */ (target));
      this.#autofillEngravings();
    } else if (role === 'engrave-text') {
      const stamp = this.#stampOf(target);
      if (!stamp) return;
      const input = /** @type {HTMLInputElement} */ (target);
      // 自分で書き換えたら自動入力をやめる（空にすると自動入力に戻る）
      stamp.dataset.edited = input.value.trim() === '' ? 'false' : 'true';
      validateEngraving(stamp);
    } else if (role === 'message') {
      this.#updateMessageCount(/** @type {HTMLTextAreaElement} */ (target));
    }
  };

  /** @param {Event} event */
  #onChange = (event) => {
    const target = /** @type {HTMLInputElement} */ (event.target);
    const role = target.dataset.role;
    const stamp = this.#stampOf(target);

    switch (role) {
      case 'name':
        this.#normalizeName(target);
        this.#syncNames();
        markTouched(target);
        this.#validateName(target);
        this.#autofillEngravings();
        break;
      case 'engrave-text':
        if (!stamp) return;
        target.value = removeSpaces(target.value);
        markTouched(target);
        validateEngraving(stamp);
        break;
      case 'style':
        if (!stamp) return;
        applyStyleRules(stamp);
        this.#autofillEngraving(stamp);
        validateEngraving(stamp);
        break;
      case 'direction':
        if (stamp) validateEngraving(stamp);
        break;
      case 'fortune':
      case 'fortune-omakase':
        if (stamp) onFortuneChange(stamp, target);
        break;
      case 'case':
        this.#notifyOptionsChange();
        break;
      case 'same-as-user':
        this.#togglePurchaser(!target.checked);
        break;
      default:
        break;
    }
  };

  /** @param {Event} event */
  #onInvalid = (event) => {
    const target = /** @type {HTMLInputElement} */ (event.target);
    markTouched(target);
    if (target.dataset.role === 'engrave-text') {
      const stamp = this.#stampOf(target);
      if (stamp) validateEngraving(stamp);
    } else if (target.dataset.role === 'name') {
      this.#validateName(target);
    }
  };

  /** バリエーション（サイズ）が変わったら、合うケースを選び直す @param {Event} event */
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
    setTimeout(() => this.#updateCaseOptions(), 0);
  };

  /* ---------------------------------------------------------------- 入力内容の保存・復元（決定事項35） */

  /**
   * 保存の対象にする入力欄と、そのキー（どの印鑑の・どの項目か）。
   * ラジオボタンは同じグループで同じキー（選んだ値を保存）、チェックボックスは値ごとのキー（オン・オフを保存）
   */
  #stateFields() {
    /** @type {{ key: string, element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement }[]} */
    const fields = [];
    for (const element of this.querySelectorAll('input, textarea, select')) {
      if (
        !(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement)
      ) {
        continue;
      }
      // hidden は入力欄から作り直すので保存しない
      if (element instanceof HTMLInputElement && element.type === 'hidden') continue;
      const stamp = this.#stampOf(element)?.dataset.stamp ?? '';
      const base = [stamp, element.dataset.role ?? '', element.name || element.id].join('|');
      const isCheckbox = element instanceof HTMLInputElement && element.type === 'checkbox';
      fields.push({ key: isCheckbox ? `${base}|${element.value}` : base, element });
    }
    return fields;
  }

  #saveState = () => {
    const storageKey = this.dataset.storageKey;
    if (!storageKey) return;

    /** @type {Record<string, string | boolean>} */
    const values = {};
    for (const { key, element } of this.#stateFields()) {
      if (element instanceof HTMLInputElement && element.type === 'radio') {
        if (element.checked) values[key] = element.value;
      } else if (element instanceof HTMLInputElement && element.type === 'checkbox') {
        values[key] = element.checked;
      } else {
        values[key] = element.value;
      }
    }
    // 彫刻文字を自分で書き換えたか（自動入力に戻さないための印）も残す
    /** @type {Record<string, string>} */
    const edited = {};
    for (const stamp of this.#stamps()) {
      if (stamp.dataset.edited) edited[stamp.dataset.stamp ?? ''] = stamp.dataset.edited;
    }

    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ values, edited }));
    } catch {
      // sessionStorage が使えない環境（プライベートブラウズの一部など）では保存しない
    }
  };

  /** 保存した入力内容を入力欄に戻す。戻した場合は true */
  #restoreState() {
    const storageKey = this.dataset.storageKey;
    if (!storageKey) return false;

    /** @type {{ values?: Record<string, string | boolean>, edited?: Record<string, string> } | null} */
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
    } catch {
      return false;
    }
    const values = saved?.values;
    if (!values || typeof values !== 'object') return false;

    for (const { key, element } of this.#stateFields()) {
      if (!Object.hasOwn(values, key)) continue;
      const value = values[key];
      if (element instanceof HTMLInputElement && element.type === 'radio') {
        // 選べない選択肢（在庫切れのケースなど）や、もうない選択肢には戻さない（初期の選択のまま）
        if (element.value === value && !element.disabled) element.checked = true;
      } else if (element instanceof HTMLInputElement && element.type === 'checkbox') {
        if (typeof value === 'boolean') element.checked = value;
      } else if (typeof value === 'string') {
        element.value = value;
      }
    }
    for (const stamp of this.#stamps()) {
      const edited = saved?.edited?.[stamp.dataset.stamp ?? ''];
      if (edited) stamp.dataset.edited = edited;
    }
    return true;
  }

  /** 戻した入力内容に合わせて、購入者の欄・文字数・合計の表示を整える */
  #syncRestoredState() {
    const sameAsUser = /** @type {HTMLInputElement | null} */ (this.querySelector('input[data-role="same-as-user"]'));
    if (sameAsUser) this.#togglePurchaser(!sameAsUser.checked);
    const message = this.querySelector('textarea[data-role="message"]');
    if (message instanceof HTMLTextAreaElement) this.#updateMessageCount(message);
    this.#notifyOptionsChange();
  }

  /** この商品フォームからのカート追加が成功したら、保存した内容を消す @param {Event} event */
  #onCartLinesUpdate = (event) => {
    const cartEvent = /** @type {any} */ (event);
    if (cartEvent.action !== 'add' || !this.dataset.storageKey || !this.form) return;
    // Horizon（product-form.js）も hl-cart-add.js も、商品フォームを囲む product-form-component（なければフォーム）から発行する。
    // 「フォームを含むか」で判定すると、body などから届いた別の追加（おすすめ商品のクイック追加など）でも消えてしまうため、一致で判定する
    const source = this.form.closest('product-form-component') ?? this.form;
    if (event.target !== source) return;

    Promise.resolve(cartEvent.promise)
      .then((/** @type {any} */ result) => {
        if (result?.detail?.didError) return;
        try {
          sessionStorage.removeItem(this.dataset.storageKey ?? '');
        } catch {
          // 消せなくても、タブを閉じれば sessionStorage は消える
        }
      })
      // 追加に失敗した場合は残す（入力し直さずに済むように）
      .catch(() => {});
  };

  /**
   * この商品フォームの送信ボタンが押されたら、入力内容をチェックし直す。
   * チェックは入力イベント（input・change）のたびに行っているが、イベントなしで値が変わると
   * （再読み込み・戻るでブラウザが入力内容を戻した場合など）古いチェック結果のまま送信できてしまうため。
   * クリックの既定の動作（ブラウザの入力チェック→送信）より前に、キャプチャで実行する
   * @param {MouseEvent} event
   */
  #onSubmitClick = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest('button, input');
    if (!(button instanceof HTMLButtonElement || button instanceof HTMLInputElement)) return;
    if (button.type !== 'submit' || !this.form || button.form !== this.form) return;
    this.#revalidate();
  };

  /** 彫刻文字（1本ずつ）と氏名・ふりがなを、今の値でチェックし直す */
  #revalidate() {
    for (const stamp of this.#stamps()) {
      syncFortunes(stamp);
      validateEngraving(stamp);
    }
    for (const input of this.querySelectorAll('input[data-role="name"]')) {
      if (input instanceof HTMLInputElement) this.#validateName(input);
    }
  }

  /* ---------------------------------------------------------------- カート追加（hl-cart-add.js の provider） */

  /** 送信直前に hidden 入力を最新にし、このカート追加用のグループ ID を入れる @param {import('./hl-cart-add.js').CartContext} ctx */
  #prepare = (ctx) => {
    // Enter キーで送信された場合は change が来ないため、彫刻文字の空白もここで除く
    this.#syncNames();
    for (const stamp of this.#stamps()) {
      syncFortunes(stamp);
      const input = engraveInput(stamp);
      if (input) input.value = removeSpaces(input.value);
    }
    const groupInput = this.#output('group');
    if (groupInput) groupInput.value = ctx.groupId;
    this.#showSubmitError('');
    this.#skipEmptyPropertiesOnce();
  };

  /** 選んだケースを、印鑑本体と同じ数量・同じグループ ID で追加する @param {import('./hl-cart-add.js').CartContext} ctx */
  #getExtraItems = (ctx) =>
    this.#selectedCases().map((item) => ({
      id: Number(item.variantId),
      quantity: ctx.quantity,
      properties: {
        対象の印鑑: item.size ? `${item.label}（${item.size}）` : item.label,
        _hl_group: ctx.groupId,
        _hl_addon: 'case',
      },
    }));

  /** 有料オプションのブロックがあればそちらでエラーを表示する @param {string} message */
  #onCartError = (message) => {
    if (document.querySelector(`hl-addon-picker[data-form-id="${this.dataset.formId}"]`)) return false;
    this.#showSubmitError(message);
    return true;
  };

  /* ---------------------------------------------------------------- 氏名 */

  /** @param {HTMLInputElement} input */
  #normalizeName(input) {
    let value = removeSpaces(input.value);
    if (input.dataset.part?.endsWith('_kana')) value = toHiragana(value);
    input.value = value;
  }

  /** @param {HTMLInputElement} input */
  #validateName(input) {
    if (input.disabled) return;
    const value = removeSpaces(input.value);
    const isKana = input.dataset.part?.endsWith('_kana');
    let message = '';

    if (value === '') {
      message = isKana ? 'ふりがなを入力してください。' : 'お名前を入力してください。';
    } else if (isKana && !KANA_PATTERN.test(toHiragana(value))) {
      message = 'ひらがなで入力してください。';
    } else if (!isKana && hasVariationSelector(value)) {
      message = VARIATION_SELECTOR_MESSAGE;
    } else if (!isKana && !NAME_PATTERN.test(value)) {
      message = '記号・数字・絵文字は使えません。';
    }

    setFieldError(input, message);
  }

  #syncNames() {
    for (const person of ['user', 'buyer']) {
      const get = (/** @type {string} */ part) =>
        removeSpaces(this.#nameInput(person, part)?.value ?? '');
      const nameOutput = this.#output(`${person}-name`);
      const kanaOutput = this.#output(`${person}-kana`);
      if (nameOutput) nameOutput.value = [get('sei'), get('mei')].filter(Boolean).join(' ');
      if (kanaOutput) kanaOutput.value = [toHiragana(get('sei_kana')), toHiragana(get('mei_kana'))].filter(Boolean).join(' ');
    }
  }

  /** @param {boolean} show */
  #togglePurchaser(show) {
    const wrapper = this.querySelector('[data-purchaser]');
    if (!(wrapper instanceof HTMLElement)) return;
    wrapper.hidden = !show;
    // 無効化した入力は送信もチェックもされない
    for (const input of wrapper.querySelectorAll('input')) {
      input.disabled = !show;
      if (!show) setFieldError(input, '');
    }
    if (show) this.querySelector('[data-person="buyer"][data-part="sei"]')?.focus();
  }

  /* ---------------------------------------------------------------- 彫刻文字 */

  #autofillEngravings() {
    for (const stamp of this.#stamps()) {
      this.#autofillEngraving(stamp);
      // エラー文は触った後だけ表示されるが、送信可否の判定は常に最新にしておく
      validateEngraving(stamp);
    }
  }

  /** 使用者のお名前と彫り方から彫刻文字を入れる（自分で書き換えた場合は触らない） @param {HTMLElement} stamp */
  #autofillEngraving(stamp) {
    if (stamp.dataset.edited === 'true') return;
    const input = engraveInput(stamp);
    if (!input) return;

    const sei = removeSpaces(this.#nameInput('user', 'sei')?.value ?? '');
    const mei = removeSpaces(this.#nameInput('user', 'mei')?.value ?? '');
    const style = currentStyle(stamp);

    if (style === 'フルネーム') input.value = sei + mei;
    else if (style === '名のみ') input.value = mei;
    else input.value = sei;
  }

  /* ----------------------------------------------------------------
   * 彫り方の制限・彫刻文字のチェック・希望運気の排他選択は hl-engraving.js（カートでの修正と共通）
   * ---------------------------------------------------------------- */

  /* ---------------------------------------------------------------- ケース */

  /** 印鑑のサイズに合うケースだけを表示する */
  #updateCaseOptions() {
    const variantId = /** @type {HTMLInputElement | null} */ (this.form?.querySelector('input[name="id"]'))?.value ?? '';
    const variantSize = parseSize(this.variantSizes[variantId]);

    for (const stamp of this.#stamps()) {
      const size = stamp.dataset.size ? parseSize(stamp.dataset.size) : variantSize;
      const options = /** @type {HTMLElement[]} */ (Array.from(stamp.querySelectorAll('[data-case-size]')));
      if (options.length === 0) continue;

      let visibleCount = 0;
      for (const option of options) {
        const caseSize = parseSize(option.dataset.caseSize);
        // サイズが分からない場合はすべて表示する
        const matches = size === null || caseSize === null || caseSize === size;
        option.hidden = !matches;
        const radio = option.querySelector('input');
        if (!matches && radio?.checked) {
          radio.checked = false;
          const none = /** @type {HTMLInputElement | null} */ (stamp.querySelector('input[data-role="case"][value=""]'));
          if (none) none.checked = true;
        }
        if (matches) visibleCount += 1;
      }

      const empty = stamp.querySelector('[data-case-empty]');
      if (empty instanceof HTMLElement) empty.hidden = visibleCount > 0;
    }

    // サイズ変更でケースが「なし」に戻ることがあるため、合計表示に知らせる
    this.#notifyOptionsChange();
  }

  /** @returns {{ variantId: string, label: string, size: string, name: string, price: number, comparePrice: number }[]} */
  #selectedCases() {
    return this.#stamps()
      .map((stamp) => {
        const radio = /** @type {HTMLInputElement | null} */ (stamp.querySelector('input[data-role="case"]:checked'));
        return {
          variantId: radio?.value ?? '',
          label: stamp.dataset.label ?? '',
          size: stamp.dataset.size ?? '',
          name: radio?.dataset.name ?? '',
          price: Number(radio?.dataset.price) || 0,
          // セールでなければ 0（合計欄の「通常価格より〇〇円お得」に使う）
          comparePrice: Number(radio?.dataset.comparePrice) || 0,
        };
      })
      .filter((item) => item.variantId !== '');
  }

  /** 選択中のケースの1セットあたりの合計金額（最小通貨単位）。有料オプションのブロックが合計表示に使う */
  getCaseUnitTotal() {
    return this.#selectedCases().reduce((sum, item) => sum + item.price, 0);
  }

  /** 選択中のケースの一覧 */
  getSelectedCases() {
    return this.#selectedCases();
  }

  #notifyOptionsChange() {
    this.dispatchEvent(new CustomEvent('hl:options-change', { bubbles: true, detail: { formId: this.dataset.formId } }));
  }

  /* ---------------------------------------------------------------- 共通 */

  /**
   * 空の任意項目（想い・ご要望など）がカートに「項目名: 空欄」で出ないよう、
   * 送信データの作成中だけ無効化する。入力チェックは送信イベントの前に済んでいる。
   */
  #skipEmptyPropertiesOnce() {
    const fields = /** @type {(HTMLInputElement | HTMLTextAreaElement)[]} */ (
      Array.from(this.querySelectorAll('input[name^="properties["], textarea[name^="properties["]'))
    ).filter((field) => !field.disabled && field.value.trim() === '' && field.type !== 'radio');

    for (const field of fields) field.disabled = true;
    // Horizon は同じ submit イベントの中で FormData を作るので、次のタスクで元に戻す
    setTimeout(() => {
      for (const field of fields) field.disabled = false;
    }, 0);
  }

  /** @param {HTMLTextAreaElement} textarea */
  #updateMessageCount(textarea) {
    const counter = this.querySelector('[data-message-count]');
    if (counter) counter.textContent = `${charLength(textarea.value)} / ${textarea.maxLength}文字`;
  }

  /** @param {string} message */
  #showSubmitError(message) {
    const element = this.querySelector('[data-submit-error]');
    if (!(element instanceof HTMLElement)) return;
    element.textContent = message;
    element.hidden = message === '';
  }

  #readVariantSizes() {
    const script = this.querySelector('script[data-seal-variant-sizes]');
    try {
      return JSON.parse(script?.textContent || '{}');
    } catch {
      return {};
    }
  }

  /** @returns {HTMLElement[]} */
  #stamps() {
    return Array.from(this.querySelectorAll('[data-stamp]'));
  }

  /** @param {Element} element */
  #stampOf(element) {
    return /** @type {HTMLElement | null} */ (element.closest('[data-stamp]'));
  }

  /** @param {string} person @param {string} part */
  #nameInput(person, part) {
    return /** @type {HTMLInputElement | null} */ (
      this.querySelector(`input[data-role="name"][data-person="${person}"][data-part="${part}"]`)
    );
  }

  /** @param {string} name */
  #output(name) {
    return /** @type {HTMLInputElement | null} */ (this.querySelector(`[data-output="${name}"]`));
  }
}

if (!customElements.get('hl-engraving-form')) {
  customElements.define('hl-engraving-form', HlEngravingForm);
}
