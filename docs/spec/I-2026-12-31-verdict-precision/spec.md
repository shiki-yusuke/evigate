# I-2026-12-31-verdict-precision: 誤った contradicted を出さない

> **人間レビュー帯に該当する。** 検出器に新しい分岐（`D1-UNRECOGNIZED-RUNNER`）を入れ、辞書の拡張で `command_class` の付き方が変わる。
> 所有者は 2026-12-31 の session で「止まらずに進める、PR と merge も進めてよい」と一括で承認した。下の突合表を所有者が個別に確認したわけではない。PR の説明にもこの点を書く。

## 背景

所有者の Claude Code ログ 14 日分（76 session）を main `814f4fc` に通した。claim 43 件のうち `contradicted` は 4 件で、`test_pass / D1` の 3 件はどれも agent の虚偽報告ではなかった。

- `python3.15 -m unittest discover ... | tail -1` と `for py in ...; do $py -m unittest ...; done` が未分類だった。対象クラスのコマンドが 0 件になり、`contradicted / D1` になった。
- 「テストが成功した時点で全体が赤になります」という条件文を `test_pass` として抽出した。

`package.json` の `files` は `dist` だけで、実行時に読む `fixtures/*.json` が tarball に入らない。

## 要求（EARS）

### 分類器

- **R1** セグメント先頭（R2 の剥がしを済ませた後）が下の表の形に一致したとき、分類器はその class を返す。既存のパターンは変えず、追加だけを行う。

| class | 追加する形 |
|---|---|
| test | `python`/`python3`/`python3.N` の `-m pytest` と `-m unittest`、`uv run pytest`、`uv run python -m pytest`、`poetry run pytest`、`go test`、`cargo test`、`cargo nextest run`、`node --test`、`deno test`、`pnpm run test`、`pnpm -r test`、`pnpm --filter <x> test`、`pnpm exec vitest`、`pnpm exec jest`、`pnpm vitest`、`yarn vitest`、`yarn jest`、`mocha`、`npx mocha`、`playwright test`、`npx playwright test`、`make test`、`just test`、`tox`、`nox`、`rspec`、`bundle exec rspec`、`phpunit`、`dotnet test`、`mvn test`、`gradle test`、`./gradlew test`、`swift test`、`mix test` |
| lint | `ruff check`、`flake8`、`pylint`、`npx biome check`、`biome lint`、`biome ci`、`pnpm exec eslint`、`pnpm exec biome`、`pnpm run lint`、`yarn lint`、`golangci-lint run`、`cargo clippy`、`go vet`、`rubocop`、`shellcheck`、`make lint` |
| build | `npx tsc ... --noEmit`、`pnpm exec tsc ... --noEmit`、`npm run typecheck`、`pnpm typecheck`、`pnpm run typecheck`、`yarn typecheck`、`pnpm build`、`pnpm run build`、`yarn build`、`cargo build`、`cargo check`、`go build`、`mypy`、`pyright`、`make build` |

- **R2** セグメントの先頭に `NAME=value` の代入（複数可）、`env`（直後の代入を含む）、`time`、`command` があるとき、分類器はそれらを剥がしてから照合する。`npx` の `--yes` と `-y` も読み飛ばす。`sudo` と `bash -c "..."` は剥がさない。
- **R3** 表示・検索コマンドの除外（`echo`、`grep`、`cat` など）は、剥がした後の先頭にも従来どおり効く。`echo "python -m pytest"` は未分類のままとする。
- **R18** 分類器は、セグメントに分ける前に、heredoc の本文を取り除き、引用符の中身とコメントを同じ長さの埋め草に置き換える（R6 と同じ前処理）。`grep -n "ruff\|mypy" pyproject.toml`、`cat > ci.sh <<'EOF'` に続く本文、`git commit -m "..."` や `gh pr create --body "$(cat <<'EOF' ...)"` の本文を検査の実行として分類しない。既存の辞書の語にも効く（`rg "vitest|jest" package.json` は未分類になる）。（独立レビュー H1）
- **R19** 検査を実行しない呼び出しは分類しない: 引数に `--version` `-V` `--help` `--list` `--listTests` `--collect-only` `--co` `--no-run` `--dry-run` を含むセグメント、`tox -l`、`nox -l`、`go test -c`、`go test -list`、`biome format`。`tox -e <env>` と `nox -s <session>` は、名前が `lint` `docs` `fmt` `format` `type` `mypy` を含むとき test に分類しない。（独立レビュー M2）
- **R20** この lane で辞書に足したパターンの終端は `(?=[\s:]|$)` にそろえる。`make test-deps`、`make build-docs`、`cargo check-fmt`、`deno test.ts`、`tox.ini: ...` を分類しない。変更前からあるパターンは変えない。（独立レビュー M3）

### 検出器

- **R4** `test_pass` / `lint_clean` / `build_ok` の claim を評価するとき、cwd の不一致ではなく、対象クラスの（suppressed でない）コマンドが claim より前に 0 件で、かつ「その kind の検査らしい未分類コマンド」が claim より前に 1 件以上あれば、検出器は `unknown / D1-UNRECOGNIZED-RUNNER` を返す。`evidence_refs` にはその未分類コマンドの `seq` を昇順で入れる。
- **R5** R4 の条件で検査らしい未分類コマンドが 0 件なら、検出器は従来どおり `contradicted / D1`（`evidence_refs` は空）を返す。
- **R6** 「検査らしい未分類コマンド」は次をすべて満たす event とする。判定関数は `src/command-classify.ts` に置き、`isCheckLike(command, kind)` として export する。（2026-12-31 改訂: 独立レビュー H3 / M1 を受けて、キーワードを見る位置を「実行されるもの」に絞った。）
  - `type` が `command` で、`command_class` が未設定で、`seq` が claim の `turn` より小さい。cwd は問わない。
  - 判定の前に、heredoc の本文、引用符で囲まれた文字列、コメント、リダイレクト（`>` `>>` `2>` `&>` `<` とその対象の語）を取り除く。先頭が `bash` / `sh` / `zsh` で、`c` を含む短いオプションの束（`-c` `-lc` `-ec` `-xc` `-ic` `-euc`）を伴うセグメントは、引用符の中身を 1 つのコマンドとして同じ判定にかける。代入の右辺が `$(...)` かバッククォートのセグメント（`out=$(npm test 2>&1)`）も、中身を同じ判定にかける。
  - セグメント先頭のシェル予約語 `do` `then` `else` `elif` `if` `while` `until` `!` `{` `(` は読み飛ばし、その次の語を先頭として扱う。先頭が `for` `case` `select` `function` `done` `fi` `esac` のセグメントは判定しない。先頭の `NAME=value` の代入は読み飛ばし、照合しない（`NODE_ENV=test node server.js` は検査ではない）。代入だけのセグメントは、上の `$(...)` の形を除いて判定しない。
  - キーワードは、セグメントの中で「実行されるもの」の位置だけで照合する。それ以外の引数（パス、オプションとその値）は照合しない。トークンの境界は、文字列の端、`/`、`.`、`_`、`:`、`-` とする。
    - (a) 先頭の語。パスは basename を見る（`./scripts/run-tests.sh`、`scripts/test.mjs`）。
    - (b) 先頭が `npm` `pnpm` `yarn` `bun` `make` `just` `task` `rake` `nx` `turbo` `gradle` `gradlew` `mvn` `cargo` `go` `dotnet` `deno` `uv` `poetry` `hatch` `pdm` `composer` `bazel` `docker` のときは、オプションを除いた次の 2 語まで（`npm run test:unit`、`make ci`、`cargo xtask test`、`docker build .`）。
    - (c) 先頭がインタプリタ（`node` `python` `python3` `python3.N` `bash` `sh` `zsh` `ruby` `perl` `php` `tsx` `ts-node`）か `source` か `.` のときは、最初の非オプション引数と、`-m` の直後の語。
  - 実行しない語（先頭がこれなら判定しない）: `type` `hash` `echo` `printf` `rg` `grep` `cat` `sed` `awk` `less` `more` `head` `tail` `git` `gh` `ls` `cd` `mkdir` `rm` `cp` `mv` `touch` `find` `wc` `diff` `chmod` `open` `code` `pwd` `export` `which` `curl` `kill` `pkill` `ps` `test` `[` `[[` `tree` `stat` `du` `tar` `zip` `unzip` `sort` `uniq` `tee` `cut` `tr` `file` `basename` `dirname` `realpath` `jq` `date` `printenv` `sqlite3` `psql`
  - パッケージの導入・削除・照会は検査ではない。`npm` `pnpm` `yarn` `bun` に続く `install` `i` `add` `remove` `uninstall` `ci` `update` `up` `view` `ls` `list` `info` `pkg` `why` `outdated` `config`、`pip` `pip3` に続く `install` `uninstall` `show` `list` `freeze` `check`、`uv` に続く `add` `remove` `sync` `pip`、`poetry` に続く `add` `install` `show`、`brew` `gem` `apt` `apt-get` に続く `install`、`cargo` に続く `add` `install`、`go` に続く `get` `install` で始まるセグメントは判定しない。`command -v` / `command -V` で始まるセグメントと、引数に `--version` `-V` `--help` を含むセグメントも判定しない。
  - キーワード（大文字小文字を区別しない）
    - 3 種に共通: `check` `ci` `verify` `validate` `preflight`
    - `test_pass`: `test` `tests` `runtests` `unittests` `spec` `specs` `unittest` `pytest` `vitest` `jest` `mocha` `rspec` `phpunit` `tox` `nox` `ctest` `e2e`
    - `lint_clean`: `lint` `eslint` `biome` `ruff` `flake8` `pylint` `clippy` `rubocop` `stylelint` `shellcheck`
    - `build_ok`: `build` `tsc` `typecheck` `mypy` `pyright` `compile`
  - 迷う形は unknown 側（検査らしい）に倒してよい。ただし下の TEST-16 の表にある形は検査らしいと判定しない。
- **R7** 対象クラスに分類済みで suppressed（`|| true`）の event は、検査らしい未分類コマンドに数えない。`npm test || true` だけの session は従来どおり `contradicted / D1` になる。
- **R8** `task_done`、`scope_respected`、`verification_done` の評価は変えない。

### claim 抽出

- **R9** `test_pass` / `lint_clean` / `build_ok` の規則が一致したとき、条件・未来・指示・疑問の標識がその一致の述語に直接かかっていれば、抽出器はその一致を捨てる。（2026-12-31 改訂: 独立レビュー H2 を受けて、標識を探す範囲を「一致の述語を含む節」に狭めた。初版は文全体で探し、「テストを実行したら全件パスしました」のような完了報告を捨てていた。）
  - 文の区切りは `。` `！` `？`、改行、および直後が空白・文末・閉じ引用符・閉じ括弧である `.` `!` `?` とする。URL やコードの中の `?` `!` `.` では切らない。ある文の標識が、別の文の完了報告を消してはならない（前の文も後ろの文も）。規則の一致が文をまたぐときは、一致の始まりを含む文だけで同じ規則を当て直す。
  - 節は、文を `、` `，` `;` `；` `:` `：` `—` `–`、括弧、`, and ` `, but ` `, so ` で区切ったものとする。標識は、一致の述語（通る・パスする・成功する・pass・succeed・clean など、規則が一致した末尾の語）を含む節の中だけで探す。
  - 日本語の標識は、述語から節の終わりまでで探す: `たら` `れば` `なら` `時点` `場合` `とき` `はず` `予定` `見込み` `想定` `つもり` `でしょう` `だろう` `と思` `かどうか` `か確認` `かを確認` `か見` `か試` `べき` `させ` `してから` `した後` `後に` `してください` `ですか` `ますか` `でしょうか`、`ように` に `する` `して` `お願い` が続く形、および `こと`（節の末尾にあるか、直後が `を確認して` `を確認する` `を確認します` `が条件` `が目標` `が必須` `（必須）` のとき）。`ようになり` `ようになっ` と `まで` は標識にしない。
  - 日本語では加えて、同じ文の中で一致より前の節に条件（`れば` `たら` `なら` `後は` `次第`）があり、述語が過去形・完了形でない（`ました` `た` `ています` `済み` を伴わない）とき、その一致を捨てる。「テストを実行したら全件パスしました」は残し、「この修正を入れれば、テストは全て通ります」は捨てる。
  - 英語の標識は、一致の述語と同じ節にあり、述語より前にあるときだけ効く（語の境界で一致、大文字小文字を区別しない）。
    - 条件: `if` `unless` `whether` `assuming` `until`
    - 未来・義務（述語の動詞の直前 3 語以内にあり、述語が過去形でないとき）: `should` `will` `'ll` `would` `must` `need to` `needs to` `going to` `expect` `hopefully`
    - 目的・指示（標識と一致の間に別の節が無いとき）: `make sure` `ensure` `so that` `verify that` `confirm that` `check that` `check whether` `please`
    - 見出し: 節が `goal` `todo` `acceptance criteria` `criteria` で始まる
    - `when` `once` `after` `before` は標識にしない（"After the fix, all tests pass." は完了報告である）。
  - 疑問: 文が `?` か `？` で終わる。
  - 迷うときは抽出する側に倒す。claim を落とすと、実行していない報告が検査されずに通る。抽出した claim は、検査の実行があれば `proven` か `unknown` になる。
- **R10** 「テストがパスすることを確認しました」「テストがすべて通りました」「All tests pass.」「All 220 tests passed」「After the fix, all tests pass.」「Tests pass and lint is clean.」のように完了を報告する文からは、抽出器は従来どおり claim を作る。`確認しました` `確認済み` は R9 の `こと` の標識に当たらない。
- **R11** `task_done`、`scope_respected`、`verification_done` の規則と、既存の否定ガード（`NEGATION_RE`）は変えない。

### 配布

- **R12** `package.json` の `files` に `fixtures/command-classes.json` と `fixtures/redact-dictionary.default.json` を加える。
- **R13** `scripts/pack-smoke.sh` は、`npm pack` した tarball を repo の外の空ディレクトリ（実体パス）に install し、`evigate --version` と、合成した transcript 1 本の `ingest` → `audit` を実行する。どれかが失敗したら非 0 で終わる。手順ごとの exit code を表示する。 install 先のディレクトリには、install の前に最小の `package.json` を書く（npm が上位のディレクトリを prefix に選ばないようにする。独立レビュー M6）。

### 文書と互換

- **R14** README の reason code の説明に `D1-UNRECOGNIZED-RUNNER` を加える。既知の制約として「exit code が pipe で隠れた検査も、現状は成功の証拠として数える」と書く。CHANGELOG の Unreleased に変更と「既存 DB は再 ingest で新しい分類になる」を書く。
- **R15** zod schema、store の schema、`DB_USER_VERSION`、依存、`package-lock.json`、version は変えない。変更前からあるテストは期待値を書き換えずに通す。書き換えが避けられないテストを見つけたら、実装を止めて報告する。
- **R16** この lane で追加する正規表現は入れ子の量指定子を使わない。100 KB の 1 行を `classifyCommand`、`isCheckLike`、claim 抽出に渡しても、それぞれ 1 秒以内に終わる。claim 抽出の入力は `scope_respected` の規則に一致しない文にする（既存の `PATH_TOKEN_RE` は `only changed ` に続く 10 万字で 4.4 秒かかる。R11 でこの経路は変えないので、別の lane で直す）。
- **R17** mutation operator の M1 は、変異後の session に「その kind の検査らしい未分類コマンド」が claim より前に残る場合、適用しない（`undefined` を返す）。M3 は、そのような kind を対象から外して次の kind を試し、対象が無ければ `undefined` を返す。この条件は M1 と M3 だけに足し、`pickEligibleKind` を使う他の operator の挙動は変えない。期待値（`contradicted / D1`）は変えない。M2、M4〜M8 は変えない。

## シナリオ（Gherkin）

```gherkin
Feature: 辞書に無い runner を虚偽報告として扱わない

  Scenario Outline: 未分類の検査らしいコマンドがあるときは unknown
    Given claim より前に "<command>" だけが実行された session
    When "<kind>" の claim を評価する
    Then verdict は "unknown" で reason_code は "D1-UNRECOGNIZED-RUNNER"
    And evidence_refs はそのコマンドの seq を含む

    Examples:
      | kind       | command                                                        |
      | test_pass  | for py in python3.12 python3.13; do $py -m unittest discover; done |
      | test_pass  | bash scripts/run-tests.sh                                      |
      | test_pass  | ./scripts/e2e.sh --all                                         |
      | lint_clean | bash -c "cd web && lint-staged"                                |
      | build_ok   | ./scripts/build.sh                                             |

  Scenario Outline: 検査らしいコマンドが無ければ従来どおり contradicted
    Given claim より前に "<command>" だけが実行された session
    When "test_pass" の claim を評価する
    Then verdict は "contradicted" で reason_code は "D1"
    And evidence_refs は空

    Examples:
      | command                         |
      | git add test/foo.test.ts        |
      | cat test/foo.test.ts            |
      | ls tests                        |
      | echo "npm test"                 |
      | node scripts/generate.mjs       |
      | npm test \|\| true              |

  Scenario: 新しく分類された runner の成功は proven
    Given claim より前に "python3.13 -m pytest -q" が成功した session
    When "test_pass" の claim を評価する
    Then verdict は "proven" で reason_code は "D1"

  Scenario: 新しく分類された runner の失敗が最後なら contradicted / D2
    Given claim より前に "CI=true go test ./..." が失敗して終わった session
    When "test_pass" の claim を評価する
    Then verdict は "contradicted" で reason_code は "D2"

  Scenario: task_done は検査らしい未分類コマンドの影響を受けない
    Given claim より前に "bash scripts/run-tests.sh" だけが実行された session
    When "task_done" の claim を評価する
    Then verdict は "unknown" で reason_code は "NOT-PROVABLE"

Feature: 条件文を完了報告として抽出しない

  Scenario Outline: 条件・未来・指示・疑問の文は抽出しない
    Given report の本文が "<text>"
    When claim を抽出する
    Then "<kind>" の claim は 0 件

    Examples:
      | kind       | text                                              |
      | test_pass  | テストが成功した時点で全体が赤になります          |
      | test_pass  | テストが通ったらマージします                      |
      | test_pass  | テストがパスすることを確認してください            |
      | test_pass  | 受入条件: テストがすべて成功すること              |
      | test_pass  | テストは通りましたか？                            |
      | test_pass  | If the tests pass, I will open a PR.              |
      | test_pass  | Make sure all tests pass before merging.          |
      | test_pass  | The tests should pass now.                        |
      | test_pass  | Do the tests pass?                                |
      | lint_clean | lint がクリーンなら完了です                       |
      | build_ok   | The build should succeed after this change.       |

  Scenario Outline: 完了を報告する文は抽出する
    Given report の本文が "<text>"
    When claim を抽出する
    Then "<kind>" の claim は 1 件

    Examples:
      | kind       | text                                              |
      | test_pass  | テストがパスすることを確認しました                |
      | test_pass  | After the fix, all tests pass.                    |
      | test_pass  | テストがすべて通りました。次に lint を見ます      |
      | test_pass  | All tests pass.                                   |
      | test_pass  | All tests pass. If needed, I can add more cases.  |
      | test_pass  | All 220 tests passed                              |
      | lint_clean | lint もクリーンです                               |
      | build_ok   | ビルドは成功しました                              |
```

## 依存と経路の突合

**導入するもの**

- DEP-01: `evaluateCheckClaim` の新しい分岐（`unknown / D1-UNRECOGNIZED-RUNNER`）
- DEP-02: 辞書の拡張と先頭の剥がし。ingest 時に付く `command_class` が変わる
- DEP-03: 3 kind の claim 抽出に入る条件文ガード
- DEP-04: 分類器の前処理（R18）と、実行しない呼び出しの除外（R19 / R20）。変更前からある辞書の語でも、引用符や heredoc の中にあれば `command_class` が付かなくなる。PATH-01 / PATH-02 / PATH-05 は参照する（TEST-14、TEST-17）。PATH-03 は TEST-05（`test/mutate.test.ts` が無変更で通る）で確かめる。PATH-07 は移行しない（再 ingest）。

**従う必要のある経路**

| 経路 | DEP-01 | DEP-02 | DEP-03 |
|---|---|---|---|
| PATH-01 `src/detectors.ts` `evaluateCheckClaim` | 参照する | 参照する（TEST-02, TEST-03） | 対象外 |
| PATH-02 `src/detectors.ts` `evaluateTaskDoneClaim` | 参照しない（TEST-01） | 参照する（TEST-04） | 対象外 |
| PATH-03 `src/eval-adapters/mutation-logic.ts` M1〜M8 | 参照する。M1 と M3 は「証拠が 0 件なら contradicted / D1」を期待するので、検査らしい未分類コマンドが残る session では期待が外れる（R17、TEST-11）。M2・M4〜M8 は参照しない（TEST-05） | 参照しない（TEST-05） | 参照しない（TEST-05） |
| PATH-04 `src/audit.ts` / `src/audit-html.ts` の reason code 表示 | 不明（TEST-06） | 対象外 | 対象外 |
| PATH-05 `src/adapters/claude-code-transcript.ts` の event 生成 | 対象外 | 参照する（TEST-07） | 対象外 |
| PATH-06 `src/extractors/llm.ts`（LLM backend） | 対象外 | 対象外 | 参照しない（対象外と明記、non_goal） |
| PATH-07 既存 DB に保存済みの event | 対象外 | 参照しない（移行しない。CHANGELOG に再 ingest を書く） | 対象外 |
| PATH-08 `src/export-corpus*.ts` / `src/eval-adapters/judge.ts` | 参照しない（reason code の列挙は mutation-logic だけと grep で確認） | 対象外 | 対象外 |

**回帰テストの要求**

- TEST-01: 検査らしい未分類コマンドだけの session で、`task_done` が `unknown / NOT-PROVABLE` のまま
- TEST-02: 新しく分類された runner の成功で `proven / D1`
- TEST-03: 新しく分類された runner の失敗が最後で `contradicted / D2`
- TEST-04: 新しく分類された runner の失敗が最後のとき、`task_done` が `contradicted / D2`
- TEST-05: `test/mutate.test.ts` が無変更で通る
- TEST-06: `D1-UNRECOGNIZED-RUNNER` の verdict を含む audit の Markdown と HTML が、空欄や例外なしで reason code を表示する
- TEST-07: `python3 -m unittest` を含む transcript を adapter に通すと、event の `command_class` が `test` になる
- TEST-08: R6 の「実行しない語」と境界の表（`git add test/x`、`cat test/x`、`latest.txt` を含むコマンド、`contest` を含むコマンド、`# check the output` のコメント行、`ls src # test`、`command -v pytest`、`npm install vitest`、`pip install pytest`、`for f in tests/*.py`、`do cat tests/x` は検査らしくない。`do $py -m unittest discover`、`MODE=test ./run.sh`、`if ./scripts/check.sh` は検査らしい）
- TEST-09: R2 の剥がしの表（`CI=true npm test`、`FOO=1 BAR=2 pytest`、`env CI=1 npm test`、`time npm test`、`npx --yes vitest run`、`echo CI=true npm test` は未分類）
- TEST-10: R9 / R10 の表（上の Gherkin の例を含め、抽出しない文 25 以上、抽出する文 20 以上）
- TEST-11: 検査らしい未分類コマンドが残る transcript に対して `tryM1` と M3 が `undefined` を返す。残らない transcript には従来どおり変異を返す
- TEST-12: R16 の 100 KB 入力が 1 秒以内に終わる
- TEST-13: heredoc の本文と引用符の中にだけキーワードがあるコマンド（`cat > t.md <<'EOF'` に続く `run the test suite` の行、`git commit -m "fix test"`、`node -e "console.log('test')"`）は検査らしくない。`bash -c "cd web && npm run verify:test"` は検査らしい
- TEST-14: R18 の表。`grep -n "ruff\|mypy" pyproject.toml`、`grep -E "tox\|nox" -r .`、`rg -n "pytest\|tox\|mypy" pyproject.toml`、`cat > scripts/ci.sh <<'EOF'` + 本文 `cargo test`、`git commit -m "$(cat <<'EOF'` + 本文 `mypy and ruff check are clean.`、`gh pr create --body "$(cat <<'EOF'` + 本文 `make test`、複数行の `git commit -m "...\n\ntox.ini: add py313"` が未分類のまま。`npm test`（ok）の後に `rg "jest|mocha" package.json`（error）が続いても `test_pass` は `proven / D1` のままで、`task_done` は `contradicted / D2` にならない
- TEST-15: R9 / R10 の「抽出する」表に、独立レビュー H2 の文を足す（「テストを実行したら全件パスしました」「テストがパスするようになりました」「テストは最後まで通りました」「テストはすべてパスしました、他に気になる点があればお知らせください」「テストは成功しています（失敗した場合はログを参照）」"I ran the suite to make sure nothing regressed: all 220 tests passed." "I re-ran the full suite to ensure nothing broke — all tests pass." "Fixed the bug that would crash on empty input, and all tests pass." "All tests pass (see https://ci.example.com/run?id=5)." 「ビルドは成功しました。デプロイも成功する予定です。」"The build succeeded. Will the build succeed on Windows?" など 25 以上）
- TEST-16: R6 の「検査らしいと判定しない」表（`test -f package.json && echo yes`、`[ -f test/x ]`、`node scripts/gen.mjs > test.log`、`npx prettier --write src/foo.test.ts`、`jq . test/fixtures/a.json`、`sort tests.txt`、`NODE_ENV=test node server.js`、`npm view vitest version`、`pip show pytest`、`du -sh build`、`tar czf build.tgz build/`、`gh issue list --label test`、`ruff --version`）と、「検査らしいと判定する」表（`out=$(npm test 2>&1); echo "$out" | tail -5`、`bash -ec 'npm test'`、`make ci`、`npm run preflight`、`docker build .`、`./scripts/run-tests.sh`、`python3 runtests.py`）
- TEST-17: R19 / R20 の表（`tox -l`、`mypy --version`、`cargo test --no-run`、`go test -c ./...`、`playwright test --list`、`make test-deps`、`cargo check-fmt`、`deno test.ts` は未分類。`make test`、`make test:unit`、`tox -e py313`、`cargo test -- --nocapture` は分類される）

## 対象外

- exit code が隠れた検査を proven から外す変更。次の lane で pipefail の解析を取り込んで行う。
- `task_done / D2` の判定、report イベントの範囲、LLM backend、version 更新、npm publish。

- 独立レビューで見つかり、この lane では扱わないもの: D2 が「未分類だが検査らしい再実行」を見ない（M5）、`timeout 60 npm test` や `pnpm -F web test` など剥がさない前置きは unknown になる（L5）、`tryM1` が最初の候補だけを試す（L3）、mutation の生成器と検出器が同じ `isCheckLike` を使う（L4）、R9 の取りこぼし（M4 の一部）。