# Klaviyo Flow 詳細設計書（HANKOLAB）

最終更新: 2026-12-14

Klaviyo の管理画面（Flows ＞ Create Flow ＞ Build your own）で、この表のとおりに設定すれば動く粒度で書いています。英語の項目名は管理画面の表記のままです。
設計のルールは [`.claude/skills/klaviyo-flow-architect/SKILL.md`](../.claude/skills/klaviyo-flow-architect/SKILL.md)、メールの HTML のルールは [`.claude/skills/klaviyo-html-email/SKILL.md`](../.claude/skills/klaviyo-html-email/SKILL.md) にあります。

---

## 0. 共通の前提

| 項目 | 設定 |
|---|---|
| 連携 | Klaviyo の Shopify 連携（`hankolab.myshopify.com`）。「Onsite Tracking」と「Sync data → Customers, Orders, Products」をオン |
| アカウントのタイムゾーン | `Asia/Tokyo`（Settings ＞ Account ＞ Organization） |
| 送信者 | 差出人名「HANKOLAB 印鑑専門店」、返信先はお問い合わせ窓口のアドレス（返信でそのまま相談を受けるため） |
| UTM | Settings ＞ UTM Tracking をオン（`utm_source=klaviyo`・`utm_medium=email`・`utm_campaign=フロー名`） |
| 金額 | Shopify の `$value` は **税込** の合計。境目の金額も税込で決めている |
| 商品名（分岐の判定に使う） | `個人用 実印`・`個人用 銀行印`・`個人用 認印`・`個人用 印鑑3本セット`・`印鑑ケース`・`高級練り朱肉`・`ギフト包装・熨斗`（[docs/products-import.md](../docs/products-import.md) と同じ） |
| ストアの条件 | ご注文確定後 **7〜14営業日以内に発送**／送料 全国一律 550円、**11,000円（税込）以上で送料無料** |

### 前提にしているサービス（ストアでの準備が必要）

メールで訴求する次の2つは、テーマの商品ページにはまだ載っていません。メールを公開する前に、運用ルールを決めて商品ページ・よくある質問にも同じ内容を載せてください。

| サービス | この設計での内容 | 理由 |
|---|---|---|
| **無料印影プレビュー** | 実印・3本セットのご注文で、彫刻前に印影のデザイン（画像）をメールでお送りし、ご了承をいただいてから彫る。修正は2回まで無料 | 実印は役所に登録して長く使うため、「仕上がりを見ずに買う」ことが最大の不安になる |
| **欠け保証** | お届けから10年以内に、通常のご使用で欠け・割れが起きたら、同じ内容で無料で彫り直す | 高い印材を買う理由（長く使える）を、約束として示す |

---

## Flow 1：カゴ落ちフォロー（Abandoned Checkout）

### 目的と KPI

- お届け先の入力まで進んで購入しなかった人を、**値引きをせずに** 購入に戻す。
- 印鑑のカゴ落ちの主な理由は「彫刻文字・書体・サイズ・運気の選び方への迷い」と「仕上がりへの不安」。1通目で迷いを解き、2通目でカートの金額に合わせた安心材料を出す。
- KPI: Flow 経由の注文率（Placed Order ÷ 受信者）、Flow 経由の売上、1通あたりの売上（Revenue per Recipient）

### 設定一覧

| 項目 | 設定値 |
|---|---|
| Flow 名 | `HL_01_カゴ落ちフォロー` |
| Trigger | Metric: **`Checkout Started`**（Klaviyo の Shopify 連携での表示名は `Started Checkout`） |
| Trigger Filter | なし（すべてのカートが対象） |
| Flow Filter | **`Placed Order zero times since starting this flow`**<br>AND `Can receive email marketing` |
| Re-entry | 同じ人は 7日に1回まで（Flow Filter に `Has not been in flow in the last 7 days` を追加） |
| Smart Sending | オン（両方のメール） |
| メールの数 | 2通（2通目は金額で2種類） |

### フロー図

```mermaid
flowchart TD
  T(["Trigger: Checkout Started"]) --> F{{"Flow Filter: Placed Order zero times since starting this flow"}}
  F --> D1[/"Time Delay: 1 hour"/]
  D1 --> E1["Email 1: カゴ落ちリマインド ＋ 選び方ガイド<br>01_abandoned_checkout_1.html"]
  E1 --> D2[/"Time Delay: 23 hours<br>（開始から24時間）"/]
  D2 --> S1{"Trigger Split<br>$value is at least 10000"}
  S1 -- "Yes：10,000円以上<br>（実印・3本セット検討層）" --> E2A["Email 2A: 無料印影プレビュー ＋ 欠け保証<br>02_abandoned_checkout_2_high_value.html"]
  S1 -- "No：10,000円未満<br>（認印・銀行印）" --> E2B["Email 2B: 職人の手仕上げ ＋ 人気ランキング<br>04_abandoned_checkout_2_standard.html"]
  E2A --> X([Flow 終了])
  E2B --> X
  F -. "購入したら、次の送信の直前に Flow から外れる" .-> OUT([対象外])
```

### ステップ

| # | 種類 | 設定値 | トリガーからの通算 |
|---|---|---|---|
| 1 | Time Delay | **1 hour** | 1時間 |
| 2 | Email | Email 1（下記） | 1時間 |
| 3 | Time Delay | **23 hours** | 24時間 |
| 4 | Trigger Split | Dimension: `$value`／Operator: `is at least`／Value: `10000` | 24時間 |
| 5-Yes | Email | Email 2A（10,000円以上） | 24時間 |
| 5-No | Email | Email 2B（10,000円未満） | 24時間 |

#### 「Conditional Split」ではなく「Trigger Split」にする理由

依頼の分岐は「カートの金額」で分けるもので、これは **Flow を開始したイベント（Checkout Started）の値** です。Klaviyo では、トリガーのイベントの値で分けるのは **Trigger Split** の役割です。

| 方法 | 設定 | 判定の正確さ |
|---|---|---|
| **Trigger Split（採用）** | `$value is at least 10000` | Flow を開始したそのカートの金額で判定する |
| Conditional Split（代わりの方法） | `What someone has done` ＞ `Checkout Started` ＞ `at least once` ＞ `since starting this flow` ＞ where `$value is at least 10000` | Flow 中に別のカートを作り直した人も含めて判定する。カートを作り直して金額が上がった人も高単価側に入れたいときはこちら |

#### 境目を 10,000円にした理由

- テーマの価格では、**実印は 8,800円（本柘 13.5mm）以外はすべて 11,000円以上**、3本セットは 22,200円〜。認印は 4,400〜9,900円、銀行印は 6,600〜15,400円。
- 10,000円以上のカートは「実印または3本セット、または高い印材の銀行印」で、**役所に登録する印鑑や長く使う印鑑を検討している人** とみなせる。この層には「仕上がりの確認」と「長く使える保証」が効く。
- 10,000円未満は認印・銀行印が中心で、「品質に対して値段が妥当か」「みんなはどれを選んでいるか」が判断材料になる。

### メールごとの狙い

#### Email 1：カゴ落ちリマインド ＋ 選び方ガイド（1時間後）

| 項目 | 内容 |
|---|---|
| HTML | [`emails/01_abandoned_checkout_1.html`](emails/01_abandoned_checkout_1.html) |
| 件名 | 彫刻内容は、そのままお預かりしています |
| プレヘッダー | 書体・サイズ・運気で迷ったら、選び方の目安をご覧ください |
| 読む人の状態 | 入力は済ませたが、「この書体でいいのか」「サイズは合っているか」で手が止まった |
| 伝えること | ① カートの中身（商品画像・素材・サイズ・税込金額）とそのまま再開できること ② **書体**（実印は印相体・篆書体、銀行印は篆書体・古印体、認印は古印体・楷書体）③ **サイズ**（用途ごとの目安）④ **開運テーマ**（最大3つ、迷ったら「職人におまかせ」）⑤ 発送の目安と送料無料の条件 |
| メインのボタン | ご注文手続きに戻る（`event.extra.responsive_checkout_url`） |
| 値引き | なし |

#### Email 2A：無料印影プレビュー ＋ 欠け保証（24時間後・10,000円以上）

| 項目 | 内容 |
|---|---|
| HTML | [`emails/02_abandoned_checkout_2_high_value.html`](emails/02_abandoned_checkout_2_high_value.html) |
| 件名 | 実印は、彫る前に印影をご確認いただけます |
| プレヘッダー | 仕上がりを見てから彫刻。欠けても10年間は無料で彫り直します |
| 読む人の状態 | 一生使う印鑑なので失敗したくない。高い買い物なので、仕上がりを見ずに買うのが怖い |
| 伝えること | ① 無料印影プレビューの流れ（ご注文 → 印影デザインをメールでお届け → ご確認・修正2回まで → 彫刻）② 欠け保証（10年）③ カートの中身と、送料無料の条件まであといくらか（11,000円未満なら案内） |
| メインのボタン | 印影を確認して注文する（`event.extra.responsive_checkout_url`） |
| 値引き | なし（A/B テストの候補は下記） |

#### Email 2B：職人の手仕上げ ＋ 人気ランキング（24時間後・10,000円未満）

| 項目 | 内容 |
|---|---|
| HTML | [`emails/04_abandoned_checkout_2_standard.html`](emails/04_abandoned_checkout_2_standard.html) |
| 件名 | 一本ずつ、職人が手で仕上げています |
| プレヘッダー | 銀行印・認印で選ばれている素材と書体をご紹介します |
| 伝えること | ① 機械彫りのあと職人が手で仕上げる工程（文字の線・枠の太さを整える）② 人気ランキング（銀行印・認印で選ばれている素材×書体の上位3つ。**毎月、注文データから更新する。HTML の今の内容は仮**）③ カートの中身と送料無料の条件 |
| メインのボタン | ご注文手続きに戻る |

### 計測と改善

| 見る指標 | 目安・判断 |
|---|---|
| Email 1 の開封率・クリック率 | 件名の A/B テスト（「彫刻内容は、そのまま…」 vs 「書体選び、迷っていませんか？」） |
| Email 2A と 2B の注文率の差 | 2B の注文率が低いなら、2B に「送料無料まであと◯円」を加える |
| 1時間 vs 30分 | 急ぎの需要が多いなら 30分を試す |
| 値引きのテスト | 2A の後に3通目（72時間後・500円引き）を追加する案。**ブランドの価格を守るため、2通目までで回収できない分だけで試す** |

---

## Flow 2：購入後フォロー＆ライフイベント育成（Post-Purchase Lifecycle）

### 目的と KPI

- 受注生産で「届くまでが長い」不安を消し、届いた後は **正しく長く使ってもらう** 情報で満足度を上げる。
- ケース・朱肉の追加購入（クロスセル）と、半年後のライフイベントでの **別の印鑑の購入** で LTV を伸ばす。
- KPI: 問い合わせ（「いつ届きますか」）の件数、クロスセル商品の購入率、180日以内の2回目購入率、顧客1人あたりの売上

### 設定一覧

| 項目 | 設定値 |
|---|---|
| Flow 名 | `HL_02_購入後フォロー_ライフイベント` |
| Trigger | Metric: **`Placed Order`** |
| Trigger Filter | `Items contains 個人用 実印` OR `個人用 銀行印` OR `個人用 認印` OR `個人用 印鑑3本セット`（印鑑本体を含む注文だけ。ケース・朱肉だけの注文は対象外。`Items` は商品名のリストで、部分一致ではなく商品名ごとに判定するため4つを OR でつなぐ） |
| Flow Filter | `Can receive email marketing` |
| Re-entry | 注文のたびに入る（制限なし）。ただし Email 3 の前に「最近注文した人」を外す（下記） |
| Smart Sending | Email 1（制作スケジュール）は **オフ**（取引に関わる案内のため確実に届ける）、Email 2・3 は オン |
| 送信時刻 | 3日・14日・180日の待機は **9:00〜20:00（日本時間）** に送る（Time Delay の「Delay until a specific time」で 10:00 を指定） |

### フロー図

```mermaid
flowchart TD
  T(["Trigger: Placed Order<br>Trigger Filter: Items contains 個人用"]) --> D1[/"Time Delay: 3 days（10:00）"/]
  D1 --> E1["Email 1: 注文御礼 ＋ 制作スケジュール<br>05_post_purchase_production_schedule.html"]
  E1 --> D2[/"Time Delay: 11 days（10:00）<br>（注文から14日）"/]
  D2 --> C1{"Conditional Split<br>Fulfilled Order at least once<br>since starting this flow"}
  C1 -- "No：まだ発送していない" --> D2b[/"Time Delay: 7 days"/]
  D2b --> E2
  C1 -- "Yes：発送済み" --> E2["Email 2: 押し方・お手入れ ＋ ケース・朱肉のご案内<br>03_post_purchase_care_and_crosssell.html"]
  E2 --> D3[/"Time Delay: 166 days（10:00）<br>（注文から180日）"/]
  D3 --> C2{"Conditional Split<br>Placed Order zero times<br>in the last 30 days"}
  C2 -- "No：最近注文した" --> X([Flow 終了])
  C2 -- "Yes" --> S1{"Trigger Split<br>Items contains ギフト包装・熨斗"}
  S1 -- "Yes：贈り物として購入" --> E3G["Email 3G: 次のお祝いの贈り物の提案<br>08_lifecycle_gift.html"]
  S1 -- "No：自分用" --> C3{"Conditional Split<br>Placed Order where Items contains<br>個人用 実印 or 個人用 印鑑3本セット<br>at least once over all time"}
  C3 -- "Yes：実印は持っている" --> E3A["Email 3A: 事業拡大 → 法人印・銀行印<br>07_lifecycle_business_seal.html"]
  C3 -- "No：実印がない" --> E3B["Email 3B: 就職・結婚・新生活 → 実印<br>06_lifecycle_jitsuin.html"]
  E3G --> X
  E3A --> X
  E3B --> X
```

### ステップ

| # | 種類 | 設定値 | 注文からの通算 |
|---|---|---|---|
| 1 | Time Delay | **3 days**、10:00 に送る | 3日 |
| 2 | Email | Email 1（制作スケジュール） | 3日 |
| 3 | Time Delay | **11 days**、10:00 に送る | 14日 |
| 4 | Conditional Split | `What someone has done` ＞ `Fulfilled Order` ＞ `at least once` ＞ `since starting this flow` | 14日 |
| 4-No | Time Delay | **7 days**（未発送なら待つ） | 21日 |
| 5 | Email | Email 2（押し方・お手入れ ＋ クロスセル） | 14日 または 21日 |
| 6 | Time Delay | **166 days**、10:00 に送る | 180日（未発送で待った人は 187日） |
| 7 | Conditional Split | `What someone has done` ＞ `Placed Order` ＞ `zero times` ＞ `in the last 30 days` | 180日 |
| 8 | Trigger Split | `Items contains ギフト包装・熨斗` | 180日 |
| 9 | Conditional Split | `What someone has done` ＞ `Placed Order` ＞ `at least once` ＞ `over all time` ＞ where `Items contains 個人用 実印` OR `Items contains 個人用 印鑑3本セット` | 180日 |
| 10 | Email | Email 3G／3A／3B | 180日 |

#### 14日後に「発送済みか」で分ける理由

> Klaviyo では分岐の先を1つに合流させられない。そのため実際の Flow では、「発送済み」と「未発送 → 7日待つ」の両方の枝に、Email 2 から先（Email 2 → 166日 → 分岐 → Email 3）を同じ内容で置く（[`tools/setup-flows.mjs`](tools/setup-flows.mjs) はそのように作る）。

発送は **ご注文確定後 7〜14営業日** なので、注文から14日（暦日）の時点では、まだ届いていない人がいます。届いていない印鑑の「押し方」を送ると、「まだ届かないのに」と不安と問い合わせを増やします。そこで、Shopify の `Fulfilled Order`（発送済み）を確認し、未発送の人だけ 7日待ってから送ります（21日なら 14営業日の発送 ＋ 配送日数に収まる）。

### メールごとの狙い

#### Email 1：注文御礼 ＋ 制作スケジュール（3日後）

| 項目 | 内容 |
|---|---|
| HTML | [`emails/05_post_purchase_production_schedule.html`](emails/05_post_purchase_production_schedule.html) |
| 件名 | ただいま、職人がお作りしています |
| プレヘッダー | お届けまでの流れと、発送の目安をご案内します |
| 読む人の状態 | 注文確認メールは届いたが、その後の連絡がなく「本当に作られているのか」「いつ届くのか」が気になり始める |
| 伝えること | ① 制作の流れ（ご注文確認 → 印影デザイン → 彫刻 → 職人の手仕上げ → 検品 → 発送）と今どの段階か ② 発送の目安（ご注文確定後 7〜14営業日）③ 実印・3本セットは、印影プレビューのメールが届くので確認してほしいこと ④ 発送したら Shopify の発送通知メールが届くこと |
| メインのボタン | ご注文内容を確認する（Shopify の注文状況ページ `event.extra.order_status_url`。値がなければマイページ） |
| クロスセル | **入れない**（御礼と安心だけに絞る） |

#### Email 2：押し方・お手入れ ＋ ケース・朱肉のご案内（14日後・発送済み）

| 項目 | 内容 |
|---|---|
| HTML | [`emails/03_post_purchase_care_and_crosssell.html`](emails/03_post_purchase_care_and_crosssell.html) |
| 件名 | 印鑑が届いたら、はじめにお読みください |
| プレヘッダー | きれいに押す4つのコツと、長持ちさせるお手入れ |
| 読む人の状態 | 印鑑が届いた。大事な書類に押す前に、きれいに押せるか確かめたい |
| 伝えること | ① きれいに押す4つのコツ（印面を拭く → 朱肉は軽く数回 → 捺印マットの上で「の」の字に → まっすぐ離す）② 印材を長持ちさせるお手入れ（使用後に拭く・水洗いしない・直射日光と乾燥を避ける）③ 朱肉のお手入れ（蓋を閉める・練り朱肉はときどき練り直す）④ 印鑑ケース（布張り 1,100円／本革 3,300円）・高級練り朱肉（1,650円）のご案内 |
| メインのボタン | 印鑑ケースを見る |
| サブ | 高級練り朱肉を見る（テキストリンク） |

#### Email 3：ライフイベントに合わせた追加提案（180日後）

| 分岐 | HTML | 件名 | 伝えること | メインのボタン |
|---|---|---|---|---|
| 3B：自分用・実印なし | [`06_lifecycle_jitsuin.html`](emails/06_lifecycle_jitsuin.html) | 就職・結婚・新生活に、実印をひとつ | 就職・結婚・住まいで実印が必要になる場面。お持ちの印鑑とサイズ・素材・書体を揃える方法。印影プレビューと欠け保証 | 実印を見る（サブ: 3本セット） |
| 3A：自分用・実印あり | [`07_lifecycle_business_seal.html`](emails/07_lifecycle_business_seal.html) | 事業を始めるときの、法人印・銀行印 | 開業・法人設立で使う印鑑（代表者印・法人銀行印・角印）。個人の印鑑と分けて持つ理由 | 法人印について相談する（お問い合わせ） |
| 3G：贈り物として購入 | [`08_lifecycle_gift.html`](emails/08_lifecycle_gift.html) | 次のお祝いにも、名前を贈る | 出産・卒業成人就職・結婚祝い（テーマの「お祝いから選ぶ」と同じ3シーン・同じ説明文）。ギフト包装・熨斗が無料 | お祝いから選ぶ（トップページ） |

- 法人印は現在のストアの商品にないため、3A は「お問い合わせ」に誘導する（商品を追加したら商品ページに変更）。

### 計測と改善

| 見る指標 | 目安・判断 |
|---|---|
| 「いつ届きますか」の問い合わせ件数 | Email 1 の導入前後で比べる |
| Email 2 のクロスセル購入率 | 購入時にケースを付けた人には、ケースの代わりに朱肉を先頭に出す分岐（`Items contains 印鑑ケース`）を追加する |
| Email 3 の送信タイミング | 180日で反応が低ければ、3月（新生活）・9月（決算・転職）に合わせたキャンペーン配信に切り替える |

---

## 付録：メールの HTML とプレビュー

| ファイル | Flow | 状態 |
|---|---|---|
| `emails/01_abandoned_checkout_1.html` | Flow 1 Email 1 | ✅ |
| `emails/02_abandoned_checkout_2_high_value.html` | Flow 1 Email 2A | ✅ |
| `emails/03_post_purchase_care_and_crosssell.html` | Flow 2 Email 2 | ✅ |
| `emails/04_abandoned_checkout_2_standard.html` | Flow 1 Email 2B | ✅ |
| `emails/05_post_purchase_production_schedule.html` | Flow 2 Email 1 | ✅ |
| `emails/06_lifecycle_jitsuin.html` | Flow 2 Email 3B | ✅ |
| `emails/07_lifecycle_business_seal.html` | Flow 2 Email 3A | ✅ |
| `emails/08_lifecycle_gift.html` | Flow 2 Email 3G | ✅ |

- `emails/` の HTML は Klaviyo に貼り付ける本番用です（Klaviyo の変数が入っています）。
- テンプレートの登録と、この設計書のとおりの Flow の作成（下書き）は、`node klaviyo/tools/setup-flows.mjs --apply` で自動化できます（手順は [README](README.md#自動で作るtoolssetup-flowsmjs)）。
- ブラウザで見た目を確認するときは、`node klaviyo/tools/build-preview.mjs` でサンプルのデータを流し込んだ `preview/*.html` を開いてください。
