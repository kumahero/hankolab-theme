/**
 * hankolab: カートでの彫刻内容・熨斗の修正（snippets/hl-engraving-edit.liquid）
 *
 * - 「彫刻内容を変更」「熨斗の内容を変更」で、<template> のダイアログを body の直下に複製して開く
 *   （カートの行は Horizon の #cart-form の中にあり、form を入れ子にできないため）
 * - 入力チェック・彫り方の制限・希望運気の排他選択は商品ページと共通（hl-engraving.js）
 * - 保存は /cart/change.js に { id: 行のキー, quantity: 今の数量, properties: 全項目 } を送る。
 *   properties は丸ごと置き換わるため、_hl_group などの非表示の項目も含め、今のカートの内容に上書きして送る
 * - 返ってきたセクションの HTML で、Horizon と同じ CartLinesUpdateEvent を通じてカートページ・ドロワーを描き直す
 */
import { CartLinesUpdateEvent, CartErrorEvent } from '@shopify/events';
import {
  removeSpaces,
  markTouched,
  engraveInput,
  validateEngraving,
  syncFortunes,
  handleStampChange,
  initStamp,
  syncNoshiFields,
  handleNoshiEvent,
  readNoshiProperties,
  NOSHI_KEYS,
  cartSectionIds,
} from './hl-engraving.js';

/** 保存後の結果を読み上げる領域（ページに1つ） */
function announce(message) {
  let region = document.getElementById('hl-edit-live');
  if (!region) {
    region = document.createElement('p');
    region.id = 'hl-edit-live';
    region.className = 'visually-hidden';
    region.setAttribute('role', 'status');
    region.setAttribute('aria-live', 'polite');
    document.body.append(region);
  }
  region.textContent = '';
  // 同じ文言でも読み上げられるよう、少し間をおいて入れる
  setTimeout(() => {
    if (region) region.textContent = message;
  }, 100);
}

const fetchJson = async (/** @type {string} */ url, /** @type {RequestInit} */ init = {}) => {
  const response = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers ?? {}) },
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, data };
};

class HlEngravingEdit extends HTMLElement {
  #abortController = new AbortController();

  /** @type {HTMLDialogElement | null} */
  #dialog = null;

  /** 開いているダイアログの後片付け（閉じる・body から外す・ボタンにフォーカスを戻す） */
  #finishDialog = () => {};

  connectedCallback() {
    // Horizon の描き直し（morph）で付け外しされることがあるため、接続のたびに作り直す
    this.#abortController = new AbortController();
    this.addEventListener('click', this.#onHostClick, { signal: this.#abortController.signal });
  }

  disconnectedCallback() {
    this.#abortController.abort();
    // 開いたまま行が描き直された場合（別タブの変更など）は、ダイアログだけ残るので閉じる
    if (this.#dialog && !this.#dialog.dataset.saving) this.#finishDialog();
  }

  /** @param {MouseEvent} event */
  #onHostClick = (event) => {
    const target = /** @type {Element} */ (event.target);
    if (target.closest('[data-open]')) this.open();
  };

  open() {
    const template = /** @type {HTMLTemplateElement | null} */ (this.querySelector('template[data-dialog-template]'));
    if (!template || this.#dialog) return;

    const fragment = /** @type {DocumentFragment} */ (template.content.cloneNode(true));
    const dialog = /** @type {HTMLDialogElement | null} */ (fragment.querySelector('dialog'));
    const form = /** @type {HTMLFormElement | null} */ (fragment.querySelector('form'));
    if (!dialog || !form) return;

    // 開いた時点の行の情報を持たせておく（保存中にカートが描き直されて、このボタンが消えてもよいように）
    dialog.dataset.lineKey = this.dataset.lineKey ?? '';
    dialog.dataset.kind = this.dataset.kind ?? '';
    dialog.dataset.context = this.dataset.context ?? '';
    dialog.dataset.group = this.dataset.group ?? '';

    document.body.append(dialog);
    this.#dialog = dialog;

    const { signal } = this.#abortController;
    const opener = /** @type {HTMLElement | null} */ (this.querySelector('[data-open]'));

    // 後片付けは close イベント（非同期）を待たずにその場で行う。すぐに開き直しても確実に開けるようにするため
    let finished = false;
    const finish = (/** @type {{ restoreFocus?: boolean }} */ { restoreFocus = true } = {}) => {
      if (finished) return;
      finished = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      if (this.#dialog === dialog) {
        this.#dialog = null;
        this.#finishDialog = () => {};
      }
      if (restoreFocus && opener?.isConnected) opener.focus();
    };
    this.#finishDialog = finish;

    dialog.addEventListener('click', (event) => {
      const target = /** @type {Element} */ (event.target);
      // 背景（ダイアログの外側）のタップ、または「閉じる」「キャンセル」で閉じる
      if (target === dialog || target.closest('[data-close]')) finish();
    });
    // Esc キーなど、ブラウザが閉じた場合
    dialog.addEventListener('close', () => finish());
    form.addEventListener('change', (event) => this.#onChange(form, event));
    form.addEventListener('input', (event) => this.#onInput(form, event));
    // invalid はバブリングしないためキャプチャで拾い、エラー表示に切り替える
    form.addEventListener('invalid', (event) => this.#onInvalid(form, event), { capture: true });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.#save(dialog, form, finish);
    });
    signal.addEventListener('abort', () => {
      if (!dialog.dataset.saving) finish({ restoreFocus: false });
    });

    // 横彫りの可否・運気の状態（最大3つで残りを無効化）・入力チェックを今の値に合わせる
    for (const stamp of this.#stamps(form)) initStamp(stamp);
    if (dialog.dataset.kind === 'gift') syncNoshiFields(form);

    dialog.showModal();
  }

  /** @param {HTMLFormElement} form @param {Event} event */
  #onChange(form, event) {
    const target = /** @type {HTMLInputElement} */ (event.target);
    const stamp = /** @type {HTMLElement | null} */ (target.closest('[data-stamp]'));
    if (stamp) handleStampChange(stamp, target);
    else handleNoshiEvent(form, event);
    this.#showError(form, '');
  }

  /** @param {HTMLFormElement} form @param {Event} event */
  #onInput(form, event) {
    const target = /** @type {HTMLInputElement} */ (event.target);
    const stamp = /** @type {HTMLElement | null} */ (target.closest('[data-stamp]'));
    if (stamp && target.dataset.role === 'engrave-text') validateEngraving(stamp);
    else handleNoshiEvent(form, event);
  }

  /** @param {HTMLFormElement} form @param {Event} event */
  #onInvalid(form, event) {
    const target = /** @type {HTMLInputElement} */ (event.target);
    const stamp = /** @type {HTMLElement | null} */ (target.closest('[data-stamp]'));
    markTouched(target);
    if (stamp && target.dataset.role === 'engrave-text') validateEngraving(stamp);
    else handleNoshiEvent(form, event);
  }

  /** 入力内容を properties の形にする @param {HTMLDialogElement} dialog @param {HTMLFormElement} form */
  #readValues(dialog, form) {
    if (dialog.dataset.kind === 'gift') return readNoshiProperties(form);

    /** @type {Record<string, string>} */
    const values = {};
    for (const [name, value] of new FormData(form).entries()) {
      const match = name.match(/^properties\[(.+)\]$/);
      if (match && typeof value === 'string' && value !== '') values[match[1]] = value;
    }
    return values;
  }

  /**
   * @param {HTMLDialogElement} dialog
   * @param {HTMLFormElement} form
   * @param {(options?: { restoreFocus?: boolean }) => void} finish ダイアログの後片付け
   */
  async #save(dialog, form, finish) {
    // Enter キーで送信された場合は change が来ないため、ここでも空白を除いてチェックし直す
    for (const stamp of this.#stamps(form)) {
      syncFortunes(stamp);
      const input = engraveInput(stamp);
      if (input) {
        input.value = removeSpaces(input.value);
        markTouched(input);
      }
      validateEngraving(stamp);
    }
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const saveButton = /** @type {HTMLButtonElement | null} */ (form.querySelector('[data-save]'));
    const saveLabel = saveButton?.textContent ?? '';
    const setBusy = (/** @type {boolean} */ busy) => {
      if (!saveButton) return;
      saveButton.disabled = busy;
      saveButton.setAttribute('aria-busy', String(busy));
      saveButton.textContent = busy ? '保存しています…' : saveLabel;
    };

    this.#showError(form, '');
    setBusy(true);
    dialog.dataset.saving = 'true';

    const lineKey = dialog.dataset.lineKey ?? '';
    const isGift = dialog.dataset.kind === 'gift';

    try {
      // 別のタブなどで変わっている場合に備え、今のカートの内容（数量・非表示の項目）を読み直す
      const { data: cart } = await fetchJson(`${Theme.routes.cart_url}.js`);
      const line = (cart.items ?? []).find((/** @type {any} */ item) => item.key === lineKey);
      if (!line) {
        this.#showError(form, 'カートの内容が変わったため保存できませんでした。ページを再読み込みしてから、もう一度お試しください。');
        return;
      }

      /** @type {Record<string, string>} */
      const properties = { ...(line.properties ?? {}) };
      // 熨斗を「なし」にしたときに表書きなどが残らないよう、熨斗の項目は一度すべて消してから入れ直す
      if (isGift) for (const key of NOSHI_KEYS) delete properties[key];
      Object.assign(properties, this.#readValues(dialog, form));
      for (const [key, value] of Object.entries(properties)) {
        if (value === null || value === undefined || value === '') delete properties[key];
      }

      const sections = cartSectionIds();
      const { ok, data: result } = await fetchJson(`${Theme.routes.cart_change_url}.js`, {
        method: 'POST',
        body: JSON.stringify({
          id: lineKey,
          quantity: line.quantity,
          properties,
          sections: sections.join(','),
          sections_url: window.location.pathname,
        }),
      });

      if (!ok || result.status || result.errors) {
        const message = result.description || result.message || '保存できませんでした。時間をおいて再度お試しください。';
        this.#showError(form, typeof message === 'string' ? message : '保存できませんでした。');
        document.dispatchEvent(
          new CartErrorEvent({ error: String(result.message || 'Cart change failed'), code: 'INVALID' })
        );
        return;
      }

      // Horizon のカート（ページ・ドロワー）・カートアイコンに変更を知らせ、返ってきた HTML で描き直してもらう
      const deferred = CartLinesUpdateEvent.createPromise();
      const eventTarget = this.isConnected ? this : document.body;
      eventTarget.dispatchEvent(
        new CartLinesUpdateEvent({
          action: 'update',
          context: 'cart',
          lines: [{ id: lineKey, quantity: line.quantity }],
          promise: deferred.promise,
        })
      );
      deferred.resolve({
        cart: CartLinesUpdateEvent.createCartFromAjaxResponse(result),
        detail: {
          sections: result.sections ?? undefined,
          items: result.items,
          itemCount: result.item_count,
          source: 'hl-engraving-edit',
          didError: false,
        },
      });

      delete dialog.dataset.saving;
      // 行のキーが変わりボタンも描き直されるため、フォーカスは #focusUpdatedButton で新しいボタンに戻す
      finish({ restoreFocus: false });
      announce(isGift ? '熨斗の内容を変更しました。' : '彫刻内容を変更しました。');
      this.#focusUpdatedButton(dialog);
    } catch (error) {
      console.error(error);
      this.#showError(form, '通信エラーのため保存できませんでした。時間をおいて再度お試しください。');
      document.dispatchEvent(
        new CartErrorEvent({
          error: error instanceof Error ? error.message : 'Network error during cart change',
          code: 'SERVICE_UNAVAILABLE',
        })
      );
    } finally {
      delete dialog.dataset.saving;
      if (dialog.isConnected) setBusy(false);
    }
  }

  /**
   * 保存すると行のキーが変わり、行が描き直される。描き直し後の同じ行のボタンにフォーカスを戻す。
   * 印鑑の行は _hl_group、ギフト包装の行は種類で探す。
   * @param {HTMLDialogElement} dialog
   */
  #focusUpdatedButton(dialog) {
    const { group, kind, context } = dialog.dataset;
    const selector =
      kind === 'seal' && group
        ? `hl-engraving-edit[data-context="${context}"][data-group="${CSS.escape(group)}"] [data-open]`
        : `hl-engraving-edit[data-context="${context}"][data-kind="${kind}"] [data-open]`;
    let tries = 0;
    const tick = () => {
      const button = /** @type {HTMLElement | null} */ (document.querySelector(selector));
      const host = button?.closest('hl-engraving-edit');
      if (button && host instanceof HTMLElement && host.dataset.lineKey !== dialog.dataset.lineKey) {
        button.focus();
        return;
      }
      // 描き直しは非同期のため、最大 3 秒まで待つ
      if (++tries < 60) setTimeout(tick, 50);
    };
    setTimeout(tick, 50);
  }

  /** @param {HTMLFormElement} form @param {string} message */
  #showError(form, message) {
    const element = form.querySelector('[data-submit-error]');
    if (!(element instanceof HTMLElement)) return;
    element.textContent = message;
    element.hidden = message === '';
  }

  /** @param {HTMLFormElement} form @returns {HTMLElement[]} */
  #stamps(form) {
    return Array.from(form.querySelectorAll('[data-stamp]'));
  }
}

if (!customElements.get('hl-engraving-edit')) {
  customElements.define('hl-engraving-edit', HlEngravingEdit);
}
