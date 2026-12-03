/**
 * hankolab: カートでの彫刻内容・熨斗の修正（snippets/hl-engraving-edit.liquid）
 *
 * - 「彫刻内容を変更」「熨斗の内容を変更」で、<template> のダイアログを body の直下に複製して開く
 *   （カートの行は Horizon の #cart-form の中にあり、form を入れ子にできないため）
 * - 入力チェック・彫り方の制限・希望運気の排他選択は商品ページと共通（hl-engraving.js）
 * - 保存は /cart/change.js に { id: 行のキー, quantity: 今の数量, properties: 全項目 } を送る。
 *   properties は丸ごと置き換わるため、_hl_group などの非表示の項目も含め、今のカートの内容に上書きして送る
 * - 返ってきたセクションの HTML で、Horizon と同じ CartLinesUpdateEvent を通じてカートページ・ドロワーを描き直す
 * - 印鑑の行を削除・数量変更したら、同じ _hl_group のケースの行も削除・同じ数量にする（ファイル末尾の「ケースの連動」）
 */
import { CartLinesUpdateEvent, CartErrorEvent, StandardEvents } from '@shopify/events';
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

/* ---------------------------------------------------------------- ケースの連動 */

/*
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
 * - ケースの行だけを変えた場合は印鑑の行ではないので何もしない（ケースだけを削除・数量変更できる）。
 *   このファイルが発行したイベントにも反応しないので、連動が連鎖（無限ループ）することはない。
 */

const CASE_SYNC_SOURCE = 'hl-case-sync';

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
  if (cartEvent.action !== 'add') {
    for (const line of cartEvent.lines ?? []) {
      const group = sealGroupOf(lineKeyOf(line?.id));
      if (group && !groups.has(group)) groups.set(group, sealQuantityBefore(group));
    }
  }

  Promise.resolve(cartEvent.promise)
    .then((/** @type {any} */ result) => {
      rememberSealLines(result?.detail?.items);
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
  let removed = false;
  for (const [group, quantityBefore] of groups) {
    const sealQuantity = items
      .filter((item) => item.properties?._hl_group === group && !item.properties?._hl_addon)
      .reduce((sum, item) => sum + item.quantity, 0);
    // 印鑑の数量が変わっていなければ（彫刻内容の修正など）、ケースはお客様の選んだ数量のまま
    if (quantityBefore !== null && sealQuantity === quantityBefore) continue;
    for (const item of items) {
      if (item.properties?._hl_group !== group || item.properties?._hl_addon !== 'case') continue;
      if (item.quantity === sealQuantity) continue;
      updates[item.key] = sealQuantity;
      if (sealQuantity === 0) removed = true;
    }
  }
  const keys = Object.keys(updates);
  if (keys.length === 0) return;

  const sections = cartSectionIds();
  const { ok, data: result } = await fetchJson(`${Theme.routes.cart_update_url}.js`, {
    method: 'POST',
    body: JSON.stringify({ updates, sections: sections.join(','), sections_url: window.location.pathname }),
  });

  if (!ok || result.status || result.errors) {
    console.error('[hl-case-sync]', result);
    announce('印鑑ケースの数量を合わせられませんでした。ケースの数量をご確認ください。');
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

  announce(removed ? '印鑑と一緒に、印鑑ケースもカートから削除しました。' : '印鑑ケースの数量を、印鑑の数量に合わせました。');
}

// モジュールは1度しか実行されないため、カートページ・ドロワーどちらの変更も、ここ1か所で受け取る
document.addEventListener(StandardEvents.cartLinesUpdate, onCartLinesUpdate);
fetchJson(`${Theme.routes.cart_url}.js`)
  .then(({ data }) => {
    // 読み込みの間に届いた変更で覚えた内容があれば、そちらを優先する
    if (!sealLinesKnown) rememberSealLines(data.items);
  })
  .catch(() => {});
