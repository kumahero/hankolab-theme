#!/usr/bin/env node
/**
 * Klaviyo の Flow を API で自動作成するスクリプト（HANKOLAB）
 *
 * 作るもの（設計は klaviyo/flow-architecture.md）
 *   - メールテンプレート 8つ（klaviyo/emails/*.html を「コードで編集するテンプレート」として登録）
 *   - Flow 1: HL_01_カゴ落ちフォロー
 *   - Flow 2: HL_02_購入後フォロー_ライフイベント
 *   Flow もメールも **下書き（draft）** で作る。配信の開始は Klaviyo の管理画面で、確認してから手動で行う。
 *
 * 使い方
 *   node klaviyo/tools/setup-flows.mjs                 … 確認だけ（API は呼ばない）。送る予定の内容を klaviyo/flows/*.json に書き出す
 *   node klaviyo/tools/setup-flows.mjs --apply         … Klaviyo にテンプレートと Flow を作る
 *   node klaviyo/tools/setup-flows.mjs --export <id>   … 既存の Flow の定義を表示する（管理画面で作った Flow と見比べる用）
 *
 * 必要な環境変数（--apply / --export のとき）
 *   KLAVIYO_PRIVATE_API_KEY  … Klaviyo の Private API Key（スコープ: flows:write, templates:write, metrics:read）
 *                               コードやファイルには書かない。ターミナルで一時的に設定する
 *   KLAVIYO_FROM_EMAIL       … 差出人のメールアドレス（省略時はアカウントの既定値）
 *   KLAVIYO_REPLY_TO         … 返信先のメールアドレス（省略時はアカウントの既定値）
 *   KLAVIYO_FROM_LABEL       … 差出人名（省略時は「HANKOLAB 印鑑専門店」）
 *
 * 外部ライブラリは使わない（Node.js 18 以降の標準の fetch だけ）。
 */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EMAIL_DIR = join(ROOT, 'emails');
const OUT_DIR = join(ROOT, 'flows');

const API = 'https://a.klaviyo.com/api';
const REVISION = '2026-10-15';

// 送信時刻（Time Delay の「Delay until a specific time」）
const SEND_TIME = '10:00';
const TIMEZONE = 'Asia/Tokyo';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const EXPORT_ID = args.includes('--export') ? args[args.indexOf('--export') + 1] : null;
const KEY = process.env.KLAVIYO_PRIVATE_API_KEY;

// ---------------------------------------------------------------------------
// 商品名（分岐の判定に使う。docs/products-import.md と同じ表記）
// ---------------------------------------------------------------------------
const P = {
  jitsuin: '個人用 実印',
  ginkouin: '個人用 銀行印',
  mitomein: '個人用 認印',
  set3: '個人用 印鑑3本セット',
  gift: 'ギフト包装・熨斗',
};

// Klaviyo の Shopify 連携でのメトリクス名（候補を順に探す）
const METRICS = {
  startedCheckout: ['Started Checkout', 'Checkout Started'],
  placedOrder: ['Placed Order'],
  fulfilledOrder: ['Fulfilled Order'],
};

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const res = await fetch(path.startsWith('http') ? path : API + path, {
      method,
      headers: {
        Authorization: `Klaviyo-API-Key ${KEY}`,
        accept: 'application/vnd.api+json',
        'content-type': 'application/vnd.api+json',
        revision: REVISION,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get('retry-after') || 5);
      console.log(`  …回数制限のため ${wait} 秒待ちます`);
      await sleep(wait * 1000);
      continue;
    }
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const detail = json?.errors?.map((e) => `${e.title}: ${e.detail}${e.source?.pointer ? ` (${e.source.pointer})` : ''}`).join('\n    ');
      throw new Error(`${method} ${path} → ${res.status}\n    ${detail || text}`);
    }
    return json;
  }
  throw new Error(`${method} ${path} → 回数制限が続いたため中止しました`);
}

async function listAll(path) {
  const out = [];
  let url = path;
  while (url) {
    const page = await api('GET', url);
    out.push(...page.data);
    url = page.links?.next || null;
  }
  return out;
}

const q = (s) => encodeURIComponent(s);

async function findMetricIds() {
  const all = await listAll('/metrics');
  const ids = {};
  for (const [key, names] of Object.entries(METRICS)) {
    const hits = all.filter((m) => names.includes(m.attributes.name));
    const shopify = hits.find((m) => m.attributes.integration?.name === 'Shopify');
    const hit = shopify || hits[0];
    if (!hit) {
      throw new Error(`メトリクス「${names.join('／')}」が見つかりません。Shopify 連携でデータが届いているか確認してください。`);
    }
    ids[key] = hit.id;
    console.log(`  メトリクス ${hit.attributes.name} → ${hit.id}`);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// メール（HTML から件名・プレヘッダーを読む）
// ---------------------------------------------------------------------------
function readEmails() {
  const emails = {};
  for (const file of readdirSync(EMAIL_DIR).filter((f) => f.endsWith('.html')).sort()) {
    const html = readFileSync(join(EMAIL_DIR, file), 'utf8');
    const subject = html.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
    const preview = html.match(/プレヘッダー:\s*(.+)/)?.[1]?.trim();
    if (!subject || !preview) throw new Error(`${file}: 件名（<title>）かプレヘッダーのコメントが見つかりません`);
    const key = file.slice(0, 2); // "01"〜"08"
    emails[key] = { file, html, subject, preview, templateName: `HL_${basename(file, '.html')}` };
  }
  return emails;
}

async function ensureTemplates(emails) {
  const ids = {};
  for (const [key, e] of Object.entries(emails)) {
    const found = await api('GET', `/templates?filter=${q(`equals(name,"${e.templateName}")`)}`);
    if (found.data.length) {
      ids[key] = found.data[0].id;
      console.log(`  テンプレート ${e.templateName} → 既存の ${ids[key]} を使います`);
      continue;
    }
    const created = await api('POST', '/templates', {
      data: { type: 'template', attributes: { name: e.templateName, editor_type: 'CODE', html: e.html } },
    });
    ids[key] = created.data.id;
    console.log(`  テンプレート ${e.templateName} → 作成 ${ids[key]}`);
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Flow の定義を組み立てる
// ---------------------------------------------------------------------------
function builder() {
  const actions = [];
  let n = 0;
  const add = (type, data, links = { next: null }) => {
    const a = { temporary_id: `a${++n}`, type, links, data };
    actions.push(a);
    return a;
  };
  return { actions, add };
}

const delay = (value, unit, atTime = false) => ({
  unit,
  value,
  ...(atTime ? { delay_until_time: SEND_TIME, timezone: TIMEZONE } : {}),
});

const emailConsent = {
  type: 'profile-marketing-consent',
  consent: { channel: 'email', can_receive_marketing: true, consent_status: { subscription: 'any' } },
};

const countOf = (metricId, operator, value, timeframe, metricFilters) => ({
  type: 'profile-metric',
  metric_id: metricId,
  measurement: 'count',
  measurement_filter: { type: 'numeric', operator, value },
  timeframe_filter: timeframe,
  ...(metricFilters ? { metric_filters: metricFilters } : {}),
});
const SINCE_FLOW_START = { type: 'date', operator: 'flow-start' };
const ALL_TIME = { type: 'date', operator: 'alltime' };
const LAST_30_DAYS = { type: 'date', operator: 'in-the-last', unit: 'day', quantity: 30 };

function makeEmailFactory(emails, templateIds, sender) {
  return (key, name, { smartSending = true } = {}) => ({
    status: 'draft',
    message: {
      name,
      subject_line: emails[key].subject,
      preview_text: emails[key].preview,
      template_id: templateIds[key],
      from_email: sender.fromEmail,
      from_label: sender.fromLabel,
      reply_to_email: sender.replyTo,
      smart_sending_enabled: smartSending,
      transactional: false,
      add_tracking_params: true,
    },
  });
}

// Flow 1: カゴ落ちフォロー
function flowAbandonedCheckout(m, email) {
  const { actions, add } = builder();
  const e2a = add('send-email', email('02', 'Email 2A: 無料印影プレビュー＋欠け保証（10,000円以上）'));
  const e2b = add('send-email', email('04', 'Email 2B: 職人の手仕上げ＋人気ランキング（10,000円未満）'));
  const split = add(
    'trigger-split',
    {
      trigger_id: m.startedCheckout,
      trigger_type: 'metric',
      trigger_filter: {
        condition_groups: [
          { conditions: [{ type: 'metric-property', metric_id: m.startedCheckout, field: '$value', filter: { type: 'numeric', operator: 'greater-than-or-equal', value: 10000 } }] },
        ],
      },
    },
    { next_if_true: e2a.temporary_id, next_if_false: e2b.temporary_id },
  );
  const d2 = add('time-delay', delay(23, 'hours'), { next: split.temporary_id });
  const e1 = add('send-email', email('01', 'Email 1: カゴ落ちリマインド＋選び方ガイド'), { next: d2.temporary_id });
  const d1 = add('time-delay', delay(1, 'hours'), { next: e1.temporary_id });

  return {
    name: 'HL_01_カゴ落ちフォロー',
    definition: {
      triggers: [{ type: 'metric', id: m.startedCheckout, trigger_filter: null }],
      profile_filter: {
        condition_groups: [
          { conditions: [countOf(m.placedOrder, 'equals', 0, SINCE_FLOW_START)] },
          { conditions: [emailConsent] },
        ],
      },
      reentry_criteria: { duration: 7, unit: 'day' },
      actions: order(actions),
      entry_action_id: d1.temporary_id,
    },
  };
}

// Flow 2: 購入後フォロー＆ライフイベント
// Klaviyo の分岐は合流できないため、「14日で発送済み」と「未発送→7日待つ」の両方に
// Email 2 以降を同じ内容で作る（tail を2回呼ぶ）。
function flowPostPurchase(m, email) {
  const { actions, add } = builder();

  const tail = (label) => {
    const e3g = add('send-email', email('08', `Email 3G: 次のお祝いの贈り物${label}`));
    const e3a = add('send-email', email('07', `Email 3A: 法人印・銀行印${label}`));
    const e3b = add('send-email', email('06', `Email 3B: 実印${label}`));
    const hasJitsuin = add(
      'conditional-split',
      {
        profile_filter: {
          condition_groups: [
            {
              conditions: [
                countOf(m.placedOrder, 'greater-than-or-equal', 1, ALL_TIME, [
                  { property: 'Items', filter: { type: 'list', operator: 'contains-any', value: [P.jitsuin, P.set3] } },
                ]),
              ],
            },
          ],
        },
      },
      { next_if_true: e3a.temporary_id, next_if_false: e3b.temporary_id },
    );
    const isGift = add(
      'trigger-split',
      {
        trigger_id: m.placedOrder,
        trigger_type: 'metric',
        trigger_filter: {
          condition_groups: [
            { conditions: [{ type: 'metric-property', metric_id: m.placedOrder, field: 'Items', filter: { type: 'list', operator: 'contains', value: P.gift } }] },
          ],
        },
      },
      { next_if_true: e3g.temporary_id, next_if_false: hasJitsuin.temporary_id },
    );
    const noRecentOrder = add(
      'conditional-split',
      { profile_filter: { condition_groups: [{ conditions: [countOf(m.placedOrder, 'equals', 0, LAST_30_DAYS)] }] } },
      { next_if_true: isGift.temporary_id, next_if_false: null },
    );
    const d3 = add('time-delay', delay(166, 'days', true), { next: noRecentOrder.temporary_id });
    const e2 = add('send-email', email('03', `Email 2: 押し方・お手入れ＋ケース・朱肉${label}`), { next: d3.temporary_id });
    return e2;
  };

  const e2Shipped = tail('');
  const e2Late = tail('（未発送→7日後）');
  const d2b = add('time-delay', delay(7, 'days', true), { next: e2Late.temporary_id });
  const fulfilled = add(
    'conditional-split',
    { profile_filter: { condition_groups: [{ conditions: [countOf(m.fulfilledOrder, 'greater-than-or-equal', 1, SINCE_FLOW_START)] }] } },
    { next_if_true: e2Shipped.temporary_id, next_if_false: d2b.temporary_id },
  );
  const d2 = add('time-delay', delay(11, 'days', true), { next: fulfilled.temporary_id });
  const e1 = add('send-email', email('05', 'Email 1: 注文御礼＋制作スケジュール', { smartSending: false }), { next: d2.temporary_id });
  const d1 = add('time-delay', delay(3, 'days', true), { next: e1.temporary_id });

  return {
    name: 'HL_02_購入後フォロー_ライフイベント',
    definition: {
      triggers: [
        {
          type: 'metric',
          id: m.placedOrder,
          trigger_filter: {
            condition_groups: [
              // 同じグループの条件は「または」。印鑑本体を1つでも含む注文だけ対象にする
              {
                conditions: [P.jitsuin, P.ginkouin, P.mitomein, P.set3].map((name) => ({
                  type: 'metric-property',
                  metric_id: m.placedOrder,
                  field: 'Items',
                  filter: { type: 'list', operator: 'contains', value: name },
                })),
              },
            ],
          },
        },
      ],
      profile_filter: { condition_groups: [{ conditions: [emailConsent] }] },
      reentry_criteria: { duration: 0, unit: 'alltime' }, // 注文のたびに入る
      actions: order(actions),
      entry_action_id: d1.temporary_id,
    },
  };
}

// 読みやすさのため、actions を入口から順に並べ直す
function order(actions) {
  const byId = new Map(actions.map((a) => [a.temporary_id, a]));
  const pointed = new Set(actions.flatMap((a) => Object.values(a.links || {}).filter(Boolean)));
  const entry = actions.find((a) => !pointed.has(a.temporary_id));
  const out = [];
  const visit = (id) => {
    const a = byId.get(id);
    if (!a || out.includes(a)) return;
    out.push(a);
    for (const next of Object.values(a.links || {})) if (next) visit(next);
  };
  visit(entry.temporary_id);
  if (out.length !== actions.length) throw new Error('つながっていないアクションがあります');
  return out;
}

// ---------------------------------------------------------------------------
// 実行
// ---------------------------------------------------------------------------
async function main() {
  if ((APPLY || EXPORT_ID) && !KEY) {
    console.error('環境変数 KLAVIYO_PRIVATE_API_KEY を設定してください（例: PowerShell なら $env:KLAVIYO_PRIVATE_API_KEY = "pk_..."）');
    process.exit(1);
  }

  if (EXPORT_ID) {
    const res = await api('GET', `/flows/${EXPORT_ID}?additional-fields[flow]=definition`);
    console.log(JSON.stringify(res.data.attributes, null, 2));
    return;
  }

  const emails = readEmails();
  const sender = {
    fromEmail: process.env.KLAVIYO_FROM_EMAIL || null,
    fromLabel: process.env.KLAVIYO_FROM_LABEL || 'HANKOLAB 印鑑専門店',
    replyTo: process.env.KLAVIYO_REPLY_TO || null,
  };

  let metricIds;
  let templateIds;
  if (APPLY) {
    console.log('1. メトリクスを探しています');
    metricIds = await findMetricIds();
    console.log('2. メールテンプレートを登録しています');
    templateIds = await ensureTemplates(emails);
  } else {
    metricIds = Object.fromEntries(Object.keys(METRICS).map((k) => [k, `<METRIC:${METRICS[k][0]}>`]));
    templateIds = Object.fromEntries(Object.entries(emails).map(([k, e]) => [k, `<TEMPLATE:${e.templateName}>`]));
  }

  const email = makeEmailFactory(emails, templateIds, sender);
  const flows = [flowAbandonedCheckout(metricIds, email), flowPostPurchase(metricIds, email)];

  if (!APPLY) {
    mkdirSync(OUT_DIR, { recursive: true });
    flows.forEach((f, i) => {
      const path = join(OUT_DIR, `0${i + 1}_${f.name}.json`);
      writeFileSync(path, JSON.stringify({ data: { type: 'flow', attributes: f } }, null, 2) + '\n');
      const count = (t) => f.definition.actions.filter((a) => a.type === t).length;
      console.log(`${f.name}: メール ${count('send-email')}／待機 ${count('time-delay')}／分岐 ${count('trigger-split') + count('conditional-split')} → ${path}`);
    });
    console.log('\n確認だけ行いました（Klaviyo には送っていません）。作成するときは --apply を付けてください。');
    return;
  }

  console.log('3. Flow を作成しています（下書き）');
  for (const f of flows) {
    const existing = await api('GET', `/flows?filter=${q(`equals(name,"${f.name}")`)}`);
    if (existing.data.length) {
      console.log(`  ${f.name} → 同じ名前の Flow（${existing.data[0].id}）があるため作りません。作り直すときは管理画面で削除してから実行してください`);
      continue;
    }
    const created = await api('POST', '/flows', { data: { type: 'flow', attributes: f } });
    console.log(`  ${f.name} → 作成 ${created.data.id}（状態: ${created.data.attributes.status}）`);
    await sleep(1100); // Flow の作成は1秒に1回まで
  }
  console.log('\n完了しました。Klaviyo の Flows で内容を確認し、メールごとに「Live」にしてから Flow を公開してください。');
}

main().catch((err) => {
  console.error('\nエラー: ' + err.message);
  process.exit(1);
});
