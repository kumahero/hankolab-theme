/**
 * hankolab: 彫刻内容・熨斗の入力チェックと組み合わせ制限（商品ページとカートで共通）
 *
 * 商品ページの入力フォーム（hl-engraving-form.js）・有料オプション（hl-addon-picker.js）と、
 * カートでの修正（hl-engraving-edit.js / hl-gift-wrap.js）が同じルールで動くよう、ここに集める。
 * 入力欄のマークアップも共通（snippets/hl-engraving-fields.liquid・snippets/hl-gift-fields.liquid）。
 *
 * 1本分の入力欄（data-stamp を持つ要素）を「stamp」と呼ぶ。
 */

/** 彫り方ごとの文字数と、横彫りを選べる彫り方（docs/plan.md 決定事項18） */
export const RULES = {
  jitsuin: { lengths: { フルネーム: [2, 8], 姓のみ: [1, 4] }, horizontal: [] },
  ginkouin: { lengths: { 姓のみ: [1, 4], 名のみ: [1, 4] }, horizontal: ['名のみ'] },
  mitomein: { lengths: { 姓のみ: [1, 4] }, horizontal: [] },
};

export const MAX_FORTUNES = 3;
export const OMAKASE = '職人におまかせ';
export const FORTUNE_SEPARATOR = '、';

/** 彫刻文字に使える文字: 漢字・ひらがな・カタカナ・英字（全角含む）と 々〆ヶー（snippets/hl-engraving-fields.liquid の pattern 属性と同じ文字にそろえる） */
export const ENGRAVE_PATTERN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-zＡ-Ｚａ-ｚ々〆ヶー]+$/u;
/** ふりがな: ひらがなと長音のみ */
export const KANA_PATTERN = /^[ぁ-ゖー]+$/u;
/** 氏名: 記号・数字・絵文字を除く（blocks/hl-engraving-form.liquid の pattern 属性と同じ文字にそろえる） */
export const NAME_PATTERN = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}A-Za-zＡ-Ｚａ-ｚ々〆ヶー・]+$/u;

/**
 * 漢字の直後に異体字セレクタ（字形を選ぶ目に見えない符号。IVS: U+E0100〜U+E01EF、SVS: U+FE00〜U+FE0F）が付いているか。
 * 変換で特定の字形を選ぶと付くことがある。上の PATTERN では通らないため、エラー文を出し分けて
 * 「想い・ご要望」への記入を案内する（docs/plan.md 決定事項36）。漢字の直後に限るのは、絵文字（❤️ など）と区別するため
 */
const VARIATION_SELECTOR_PATTERN = /\p{Script=Han}[\u{FE00}-\u{FE0F}\u{E0100}-\u{E01EF}]/u;
/** @param {string} value */
export const hasVariationSelector = (value) => VARIATION_SELECTOR_PATTERN.test(value);
/** 異体字セレクタ付きの字のエラー文（彫刻文字・氏名で共通） */
export const VARIATION_SELECTOR_MESSAGE =
  'この字形は入力できません。ふつうの字で入力し、旧字体・異体字のご希望は「想い・ご要望」にお書きください。';

/** @param {string} value */
export const removeSpaces = (value) => value.replace(/[\s　]/g, '');

/** カタカナをひらがなに変換する（ふりがな欄用） @param {string} value */
export const toHiragana = (value) => value.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));

/** 文字数（サロゲートペアも1文字として数える） @param {string} value */
export const charLength = (value) => Array.from(value).length;

/**
 * "15mm" / "13.5 mm" / "１５ｍｍ" などからサイズの数値を取り出す。
 * テーマエディタ・商品のオプションに全角の数字・小数点で入力されても同じサイズとして扱うため、先に半角にそろえる
 * （そろえないと数値が読めず、ケースの絞り込みでサイズ不明＝すべて表示になってしまう）
 * @param {string | undefined | null} value
 */
export const parseSize = (value) => {
  const halfWidth = String(value ?? '').replace(/[０-９．]/g, (char) =>
    String.fromCharCode(char.charCodeAt(0) - 0xfee0)
  );
  const size = parseFloat(halfWidth.replace(/[^\d.]/g, ''));
  return Number.isFinite(size) ? size : null;
};

/* ---------------------------------------------------------------- エラー表示 */

/** @param {HTMLElement} input */
export function markTouched(input) {
  input.dataset.touched = 'true';
}

/**
 * 制約検証のメッセージを設定し、触った後（または送信時）だけ画面に表示する。
 * エラー文の要素は aria-describedby のうち "-error" で終わる ID のもの。
 * @param {HTMLInputElement} input
 * @param {string} message
 */
export function setFieldError(input, message) {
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

/* ---------------------------------------------------------------- 彫刻文字・彫り方・縦横 */

/** @param {HTMLElement} stamp */
export function engraveInput(stamp) {
  return /** @type {HTMLInputElement | null} */ (stamp.querySelector('input[data-role="engrave-text"]'));
}

/** @param {HTMLElement} stamp */
export function currentStyle(stamp) {
  const checked = stamp.querySelector('input[data-role="style"]:checked');
  const hidden = stamp.querySelector('input[type="hidden"][data-role="style"]');
  return /** @type {HTMLInputElement | null} */ (checked ?? hidden)?.value ?? '';
}

/** @param {HTMLElement} stamp */
const ruleOf = (stamp) => RULES[/** @type {keyof typeof RULES} */ (stamp.dataset.stamp)];

/** 横彫りの可否を切り替える（横彫りは銀行印の「名のみ」だけ） @param {HTMLElement} stamp */
export function applyStyleRules(stamp) {
  const rule = ruleOf(stamp);
  if (!rule) return;
  const horizontalAllowed = rule.horizontal.includes(currentStyle(stamp));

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

/**
 * 彫刻文字のエラー文（問題なければ空文字）
 * @param {string} stampKey jitsuin / ginkouin / mitomein
 * @param {string} style 彫り方
 * @param {string} rawValue 入力値
 */
export function engravingError(stampKey, style, rawValue) {
  const rule = RULES[/** @type {keyof typeof RULES} */ (stampKey)];
  const value = removeSpaces(rawValue);
  const [min, max] = rule?.lengths[/** @type {keyof typeof rule.lengths} */ (style)] ?? [1, 8];
  const length = charLength(value);

  if (value === '') return '彫刻文字を入力してください。';
  if (hasVariationSelector(value)) return VARIATION_SELECTOR_MESSAGE;
  if (!ENGRAVE_PATTERN.test(value)) return '漢字・ひらがな・カタカナ・英字で入力してください（数字・記号・絵文字は使えません）。';
  if (length < min || length > max) return `「${style}」は${min}〜${max}文字で入力してください（現在${length}文字）。`;
  return '';
}

/** @param {HTMLElement} stamp */
export function validateEngraving(stamp) {
  const input = engraveInput(stamp);
  if (!input || !ruleOf(stamp)) return;
  setFieldError(input, engravingError(stamp.dataset.stamp ?? '', currentStyle(stamp), input.value));
}

/* ---------------------------------------------------------------- 希望運気 */

/** @param {HTMLElement} stamp */
const fortuneBoxes = (stamp) =>
  /** @type {HTMLInputElement[]} */ (Array.from(stamp.querySelectorAll('input[data-role="fortune"]')));

/** @param {HTMLElement} stamp */
const omakaseBox = (stamp) =>
  /** @type {HTMLInputElement | null} */ (stamp.querySelector('input[data-role="fortune-omakase"]'));

/**
 * 「職人におまかせ」とほかの運気は同時に選べない。何も選ばれていなければ「職人におまかせ」に戻す。
 * @param {HTMLElement} stamp
 * @param {HTMLInputElement} changed
 */
export function onFortuneChange(stamp, changed) {
  const omakase = omakaseBox(stamp);
  const boxes = fortuneBoxes(stamp);

  // 4つ目: 選べない選択肢（aria-disabled）が押されたら、選ばずに戻して理由を出す。
  // disabled にしないのは、タブキーで飛ばされず、キーボードやスクリーンリーダーでも選択肢と理由が分かるようにするため
  if (changed.dataset.role === 'fortune' && changed.checked && changed.getAttribute('aria-disabled') === 'true') {
    changed.checked = false;
    syncFortunes(stamp);
    const status = stamp.querySelector('[data-fortune-status]');
    if (status) status.textContent = `希望運気は${MAX_FORTUNES}つまでです。「${changed.value}」を選ぶ場合は、選択中のものを外してください。`;
    return;
  }

  if (changed.dataset.role === 'fortune-omakase') {
    if (changed.checked) for (const box of boxes) box.checked = false;
  } else if (changed.checked && omakase) {
    omakase.checked = false;
  }

  if (omakase && !omakase.checked && !boxes.some((box) => box.checked)) {
    omakase.checked = true;
  }

  syncFortunes(stamp);
}

/**
 * 最大3つ: 選択数に応じて残りを「選べない」状態（aria-disabled）にし、理由を表示して、hidden（送信用の値）に反映する。
 * disabled にしないのは、タブキーで飛ばされないようにするため（押された場合は onFortuneChange が戻す）
 * @param {HTMLElement} stamp
 */
export function syncFortunes(stamp) {
  const omakase = omakaseBox(stamp);
  const boxes = fortuneBoxes(stamp);
  const selected = boxes.filter((box) => box.checked).map((box) => box.value);
  const isFull = selected.length >= MAX_FORTUNES;

  for (const box of boxes) {
    box.disabled = false;
    if (isFull && !box.checked) box.setAttribute('aria-disabled', 'true');
    else box.removeAttribute('aria-disabled');
  }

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

/**
 * 1本分の入力欄で起きた change を、共通ルールで処理する（彫り方・縦横・彫刻文字・運気）。
 * 処理した場合は true。
 * @param {HTMLElement} stamp
 * @param {HTMLInputElement} target
 */
export function handleStampChange(stamp, target) {
  switch (target.dataset.role) {
    case 'engrave-text':
      target.value = removeSpaces(target.value);
      markTouched(target);
      validateEngraving(stamp);
      return true;
    case 'style':
      applyStyleRules(stamp);
      validateEngraving(stamp);
      return true;
    case 'direction':
      validateEngraving(stamp);
      return true;
    case 'fortune':
    case 'fortune-omakase':
      onFortuneChange(stamp, target);
      return true;
    default:
      return false;
  }
}

/** 表示直後・リセット後に、横彫りの可否・運気の状態・入力チェックを最新にする @param {HTMLElement} stamp */
export function initStamp(stamp) {
  applyStyleRules(stamp);
  syncFortunes(stamp);
  validateEngraving(stamp);
}

/* ---------------------------------------------------------------- 熨斗 */

/** @param {ParentNode} root @param {string} role */
const checkedValue = (root, role) =>
  /** @type {HTMLInputElement | null} */ (root.querySelector(`input[data-role="${role}"]:checked`))?.value ?? '';

/** @param {ParentNode} root @param {string} selector @param {boolean} show */
const toggle = (root, selector, show) => {
  const element = root.querySelector(selector);
  if (element instanceof HTMLElement) element.hidden = !show;
};

/** @param {ParentNode} root */
const omoteSelect = (root) => /** @type {HTMLSelectElement | null} */ (root.querySelector('[data-role="omote"]'));

/** @param {ParentNode} root */
const omoteCustomInput = (root) =>
  /** @type {HTMLInputElement | null} */ (root.querySelector('[data-role="omote-custom"]'));

/** 表書き（自由入力）のエラー文 @param {string} rawValue */
export function omoteError(rawValue) {
  const value = rawValue.trim();
  if (value === '') return '表書きを入力してください。';
  if (/[<>{}]/.test(value)) return '記号（< > { }）は使えません。';
  return '';
}

/** @param {ParentNode} root */
export function validateOmoteCustom(root) {
  const input = omoteCustomInput(root);
  if (!input) return;
  setFieldError(input, input.disabled ? '' : omoteError(input.value));
}

/**
 * 熨斗の入力欄（snippets/hl-gift-fields.liquid）の表示と、入力チェックの対象を切り替える。
 * 非表示の入力欄は無効化し、送信時の入力チェックの対象から外す。
 * @param {ParentNode} root
 * @param {boolean} [enabled] ギフト包装そのものが選ばれているか
 */
export function syncNoshiFields(root, enabled = true) {
  const noshiOn = enabled && checkedValue(root, 'noshi') === 'あり';
  const omote = omoteSelect(root);
  const customOn = noshiOn && omote?.value === '__custom';

  toggle(root, '[data-noshi-fields]', noshiOn);
  toggle(root, '[data-omote-custom-field]', customOn);

  if (omote) omote.disabled = !noshiOn;
  const name = /** @type {HTMLInputElement | null} */ (root.querySelector('[data-role="noshi-name"]'));
  if (name) name.disabled = !noshiOn;
  const custom = omoteCustomInput(root);
  if (custom) custom.disabled = !customOn;
  validateOmoteCustom(root);
}

/**
 * 熨斗の入力欄で起きた change / input / invalid を処理する。処理した場合は true。
 * @param {ParentNode} root
 * @param {Event} event
 */
export function handleNoshiEvent(root, event) {
  const target = /** @type {HTMLInputElement} */ (event.target);
  const role = target.dataset.role;
  if (role === 'omote-custom') {
    if (event.type !== 'input') markTouched(target);
    validateOmoteCustom(root);
    return true;
  }
  if (event.type === 'change' && (role === 'noshi' || role === 'omote')) {
    syncNoshiFields(root);
    return true;
  }
  return false;
}

/** 熨斗の内容を、ギフト包装の行の properties の形で返す @param {ParentNode} root */
export function readNoshiProperties(root) {
  /** @type {Record<string, string>} */
  const properties = {};
  const noshi = checkedValue(root, 'noshi') || 'なし';
  properties['熨斗'] = noshi;
  if (noshi === 'あり') {
    const omote = omoteSelect(root);
    const omoteValue = omote?.value === '__custom' ? omoteCustomInput(root)?.value.trim() : omote?.value;
    const name = /** @type {HTMLInputElement | null} */ (root.querySelector('[data-role="noshi-name"]'))?.value.trim();
    if (omoteValue) properties['表書き'] = omoteValue;
    if (name) properties['名入れ'] = name;
    properties['のしの掛け方'] = checkedValue(root, 'noshi-type') || '内のし';
  }
  return properties;
}

/** ギフト包装の行で、熨斗の入力欄が持つキー（内容を変更するときは一度すべて消してから入れ直す） */
export const NOSHI_KEYS = ['熨斗', '表書き', '名入れ', 'のしの掛け方'];

/* ---------------------------------------------------------------- トップの「お祝いから選ぶ」 */

export const SCENES = ['birth', 'celebration', 'wedding'];
export const SCENE_STORAGE_KEY = 'hl:scene';

/**
 * シーン（?scene=xxx、なければ sessionStorage）に合わせて表書きの初期値を入れ、熨斗を「あり」にする。
 * 商品ページで保存したシーンを、カートページのギフト包装でも使う。
 * @param {ParentNode} root
 * @param {DOMStringMap} sceneMap data-scene-birth などを持つ要素の dataset
 * @param {{ readUrl?: boolean }} [options]
 */
export function applyScene(root, sceneMap, { readUrl = true } = {}) {
  let scene = readUrl ? new URLSearchParams(window.location.search).get('scene') ?? '' : '';
  try {
    if (SCENES.includes(scene)) sessionStorage.setItem(SCENE_STORAGE_KEY, scene);
    else scene = sessionStorage.getItem(SCENE_STORAGE_KEY) ?? '';
  } catch {
    // sessionStorage が使えない環境では URL のみで判定する
  }
  if (!SCENES.includes(scene)) return;

  const omoteValue = sceneMap[`scene${scene.charAt(0).toUpperCase()}${scene.slice(1)}`];
  const omote = omoteSelect(root);
  if (!omote || !omoteValue) return;

  const option = Array.from(omote.options).find((item) => item.value === omoteValue);
  if (option) {
    omote.value = omoteValue;
  } else {
    omote.value = '__custom';
    const custom = omoteCustomInput(root);
    if (custom) custom.value = omoteValue;
  }
  // 熨斗は「あり」を初期値にする（ギフト包装自体は有料のため、お客様の操作で選んでもらう）
  const noshiYes = /** @type {HTMLInputElement | null} */ (root.querySelector('input[data-role="noshi"][value="あり"]'));
  if (noshiYes) noshiYes.checked = true;
}

/* ---------------------------------------------------------------- カート */

/** カートを描いているセクション（カートページ・ドロワー）の ID */
export const cartSectionIds = () =>
  Array.from(
    new Set(
      Array.from(document.querySelectorAll('cart-items-component'))
        .map((element) => /** @type {HTMLElement} */ (element).dataset.sectionId)
        .filter(Boolean)
    )
  );

/** カートの変更結果を読み上げる領域（ページに1つ）に文言を入れる @param {string} message */
export function announce(message) {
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

/** JSON で送受信する（Cart Ajax API 用） */
export const fetchJson = async (/** @type {string} */ url, /** @type {RequestInit} */ init = {}) => {
  const response = await fetch(url, {
    ...init,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(init.headers ?? {}) },
  });
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, data };
};

