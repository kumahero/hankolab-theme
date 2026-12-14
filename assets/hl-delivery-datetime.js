/**
 * hankolab: カートの「お届け希望日・時間帯」の指定欄（snippets/hl-delivery-datetime-picker.liquid）
 *
 * - 選んだ瞬間に /cart/update.js へ attributes[配送希望日]・attributes[配送希望時間帯] を保存する
 *   （規約: .claude/skills/shopify-cart-attributes/SKILL.md）
 * - 日付は日本時間で計算する。今日から「最短お届けまでの営業日数」より前、休業日の曜日・休業日（日付）、
 *   「指定できる期間」より先は選べない。選べない日付は理由と近い候補日を表示し、保存しない
 * - 日付指定で正しい日付が入っていないときは、購入手続きボタンを押しても進まない
 * - カートが描き直されても（assets/morph.js）、入力欄は data-skip-node-update で値を保つ。
 *   エラー表示などは MutationObserver で描き直しを検知して作り直す
 * - カートの HTML の中の <script> は描き直しで実行されないため、snippets/hl-cart-scripts.liquid から全ページで読み込む
 */

const DATE_KEY = '配送希望日';
const TIME_KEY = '配送希望時間帯';
const TIME_ZONE = 'Asia/Tokyo';
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
const SYNC_EVENT = 'hl:delivery-change';

// ---------------------------------------------------------------------------
// 日付（すべて「日本時間の暦日」を UTC の 0 時の Date で表して計算する）
// ---------------------------------------------------------------------------

/** 日本時間の今日 */
function todayInJapan() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day')));
}

/** 'YYYY-MM-DD' → Date（不正なら null） @param {string} value */
function parseIso(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return toIso(date) === value ? date : null; // 2026-02-30 などを弾く
}

/** @param {Date} date */
const toIso = (date) => date.toISOString().slice(0, 10);

/** @param {Date} date @param {number} days */
const addDays = (date, days) => new Date(date.getTime() + days * 86400000);

/** 画面用: 12月18日（金） @param {Date} date */
const formatJa = (date) => `${date.getUTCMonth() + 1}月${date.getUTCDate()}日（${WEEKDAYS[date.getUTCDay()]}）`;

/** 保存用: 2026-12-18（金）。先頭10文字で復元できる @param {Date} date */
const formatStored = (date) => `${toIso(date)}（${WEEKDAYS[date.getUTCDay()]}）`;

/**
 * 休業日（日付）の設定を読む。1行に1つ、「2026-12-29」または「2026-12-29〜2027-01-03」。# から後はメモ
 * @param {string} text
 */
function parseClosedDates(text) {
  const dates = new Set();
  for (const raw of (text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s*[〜~～]\s*(\d{4})[-/](\d{1,2})[-/](\d{1,2}))?$/.exec(line);
    if (!m) continue;
    const from = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    const to = m[4] ? new Date(Date.UTC(+m[4], +m[5] - 1, +m[6])) : from;
    for (let d = from, i = 0; d <= to && i < 366; d = addDays(d, 1), i++) dates.add(toIso(d));
  }
  return dates;
}

// ---------------------------------------------------------------------------
// 保存（1つずつ順番に送る。遅れて届いた古い値で上書きされないように）
// ---------------------------------------------------------------------------
let saveQueue = Promise.resolve();

/** @param {Record<string, string>} attributes */
function saveAttributes(attributes) {
  const root = window.Shopify?.routes?.root ?? '/';
  saveQueue = saveQueue
    .catch(() => {})
    .then(async () => {
      const res = await fetch(`${root}cart/update.js`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ attributes }),
      });
      if (!res.ok) throw new Error(`cart/update.js ${res.status}`);
      return res.json();
    });
  return saveQueue;
}

// ---------------------------------------------------------------------------
// 指定欄
// ---------------------------------------------------------------------------
class HlDeliveryDatetime extends HTMLElement {
  #abortController = new AbortController();
  /** @type {MutationObserver | null} */
  #observer = null;

  /** 今の選択 */
  #mode = 'asap';
  #date = '';
  #time = '';
  #error = '';
  #status = '';
  /** 最後に保存した値（hidden の欄と同じ） */
  #saved = { date: '', time: '' };

  // 設定（connectedCallback で読む）
  #closedWeekdays = new Set();
  #closedDates = new Set();
  /** @type {Date} */ #min = todayInJapan();
  /** @type {Date} */ #max = todayInJapan();

  connectedCallback() {
    const signal = this.#abortController.signal;
    this.#readSettings();

    // 初期値: 入力欄（サーバーの cart.attributes、または描き直し前の値）から
    this.#mode = this.querySelector('[data-hl-delivery-mode]:checked')?.value === 'date' ? 'date' : 'asap';
    this.#date = this.#dateInput?.value || '';
    this.#time = this.#timeSelect?.value || '';
    this.#saved = {
      date: this.querySelector('[data-hl-delivery-out="date"]')?.value || '',
      time: this.querySelector('[data-hl-delivery-out="time"]')?.value || '',
    };

    // 前に選んだ日付が、日がたって選べなくなっていたら（例: カートに入れたまま数日後に戻ってきた）
    if (this.#mode === 'date' && this.#date) {
      this.#error = this.#validate(this.#date);
      if (this.#error) {
        this.#error = `以前にお選びの日付はご指定いただけなくなりました。${this.#error}`;
        this.#openDetails();
        this.#save();
      }
    }

    this.addEventListener('change', this.#onChange, { signal });
    document.addEventListener(SYNC_EVENT, this.#onSync, { signal });

    // カートの描き直し（morph）で表示が戻ったら、今の状態で作り直す
    this.#observer = new MutationObserver(() => this.#render());
    this.#observer.observe(this, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'aria-invalid', 'value', 'min', 'max'] });

    this.#render();
  }

  disconnectedCallback() {
    this.#abortController.abort();
    this.#abortController = new AbortController();
    this.#observer?.disconnect();
  }

  get #dateInput() {
    return /** @type {HTMLInputElement | null} */ (this.querySelector('[data-hl-delivery-date]'));
  }

  get #timeSelect() {
    return /** @type {HTMLSelectElement | null} */ (this.querySelector('[data-hl-delivery-time]'));
  }

  #readSettings() {
    const lead = Math.max(0, Math.min(60, Number(this.dataset.leadDays) || 0));
    const maxDays = Math.max(1, Math.min(365, Number(this.dataset.maxDays) || 30));
    this.#closedWeekdays = new Set(
      (this.dataset.closedWeekdays || '').split(',').filter((v) => v !== '').map(Number),
    );
    this.#closedDates = parseClosedDates(this.dataset.closedDates || '');

    // 最短日: 今日から、休業日を除いて lead 営業日後（今日は数えない）
    const today = todayInJapan();
    let day = today;
    for (let count = 0, guard = 0; count < lead && guard < 400; guard++) {
      day = addDays(day, 1);
      if (this.#isBusinessDay(day)) count++;
    }
    // 指定できる最後の日。休業日が続いて最短日がそれより後になる場合は、最短日から2週間は選べるようにする
    this.#max = addDays(today, maxDays);
    if (this.#max < day) this.#max = addDays(day, 14);
    // 最短日そのものが選べない日（営業日数 0 で今日が休業日など）なら、次に選べる日へ
    this.#min = this.#nextSelectable(day) || day;
  }

  /** @param {Date} date */
  #isBusinessDay(date) {
    return !this.#closedWeekdays.has(date.getUTCDay()) && !this.#closedDates.has(toIso(date));
  }

  /** date 以降で最初に選べる日（期間内になければ null） @param {Date} date */
  #nextSelectable(date) {
    for (let d = date; d <= this.#max; d = addDays(d, 1)) {
      if (this.#isBusinessDay(d)) return d;
    }
    return null;
  }

  /** 選べない理由（選べるなら ''） @param {string} value */
  #validate(value) {
    if (!value) return 'お届け希望日を選んでください。';
    const date = parseIso(value);
    if (!date) return '日付の形式が正しくありません。カレンダーからお選びください。';

    const suggest = (from) => {
      const next = this.#nextSelectable(from < this.#min ? this.#min : from);
      return next ? `${formatJa(next)}以降でお選びください。` : '';
    };

    if (date < this.#min) {
      return `${formatJa(date)}はご指定いただけません。オーダーメイドのため、${formatJa(this.#min)}以降の日付をお選びください。`;
    }
    if (date > this.#max) {
      return `ご指定いただけるのは${formatJa(this.#max)}までです。`;
    }
    if (this.#closedWeekdays.has(date.getUTCDay())) {
      return `${WEEKDAYS[date.getUTCDay()]}曜日は休業日のため、ご指定いただけません。${suggest(addDays(date, 1))}`;
    }
    if (this.#closedDates.has(toIso(date))) {
      return `${formatJa(date)}は休業日のため、ご指定いただけません。${suggest(addDays(date, 1))}`;
    }
    return '';
  }

  /** 保存する値（日付指定で正しい日付がなければ日付は空 ＝ 指定なし） */
  #attributesToSave() {
    let date = '';
    if (this.#mode === 'date' && this.#date && !this.#validate(this.#date)) {
      date = formatStored(/** @type {Date} */ (parseIso(this.#date)));
    }
    return { date, time: this.#time };
  }

  /** @param {Event} event */
  #onChange = (event) => {
    const target = /** @type {HTMLElement} */ (event.target);

    if (target.matches('[data-hl-delivery-mode]')) {
      this.#mode = /** @type {HTMLInputElement} */ (target).value === 'date' ? 'date' : 'asap';
      this.#error = '';
      this.#render();
      if (this.#mode === 'date') {
        // 日付がまだなければ、選ぶまで保存しない（「最短」のまま注文に残る）
        if (!this.#date) {
          this.#dateInput?.focus();
          return;
        }
        this.#error = this.#validate(this.#date);
      }
      this.#save();
      return;
    }

    if (target.matches('[data-hl-delivery-date]')) {
      this.#date = /** @type {HTMLInputElement} */ (target).value;
      this.#error = this.#validate(this.#date);
      this.#save();
      return;
    }

    if (target.matches('[data-hl-delivery-time]')) {
      this.#time = /** @type {HTMLSelectElement} */ (target).value;
      this.#save();
    }
  };

  async #save() {
    const next = this.#attributesToSave();
    this.#render();
    if (next.date === this.#saved.date && next.time === this.#saved.time) return;

    const previous = this.#saved;
    this.#saved = next;
    this.#status = '保存しています…';
    this.#render();
    this.#broadcast();

    try {
      await saveAttributes({ [DATE_KEY]: next.date, [TIME_KEY]: next.time });
      if (this.#saved === next) this.#status = this.#savedMessage(next);
    } catch {
      if (this.#saved === next) {
        this.#saved = previous;
        this.#status = '保存できませんでした。通信状況をご確認のうえ、もう一度お選びください。';
      }
    }
    this.#render();
  }

  /** @param {{ date: string, time: string }} saved */
  #savedMessage(saved) {
    const date = saved.date ? formatJa(/** @type {Date} */ (parseIso(saved.date.slice(0, 10)))) : '最短でお届け';
    return `保存しました（${date}・${saved.time || '時間帯の指定なし'}）`;
  }

  /** ページとドロワーの両方にあるとき、もう一方にも同じ選択を反映する */
  #broadcast() {
    document.dispatchEvent(
      new CustomEvent(SYNC_EVENT, {
        detail: { source: this, mode: this.#mode, date: this.#date, time: this.#time, saved: this.#saved },
      }),
    );
  }

  /** @param {Event} event */
  #onSync = (event) => {
    const detail = /** @type {CustomEvent} */ (event).detail;
    if (!detail || detail.source === this) return;
    this.#mode = detail.mode;
    this.#date = detail.date;
    this.#time = detail.time;
    this.#saved = detail.saved;
    this.#error = this.#mode === 'date' && this.#date ? this.#validate(this.#date) : '';
    this.#status = '';
    this.#render();
  };

  #openDetails() {
    const details = /** @type {HTMLDetailsElement | null} */ (this.querySelector('[data-hl-delivery-details]'));
    if (details) details.open = true;
  }

  /** 購入手続きに進めない状態か（日付指定なのに、正しい日付がない） */
  blocksCheckout() {
    if (this.#mode !== 'date') return false;
    const reason = this.#validate(this.#date);
    if (!reason) return false;
    this.#error = reason;
    this.#openDetails();
    this.#render();
    this.#dateInput?.focus();
    return true;
  }

  /** 今の状態を画面に反映する（値が違うところだけ書き換える。MutationObserver からも呼ばれるため） */
  #render() {
    const set = (el, prop, value) => {
      if (el && el[prop] !== value) el[prop] = value;
    };

    // 選択の状態（描き直しで戻った場合に備えて入力欄にも反映する）
    for (const radio of /** @type {NodeListOf<HTMLInputElement>} */ (this.querySelectorAll('[data-hl-delivery-mode]'))) {
      set(radio, 'checked', radio.value === this.#mode);
    }
    const input = this.#dateInput;
    set(input, 'value', this.#date);
    set(input, 'min', toIso(this.#min));
    set(input, 'max', toIso(this.#max));
    set(this.#timeSelect, 'value', this.#time);

    set(this.querySelector('[data-hl-delivery-date-field]'), 'hidden', this.#mode !== 'date');

    // 月曜始まりで並べる（例: 土・日曜日）
    const closedNames = [1, 2, 3, 4, 5, 6, 0].filter((d) => this.#closedWeekdays.has(d)).map((d) => WEEKDAYS[d]).join('・');
    const hint = `${formatJa(this.#min)}から${formatJa(this.#max)}までの日付をお選びいただけます${
      closedNames ? `（${closedNames}曜日は休業日のため除きます）` : ''
    }。`;
    set(this.querySelector('[data-hl-delivery-hint]'), 'textContent', hint);

    const showError = this.#mode === 'date' && this.#error !== '';
    const error = this.querySelector('[data-hl-delivery-error]');
    set(error, 'textContent', showError ? this.#error : '');
    set(error, 'hidden', !showError);
    if (input) {
      const invalid = showError ? 'true' : 'false';
      if (input.getAttribute('aria-invalid') !== invalid) input.setAttribute('aria-invalid', invalid);
    }

    set(this.querySelector('[data-hl-delivery-status]'), 'textContent', this.#status);

    // 購入手続きボタンで一緒に送る値
    set(this.querySelector('[data-hl-delivery-out="date"]'), 'value', this.#saved.date);
    set(this.querySelector('[data-hl-delivery-out="time"]'), 'value', this.#saved.time);

    // ドロワーの「今の指定」
    const summaryDate = this.#saved.date
      ? formatJa(/** @type {Date} */ (parseIso(this.#saved.date.slice(0, 10))))
      : '最短でお届け';
    set(this.querySelector('[data-hl-delivery-summary]'), 'textContent', `${summaryDate}・${this.#saved.time || '時間帯の指定なし'}`);
  }
}

if (!customElements.get('hl-delivery-datetime')) {
  customElements.define('hl-delivery-datetime', HlDeliveryDatetime);
}

// 購入手続きボタン（form="cart-form" の name="checkout"）を押したとき、日付指定が完了していなければ止める。
// Shop Pay などの「すばやい購入ボタン」はフォームを送らないため止められない（その場合も、正しい日付しか保存していない）
document.addEventListener(
  'submit',
  (event) => {
    const submitter = /** @type {HTMLElement | null} */ (/** @type {SubmitEvent} */ (event).submitter);
    if (submitter?.getAttribute('name') !== 'checkout') return;
    const picker = /** @type {HlDeliveryDatetime | null} */ (
      submitter.closest('.cart__ctas')?.querySelector('hl-delivery-datetime') ?? null
    );
    if (picker?.blocksCheckout()) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  },
  { capture: true },
);
