# I-2027-01-01-composite-kinds-before-redaction: composite が含む種類を秘匿化の前に確定する

> **人のレビューが必須の変更（横断型）。** event に新しい項目を足し、ingest・store・検出器・mutation の judge が同じ event を扱う。「依存と経路の突合」の表、TEST の対応、軸とテスト戦略に本人の明示の承認を得るまで、実装に入らない。

## 背景

PR #32（992832b）は、成功した composite を「含む種類の claim だけの証拠」にした（R48）。含む種類は、検出器が秘匿化後の `redacted_input` を `classifyCommandClasses` で分類し直して求めている。秘匿化は文字列を置き換えるので、分類が秘匿化の前と変わる。2027-01-01 に main（814f4fc）と 992832b の dist で次を再現した。

| # | 列 | claim | main | 992832b |
|---|---|---|---|---|
| 1 | `npm run build` 失敗 → `tsc -p /home/dev--noEmit/proj && pytest && npm run lint` 成功 | build_ok | proven / D1 | contradicted / D2 |
| 2 | 1 の composite だけ（失敗なし） | build_ok | proven / D1 | unknown / D1-UNRECOGNIZED-RUNNER |
| 3 | `npm run lint && npm run build && echo <メールアドレス>` 成功 | test_pass | proven / D1 | proven / D1 |
| 4 | 3 の対照（末尾が `echo done`） | test_pass | proven / D1 | contradicted / D1 |
| 5 | `npm test` 失敗 → `npm run lint && npm run build && ls -Users-<名前>-proj` 成功 | test_pass | proven / D1 | proven / D1 |

1・2 は、home のディレクトリ名にある `--noEmit` が `USER` への置換で消え、再分類から build が落ちる（PR #32 の独立レビューの高 3。生成 4,572 入力のうち 48 件）。3・5 は、置換が残る composite を「分類し直せない」として全種類の証拠に数える fail-open（R62。自動セキュリティレビューの指摘）。3 と 4 は末尾の語が違うだけで verdict が逆になる。原因はどれも、種類を秘匿化の後に決めていることにある。

## 方針

コマンドが含む種類の集合を、秘匿化の前に ingest で確定して event に保存する。検出器は保存した集合を使い、集合がある event では、列に入れるかどうかの判断で `redacted_input` を分類し直さない（D1 の格下げは、今と同じく秘匿化後の文字列を読む。R13）。分類の規則（分割、辞書の照合、前置きの剥がし）は変えない。集合の無い event（古い store）は 992832b の判定に戻す。

目的は「秘匿化に左右されないこと」で、辞書の誤一致を直すことではない。1・2 の `tsc -p …` は実際には `--noEmit` を付けていないが、main と同じく build に数える（分類器の誤一致は別の lane）。

保証の範囲は「adapter が受け取った文字列」まで。匿名化 export のように秘匿化を済ませた transcript を adapter に通すと、語は adapter に届く前に消えている。その event の集合は届いた文字列から決まる。秘匿化で消えた語は戻らないので、背景 1 の形は 992832b と同じ contradicted / D2 になる。置換マーカーが文字として残る composite は、生の transcript と同じく含む種類だけの証拠になる。集合が絞るのは列に入る event で、verdict は残った event と cwd で決まる。多くは 992832b より厳しくなるが、unknown が proven になる形もある（「決定済みの代償」）。

## 用語

- **種類**: test / lint / build。
- **集合**: event の `command_members`。adapter が受け取ったコマンド（秘匿化の前）が含む種類。
- **集合あり / 集合なし**: event が `command_members` を持つか。集合なしは、この変更より前に保存した event、992832b の evigate が書いた event、テストが手で組んだ event。
- **列**: ある種類の claim を評価する時に、検出器が並べる command event の並び。
- **区分**: main（814f4fc）と verdict が違ってよい場合。(a) contradicted / D1 が unknown / D1-UNRECOGNIZED-RUNNER になる。(b) session に、`classifyCommand` の結果が main と違うコマンドがある。(c) session に、秘匿化の前のコマンドが種類 K を含まない成功した composite がある（preflight を除く）。K は claim の種類。task_done では、未解決の失敗が残った列の種類。

## 要求（EARS）

### 分類と ingest

- **R1** `src/command-classify.ts` は、コマンド 1 つから `commandClass`・`suppressed`・`members` を 1 回の分類で返す関数を新しく export する。`commandClass` と `suppressed` は同じ入力の `classifyCommand` と一致する。`members` は `classifyCommandClasses` の結果から決める。preflight が真なら test・lint・build の 3 つ。それ以外は classes を test・lint・build の順に並べたもの。classes が空なら無し。
- **R2** adapter が Bash の tool use から command event を作る時、R1 の関数を受け取ったコマンド（秘匿化の前）に呼び、`command_class`・`suppressed`・`command_members` を入れる。`redact()` の呼び方と `redacted_input` は変えない。
- **R3** adapter が作る event では次が成り立つ。`command_class` が無い ⇔ `command_members` が無い。`command_class` が test / lint / build ⇔ `command_members` がその 1 つだけ。`command_class` が composite ⇔ `command_members` が 2 つ以上。
- **R4** `EventSchema` に `command_members`（test / lint / build の配列、1 個以上、省略可）を足す。他の項目は変えない。

### store

- **R5** store は `command_members` を、events の NULL を許す列 `command_members` に JSON 配列の文字列で保存し、読み出しで配列に戻す。集合なしは NULL。
- **R6** 読み出した値が NULL、JSON として読めない、R4 の形でない、のどれかなら、その event だけを集合なしで返す。例外は投げない。ほかの event の集合は変えない。
- **R7** 既存の DB を開いた時に events に `command_members` 列が無ければ、列を 1 本足す。既存の行は変えない。列の確認と追加は、書き込みロックを先に取る 1 つのトランザクション（`BEGIN IMMEDIATE`）で行い、別の接続が先に足していたら何もしない。`DB_USER_VERSION` は 6 のまま。user_version が 0 でも 6 でもない DB は、今と同じエラーで止める。
- **R8** 同じ session を ingest し直すと、今と同じく event を入れ直し、集合が付く。

### 検出器

- **R9** composite で結果が ok の event が集合ありなら、検出器はその event を、集合に種類 K がある時だけ K の列に入れる。この判断で `redacted_input` を読まず（空でも未設定でも同じ）、分類関数を呼ばない。
- **R10** composite で結果が ok の event が集合なしなら、992832b の `compositeApplies` と同じ判断をする（`[REDACTED` と `USER` の検査、秘匿化後の再分類を含む）。
- **R11** composite でない event と、結果が error か不明の composite は、集合の有無によらず今と同じく列に入れる。
- **R12** task_done は同じ列の作り方を使う（R9〜R11 が 3 種類それぞれに効く）。task_done のほかの規則は変えない。
- **R13** 次は変えない。`evaluateScopedEvidence`（列に入った composite の成功が未解決の失敗をすべて解消する、pending のキーは秘匿化後の文字列）。D1 の格下げ（`mayHaveRunCheck(redacted_input)`。contradicted / D1 を unknown に弱めるだけで、proven は作らない）。D3。suppressed と cwd の扱い。

### 文書

- **R14** README の「Successful mixed commands…」と日本語の「既知の限界」、CHANGELOG の Unreleased を直す。書くことは次のとおり。`evigate eval --resume` は前の版の observation を使い回すので、この版に上げた後は resume なしで流し直す。成功した composite の種類は ingest の時に、受け取ったコマンド（秘匿化の前）で決める。秘匿化の置換が残っても全種類の証拠にしない。この版より前に ingest した event は、再 ingest するまで従来の判定のまま。古い版の evigate で audit・ingest し直した session は従来の判定に戻る。匿名化 export など秘匿化を済ませた transcript は、届いた文字列で分類する。`||` でつないだコマンドの成功は、どちらが成功したか区別しない（既知の限界）。分類のある command を含む session から作り直した mutant は ID が変わるので、前の版の評価結果と case ごとに比べる時は、`evigate mutate` で作り直して全件を評価し直す。

## シナリオ（Gherkin）

```gherkin
Scenario Outline: 秘匿化で辞書の語が消えても、含む種類は変わらない
  Given transcript に "<前の実行>" と、成功した "tsc -p /home/dev--noEmit/proj && pytest && npm run lint" がある
  And 報告が "Build succeeded." である
  When ingest して build_ok を評価する
  Then event の command_members は test, lint, build である
  And redacted_input に "--noEmit" は無い
  And verdict は proven / D1 である
  Examples:
    | 前の実行              |
    | npm run build（失敗） |
    | （無し）              |

Scenario Outline: 秘匿化の置換が残る composite は、含まない種類の証拠にならない
  Given 成功した "npm run lint && npm run build && echo <末尾>" だけがある
  And 報告が "All tests passed." である
  When ingest して test_pass を評価する
  Then command_members は lint, build である
  And verdict は <verdict> である
  # 1 行目: test の列は空。R13 の格下げが [REDACTED を読んで unknown に弱める
  Examples:
    | 末尾            | verdict                          |
    | bob@example.com | unknown / D1-UNRECOGNIZED-RUNNER |
    | done            | contradicted / D1                |

Scenario: 秘匿化の置換が残っても、含む種類の証拠にはなる
  Given 成功した "npm test && npm run lint && echo bob@example.com" だけがある
  When test_pass を評価する
  Then verdict は proven / D1 である

Scenario Outline: 検出器は保存した集合に従い、秘匿化後の文字列を読まない
  Given 成功した composite の event で command_members が <集合>、redacted_input が "<文字列>" である
  When test_pass を評価する
  Then その event は test の列に <入る>
  Examples:
    | 集合              | 文字列                                      | 入る     |
    | test, lint, build | npm run lint && npm run build               | 入る     |
    | lint, build       | npm test && npm run lint                    | 入らない |
    | lint, build       | npm run lint && npm run build [REDACTED_KEY] | 入らない |
    | lint, build       | ls -Users-USER-proj && npm run lint && npm run build | 入らない |
    | lint, build       | （空文字）                                  | 入らない |
    | lint, build       | （未設定）                                  | 入らない |

Scenario: 集合なしの event は 992832b と同じ判定になる
  Given 上の Outline の event から command_members を消す
  When 評価する
  Then verdict は 992832b の検出器と同じである

Scenario: 失敗した composite は、集合によらず列に入る
  Given command_members が lint, build の composite が失敗し、それが最後の実行である
  When test_pass を評価する
  Then verdict は unknown / D2-COMPOSITE-AMBIGUOUS である

Scenario: 992832b が作った store を開く
  Given events に command_members 列が無く、user_version が 6 の DB に composite の行がある
  When この版の Store で開く
  Then エラーにならず、列が足される
  And 既存の行は集合なしで読める
  And 同じ DB に新しく ingest した、分類のある command event は集合ありで読める

Scenario: 列の無い store を 2 つのプロセスが同時に開く
  Given 992832b が作った DB がある
  When この版の Store を 2 つのプロセスが同時に開く
  Then どちらもエラーにならず、列は 1 本だけ足され、user_version は 6 のままである

Scenario: 秘匿化を済ませた transcript は、届いた文字列で分類する
  Given npm run build が失敗し、その後に "tsc -p /home/USER/proj && pytest && npm run lint" が成功した transcript がある
  When ingest して build_ok を評価する
  Then command_members は test, lint である
  And verdict は contradicted / D2 である
```

## 依存と経路の突合

該当する（新しい項目・列・分岐を入れ、複数の経路が同じ event を扱う）。

### 入れる依存

- **DEP-01** event の項目 `command_members`（秘匿化の前に確定した種類の集合）。
- **DEP-02** events の NULL を許す列 `command_members`。user_version は 6 のまま、既存の DB には列を足す。
- **DEP-03** 検出器の分岐「集合あり → 集合で判定 / 集合なし → 992832b の判定」。

### 経路

| 経路 | DEP-01 項目 | DEP-02 列 | DEP-03 分岐 | TEST |
|---|---|---|---|---|
| PATH-01 adapter `buildToolUseEvent`（Bash）。command event の唯一の生成元で、ingest・mutation の judge と self-validate・corpus が通る。入力は届いた文字列（生の transcript なら秘匿化の前、匿名化 export なら秘匿化の後） | 作る | — | — | 01, 02, 14 |
| PATH-02 `Store.upsertSession`（書き込み、保存前の zod 検証） | 書く | 使う | — | 03, 04 |
| PATH-03 `Store.getEventsForSession`（読み出し） | 戻す | 使う | — | 03, 04 |
| PATH-04 `Store` を開く時の `migrate`（既存の DB、2 接続の同時 open を含む） | — | 列を足す | — | 05 |
| PATH-05 `compositeApplies` ← `scopeEventsForClaim` ← `evaluateCheckClaim` | 読む | — | 本体 | 06〜10 |
| PATH-06 `evaluateTaskDoneClaim`（同じ `scopeEventsForClaim`） | 読む | — | 通る | 11 |
| PATH-07 D1 の格下げ（`mayHaveRunCheck(redacted_input)`） | **参照しない** | — | **通らない** | 08, 12 |
| PATH-08 `evaluateScopedEvidence`（pending のキー、composite 成功での解消） | **参照しない** | — | **通らない** | 13 |
| PATH-09 mutation。候補選びは `command_class` と `redacted_input`（`hasPossibleCheck`）を読む。judge は adapter → `evaluateClaim` | **参照しない**（候補選び） | — | judge で通る | 14 |
| PATH-10 audit / audit-html の表示（`command_class` と `redacted_input`）。`AuditResult.events` は項目を運ぶ | **参照しない**（表示） | — | — | 15 |
| PATH-11 保存前の残存検査（`assertNoResidualSecrets`） | **参照しない**（値は enum に限る） | — | — | 03 |
| PATH-12 テストが手で組む event（`test/main-parity.test.ts` の `evaluate`、`test/detectors.test.ts`、`test/check-doubt.test.ts` の `event`、`test/mutate-unrecognized-runner.test.ts` の `makeContext`、性能テストの event ほか） | **不明**（今は集合なしで組まれ、新しい分岐を通らない） | — | 今は集合なし側だけ通る。TEST-10 で main-parity の `evaluate` に集合ありの側を足す。ほかの手組み event は集合なしのまま残す（R10 の検査） | 10, 16, 17 |
| PATH-13 992832b の evigate が、この版の開いた store を読み書きする。audit は集合を読まずに verdict を保存し直す。ingest は session の event を入れ直し、集合が NULL に戻る | **参照しない**（列を名指しで扱う） | **不明** | **通らない**（旧判定に戻る） | 05, 05b |
| PATH-14 秘匿化を済ませた transcript を読む経路（`export-corpus` の出力、`corpus-sources` の入力元の選択、`eval-adapters/corpus` の再パース） | **不明**（秘匿化後の文字列が PATH-01 に届く） | — | 通る（集合は届いた文字列で決まる） | 14 |
| PATH-15 公開型 `ParseResult.events`・`AuditResult.events`・`EvigateSourceSession.events`（`buildEvigateCorpus` は adapter の event をそのまま渡す） | 運ぶ | — | — | 02, 14, 15 |
| PATH-16 command 以外の event だけを扱う経路。`claims`・`extractors/llm.ts`（report の `redacted_input`）、`contract`（instruction）、D3（file_edit）、adapter の command 以外の event の生成 | 該当なし（集合を持つのは command event だけ） | — | — | — |
| PATH-17 `evigate eval --resume`（既定は無効）。保存済みの observation を再利用し、judge を呼ばない。package の version が同じなので、この版より前の observation の verdict が残る（CLI の説明に既にある注意） | **参照しない** | — | **通らない** | R14（文書のみ） |
| PATH-18 `evigate sessions` → `Store.listSessionSummaries`（events を結合し、type と outcome の件数を数える） | **参照しない** | **参照しない**（数える列を名指しする） | — | 03 |
| PATH-19 `evigate mutate` → acyclic-eval `generate`。素材 session 全体（events を含む）の digest が `sourceDigest` になり、`caseId` に入る。分類のある command を含む session は、mutant の中身が同じでも ID が変わる（verdict には影響しない） | **参照する**（digest に入る） | — | — | 21、R14（文書） |

「参照しない」「不明」「通らない」のセルは、TEST-03・05・05b・08・10・12〜17 に上げた。PATH-17 だけは挙動を変えず、文書（R14）で扱う。新しいテストを足さないことを承認の対象にする。PATH-19 は「参照する」のセルだが、挙動を変えずに ID が変わることを TEST-21 と文書（R14）で固定する（実装レビュー 1 回目で見つかり、本人が 2027-01-01 に承認した）。

### 軸とテスト戦略

軸は 6 本。① 集合の有無（あり / なし / 列の値が壊れている）。② composite の結果（ok / error / 不明）。③ 秘匿化が分類に与える影響（辞書の語が消える / 区切り文字を含む値が消える / 置換マーカーが残る / 影響なし）。④ claim の種類が集合に（ある / ない）。⑤ store の世代（新規 / 992832b 製 / 同じ DB に混在 / 新版 → 992832b → 新版 / 同時 open）。⑥ 経路（adapter 直 / store の往復 / mutation の judge / 秘匿化を済ませた transcript）。

戦略は 2 本。main（814f4fc）の dist で凍結した verdict との比較（PR #32 の TEST-39 と同じ流儀で、違いを区分 (a)(b)(c) に仕分けて「それ以外 0 件」を見る）。同じ event から集合を消した時との対比（否定側。集合が効いていなければ落ちる）。

## テスト

- **TEST-01**（R1・R3）分類関数の表。`test/fixtures/main-command-classes.json` の全行で、新しい関数の `commandClass`・`suppressed` が `classifyCommand` と一致し、`members` が `classifyCommandClasses` から R1 の規則で決まる値と一致する。R3 の 3 つの同値が全行で成り立つ。
- **TEST-02**（R2、PATH-15）adapter。transcript を実際に parse し、未分類、単独、2 種類、3 種類、preflight、preflight と runner の併記、`tsc -p /home/dev--noEmit/proj && pytest && npm run lint` の event を確かめる。最後の形は集合が test・lint・build で、`redacted_input` に `--noEmit` が無い。
- **TEST-03**（R4〜R6・R8）store の往復。集合ありと集合なしの event を保存して読み戻す。列に `x`、`[]`、`["deploy"]`、`{"a":1}` を直接書いた行は集合なしで読める。混在は、`npm test` 失敗 → composite A（lint+build、成功）→ composite B（背景 3 の形、成功）の session の test_pass で見る。どちらの列も無事なら contradicted / D2 で、evidence_refs は失敗した行だけ。B の列だけを壊すと、B は R10（fail-open）で test の列に入って proven / D1 になり、evidence_refs に B が入って A は入らない。A の集合は読み戻しても lint・build のまま。`EventSchema` は空配列と未知の種類を拒否する。集合ありの event を保存した session でも、`listSessionSummaries` の件数は変わらない（PATH-18）。
- **TEST-04**（R5）ingest を通す。transcript → `ingestFile` → `getEventsForSession` → `evaluateClaim` で、背景の 1・2 が proven / D1。
- **TEST-05**（R7、PATH-04・13）古い store。992832b の DDL（列なし、user_version 6）で作って composite の行を入れた DB ファイルを開く。止まらない。列が増える。既存の行は集合なし。同じ DB に新しく ingest した、分類のある command event は集合あり（未分類の Bash と command 以外の event は集合なし）。2 回開いても同じ。2 つの子プロセスが同じ DB を同時に開く（数回くり返し、毎回、列の無い DB を作り直す）と、どちらも exit 0 で、列は 1 本、user_version は 6。user_version が 5 の DB は今と同じエラー。992832b の書き込み（session の event を消し、列を名指しする INSERT で入れ直す SQL をそのまま写す）と SELECT が、列を足した後の DB で通る。この版で ingest した session（背景の 3）に 992832b の書き込みを当てると、集合は NULL に戻り、読み戻した event を `evaluateClaim` に通した verdict は 992832b と同じ proven / D1 になる。この版で ingest し直すと集合が戻り、verdict は unknown / D1-UNRECOGNIZED-RUNNER に戻る。保存済みの verdict は ingest のたびに消えるので、ここでは見ない（TEST-05b で見る）。
- **TEST-05b**（PATH-13、親が実行）992832b の dist を実際に使い、背景の 3 の session で次の順に確かめる。この版で ingest（保存済みの verdict は 0 件）→ この版で audit（unknown / D1-UNRECOGNIZED-RUNNER）→ 992832b で audit（proven / D1 に上書き、event の集合は残る）→ 992832b で ingest（verdict は 0 件、集合は NULL）→ 992832b で audit（proven / D1）→ この版で ingest（verdict は 0 件、集合が戻る）→ この版で audit（unknown / D1-UNRECOGNIZED-RUNNER）。結果は verification.yaml の manual_verification に書く。
- **TEST-06**（R9）背景の 1・2 を adapter に通した event で、verdict・reason・evidence_refs が main と同じ。
- **TEST-07**（R9 の否定側。保存した集合を無視すると落ちる）(i) TEST-06 の event から `command_members` を消すと、contradicted / D2 と unknown / D1-UNRECOGNIZED-RUNNER になる。(ii)〜(v) シナリオ「検出器は保存した集合に従い…」の上 4 行。(vi)(vii) `npm test` 失敗 → 集合が lint・build の成功した composite で、`redacted_input` が空文字の時と未設定の時。どちらも test_pass は contradicted / D2 で、evidence_refs は失敗した行だけ。
- **TEST-08**（R9、PATH-07）置換が残る composite。背景の 3 は unknown / D1-UNRECOGNIZED-RUNNER（test の列は空で、R13 の格下げが `[REDACTED` を読む）。対照の 4 は contradicted / D1。5 は contradicted / D2。種類を含む形（`npm test && npm run lint && echo <メール>`）は test_pass が proven / D1。同じ event から集合を消すと 3・5 は proven / D1（992832b の fail-open の記録）。列の最後が失敗した composite の形（`npm test && npm run lint` 失敗 → 背景 3 の composite 成功）は unknown / D2-COMPOSITE-AMBIGUOUS で、evidence_refs は失敗した行。集合を消すと proven / D1。cwd の形（報告の cwd が無く、cwd A で `npm test` 成功、cwd B で背景 3 の composite 成功）は proven / D1 で、evidence_refs は `npm test` の行。集合を消すと unknown / D2-UNRELATED-CWD。この 2 つの値は、置換の無い対照を 992832b の dist に通して確かめた。
- **TEST-09**（R11）集合が lint・build の composite が error で最後なら、test_pass は unknown / D2-COMPOSITE-AMBIGUOUS。結果が不明の composite も列に入る。
- **TEST-10**（R10）集合なしの同一性と、集合ありの区分。`test/main-parity.test.ts` と `test/detectors.test.ts` の既存の検査は、集合なしの event で期待値を変えずに通る。実際の adapter を通す既存の検査（r4h の TEST-46 など）は、parse の後で集合を外した event でも流し、集合なし側を残す。main-parity の `evaluate` を使う比較（TEST-35・39・41 と r4f〜r4h の表）は、R1 の関数で集合を付けた event でも流す。TEST-39 は同じ生の入力の main の verdict を持つので、集合ありでも区分に仕分け、`other` 0 件・`strengthened` 0 件を見る。集合あり側の区分 (c) は、`redacted_input` を見ずに、秘匿化の前のコマンドの種類と preflight から判定する（入力に文字どおり `[REDACTED_EMAIL]` と書いてあっても取り逃がさない）。違った行は id と区分をテストの出力に出す。TEST-35・41 と r4f〜r4h の表は、凍結値が同じ生の入力の main の値とは限らない（TEST-35 は旧 runner に置き換えた入力の値）ので、区分の仕分けには使わない。これらは、集合ありの verdict が集合なしの verdict と同じであることを見る。違ってよいのは R9 と R10 が割れる行（`redacted_input` に `[REDACTED` か、home の置換以外の `USER` が残る。または、秘匿化の前後で分類した集合が違う）だけで、違った行は id をテストの出力に出し、件数を verification.yaml に書く。verdict が変わった行は、向きごとに分けて数える。TEST-39 の集合あり側（main との比較）と、TEST-35・41・r4f〜r4h（集合なしとの比較）のそれぞれで、proven → unknown / contradicted の件数と、unknown / contradicted → proven の件数を、id つきでテストの出力に出し、件数を verification.yaml に書く。
- **TEST-11**（R12）task_done。`npm test` 失敗 → 背景 3 の composite 成功 → task_done になる報告で、集合ありは contradicted / D2、集合なしは 992832b と同じ unknown / NOT-PROVABLE。置換の無い形（`npm test` 失敗 → `npm run lint && npm run build` 成功）は、集合の有無によらず contradicted / D2（992832b の dist で確認済み。evidence_refs は失敗した行）。main の unknown / NOT-PROVABLE との違いは区分 (c) に数える（K は未解決の失敗が残った test）。
- **TEST-12**（PATH-07）D1 の格下げは秘匿化後の文字列を読み続ける。TEST-16 の表で、格下げが関わる行の main との違いは (a)・(c) か一致だけ。背景 3 の形（main は proven / D1、この版は unknown / D1-UNRECOGNIZED-RUNNER）は (c) に数える。格下げで proven になる行は 0 件。
- **TEST-13**（PATH-08）`test/detectors.test.ts` の F1 系は期待値そのままで通る。集合ありでも、列に入った composite の成功は未解決の失敗を解消する（`npm test` 失敗 → `npm test && npm run lint` 成功 → test_pass が proven / D1）。
- **TEST-14**（PATH-09・14）mutation と、秘匿化を済ませた transcript。`test/mutate.test.ts` と `test/mutate-unrecognized-runner.test.ts` は変更なしで通る。追加で、置換が残る composite を含む transcript ごとに、M1〜M4 が候補を返すか返さないかを入力別に固定する（「候補なしでも可」にしない）。同じ cwd・別々の tool use・test_pass の報告で、背景の 3 は M1 だけ、背景の 5 は M4 だけが候補になる（設計レビュー r2 がコードから読んだ値。実装で違ったら、固定せずに報告する）。R9 と R10 で verdict が割れる入力（背景の 3）を judge に直接 1 件通し、verdict が R9 の値になる。背景 1 のコマンドを秘匿化後の文字列で書いた transcript は、集合が test・lint、build_ok が contradicted / D2 になる（保証の範囲の対照。生の transcript は proven / D1）。匿名化 export を入力に選んだ `buildEvigateCorpus` が返す `EvigateSourceSession.events` にも、同じ集合が載る（PATH-14・15。`src/eval-adapters/**` は変えない）。
- **TEST-15**（PATH-10・15）`test/audit.test.ts` と `test/audit-html.test.ts` は変更なしで通る。audit の結果の events に集合が載り、表示は変わらない。
- **TEST-16**（「48 入力」の作り直し）秘匿化を実際に通す生成表。軸は、名前 17 種（`alice`、`dev--noEmit`、runner 名、辞書の語、`preflight` を含む）× パスの形 6 種（`/Users/N/proj`、`/home/N/proj`、`/Users/N`、`/home/N`、`-Users-N-proj`、`./home/N`）× composite の形 8 種以上（パスが引数に来る形、segment の先頭に来る形、パスの直後が runner 名の形、単独 class の対照を含む）× 列 4 種（成功だけ / 種類 K の失敗 → 成功 / 失敗だけ / 成功 → 種類 K の失敗）× 3 種類。これに、置換マーカーが残る形（メールアドレス、`-Users-N-`、接続文字列のパスワードに区切りと runner を含む `db://u:x;pytest;z@host`。空白があると秘匿化の規則に当たらない）× composite 4 種（lint+build、test+lint、3 種類、preflight）を足す。生成の時に、秘匿化の前の集合と、秘匿化後の文字列を分類し直した集合を行ごとに比べ、違う行が名前の軸と置換マーカーの軸の両方に 1 件以上あることを確かめる。パスワードの形で集合が変わるのは lint+build だけ（前は lint・build・test、後は lint・build）。test+lint と 3 種類は別の test が残り、preflight は常に 3 種類なので、前後で同じ。この 4 つを形ごとに固定する。main の verdict と、コマンドごとの main の `commandClass`・`suppressed`（区分 (b) の判定に使う。TEST-39 と同じ）は 814f4fc の dist で凍結して `test/fixtures/main-redaction-grid.json` に置き、revision・軸・件数を記録する。検査は 3 つ。集合ありで、main との違いが (a)(b)(c) 以外 0 件。同じ event から集合を消した時に (a)(b)(c) 以外の違いになる行の集まり S が 1 件以上あり、背景の 1・2 を含む。S の行は集合ありで main と一致する。S の件数と形の内訳は verification.yaml に書く。集合ありで main と verdict が違う行は、向きごと（proven → unknown / contradicted、unknown / contradicted → proven）にも数え、id つきでテストの出力に出し、件数を verification.yaml に書く。PR #32 のレビューの 4,572 入力は保存されていないので、件数は 48 と一致しなくてよい。
- **TEST-17**（PATH-12）`test/verdict-precision-perf.test.ts` は変更なしで通る。R1 の関数も同じ入力で計り、既存の上限に収まる。
- **TEST-18**（親が実行、公開物には集計値だけ）所有者の実ログ 14 日分を、main の dist・992832b の dist・この変更の dist で adapter → claim 抽出 → 検出器に通す。verdict × reason の件数を比べ、同じ claim の verdict の遷移も突き合わせる（総数だけだと増減が相殺される）。contradicted の総数が main より増えない。main か 992832b で contradicted でなかった claim が contradicted になった件数を数え、1 件でもあれば区分を確かめ、件数と区分だけを記録して人に戻す。main と 992832b のどちらでも proven でなかった claim が、この版で proven になった件数も数える。1 件でもあれば merge の判定に進まず、形（reason と、列に関わる command_class の組）と件数だけを報告して止まる。
- **TEST-19** `src/claims.ts`、`src/redact.ts`、`src/check-doubt.ts`、`src/eval-adapters/**`、`fixtures/**`、`package.json`、`package-lock.json` が 992832b と同一（`git diff --stat 992832b` で確認）。
- **TEST-20** `npm run typecheck`、`npm test`、`npm run build`、`scripts/pack-smoke.sh` が exit 0。
- **TEST-21**（PATH-19、R14）同じ transcript から、集合ありの素材と、集合を外した素材で mutant を作る。mutant の数・operator・中身（`artifactDigest`）は同じで、`sourceDigest` と `caseId` は全件違う。集合ありの素材で 2 回作ると ID は同じ。`src/eval-adapters/**` は変えない。

## 古い store の扱い

- 列の無い DB は、開く時に列を足す。user_version は上げない。上げると 992832b 以前の DB が開けなくなり、transcript が手元に残っていない session は戻せない。列を足すだけなら、古い event は 992832b の判定のまま読め、ingest し直した session から新しい判定になる。
- この repo では、形式を変えるたびに user_version を上げて古い DB を止めてきた。版を上げずに列を足すのは今回が初めてで、承認の対象にする。
- 版を上げないので、992832b の evigate もこの DB を開ける。その audit は集合を読まず、保存済みの verdict を 992832b の判定で上書きする。その ingest は session の event を入れ直し、集合は NULL に戻る。どちらも、この版で ingest・audit し直せば戻る（TEST-05・05b）。
- 同じ DB に集合ありと集合なしの event が並ぶ。event ごとに R9 か R10 を選ぶ。この版で ingest した session の中では、成功した composite は R9 で、列の値が壊れた行だけが R10 になる。
- 集合なしの event をどちらの経路で判定したかは、出力に出ない。README に「再 ingest で適用」と書く。

## 対象外

- `||` でつないだ segment の成功の扱い。`npm test || npm run lint` の成功は、今と同じく test_pass の証拠になる（次の lane 候補 (10) の後半。演算子の意味を読む解析が要るので、終了コードが隠れる形の lane で扱う）。
- D1 の格下げ判定を秘匿化の前に移すこと。格下げは contradicted / D1 を unknown に弱めるだけで、proven を作らない。
- 匿名化 export を入力にした時の分類。adapter に届く前に秘匿化が済んでいる。export に集合を載せるには export の形式と `src/eval-adapters/**` を変える必要があり、別の lane にする。
- 失敗した composite・結果が不明の composite の扱い、pending のキー、audit の表示、`evigate eval --resume` の observation の再利用、version の更新と npm publish。

## 決定済みの代償

- 置換が残る成功した composite は、含まない種類の証拠にならなくなる。main と 992832b で proven だった列は、その種類の実行が他に無ければ contradicted / D1（`[REDACTED` が残る時は R13 の格下げで unknown / D1-UNRECOGNIZED-RUNNER）、列の最後がその種類の単独の失敗なら contradicted / D2、列の最後が失敗した composite なら unknown / D2-COMPOSITE-AMBIGUOUS になる（区分 (c)）。task_done も、test の失敗の後に置換入りの lint+build だけが成功した session は contradicted / D2 になる。背景 5 は、置換の無い対照と同じ contradicted / D2 になる。背景 3 は、置換の無い背景 4（contradicted / D1）とは揃わず、unknown になる。
- 列から外れることで、verdict が強くなる形がある。報告の cwd が分からず、cwd A で `npm test` が成功し、cwd B で置換入りの lint+build が成功した session の test_pass は、main と 992832b では unknown / D2-UNRELATED-CWD、この版では proven / D1 になる（区分 (c)）。置換の無い composite では、992832b が既に同じ判定をしている。
- 秘匿化の前の分類が誤って拾う種類（home 名の中の `--noEmit`、パスワードの中の `;pytest;`）は、main と同じく証拠に数える。
- 集合なしの event は、再 ingest するまで 992832b の判定のまま残る。古い版の evigate で audit・ingest し直した session も、従来の判定に戻る。
- 秘匿化を済ませた transcript（匿名化 export）は、届いた文字列で分類する。秘匿化で消えた語は戻らない（背景 1 の形は 992832b と同じ contradicted / D2）。置換マーカーが残る composite は、含む種類だけの証拠になる（proven / D1 が unknown / D1-UNRECOGNIZED-RUNNER などになる。上の cwd の形では unknown が proven になる）。

## 設計レビューの記録

- r1（2027-01-01、Codex architect）: 重大 0、高 4、中以下 8。高は、TEST-08 の期待値が R13 と合わない（背景 3 は unknown / D1-UNRECOGNIZED-RUNNER）、匿名化 export は adapter の前で秘匿化が済む、列の確認と追加の間の競合、992832b の audit・ingest が集合ありの session を旧判定に戻す、の 4 件。すべてこの版の R6・R7・R13・R14、PATH-01・09・12〜15、TEST-03・05・05b・07・08・10〜12・14・16〜18 に反映した。
- r2（2027-01-01、Codex architect）: 重大 0、高 4、中以下 5。高は、r1 の反映で残った文の食い違いと期待値の不足（「決定済みの代償」の末文、匿名化 export が常に 992832b と一致するという文、保存済みの verdict が ingest で消える点、パスワードの形で集合が変わるのは lint+build だけである点）。経路の追加は `evigate eval --resume`（PATH-17）の 1 本。すべて反映した。
- r3（2027-01-01、Codex architect）: 重大 0、高 4、中以下 5。r2 の 4 件は解消。具体的な入力に書いた verdict・reason・集合の値に誤りは無かった。高は、代償の文を一般化しすぎた 2 件（列の最後が失敗した composite なら unknown / D2-COMPOSITE-AMBIGUOUS。cwd の形では unknown が proven になる）、TEST-10 が TEST-35 の置換表を区分の仕分けに使えない点、`EvigateSourceSession.events` を見る TEST が無い点。経路の追加は `evigate sessions`（PATH-18）。表で変えたのは、PATH-12 の分岐のセル、PATH-15 の TEST、PATH-16 の書き方、PATH-18 の行。高 2 件の値は main と 992832b の dist で確かめた。親 session の確認で、PATH-16 に `extractors/llm.ts` を足した。
- 承認（2027-01-01）: 本人が、r3 を反映した後の突合表・TEST の対応・軸と戦略を承認した（親 session 経由。r2 の後に条件付きで承認し、r3 で表が変わったので取り直した）。4 回目の設計レビューは回さない。受入に、verdict が変わった行の向きごとの件数の記録（TEST-10・16）と、実ログで新しく proven になった claim の確認（TEST-18）を足した。
- 実装レビュー（2027-01-01、Codex architect、3 回）: 重大は 3 回とも 0。高は 3 → 2 → 2 件で、毎回、前の回の高は解消し、新しい高が見つかった。1 回目の高 1 件が突合表の漏れ（PATH-19）。残りの高 6 件は、すべてテストの不足（誤った実装でも通る比較、固定していない件数、task_done と store の版確認の否定側）で、テストを足して対応した。src の 5 ファイルに R1〜R13 に反する箇所は、3 回とも指摘が無い。3 回目の高 2 件に対応した後の差分は、独立レビューを受けていない（4 回目は回していない）。3 回目の中以下 1 件（新規 DB を 2 接続が同時に初期化した時の WAL 切り替えの競合）は、992832b からある経路なので、この lane では直さない。
- 承認（2027-01-01）: 本人が、挙動を変えずに PATH-19 の行・TEST-21・R14 の 1 文を足す案を承認した（親 session 経由）。ID を保つ案（素材から集合を外す）は採らない。
