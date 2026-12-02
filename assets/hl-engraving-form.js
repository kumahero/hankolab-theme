/**
 * hankolab: 印鑑情報入力フォーム（blocks/hl-engraving-form.liquid）
 *
 * - 氏名・ふりがなの入力チェックと、Line Item Properties 用の hidden 入力への反映
 * - 彫り方に応じた彫刻文字の自動入力・文字数チェック、横彫りの可否
 * - 希望運気: 最大3つ／「職人におまかせ」との排他選択
 * - ケース: 印鑑のサイズに合うものだけ表示。選んだ場合は hl-cart-add.js が印鑑とまとめてカートに追加する
 *
 * 入力チェックはブラウザ標準の制約検証（setCustomValidity）を使う。
 * 入力欄は form 属性で商品フォームに紐づいているため、未入力・不正があると
 * Horizon の「カートに追加」（追従バーを含む）は送信されない。
 */
import { StandardEvents } from '@shopify/events';
import { registerCartProvider } from './hl-cart-add.js';

/** 彫り方ごとの文字数と、横彫りを選べる彫り方（docs/plan.md 決定事項18） */
const RULES = {
  jitsuin: { lengths: { フルネーム: [2, 8], 姓のみ: [1, 4] }, horizontal: [] },
  ginkouin: { lengths: { 姓のみ: [1, 4], 名のみ: [1, 4] }, horizontal: ['名のみ'] },
  mitomein: { lengths: { 姓のみ: [1, 4] }, horizontal: [] },
};

const MAX_FORTUNES = 3;
const OMAKASE = '職人におまかせ';
const FORTUNE_SEPARATOR = '、';

/** 彫刻文字に使える文字: 漢字・ひらがな・カタカナ・英字（全角含む）と 々〆ヶー */
const ENGRAVE_PATTERN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-zＡ-Ｚａ-ｚ々〆ヶー]+$/u;
/** ふりがな: ひらがなと長音のみ */
const KANA_PATTERN = /^[ぁ-ゖー]+$/u;
/** 氏名: 記号・数字・絵文字を除く */
const NAME_PATTERN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-zＡ-Ｚａ-ｚ々〆ヶー・]+$/u;

/** @param {string} value */
const removeSpaces = (value) => value.replace(/[\s　]/g, '');

/** カタカナをひらがなに変換する（ふりがな欄用） @param {string} value */
const toHiragana = (value) => value.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));

/** 文字数（サロゲートペアも1文字として数える） @param {string} value */
const charLength = (value) => Array.from(value).length;

/** "15mm" / "13.5 mm" などからサイズの数値を取り出す @param {string | undefined | null} value */
const parseSize = (value) => {
  const size = parseFloat(String(value ?? '').replace(/[^\d.]/g, ''));
  return Number.isFinite(size) ? size : null;
};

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
    // invalid はバブリングしないためキャプチャで拾い、エラー表示に切り替える
    this.addEventListener('invalid', this.#onInvalid, { capture: true, signal });
    this.#unregister = registerCartProvider(this.dataset.formId ?? '', {
      prepare: this.#prepare,
      getExtraItems: this.#getExtraItems,
      onError: this.#onCartError,
    });

    const section = this.closest('.shopify-section');
    section?.addEventListener(StandardEvents.productSelect, this.#onProductSelect, { signal });

    for (const stamp of this.#stamps()) {
      this.#applyStyleRules(stamp);
      this.#syncFortunes(stamp);
      this.#validateEngraving(stamp);
    }
    this.#syncNames();
    this.#updateCaseOptions();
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
      this.#validateEngraving(stamp);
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
        this.#markTouched(target);
        this.#validateName(target);
        this.#autofillEngravings();
        break;
      case 'engrave-text':
        if (!stamp) return;
        target.value = removeSpaces(target.value);
        this.#markTouched(target);
        this.#validateEngraving(stamp);
        break;
      case 'style':
        if (!stamp) return;
        this.#applyStyleRules(stamp);
        this.#autofillEngraving(stamp);
        this.#validateEngraving(stamp);
        break;
      case 'direction':
        if (stamp) this.#validateEngraving(stamp);
        break;
      case 'fortune':
      case 'fortune-omakase':
        if (stamp) this.#onFortuneChange(stamp, target);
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
    this.#markTouched(target);
    if (target.dataset.role === 'engrave-text') {
      const stamp = this.#stampOf(target);
      if (stamp) this.#validateEngraving(stamp);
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

  /* ---------------------------------------------------------------- カート追加（hl-cart-add.js の provider） */

  /** 送信直前に hidden 入力を最新にし、このカート追加用のグループ ID を入れる @param {import('./hl-cart-add.js').CartContext} ctx */
  #prepare = (ctx) => {
    // Enter キーで送信された場合は change が来ないため、彫刻文字の空白もここで除く
    this.#syncNames();
    for (const stamp of this.#stamps()) {
      this.#syncFortunes(stamp);
      const input = this.#engraveInput(stamp);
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
    } else if (!isKana && !NAME_PATTERN.test(value)) {
      message = '記号・数字・絵文字は使えません。';
    }

    this.#setError(input, message);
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
      if (!show) this.#setError(input, '');
    }
    if (show) this.querySelector('[data-person="buyer"][data-part="sei"]')?.focus();
  }

  /* ---------------------------------------------------------------- 彫刻文字 */

  /** @param {HTMLElement} stamp */
  #currentStyle(stamp) {
    const checked = stamp.querySelector('input[data-role="style"]:checked');
    const hidden = stamp.querySelector('input[type="hidden"][data-role="style"]');
    return /** @type {HTMLInputElement | null} */ (checked ?? hidden)?.value ?? '';
  }

  /** 横彫りの可否を切り替える @param {HTMLElement} stamp */
  #applyStyleRules(stamp) {
    const rule = RULES[/** @type {keyof typeof RULES} */ (stamp.dataset.stamp)];
    if (!rule) return;
    const style = this.#currentStyle(stamp);
    const horizontalAllowed = rule.horizontal.includes(style);

    const horizontal = /** @type {HTMLInputElement | null} */ (
      stamp.querySelector('input[data-role="direction"][value="横彫り"]')
    );
    const vertical = /** @type {HTMLInputElement | null} */ (
      stamp.querySelector('input[data-role="direction"][value="縦彫り"]')
    );
    if (horizontal && vertical) {
      horizontal.disabled = !horizontalAllowed;
      if (!horizontalAllowed && horizontal.checked) vertical.checked = true;
    }

    const hint = stamp.querySelector('[data-direction-hint]');
    if (hint instanceof HTMLElement) hint.hidden = horizontalAllowed;
  }

  #autofillEngravings() {
    for (const stamp of this.#stamps()) {
      this.#autofillEngraving(stamp);
      // エラー文は触った後だけ表示されるが、送信可否の判定は常に最新にしておく
      this.#validateEngraving(stamp);
    }
  }

  /** 使用者のお名前と彫り方から彫刻文字を入れる（自分で書き換えた場合は触らない） @param {HTMLElement} stamp */
  #autofillEngraving(stamp) {
    if (stamp.dataset.edited === 'true') return;
    const input = this.#engraveInput(stamp);
    if (!input) return;

    const sei = removeSpaces(this.#nameInput('user', 'sei')?.value ?? '');
    const mei = removeSpaces(this.#nameInput('user', 'mei')?.value ?? '');
    const style = this.#currentStyle(stamp);

    if (style === 'フルネーム') input.value = sei + mei;
    else if (style === '名のみ') input.value = mei;
    else input.value = sei;
  }

  /** @param {HTMLElement} stamp */
  #validateEngraving(stamp) {
    const input = this.#engraveInput(stamp);
    const rule = RULES[/** @type {keyof typeof RULES} */ (stamp.dataset.stamp)];
    if (!input || !rule) return;

    const value = removeSpaces(input.value);
    const style = this.#currentStyle(stamp);
    const [min, max] = rule.lengths[/** @type {keyof typeof rule.lengths} */ (style)] ?? [1, 8];
    const length = charLength(value);
    let message = '';

    if (value === '') {
      message = '彫刻文字を入力してください。';
    } else if (!ENGRAVE_PATTERN.test(value)) {
      message = '漢字・ひらがな・カタカナ・英字で入力してください（数字・記号・絵文字は使えません）。';
    } else if (length < min || length > max) {
      message = `「${style}」は${min}〜${max}文字で入力してください（現在${length}文字）。`;
    }

    this.#setError(input, message);
  }

  /* ---------------------------------------------------------------- 希望運気 */

  /**
   * 「職人におまかせ」とほかの運気は同時に選べない。最大3つ。
   * @param {HTMLElement} stamp
   * @param {HTMLInputElement} changed
   */
  #onFortuneChange(stamp, changed) {
    const omakase = this.#omakaseBox(stamp);
    const boxes = this.#fortuneBoxes(stamp);

    if (changed.dataset.role === 'fortune-omakase') {
      if (changed.checked) for (const box of boxes) box.checked = false;
    } else if (changed.checked && omakase) {
      omakase.checked = false;
    }

    // 何も選ばれていなければ「職人におまかせ」に戻す
    if (omakase && !omakase.checked && !boxes.some((box) => box.checked)) {
      omakase.checked = true;
    }

    this.#syncFortunes(stamp);
  }

  /** 選択数に応じて残りを無効化し、hidden に反映する @param {HTMLElement} stamp */
  #syncFortunes(stamp) {
    const omakase = this.#omakaseBox(stamp);
    const boxes = this.#fortuneBoxes(stamp);
    const selected = boxes.filter((box) => box.checked).map((box) => box.value);
    const isFull = selected.length >= MAX_FORTUNES;

    for (const box of boxes) box.disabled = isFull && !box.checked;

    const status = stamp.querySelector('[data-fortune-status]');
    if (status) {
      if (omakase?.checked) {
        status.textContent = '職人が名前やご用途に合わせてお選びします。';
      } else if (isFull) {
        status.textContent = `${MAX_FORTUNES}つ選択済みです。変更する場合は、選択中のものを外してください。`;
      } else {
        status.textContent = `${selected.length}つ選択中（あと${MAX_FORTUNES - selected.length}つ選べます）`;
      }
    }

    const output = /** @type {HTMLInputElement | null} */ (stamp.querySelector('[data-output="fortune"]'));
    if (output) output.value = omakase?.checked || selected.length === 0 ? OMAKASE : selected.join(FORTUNE_SEPARATOR);
  }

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

  /** @returns {{ variantId: string, label: string, size: string, name: string, price: number }[]} */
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

  /** @param {HTMLElement} input */
  #markTouched(input) {
    input.dataset.touched = 'true';
  }

  /**
   * 制約検証のメッセージを設定し、触った後（または送信時）だけ画面に表示する
   * @param {HTMLInputElement} input
   * @param {string} message
   */
  #setError(input, message) {
    input.setCustomValidity(message);
    const show = message !== '' && input.dataset.touched === 'true';
    input.setAttribute('aria-invalid', show ? 'true' : 'false');

    const errorId = input.getAttribute('aria-describedby')?.split(' ').find((id) => id.endsWith('-error'));
    const error = errorId ? document.getElementById(errorId) : null;
    if (error) {
      error.textContent = show ? message : '';
      error.hidden = !show;
    }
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

  /** @param {HTMLElement} stamp */
  #engraveInput(stamp) {
    return /** @type {HTMLInputElement | null} */ (stamp.querySelector('input[data-role="engrave-text"]'));
  }

  /** @param {HTMLElement} stamp */
  #fortuneBoxes(stamp) {
    return /** @type {HTMLInputElement[]} */ (Array.from(stamp.querySelectorAll('input[data-role="fortune"]')));
  }

  /** @param {HTMLElement} stamp */
  #omakaseBox(stamp) {
    return /** @type {HTMLInputElement | null} */ (stamp.querySelector('input[data-role="fortune-omakase"]'));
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
