/**
 * hankolab: カートドロワー（右側のパネル）が開いている間は、追従カートバーを隠す（docs/plan.md 決定事項39）
 *
 * - ドロワーを開いたままスクロールすると、追従カートバーの右端（ボタン）がドロワーの下に半分隠れた状態で表示された。
 *   ドロワーが開いている間はバーの「カートに追加」は不要なため、バーごと隠し、閉じたら元に戻す。
 * - 最初は CSS（html:has(theme-drawer[open])）で隠したが、2026-12-08 の実機確認で隠れなかった（原因は未特定。
 *   :has() に対応していないブラウザや、古い CSS のまとめファイルが使われた可能性がある）。
 *   そこで CSS に頼らず、JS でバーの要素（sticky-add-to-cart）にインラインスタイルの display: none を付ける。
 *   インラインスタイル（!important）は、どの CSS よりも優先される。
 * - ドロワーの開閉は、theme-drawer の open 属性の変化で見張る。open は開くときに付き、閉じ始めた時点で外れる。
 *   ページを移動してドロワーが開いたまま戻る場合（Horizon が属性を直接付け、開いたイベントは出ない）も、属性で分かる。
 * - display: none なので、見えないボタンにタブキーで移ったり、押せたりもしない。
 * - Horizon 標準のファイル（sections/product-information.liquid・assets/sticky-add-to-cart.js）は変えない。
 *   読み込みは、追従カートバーに必ず入る snippets/hl-sticky-total.liquid から行う。
 */

/** このファイルが付けた印（ほかの理由で隠れている場合に、勝手に表示しないため） */
const MARK = 'hlHiddenByDrawer';

/** ドロワーが開いているかに合わせて、追従カートバーを隠す・戻す */
export function syncStickyBars() {
  const drawerOpen = document.querySelector('theme-drawer[open]') !== null;
  for (const bar of document.querySelectorAll('sticky-add-to-cart')) {
    if (!(bar instanceof HTMLElement)) continue;
    if (drawerOpen) {
      bar.style.setProperty('display', 'none', 'important');
      bar.dataset[MARK] = 'true';
    } else if (bar.dataset[MARK]) {
      bar.style.removeProperty('display');
      delete bar.dataset[MARK];
    }
  }
}

if (!(/** @type {any} */ (window).__hlStickyBarObserver)) {
  const observer = new MutationObserver((records) => {
    // open 属性は details などでも変わるため、theme-drawer の変化のときだけ合わせ直す
    if (records.some((record) => record.target instanceof Element && record.target.localName === 'theme-drawer')) {
      syncStickyBars();
    }
  });
  observer.observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
  /** @type {any} */ (window).__hlStickyBarObserver = observer;
  syncStickyBars();
}
