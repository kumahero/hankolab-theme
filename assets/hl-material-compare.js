/**
 * hankolab: 素材比較表（blocks/hl-material-compare.liquid）の「選択中」の印の切り替え
 *
 * - 素材・サイズ（バリエーション）が選び直されたら、選択中のバリエーションを含む素材のカード・列に is-selected を付ける
 *   （3本セットは最大3つの素材に付く）
 * - 素材ごとのバリエーション ID は、素材のブロック（blocks/_hl-material-compare-item.liquid）が
 *   Liquid と同じ判定で data-variant-ids に出力している
 * - 選択中のバリエーションは、Horizon の商品フォームの hidden の id から読む
 * 読み取りだけで、商品フォーム・カート・Line Item Properties には触らない。
 */
import { StandardEvents } from '@shopify/events';

class HlMaterialCompare extends HTMLElement {
  #abortController = new AbortController();

  connectedCallback() {
    const { signal } = this.#abortController;
    // 比較表は商品情報のセクションの外（下の全幅のセクション）にも置けるため、document で受け取る
    document.addEventListener(StandardEvents.productSelect, this.#onProductSelect, { signal });
  }

  disconnectedCallback() {
    this.#abortController.abort();
  }

  /** @param {Event} event */
  #onProductSelect = async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    // 商品カード・クイック追加のバリエーション変更は、このページの商品ではないので無視する
    if (target?.closest('product-card, dialog')) return;

    const promise = /** @type {any} */ (event).promise;
    if (promise) {
      try {
        await promise;
      } catch {
        return;
      }
    }
    // Horizon の商品フォームが同じ Promise の後で hidden の id を更新するため、次のタスクで読む
    setTimeout(() => this.#update(), 0);
  };

  #update() {
    const cards = /** @type {NodeListOf<HTMLElement>} */ (this.querySelectorAll('[data-variant-ids]'));
    const variantId = this.#currentVariantId();
    if (!variantId) return;

    cards.forEach((card) => {
      const ids = (card.dataset.variantIds ?? '').split(',');
      card.classList.toggle('is-selected', ids.includes(variantId));
    });
  }

  /**
   * このページのメイン商品のフォーム（商品カード・クイック追加の中のフォームは除く）の、選択中のバリエーション ID
   * どの素材にも当たらないバリエーションなら、すべての印を外す（古い印を残さない）
   * @returns {string}
   */
  #currentVariantId() {
    const forms = document.querySelectorAll('form[id^="BuyButtons-ProductForm-"]');
    for (const form of forms) {
      if (form.closest('product-card, dialog')) continue;
      const input = /** @type {HTMLInputElement | null} */ (form.querySelector('input[name="id"]'));
      if (input?.value) return input.value;
    }
    return '';
  }
}

if (!customElements.get('hl-material-compare')) {
  customElements.define('hl-material-compare', HlMaterialCompare);
}
