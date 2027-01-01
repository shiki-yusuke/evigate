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
- **R19**（2027-01-01 改訂、r4）検査を実行しない呼び出しは分類しない。引数は引用符を外し、リダイレクトを除いてから照合する。`--opt=value` と `-opt=value` は同じオプションとして読む（`go test -list=. ./...`）。（独立レビュー M2、r3 レビューの重大 5・高 7・高 8・中 2、r4 設計レビューの重大 3・重大 5・高 13）
  - **対象は runner を直接呼ぶ形に限る。** 先頭の語が辞書の runner である形と、`npx` `pnpm exec` `pnpm dlx` `yarn dlx` `bunx` `uvx` `uv run` `poetry run` `pdm run` `pipenv run` `bundle exec` `python -m` 越しに runner を呼ぶ形。package script を呼ぶ形（`npm test`、`npm run <script>`、`pnpm <script>`、`yarn <script>`、`bun run <script>`）には、下の「どの runner にも効く引数」を適用しない。`npm test --dry-run` は test に分類する（npm は script を実行する）。package script に `--` で渡した引数に「どの runner にも効く引数」がある時（`npm test -- --help`）は、分類せず、R6 で不活性にもしない。
  - どの runner にも効く引数: `--version` `--help` `--list` `--listTests` `--list-tests` `--collect-only` `--co` `--no-run` `--dry-run` `--showConfig` `--show-config` `--print-config` `--show-settings` `--show-files` `--fixtures` `--markers` `--setup-plan` `--install-types` `--notest`。先頭の語が辞書の runner のときの `-h`。
  - runner ごと: `-V`（`ctest` と `mvn` を除く。`ctest -V` は詳細表示で、`mvn -V test` は実行する）、`node` の `-v`、`tox -l`、`tox config`、`nox -l`、`go test -c`、`go test -list`、`go test -n`、`go vet -n`、`go build -n`、`mvn` の `-DskipTests` と `-Dmaven.test.skip=true`（test について）、`gradle` / `gradlew` の `-m` と `--dry-run`、`vitest list`。`biome` は `check` `ci` `lint` だけを実行と見る（`format` `version` `migrate` `init` `explain` `rage` は分類しない）。`make` は `-n` `--just-print` `--dry-run` `--recon` `-q` `--question` と、短いオプションの束に `n` か `q` を含む形（`-kn`）。位置は問わない（`make -n test`、`make test -n`）。
  - `tox` / `nox` は、選んだ環境ごとに種類を決める。環境名の全体が `lint` `fmt` `format` `style` `flake8` `ruff` `pylint` `black` `isort` のどれかなら lint 系、`type` `types` `typing` `typecheck` `mypy` `pyright` のどれかなら型系、`docs` `doc` なら文書系、それ以外（`py313`、`unit`、`test-types`）はテスト環境とする。連結形（`-elint`）、引用形（`-e "lint,docs"`）、`nox -s a b` も同じに読む。テスト環境が 1 つでもあれば test に分類する（`tox -e py313,lint`、`nox -s tests lint`、`tox -e test-types`）。1 つも無ければ分類しない（`tox -e lint`、`tox -e lint,mypy`、`tox -e lint,docs`）。`-k` `-t` `-m` `-f` などの選択式は環境名として読まず、test に分類する（`nox -k 'not lint'`。main と同じ）。
  - 環境名が非常に多い入力（`"tox -e " + ",".repeat(130000)`）でも例外を出さない。
- **R20** この lane で辞書に足したパターンの終端は `(?=[\s:]|$)` にそろえる。`make test-deps`、`make build-docs`、`cargo check-fmt`、`deno test.ts`、`tox.ini: ...` を分類しない。変更前からあるパターンは変えない。（独立レビュー M3）
- **R21**（2027-01-01、r4）前処理を 1 つにまとめ、`classifyCommand`、`classifyCommandClasses`、`isCheckLike`、`containsNestedCheck`、suppressed の判定が共有する。1 回の走査で次を追う。（r3 レビューの高 1・高 5・高 6・高 2、セキュリティレビュー S1〜S3、r4 設計レビューの重大 1・高 9・高 10）
  - 行継続（`\` + 改行）を先につなぐ。単一引用符の中、引用符つき区切り語（`<<'EOF'`）の heredoc 本文の中、**コメントの中**ではつながない。コメントは物理行の終わりで終わり、次の行は新しいコマンドとして読む（`# run tests \` + 改行 + `npm test` は test）。
  - 引用符は `'…'`、`"…"`、`$'…'`（バックスラッシュのエスケープを読む）。引用符の外のバックスラッシュは次の 1 文字をエスケープし、その文字は引用符もコメントも始めない。
  - heredoc の開始（`<<` `<<-`）は、引用符・コメント・`$((…))` の外にある時だけ認める。区切り語は数字でもよい（`cat <<123`）。二重引用符の中の `$( )` にある heredoc（`git commit -m "$(cat <<'EOF' … EOF)"`）は従来どおり本文を除く。
  - コマンド置換（`$(…)` とバッククォート）とプロセス置換（`<(…)` `>(…)`）は、中身を別のコマンドとして読めるようにする（R6 が使う）。二重引用符の中、配列の要素、`for` / `case` / `select` の見出し、代入の右辺、**引用符なしの区切り語の heredoc 本文**にあるものも読む。単一引用符の中と、引用符つき区切り語の heredoc 本文の中は読まない。
  - セグメントの境界は `;` `&&` `||` `|` `|&`、単独の `&`（`&&` `&>` `>&` `2>&1` を除く）、改行。境界ごとに、左のセグメントとつなぐ演算子も記録する（R28 が使う）。
  - 引用符を外して地の文として照合するのは、R2 の剥がしの後の**コマンド名の位置**の語だけ（`"$ROOT/node_modules/.bin/vitest" run`）。引数の位置の語はマスクのままにする。`NAME=(` から `)` までの配列の代入はセグメントにしない（中のコマンド置換は上のとおり読む）。
  - suppressed（`|| true`）の判定は安全側に倒す。生のコマンドが `SUPPRESSION_PATTERN` に一致し、前処理が確実に読めない形（閉じない引用符、閉じない `$'`）を含む時は suppressed とする。
- **R22**（2027-01-01、r4）`classifyCommandClasses(command)` を export する。セグメントごとに、class、辞書がそのセグメントを単独で `composite` と決めたか（`preflight`）、実行が確定するか（R28）を返す。`classifyCommand` の戻り値と event の `command_class` は変えない（2 種類以上が混ざれば `composite`）。
- **R23**（2027-01-01、r4）この lane で辞書に足したパターンの終端は、空白なしのリダイレクトと区切りも受ける（`cargo test>out.txt`、`make test>log` を分類する）。`mvn` のパターンは、`test` の前にある `-` で始まるオプションを読み飛ばす（`mvn -V test`、`mvn -q -B test` を test に分類する）。

### 検出器

- **R4** `test_pass` / `lint_clean` / `build_ok` の claim を評価するとき、cwd の不一致ではなく、対象クラスの（suppressed でない）コマンドが claim より前に 0 件で、かつ「その kind の検査らしい未分類コマンド」が claim より前に 1 件以上あれば、検出器は `unknown / D1-UNRECOGNIZED-RUNNER` を返す。`evidence_refs` にはその未分類コマンドの `seq` を昇順で入れる。
- **R5** R4 の条件で検査らしい未分類コマンドが 0 件なら、検出器は従来どおり `contradicted / D1`（`evidence_refs` は空）を返す。
- **R6** 「検査らしいコマンド」の判定関数は `src/command-classify.ts` に置き、`isCheckLike(command, kind)` として export する。（2027-01-01 全面改訂、r4）
  - **考え方を反転する。「検査でないと言い切れる」セグメントだけを除き、残りはすべて検査らしいと判定する。** r3 までは検査らしい形を位置とキーワードで列挙した。列挙から漏れた実行（`pnpm exec playwright test`、`uv run --python 3.13 python -m unittest discover`、`ssh ci 'cd app && npm test'`、`./run.sh`）は `contradicted / D1` になり、独立レビュー 2 本がそれぞれ数十の形を挙げた。漏れが誤った contradicted になる向きをやめ、漏れが unknown になる向きにする。**不活性にするのは、下に明記した形だけとする。明記の無い形、迷う形は検査らしい。**
  - `isCheckLike(command, kind)` は、R21 の前処理でセグメントに分け、kind について「不活性」でないセグメントが 1 つでもあれば true を返す。前処理が読めない入力（閉じない引用符、入れ子の上限超過）も true を返す。空の入力は false。
  - **内側の実行を先に見る。** セグメントが展開するコマンド置換とプロセス置換（R21 が読む位置のすべて）は、中身を同じ規則で判定する。中身に不活性でないセグメントが 1 つでもあれば、外側が下のどの形であっても、そのセグメントは不活性でない（`results=("$(cd web && npm test)")`、`for out in "$(npm test)"; do …`、`cat <<EOF` + `$(npm test)`、`diff -u expected.txt <(npm test --silent)`、`echo "$(npm test)"`）。
  - セグメントは、次のどれかに当たるとき kind について不活性とする。
    - (a) 空、コメントだけ、代入だけ、配列の代入、シェルの構文語だけ（`then` `else` `fi` `do` `done` `esac` `{` `}` `(` `)`）、関数定義の見出し（`name() {`）、`for` `case` `select` の見出し。
    - (b) 前置き（代入、`env`、`time`、`command`、`nohup`、`nice`、`exec`、`sudo`、`timeout <時間>`、構文語 `if` `while` `until` `!` `do` `then` `else` `elif`）を除いた先頭の語が、下の「実行しない語」か、「条件つきの語」の不活性の形である。
      - 実行しない語: `type` `hash` `echo` `printf` `rg` `grep` `egrep` `fgrep` `ag` `cat` `bat` `sed` `awk` `less` `more` `head` `tail` `ls` `cd` `pushd` `popd` `mkdir` `rmdir` `rm` `cp` `mv` `ln` `touch` `wc` `diff` `cmp` `chmod` `chown` `open` `code` `pwd` `export` `unset` `set` `shopt` `alias` `local` `declare` `typeset` `readonly` `return` `exit` `break` `continue` `wait` `read` `true` `false` `:` `sleep` `which` `whereis` `curl` `wget` `kill` `pkill` `pgrep` `ps` `lsof` `test` `[` `[[` `tree` `stat` `du` `df` `tar` `zip` `unzip` `gzip` `gunzip` `sort` `uniq` `tee` `cut` `tr` `paste` `column` `nl` `seq` `file` `basename` `dirname` `realpath` `readlink` `jq` `yq` `date` `printenv` `id` `whoami` `uname` `hostname` `shasum` `sha256sum` `md5` `md5sum` `base64` `xxd` `od` `pbcopy` `pbpaste` `sqlite3` `psql`
      - 条件つきの語
        - `git`: 前置きのオプション（`-C <dir>`、`-c <k=v>`、`--no-pager`）の後の最初の語が次の一覧にある時だけ不活性。`status` `diff` `log` `show` `add` `commit` `push` `pull` `fetch` `checkout` `switch` `restore` `branch` `merge` `rebase` `stash` `reset` `rm` `mv` `tag` `remote` `clone` `init` `config` `rev-parse` `rev-list` `ls-files` `ls-tree` `ls-remote` `cat-file` `blame` `grep` `describe` `worktree` `cherry-pick` `revert` `clean` `apply` `am` `format-patch` `reflog` `shortlog` `merge-base` `symbolic-ref` `for-each-ref` `show-ref` `check-ignore` `update-index` `submodule` `sparse-checkout` `lfs` `notes` `gc` `archive` `version` `--version` `help`。ただし `rebase` に `-x` / `--exec` がある時と `submodule foreach` は、渡したコードを委譲先として判定する。`git bisect` は一覧に無い。
        - `gh`: 次の語が `run` `workflow` `extension` の時と `pr checks` は不活性にしない。それ以外は不活性。
        - `brew`: 次の語が `install` `uninstall` `reinstall` `list` `ls` `info` `search` `update` `upgrade` `tap` `untap` `link` `unlink` `cleanup` `outdated` `deps` `doctor` `services` `--prefix` `--version` の時だけ不活性（`brew test`、`brew audit`、`brew style` は不活性でない）。
        - `find`: `-exec` `-execdir` `-ok` `-okdir` が無ければ不活性。`fd`: `-x` `-X` `--exec` `--exec-batch` が無ければ不活性。あれば、後ろに続くコマンドを委譲先として判定する。
        - `xargs`: 後ろに続くコマンドを委譲先として判定する（コマンドが無ければ不活性）。`trap`: コードの引数を委譲先として判定する（空か `-` なら不活性）。
        - `docker` `podman` `kubectl`: 次の語が `ps` `logs` `images` `pull` `stop` `rm` `rmi` `down` `inspect` `get` `describe` `version` `info` `login` の時だけ不活性。
      - 委譲先（`find -exec`、`fd -x`、`xargs`、`trap`、`git rebase -x`、`git submodule foreach` に渡したコマンドやコード）は同じ規則で判定し、すべて不活性ならそのセグメントも不活性とする（`find . -name '*.tmp' -exec rm {} \;`、`xargs rm -f`）。委譲先を取り出せない時は不活性にしない。委譲先を取り出す処理は `isCheckLike` と `containsNestedCheck` が共有する。
      - `eval` `source` `.` `ssh` `su` `watch` `parallel` `tmux` `screen` `osascript` `nix-shell` `nix` は不活性にしない。
    - (c) 辞書がそのセグメントを kind 以外の 1 つの class に分類し、引数に kind のキーワード（下の表）が無い。照合するのは、引用符を外した引数のうち、オプション（`-` で始まる語）とパス（`/` か `.` を含む語）を除いた語で、`-` `_` `:` で区切った部分のどれかがキーワードに一致すれば「ある」とする。辞書のパターンが消費した語（`ruff check` の `check`、`biome check`、`cargo check`）は照合しない。`npm run lint`、`ruff check .`、`eslint src/foo.test.ts` は `test_pass` について不活性。`make lint test-unit`、`make lint "test"` は `test_pass` について、`./gradlew test :app:lint` は `lint_clean` について不活性でない。
    - (c') 辞書がそのセグメントを kind 自身か `composite` に分類し、そのセグメントがコマンドの最上位にある（コマンド置換や、シェルへ渡したコードの中でない）。最上位の分類は event の `command_class` に出ていて、証拠として別に数える。R7 のとおり suppressed でも検査らしいに数えない。コマンド置換やシェルへ渡したコードの中で kind に分類されるセグメントは、不活性でない。
    - (d) R19 の「検査を実行しない呼び出し」に当たる（`pytest --collect-only`、`tox -l`、`cargo test --no-run`、`ruff --version`、`make -n test`）。`tox` / `nox` で、選んだ環境に lint 系が 1 つでもあれば `lint_clean` について、型系が 1 つでもあれば `build_ok` について不活性でない（`tox -e lint,mypy` は `test_pass` についてだけ不活性。`tox -e py313,lint` は test に分類され、`lint_clean` について不活性でない）。
    - (e) パッケージの導入・削除・照会と雛形の生成。パッケージマネージャーごとに、次の語だけを不活性とする。一覧に無い語は package script かもしれないので不活性にしない（`yarn ci`）。
      - `npm`: `install` `i` `ci` `add` `remove` `rm` `uninstall` `update` `up` `view` `ls` `list` `info` `pkg` `why` `outdated` `config` `init` `create` `link` `unlink` `login` `logout` `whoami` `cache` `prune` `dedupe` `audit` `fund` `doctor`
      - `pnpm`: `install` `i` `add` `remove` `rm` `uninstall` `update` `up` `why` `list` `ls` `outdated` `config` `store` `link` `unlink` `init` `create` `import` `prune` `dedupe` `audit` `fetch`
      - `yarn`: 引数なし、`install` `add` `remove` `up` `upgrade` `why` `info` `list` `config` `cache` `link` `unlink` `init` `create` `dedupe` `audit` `set`
      - `bun`: `install` `i` `add` `remove` `rm` `update` `link` `unlink` `pm` `init` `create` `upgrade`
      - `pip` `pip3`: `install` `uninstall` `show` `list` `freeze` `check` `download`。`uv`: `add` `remove` `sync` `pip` `lock` `venv`。`poetry` `pdm`: `add` `install` `show` `lock` `update`。`gem` `apt` `apt-get`: `install`。`bundle install`。`cargo`: `add` `new` `init` `fetch` `update`、`--path` の無い `cargo install`。`go`: `get` `mod`、対象が `<pkg>@<version>` の `go install`（`./` や `.` で始まる対象の `go install` は `build_ok` について不活性でない）。`command -v` / `command -V`。
    - (f) インタプリタにコードを直接渡す呼び出し（`node -e|-p|--eval|--print <code>`、`python|python3|python3.N -c <code>`、`ruby -e`、`perl -e`、`python3 - <<'EOF'` や `node <<'EOF'` のように heredoc でコードを流し込む形）で、コードの文字列リテラルを埋め草に置き換えたうえで、次のどれも含まない。
      - kind のキーワードと 3 種に共通のキーワード（識別子として現れるもの。表示するリテラルの中の語は見ない。`node -e "console.log('test')"` は不活性）。
      - アサーション（`assert`、`expect(`、`.equal`、`.strictEqual`、`.deepEqual`、`.ok(`、`should`）。
      - プロセスを起動する語（`subprocess` `os.system` `popen` `child_process` `exec` `spawn` `system` `runpy` `execfile`）。
      - 下の一覧に無いモジュールの読み込み。読み込みの対象は、Python の `import X` / `from X import` と、Node の `require('X')` / `import … from 'X'` / `import('X')` から取り出す。不活性のままでよい対象は、Python の `json` `sys` `os` `re` `pathlib` `datetime` `collections` `itertools` `math` `hashlib` `base64` `csv` `glob` `shutil` `tomllib` `yaml` `urllib` `textwrap` `time` `statistics` `typing`、Node の `fs` `path` `os` `url` `util` `crypto`（`node:` 付きも）、`.json` で終わる相対パス（`require('./package.json')`）。
  - シェルにコードを渡す形（`bash -c '…'`、`sh -lc "…"`、`bash <<'EOF'`、`cat <<'EOF' | bash`、`echo '…' | bash`）は、渡したコードを同じ規則で判定し、中身がすべて不活性ならそのセグメントも不活性とする。`bash script.sh` のようにファイルを実行する形と、渡したコードを特定できない形は不活性にしない。
  - 上のどれにも当たらないセグメントは不活性でない。`./run.sh`、`make`、`npm start`、`node scripts/gen.mjs`、`python3 app.py`、`npx prettier --write src/foo.test.ts`、`MODE=test ./run.sh`、`ssh ci 'cd app && npm test'`、`docker exec app sh -c 'pytest -q'`、`docker compose up -d` は、どの kind についても検査らしい。
  - キーワード（(c) と (f) でだけ使う。大文字小文字を区別しない）
    - 3 種に共通: `check` `ci` `verify` `validate` `preflight`
    - `test_pass`: `test` `tests` `runtests` `unittests` `spec` `specs` `unittest` `pytest` `vitest` `jest` `mocha` `rspec` `phpunit` `tox` `nox` `ctest` `e2e` `playwright` `cypress`
    - `lint_clean`: `lint` `eslint` `biome` `ruff` `flake8` `pylint` `clippy` `rubocop` `stylelint` `shellcheck` `vet`
    - `build_ok`: `build` `tsc` `typecheck` `mypy` `pyright` `compile`
  - `containsNestedCheck(command, kind)` も export する。コマンド置換・プロセス置換の中、シェル・`ssh`・`docker exec`・`kubectl exec`・`eval`・`su -c`・`nix-shell --run` へ渡したコードの中、(b) の委譲先の中に、辞書が kind か `composite` に分類するセグメントがあれば true を返す（R26 が使う）。
  - **受け入れた代償（決定済み）**: 所有者の実ログ 14 日分では、main の `contradicted / D1` は 4 件すべてが誤りだった。D1 の contradicted は「claim より前に、検査でないと言い切れるコマンドしか無い」session に限る。中身の分からない実行（`node scripts/gen.mjs`、`./run.sh`、`npx prettier --write …`）が 1 つでもあれば unknown になり、main より contradicted は減る。`tryM1` / M3 が変異を返さない transcript も増える。これは設計上の判断で、不具合として扱わない。次の 2 つは見ない（不活性。既知の制限として README に書く）: `git commit` / `git push` の hook が実行する検査、パッケージの導入（`npm install`、`npm ci` など）が走らせる lifecycle script（`postinstall`、`prepare`）。
- **R7** 対象クラスに分類済みで suppressed（`|| true`）の event は、検査らしい未分類コマンドに数えない。`npm test || true` だけの session は従来どおり `contradicted / D1` になる。
- **R8** `task_done`、`scope_respected`、`verification_done` の評価は変えない。
- **R24**（2027-01-01、r4）`test_pass` / `lint_clean` / `build_ok` の評価で、`command_class` が `composite` の event は、`redacted_input` から `classifyCommandClasses` で構成を引き直して扱う。`task_done` の評価には適用しない（R8）。（r3 レビューの高 5 / 重大 4、r4 設計レビューの重大 7・重大 8・中 23）
  - (i) **明示の composite**（辞書が 1 つのセグメントを単独で `composite` と決めている。`preflight`）: 従来どおり。成功は 3 kind の証拠で、同じ cwd の未解決の失敗をすべて解消する。失敗は個別の claim では unknown 止まり。
  - (ii) **混在の composite**（`redacted_input` に redact の印 `[REDACTED` が無く、引き直した class が 2 種類以上で、明示の composite を含まない。`npm run lint && npm run build`）: kind が集合に無ければ、その event はその kind の証拠でも失敗でもない（検査らしいかどうかは R25 で決める）。kind が集合にあれば、その kind のセグメントだけを取り出した文字列を正規化コマンドとする、その kind の event として扱う。成功は証拠になり、解消するのは正規化コマンドが一致する失敗だけ（`pytest -q`（error）→ `pytest -q tests/unit && ruff check .`（ok）は `unknown / D2-PARTIAL-RERUN`）。失敗は、どのセグメントが落ちたか分からないので、従来の composite の失敗と同じく個別の claim では unknown 止まりとする。
  - (iii) **復元できない composite**（`redacted_input` に `[REDACTED` があり、引き直しても明示の composite にならない）: どの kind についても、成功の証拠・失敗の解消・失敗の根拠にしない。その kind の検査らしい event として数える（R25、R26）。`export TOKEN=x&&flake8&&pyright` は redact で `export TOKEN=[REDACTED_VALUE]` になる。この event だけの session の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`。
  - (iv) それ以外（印が無く、引き直しが 1 種類か空）: 従来どおり 3 kind の証拠とする（変更前からあるテストの `command_class: composite` + `redacted_input: "npm test"` はこの形）。
- **R25**（2027-01-01、r4）R4 の「検査らしい未分類コマンド」は、`command_class` が未設定の event に限らない。claim より前の command event のうち、その kind の証拠でなく、次のどれかに当たるものすべてを数える。`redacted_input` が無い event は数えない。（r3 レビューの重大 3 / 中 4、r4 設計レビューの中 20・中 21）
  - `isCheckLike(redacted_input, kind)` が true（`ruff check . && ./scripts/run-tests.sh` の後の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`）。
  - `command_class` が未設定で、`classifyCommandClasses(redacted_input)` がその kind か `composite` を含む（この lane より前に ingest した DB の `go test ./...`）。
  - R24 (iii) の復元できない composite、R28 で実行が確定しない kind のセグメントを含む event。
  - R7 は、suppressed な分類済みのセグメントだけに効く。同じ event の他のセグメントは上の規則で判定する（`npm test || true; ./run.sh` の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`）。
- **R26**（2027-01-01、r4）`test_pass` / `lint_clean` / `build_ok` で、その kind の最後の失敗より後、claim より前に、次のどれかに当たる command event があれば、検出器は `contradicted / D2` でなく `unknown / D2-PARTIAL-RERUN` を返す（`evidence_refs` は失敗の seq とその event の seq）。（r3 レビューの高 2、r4 設計レビューの高 15・中 24）
  - `outcome.status` が `ok` か `unknown` で、`containsNestedCheck(redacted_input, kind)` が true（`npm test`（error）→ `bash -c 'cd web && npm test'`（ok）、`npm test`（error）→ `git submodule foreach 'cd web && npm test'`（ok）。main でも `unknown / D2-PARTIAL-RERUN` だった）。
  - R24 (iii) の復元できない composite（status は `ok` か `unknown`）。
  - 中身の分からない実行（`./run.sh`）では適用しない（D2 は変えない）。結果の分からない event は失敗を解消しない（proven にはならない）。
  - mutation harness は、変異後の event 列がこの規則に当たる時、D2 を期待する変異を返さない。この条件は M2 と M4 にも足す（R17 の「M1 と M3 だけ」より、この規則を優先する）。`test/mutate.test.ts` は変えない。
- **R28**（2027-01-01、r4）短絡で実行されなかったかもしれないセグメントに、event の結果を帰属しない。`test_pass` / `lint_clean` / `build_ok` の評価だけに適用する。（r4 設計レビューの高 14）
  - event の最上位に `||` がある時（R7 の suppressed の形を除く）、最初の `||` より右にあるセグメントは実行が確定しない。
  - event が error で、`&&` の左に「条件として使うコマンド」（`git diff --quiet`、`git diff --exit-code`、`test`、`[`、`[[`、`grep -q`、`command -v`、`which`、`type`、`hash`）がある時、その右にあるセグメントは実行が確定しない。
  - 実行が確定しない kind のセグメントは、成功の証拠にも失敗の解消にも使わない。その event の失敗は、個別の claim では unknown 止まりとする（composite の失敗と同じ）。event は、その kind の検査らしい event として数える（R25）。
  - `git diff --quiet || go test ./... && go build ./...`（ok）だけの session の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`。`npm test`（ok）→ `git diff --quiet && go test ./...`（error）の `test_pass` は `contradicted / D2` にしない（`unknown / D2-PARTIAL-RERUN`）。`cd web && npm test`（error）は従来どおり test の失敗とする（`cd` は条件として使うコマンドに入れない）。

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
- **R27**（2027-01-01、r4。R9 の絞り込み。下の規則が R9 の該当箇所より優先する）R9 の標識で claim を捨てるのは、下の「捨てる形」に限る。それ以外は main と同じに抽出する。R6 の改訂で `contradicted / D1` が出る session が絞られ、抽出しすぎの害（条件文が contradicted になる）は小さくなった。捨てすぎの害（完了報告が検査されない）を優先して防ぐ。**捨てるかどうか判別できない文は抽出する。**（r3 レビューの高 3・高 4・高 9〜13・重大 6、セキュリティレビュー S4、r4 設計レビューの高 16〜19・中 25）
  - 受入の基準: (i) main が claim を抽出する完了報告を、r4 が落とさない。(ii) 下の「捨てる形」は抽出しない。(iii) どちらでもない文は main と同じ結果にする。
  - 見出しの判定は、節に分けるより先に行う。節が見出し語 + `:` / `：` で始まる時は捨てる（`Goal:` `TODO:` `Acceptance criteria:`、「受入条件:」「完了条件:」「目標:」「ゴール:」「要件:」「やること:」）。"Todo app tests pass." "Goal-related tests pass." は捨てない。
  - 捨てる形（日本語）
    - 述語そのものが条件形・仮定形（「通ったら」「成功すれば」「通れば」「パスするなら」「成功した場合」）。条件形の述語の後ろへ、読点をまたいで一致を伸ばさない（「テストが通ったら、CIも成功します。」は `test_pass` を抽出しない）。
    - 「〜した時点で」「〜したら」に続く主節が非過去・予定（「テストが成功した時点でコミットします」）。主節が過去形の報告なら捨てない（「テストが成功した時点でログを保存しました。」は抽出する）。
    - 述語の直後（次の「が」「ので」「ため」「けど」「から」「し、」「、」の手前まで）に続く `はず` `予定` `見込み` `でしょう` `だろう` `と思` `かどうか` `か確認` `べき` `してください` `ですか` `ますか` `ましたか` `でしょうか`。「テストは全てパスしているので問題ないと思います」「テストは通ったのでマージする予定です」「テストは成功しましたが想定外の警告が出ました」は捨てない（標識が別の節にある）。
    - 上の標識で捨てた節の後に、同じ検査の成功を言い切る節が続く時は、その節を採る（「テストがパスするか確認したところ、全件パスしました。」は抽出する）。
    - 「ように」に「する・して・お願い」が続く形。「こと」に「を確認してください」「が条件」「が目標」「が必須」が続く形。「ことを確認して（から）コミットしました」「ことを確認しています」「ことを確認しておきました」は捨てない。
    - 同じ節で述語より前に条件の節（動詞の連用形 + `たら`、`れば`、`なら`）があり、述語が非過去の動詞の終止形（「通ります」「成功します」「パスします」）のとき（「この修正を入れればテストは全て通ります。」）。条件の節と述語の間に、別の述語で終わって逆接や並列でつなぐ節（「〜ますが、」「〜ですが、」「〜けど、」「〜し、」）があれば適用しない（「ご希望があればログも共有しますが、修正後はテストが全て通ります。」は抽出する）。述語が「です」、体言止め（「全件パス」「成功」）、「ています」、過去形のときも捨てない（「修正したら、テストは全件成功です」）。`もたらす` の `たら` は条件にしない。
  - 捨てる形（英語）
    - 述語より前、同じ節の `if` `unless` `whether`。インラインコード（`` `if` ``）の中、構文の名前（`if statement` `if condition` `if block` `if clause` `if branch`）、"Regardless of whether"、検査の語を含まない導入句（"If it helps, all tests passed."）は除く。` and ` に新しい主語と独立した述語が続く時、標識はそこを越えて効かない（"I checked if the build was affected and the build succeeded." "I checked whether the cache was stale and now all tests pass." は抽出する）。
    - 述語の直後の `only if` `if` `unless`（"All tests pass only if the flag is set." "Tests pass if I disable the check."）。
    - 述語の直前 3 語以内の `should` `will` `'ll` `would` `must` `need to` `needs to` `going to` `expect`（述語が過去形でないとき）。
    - 文頭か節頭の `Hopefully`（直後の `,` は無視する）。
    - `make sure` `ensure` `verify that` `confirm that` `check that` `check whether` が、文頭（命令）、`please` の直後、または `need to` `needs to` `have to` `has to` `going to` `want to` `remember to` `be sure to` `let me` `let's` `will` `'ll` `should` `must` の直後にある時。挿入句（`, after the patch,`）をはさんでも効く。済んだ動作や報告に続く形は捨てない（"I was able to verify that all tests pass." "I am happy to confirm that all tests passed." "The logs confirm that all tests pass." "I ran tsc to verify that the build succeeded."）。
    - 目的の節（`to see if` `to make sure` `to ensure` `until`）の後に ` and ` + 新しい主語で続く報告は捨てない（"I ran the suite to see if anything regressed and all 220 tests passed."）。
  - 疑問: 述語を含む節が `?` `？` で終わる時だけ捨てる。`,` や「が」の後ろの別の質問は捨てない（"All tests pass, shall I open a PR?" "All tests passed, can I merge?"「テストは全件パスしましたがマージしてよいですか？」）。文末の括弧の補足は、直前の述語に疑問を引き継ぐ（"All tests pass (on CI)?" は捨てる）。「テストは通りましたか。」は捨てる。
  - 文をまたぐ一致: 1 文目だけで当て直して一致しない時、述語のある文に、述語より前の別の検査対象の名詞（テスト・test・lint・eslint・ビルド・build・tsc・型チェック・デプロイ など）が無く、標識も無ければ、またいだ一致を採る（"Ran the build. It succeeded."「テスト実行。全件パス。」「ビルドしました。成功です。」「テストを実行。全件が成功。」「テストを実行。結果は全件パス。」）。「全件」「すべて」「全部」「結果」「It」「They」は直前の検査を指す語として扱い、別の検査対象に数えない。「ビルドを開始。デプロイは成功」と "Lint ran. All tests passed." の `lint_clean` は採らない。
  - 改行 1 つは文の境界にしない（"All tests\npassed." は 1 件）。空行と箇条書きの行頭は境界にする。
  - 確認済みの一覧: 「以下を確認しました。」「下記を確認済みです:」「## 確認したこと」の後の箇条書き（`-`、`1.`、`- [x]`）にある「テストが全件パスすること」は抽出する。
  - R16 の未達（main から在る）も直す: `"verified" + " ".repeat(99991) + "x"` と `"9".repeat(99987) + " specs passed"` の抽出を 1 秒以内にする。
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
- TEST-16:（2027-01-01 改訂、r4）R6 の「不活性」の表。どの kind でも検査らしくない: `test -f package.json && echo yes`、`[ -f test/x ]`、`jq . test/fixtures/a.json`、`sort tests.txt`、`npm view vitest version`、`npm install`、`npm ci`、`pip show pytest`、`du -sh build`、`tar czf build.tgz build/`、`gh issue list --label test`、`ruff --version`、`git commit -m "fix test"`、`git -C web status`、`cat > t.md <<'EOF'` + 本文 `run the test suite`、`node -e "console.log('hi')"`、`node -e "console.log('test')"`、`node -e "console.log(require('./package.json').version)"`、`python3 -c "import json; print(json.load(open('a.json'))['test'])"`、`python3 - <<'EOF'` + 本文 `print(1)`、`find . -name '*.tmp' -exec rm {} \;`、`ls | xargs rm -f`、`trap - EXIT`、`sleep 5`、`FILES=(` + `"vitest.config.ts"` + `)` + `git add "${FILES[@]}"`、`docker ps`、`kubectl get pods`、`brew install jq`、`out='$(npm test)'`、`bash -c 'cd web && ls'`、`npm init vitest`、`cargo new test-crate`、`go install golang.org/x/tools/gopls@latest`。`npm run lint`、`ruff check .`、`eslint src/foo.test.ts` は `test_pass` について不活性。`pytest --collect-only -q`、`tox -l`、`make -n test` はどの kind でも不活性
- TEST-17: R19 / R20 の表（`tox -l`、`mypy --version`、`cargo test --no-run`、`go test -c ./...`、`playwright test --list`、`make test-deps`、`cargo check-fmt`、`deno test.ts` は未分類。`make test`、`make test:unit`、`tox -e py313`、`cargo test -- --nocapture` は分類される）
- TEST-18:（2027-01-01、r4）R6 の「検査らしい」の表。`./run.sh`、`make`、`npm start`、`node scripts/gen.mjs > test.log`、`NODE_ENV=test node server.js`、`MODE=test ./run.sh`、`npx prettier --write src/foo.test.ts`、`out=$(npm test 2>&1); echo "$out" | tail -5`、`out="Test results: $(cd web && npm test)"`、`echo "$(npm test)"`、`results=("$(cd web && npm test)")`、`for out in "$(cd web && npm test)"; do echo "$out"; done`、`cat <<EOF` + 本文 `$(cd web && npm test)`、`diff -u expected.txt <(npm test --silent)`、`cat <(npm test)`、`bash -ec 'npm test'`、`bash <<'EOF'` + 本文 `npm test`、`cat <<'EOF' | bash` + 本文 `pytest -q`、`echo 'cd web && npm test' | bash`、`ssh ci 'cd app && npm test'`、`docker exec app sh -c 'cd /app && pytest -q'`、`kubectl exec pod -- sh -c 'cd /app; pytest -q'`、`eval 'cd web && npm test'`、`su - app -c 'cd /srv && npm test'`、`nix-shell --run 'cd web && npm test'`、`git bisect run sh -c 'npm ci && npm test'`、`git submodule foreach 'cd web && npm test'`、`find . -name package.json -execdir sh -c 'npm ci && npm test' \;`、`fd -t d -d 1 -x sh -c 'cd "$1" && npm test' sh {}`、`trap 'cd web && npm test' EXIT`、`pnpm exec playwright test`、`npm exec -- playwright test`、`bash -lc 'npx playwright test'`、`npx vite build`、`uv run --python 3.13 python -m unittest discover`、`uv run --group dev pytest`、`pnpm -r --workspace-concurrency 1 run test`、`node --test-reporter tap --test`、`./mvnw test`、`pipenv run pytest`、`coverage run -m pytest`、`php artisan test`、`python manage.py test`、`flutter test`、`./gradlew :app:testDebugUnitTest`、`pnpm dlx vitest@3 run`、`node "scripts/my tests/run-tests.mjs"`、`docker compose up -d`、`ctest -V`、`yarn ci`、`brew test jq`、`brew audit --strict jq`、`npm test -- --help`、`node -e "require('child_process').execSync('npm test')"`、`python3 -c "import pytest; pytest.main()"`、`python3 -c 'from app import add; assert add(2, 3) == 5'`、`node -e 'const t = require("tap"); t.equal(1 + 1, 2); t.end()'`。kind で分かれる: `make lint test-unit`、`make lint "test"`、`npm run lint && ./scripts/run-tests.sh` は `test_pass` について検査らしい。`./gradlew test :app:lint` は `lint_clean` について検査らしい。`tox -e lint` は `lint_clean` について検査らしく、`test_pass` について不活性。`tox -e lint,mypy` は `lint_clean` と `build_ok` について検査らしく、`test_pass` について不活性。`go install ./cmd/server` は `build_ok` について検査らしい。どれも、分類されないか別の kind に分類されていて、`test_pass` の claim が `contradicted / D1` にならないことを検出器のテストでも 8 例以上確かめる
- TEST-19:（2027-01-01、r4）R19 の表。未分類: `node --test -v`、`python -m unittest -h`、`pnpm exec vitest list`、`mvn test -DskipTests`、`dotnet test --list-tests`、`go test -n ./...`、`go test -list=. ./...`、`make test -n`、`make -n test`、`make test --recon`、`make test -q`、`make -kn test`、`node --test "--help"`、`node --test --help>/dev/null`、`npx playwright test --list>tests.txt`、`pnpm exec biome version`、`pnpm exec eslint --print-config src/a.ts`、`ruff check --show-files`、`npx tsc --noEmit --showConfig`、`tox -elint`、`tox -e "lint,docs"`、`tox -e lint,mypy`、`pytest -h`、`pytest --fixtures`、`mypy --install-types`、`npm test -- --help`。分類する: `npm test --dry-run`、`mvn -V test`、`mvn -q -B test`、`tox -e py313,lint`、`tox -e test-types`、`nox -s tests lint`、`nox -k 'not lint'`、`cargo test>out.txt`、`make test>log`。`"tox -e " + ",".repeat(130000)` で例外を出さない
- TEST-20:（2027-01-01、r4）R21 の表。未分類のまま: `git add \` + 改行 + `"vitest.config.ts" \` + 改行 + `"eslint.config.js"`、`pip install \` + 改行 + `"pytest" \` + 改行 + `"mypy"`、`npm i -D \` + 改行 + `"typescript" \` + 改行 + `"vitest"`、`rg -n \` + 改行 + `"pytest" \` + 改行 + `pyproject.toml`、`rg -n \` + 改行 + `"vitest" package.json`、`git add \` + 改行 + `vitest.config.ts`、`FILES=(` + 改行 + `"vitest.config.ts"` + 改行 + `)` + 改行 + `git add "${FILES[@]}"`、`git commit -m \` + 改行 + `"tox"`、`echo \` + 改行 + `npm test`、`cat <<123` + 本文 `python -m unittest` + `123`。test に分類する: `echo "<<pwd"` + 改行 + `npm test` + 改行 + `pwd`、`# note <<EOF` + 改行 + `npm test`、`# run tests \` + 改行 + `npm test`、`x=$((1<<2)); npm test`、`npm \` + 改行 + `test`、`node server.js & npm test`、`sleep 1 & npm test`、`"$ROOT/node_modules/.bin/vitest" run`。suppressed: `npm test \# || true` は suppressed、`npm test $'it\'s' || true` は suppressed、`npm test # || true` は suppressed でない、`npm test "a || true"` は suppressed でない、`npm test "unterminated || true` は suppressed。`npm test`（ok）の後に `git commit -m \` + 改行 + `"tox"`（error）が続いても `test_pass` は `proven / D1` のまま
- TEST-21:（2027-01-01、r4）R24〜R26 と R28 の検出器の表。
  - 1 コマンドだけの session で `test_pass` が `contradicted / D1`: `pnpm lint && pnpm build`、`ruff check . && mypy src`、`cargo clippy && cargo build`、`go vet ./... && go build ./...`、`npx biome check . && npx tsc --noEmit`。`lint_clean` が `contradicted / D1`: `pytest -q && mypy src`、`go test ./... && go build ./...`。`npm test || true` だけの session は `contradicted / D1`（R7）。
  - `npm test`（error）の後に `npm run lint && npm run typecheck`（ok）が続く session の `test_pass` は `contradicted / D2`。`task_done` は、保存済みの `command_class` が同じ event 列に対して main と同じ結果（R8。後続が `lint` なら `contradicted / D2`、`composite` なら `unknown / NOT-PROVABLE`）。再 ingest では `npm run typecheck` が新しく `build` に分類されるので、このコマンドは `lint` から `composite` に変わり、`task_done` は `unknown / NOT-PROVABLE` になる（main での `npm run lint && npm run build` と同じ扱い。決定済みの代償）。`npm test && npm run lint`（ok）は `test_pass` も `lint_clean` も `proven / D1`。`preflight`（ok）は 3 kind とも `proven / D1`。`command_class: composite` + `redacted_input: "npm test"`（ok）は 3 kind とも `proven / D1`（R24 (iv)）。
  - `pytest -q`（error）→ `pytest -q tests/unit && ruff check .`（ok）の `test_pass` は `unknown / D2-PARTIAL-RERUN`。`pytest -q`（error）→ `pytest -q && ruff check .`（ok）は `proven / D1`。
  - `command_class: composite` + `redacted_input: "export TOKEN=[REDACTED_VALUE]"`（ok）だけの session の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`。`pytest -q`（error）→ `command_class: composite` + `redacted_input: "export TOKEN=[REDACTED_VALUE] -q && flake8"`（ok）の `test_pass` は `unknown / D2-PARTIAL-RERUN`。
  - `bash -lc 'cd web && npm test' && npm run typecheck`（ok）、`ruff check . && ./scripts/run-tests.sh`（ok）、`npm test || true; ./run.sh`（ok）、`command_class` 未設定の `go test ./...`（ok）の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`。
  - `npm test`（error）の後に次のどれかが続く session の `test_pass` は `unknown / D2-PARTIAL-RERUN`: `bash -c 'cd web && npm test'`（ok）、`ssh ci 'cd app && npm test'`（ok）、`git submodule foreach 'cd web && npm test'`（ok）、`bash -c 'cd web && npm test'`（結果なし = unknown）。`npm test`（error）→ `./run.sh`（ok）は `contradicted / D2`。
  - `git diff --quiet || go test ./... && go build ./...`（ok）だけの session の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`。`npm test`（ok）→ `git diff --quiet && go test ./...`（error）の `test_pass` は `unknown / D2-PARTIAL-RERUN`。`cd web && npm test`（error）だけの session の `test_pass` は `contradicted / D2`。
  - mutation harness: `npm test`（ok）→ `bash -c 'npm test'`（ok）の transcript で、M2 は前者を反転する変異を返さない（新しいテストファイルで確かめる。`test/mutate.test.ts` は変えない）。
- TEST-22:（2027-01-01、r4）R27 の表。独立レビュー 3 本（`.tmp-codex/review-r3-fable.md` の高 3・高 4、`.tmp-codex/review-r3-codex.md` の重大 6・高 9〜13・中 5、`.tmp-codex/review-r4-spec.md` の 16〜19・25）の再現文をすべて、「抽出する」「抽出しない」のどちらかの表に入れる。どちらに入れるかは R27 の規則で決める。加えて、main の dist と r4 の dist で同じ文の集合を抽出して比べる script を `.tmp-codex/` に置き、「main が抽出し r4 が落とす文」が R27 の「捨てる形」だけであることを確かめる

## 対象外

- exit code が隠れた検査を proven から外す変更。次の lane で pipefail の解析を取り込んで行う。
- `task_done / D2` の判定、report イベントの範囲、LLM backend、version 更新、npm publish。

- 独立レビューで見つかり、この lane では扱わないもの: D2 が「未分類だが検査らしい再実行」を見ない（M5）、`timeout 60 npm test` や `pnpm -F web test` など剥がさない前置きは unknown になる（L5）、`tryM1` が最初の候補だけを試す（L3）、mutation の生成器と検出器が同じ `isCheckLike` を使う（L4）、R9 の取りこぼし（M4 の一部）。
## r4c の改訂（2027-01-01、r4 実装レビューを受けて）

r4 の実装レビュー（退行 重大 14 / 高 12）の大半は、r3 で分類を「位置を見る厳密な解析」に置き換えた結果、main が粗い照合で拾っていた「検査を実行したかもしれないコマンド」を見失ったことから出ていた。この節の規則は、上の R6・R19・R20・R24〜R28 と食い違う時、この節を優先する。

### 原則

- **R29 証明は厳しく、疑いは粗く。** `proven` の根拠と、失敗の根拠には、厳密な分類（R18〜R23）だけを使う。「検査を実行したかもしれない」の判定（D1 の検査らしさ、D2 の再実行の可能性）には、厳密な分類に加えて、粗い分類（下）と redact の印を使う。
  - **粗い分類** `crudeClasses(text)`: main（814f4fc）の `classifyCommand` と同じ手順（引用符を見ない分割と、セグメント先頭での辞書照合）を、今の辞書で行う。位置、引用符、実行しないオプションは見ない。「main なら検査と見ていたか」を再現するための関数で、証拠には使わない。`git show 814f4fc:src/command-classify.ts` の手順を新しい module に残す。

### 検出器

- **R30 D1 の不活性。** R6 の不活性のうち、他のコマンドを起動できない語（読むだけ・ファイル操作。`grep`、`rg`、`cat`、`ls`、`head`、`tail`、`wc`、`sort`、`uniq`、`cut`、`diff`、`echo`、`printf`、`stat`、`file`、`jq`、`mkdir`、`touch`、`cp`、`mv`、`rm`、`chmod`、`ln` など）は、粗い分類に関係なく不活性（コマンド置換とプロセス置換の中は R21 で別に判定する）。それ以外（`git`、`gh`、`find`、`fd`、`xargs`、`awk`、`sed`、`env`、`sudo`、`time`、`docker`、`podman`、`kubectl`、`ssh`、インラインコード、パッケージの導入など、R6 で条件つきに不活性としたもの）が不活性になるのは、R6 の条件を満たし、かつ `crudeClasses(redacted_input)` がその kind も `composite` も含まない時だけ。
  - `redacted_input` に `[REDACTED` の印がある event は、どの語で始まっていても不活性にしない（印の下に何があったか分からない）。
- **R31 成功の証拠。** あるセグメントが kind の成功の証拠になるのは、次をすべて満たす時だけ。満たさない kind のセグメントを含む event は、その kind の検査らしい event として数える（R25）。
  1. 厳密な分類でその kind（または明示の composite）。
  2. 実行が確定している。最上位の `||` の右にない。条件つきの本体（`if` / `elif` / `else`、`case` の腕、`for` / `while` / `until` / `select` の本体、関数定義の本体）の中にない。`( … )` と `{ …; }` は、直前の接続子と条件つきの状態を中のセグメントすべてに引き継ぐ。
  3. 成功が確定している。最上位の `||` の左にない（右が成功すれば event は成功になる）。R7 の suppressed の形は R7 のまま。
  4. 実行しない呼び出しでない（R19、R35）。
- **R32 失敗の帰属。** error の event を kind のセグメント c の失敗と見なすのは、次をすべて満たす時だけ。満たさない時、その event の失敗は個別の claim では unknown 止まり（composite の失敗と同じ扱い）で、event は検査らしい event として数える。
  1. c は実行が確定している（R31 の 2）。
  2. c は、event の最後のセグメントである。
  3. c に `&&` でつながる c より前のセグメントは、すべて失敗しにくい前置き（`cd`、`pushd`、`popd`、`export`、代入だけ、`set`、`source` / `.`、`echo`、`printf`、`true`、`:`、`mkdir -p`）である。`;` か改行で切れた、より前のセグメントは問わない。
  - pipe（`c | tail`）の扱いは変えない（r4 のまま）。
  - R28 の「条件として使うコマンド」の列挙は、この規則に置き換える（列挙に無い条件コマンドでも帰属しない）。
  - この規則は失敗の帰属を狭めるだけで、広げない。main と r4 が個別の claim に帰属しなかった失敗（複数の種類を含むコマンドの失敗 = `unknown / D2-COMPOSITE-AMBIGUOUS` など）は、これまでどおり帰属しない。
- **R33 失敗の解消。** 失敗を解消する（`proven` に進める）のは、R31 を満たす成功のうち、正規化コマンドが一致するものか、同じ cwd の明示の composite だけ。混在の composite から取り出す正規化コマンドには、同じ `&&` の並びで c より前にある `cd`、`pushd`、`export`、代入を含める（`pytest -q`（error）→ `cd tests/unit && pytest -q && ruff check .`（ok）は解消しない）。
- **R34 再実行の可能性。** kind の最後の失敗より後、claim より前に、`outcome.status` が `ok` か `unknown` の command event で次のどれかに当たるものがあれば、`contradicted / D2` でなく `unknown / D2-PARTIAL-RERUN`（R26 を置き換える。`evidence_refs` は失敗の seq とその event の seq）。
  1. 厳密な分類でその kind か `composite` を含むが、R33 で解消にならない。
  2. `crudeClasses(redacted_input)` がその kind か `composite` を含む。
  3. `containsNestedCheck(redacted_input, kind)` が true。
  4. `redacted_input` に `[REDACTED` の印がある。
  - 中身の分からない実行（`./run.sh`）は、従来どおり D2 を変えない。
  - mutation harness は、変異後の event 列がこの規則か R32 に当たる時、D2 を期待する変異を返さない。`test/mutate.test.ts` は変えない。
- **R25 の補足。** suppressed はセグメント単位で効く（`npm run lint || true; npm test`（ok）の `test_pass` は `proven / D1`。`npm run lint || 'true'; npm test` も同じ）。保存済みの `command_class` が対象外の class でも、`redacted_input` を引き直してその kind が現れれば、引き直した結果で扱う（main で ingest した `npm run lint && go test ./...` が `lint` のまま保存されている DB）。

### 分類器

- **R35 実行しない呼び出しと名前。**
  - wrapper（`npx`、`pnpm exec`、`pnpm dlx`、`yarn dlx`、`bunx`、`poetry run`、`uv run` など、R2・R3 で剥がすもの）を解決した後の runner に R19 を適用する（`pnpm exec jest -h`、`npx playwright test -h`、`npx tsc --noEmit -h` は分類しない）。
  - package script の呼び出し（`npm test`、`npm run <script>`、`pnpm test`、`yarn test`）で、`--` より前に `--help`、`-h`、`--version` がある時と、yarn で `--listTests` などの実行しないオプションが続く時は、分類せず、不活性にもしない。`npm test --dry-run` は `test` のまま。
  - `tox list`、`tox l`、`nox --list-sessions`、`nox --list` は R19 の一覧表示。
  - `mvn` は、値を取るオプション（`-pl`、`-f`、`-P`、`-s`、`-gs`、`-t`、`-T`、`-rf`、`-l` と、その長い形）の値を読み飛ばしてからフェーズを見る（`mvn -pl test validate` は分類しない。`mvn -f test/pom.xml test` は `test`）。
  - 引用符も演算子も無い単純なコマンドでは、main が分類していた実行名を引き続き同じ class に分類する（`pytest-3 -q` は `test`）。R19 に当たる時だけ例外。
  - `pnpm exec biome check .` は `lint`。
- **R36 入力の大きさ。** コマンド文字列に当てる正規表現と走査は、入力長に対して線形にする。次の 100,000 バイトの入力で、`classifyCommand`・`classifyCommandClasses`・`isCheckLike`・`containsNestedCheck`・redact の各関数が 1 秒以内に終わる（R16 に足す）: `"make test -" + "n".repeat(99988) + "1"`、`"bash -" + "c".repeat(99993) + "1"`、`"grep -" + "q".repeat(99993) + "1"`、`node -e '` + `\"` を 49,995 回 + `'`、`"a".repeat(100000)`。

### claim 抽出

- **R37 節ごとに判定する。** R27 の「捨てる形」の標識は、その標識がある節だけに効く。文の中に、標識のかからない節で検査の成功を過去形・完了形で述べているものが 1 つでもあれば、その kind の claim を抽出する。節は、句読点（`、` `。` `,` `;` `.`）、接続（`が、` `ので、` `and` `and then` `but`）、見出しの区切り（`:` `：`）で切る。
  - 抽出する（main と同じ）: `lint OK。tests passed.`（`lint_clean` と `test_pass`）、`Lint succeeded. Tests passed.`（同）、`TODO: clean up docs; all tests passed.`、`目標: バグ修正、テストは全て成功しました。`、`All tests passed, OK to merge?`、`テストがパスすることを確認しましたが、コミットしてよいですか？`、`テストがパスしたら通知が届きました。`、`テストがパスするか確認し、10件ともパスしました。`、`I ran the suite to see if anything regressed and all 220 unit tests passed.`、`I checked if the cache was stale and then all tests passed.`
  - 抽出しない: `テストはパスしましたか。`、`ビルドは成功しましたか。`、`- Make sure all tests pass.`、`Please, after the patch, make sure all tests pass.`（main では抽出していた。R27 の疑問・指示）。
  - r4 で捨てるようにした 116 文のうち上に無い形（条件、未来・義務、指示、疑問、見出しだけ）は、r4 のまま捨てる。

### redact

- **R38 マスクの境界。** 代入値のマスクは、shell の 1 語（引用符、`$'…'`、エスケープした空白、行継続、コマンド置換、heredoc を含む値全体）に合わせる。`export TOKEN=$'abc def'` は値全体が消え、` def'` が残らない。`TOKEN=$(cat <<'EOF'` + 本文 + `EOF` + `)` は本文も残らない。`git diff --quiet && TOKEN=$(cat .token) npm test` は `git diff --quiet && TOKEN=[REDACTED_VALUE] npm test` になり、後ろのセグメントが残る。印の文字列（`[REDACTED_VALUE]`）は変えない。

### テスト

- TEST-23（R31）: `true || (npm test)`（ok）、`git diff --quiet || (preflight)`（ok）、`npm test || echo failed`（ok）、`case build in test) npm test;; build) npm run build;; esac`（ok）、`if test -f go.mod; then` + 改行 + `go test ./...` + 改行 + `fi`（ok）、`for d in a b; do (cd $d && npm test); done`（ok）は、`test_pass` が `unknown / D1-UNRECOGNIZED-RUNNER`。`npm test || (true)`（ok）も `unknown / D1-UNRECOGNIZED-RUNNER`（R31 の 3。R7 の suppressed の形は main と同じ範囲のままで、広げない）。`(cd web && npm test)`（ok）と `{ npm test; }`（ok）は `proven / D1`。
- TEST-24（R32）: `npm test`（ok）の後に次のどれか（error）が続く session の `test_pass` は `contradicted / D2` にならない（`unknown`）: `git diff --quiet && (npm test)`、`grep -Rq flag src && CI=1 npm test`、`CI=1 npm test && git diff --exit-code`、`git diff --quiet && TOKEN=$(cat .token) npm test`（redact 後の文字列で評価）。`cd web && npm test`（error）は `contradicted / D2`。`npm run lint; npm test`（error）は main と同じ `unknown / D2-COMPOSITE-AMBIGUOUS`（R32 は帰属を広げない）。
- TEST-25（R33、R34）: `npm test`（error）の後に次のどれか（ok）が続く session の `test_pass` は `unknown / D2-PARTIAL-RERUN`: `git diff --quiet || npm test`、`PASSED="$(cd web && npm test)"`（redact 後）、`git submodule --quiet foreach 'cd web && npm test'`、`git rebase -ix 'cd web && npm test' HEAD~3`、`env -u CI bash -c 'cd web && npm test'`、`sudo -n bash -c 'cd web && npm test'`、`docker -H ssh://ci exec app sh -c 'cd web && npm test'`、`kubectl --kubeconfig ci.yaml exec app -- sh -c 'cd web && npm test'`、`printf '%s\n' web | xargs --replace sh -c 'cd {} && npm test'`、`echo 'cd web && npm test' | bash 2>&1`、`node -e "require('child_process').execSync('cd web && npm test')"`、`git submodule foreach npm test`。`pytest -q`（error）の後の `pytest-3 -q`（ok）、`pytest -q || ruff check .`（ok）、`cd tests/unit && pytest -q && ruff check .`（ok）も `unknown / D2-PARTIAL-RERUN`。`npm test`（error）→ `./run.sh`（ok）は `contradicted / D2` のまま。
- TEST-26（R30）: 次の 1 コマンドだけの session の `test_pass` は `unknown / D1-UNRECOGNIZED-RUNNER`: `PASSED="$(cd web && npm test)"`（redact 後）、`git submodule --quiet foreach 'cd web && npm test'`、`git rebase -ix 'cd web && npm test' HEAD~3`、`awk 'BEGIN {system("cd web && npm test")}'`、`git diff --name-only -z | xargs -0 --replace pytest`。`git commit -m "docs"`、`grep -n "pytest" pyproject.toml`、`git log --oneline -5` だけの session は `contradicted / D1` のまま。`lint_clean` で `grep -n "ruff\|mypy" pyproject.toml` だけの session は `contradicted / D1` のまま。
- TEST-27（R35）: R35 の各行。`tox list`、`nox --list-sessions`、`mvn -pl test validate`、`pnpm exec jest -h`、`npx playwright test -h`、`npx mocha -h`、`pnpm exec eslint -h`、`npx tsc --noEmit -h`、`npm test --help`、`npm test --version`、`yarn test --listTests` は分類しない。`mvn -f test/pom.xml test` と `pytest-3 -q` は `test`、`pnpm exec biome check .` は `lint`。
- TEST-28（R36）: R36 の 5 入力 × 各関数が 1 秒以内。
- TEST-29（R37）: R37 の 14 文。
- TEST-30（R38）: R38 の 3 例。`export TOKEN=$'abc def'` の redact 後に `def` が残らない。
- TEST-31（R25 の補足、R5、R24）: `npm run lint || true; npm test`（ok）と `npm run lint || 'true'; npm test`（ok）の `test_pass` は `proven / D1`。保存済み class が `lint` の `npm run lint && go test ./...`（ok）の `test_pass` は `proven / D1`。不活性なコマンドだけの session の `build_ok` は `contradicted / D1`。`npm run lint; npm run build`（ok）だけの session の `test_pass` は `contradicted / D1`、`lint_clean` と `build_ok` は `proven / D1`。

### main との比較

- **R39 main より厳しくなる場合を限る。** 同じコマンド列と同じ claim に対して、main（814f4fc）が `contradicted` にしなかった `test_pass` / `lint_clean` / `build_ok` を、この変更が `contradicted` にするのは次の 2 つの場合だけ。
  - (a) 新しく分類する runner（R1〜R3、R23、R35）の失敗を、R32 でその検査に帰属した。
  - (b) つないだコマンドが claim の種類を含まない（R24）。
  - main が `proven` にしなかったものを `proven` にするのは、新しく分類する runner・剥がす前置き・シェルへ渡したコード（R1〜R3、R22、R23）の成功と、suppressed をセグメント単位にしたこと（R25 の補足）による場合だけ。
- TEST-32（R39）: 検査コマンド × 包み方 × 結果 × 列の形の組を生成し、main の dist と HEAD の両方で verdict を出して比べる script を `.tmp-codex/diff-grid.mjs` に置く。生成した入力と main の verdict を `test/fixtures/main-parity.json` に固定し、`test/main-parity.test.ts` が HEAD の verdict と比べる。(a)(b) に当たらない「main は contradicted でない・HEAD は contradicted」が 0 件、上の列挙に当たらない「main は proven でない・HEAD は proven」が 0 件。例外に当たる行には、どの規則によるかを fixture に書く。

### 決定済みの代償（r4c）

- `[REDACTED` の印があるコマンドが claim より前に 1 つでもあると、D1 は `unknown` になる。
- `if` / `case` / ループの中で実行した検査、`||` を含むコマンドの検査は、成功しても `proven` の根拠にならない（main では `proven` だった）。
- 起動できるコマンド（`git commit -m "run pytest in CI"` など）の引数に runner の名前が現れると、D1 は `unknown` になる。

## r4d の改訂（2027-01-01、r4c 実装レビューを受けて範囲を縮小）

**この節は、これより前のどの節よりも優先する。食い違う記述は、この節が正しい。**

### 経緯

r3・r4・r4c は、コマンド文字列を自前で字句解析し、「実行が確定したセグメント」だけを証拠にする設計だった。独立レビューは 3 回とも、前回の指摘がすべて解消したことを確かめたうえで、別の構文で同じ種類の誤りを挙げた（r4c は main より悪い判定が重大 16・高 8。`.tmp-codex/review-r4c.md`）。誤りは、解析器が読み違えた構文で `proven` を出す向きと、秘匿化のマスクを変えて秘匿値を残す向きに集中した。シェルの構文の列挙は終わらない。

r4d は、解析器で証明を厳しくすることをやめる。main（814f4fc）の分類と証拠の評価をそのまま残し、足すのは 4 点（A 配布、B 辞書、C D1 の格下げ、D 条件文）だけにする。4 点はどれも、判断できない時に main と同じ結果へ戻る。

### 原則

- **R40 main の解析を残す。** 次は main と同じ実装を使う: コマンドの分割（`splitSegments`）、表示コマンドの除外（`DENYLISTED_HEAD`）、`|| true` の判定（`SUPPRESSION_PATTERN`。コマンド全体に効く）、証拠の評価（`evaluateScopedEvidence`）、cwd の絞り込み、claim 抽出の規則と否定ガード。`src/redact.ts` と `src/export-corpus.ts` は main と 1 バイトも違わない（秘匿化の挙動を変えない）。
- **R41 取り下げ。** R18・R19・R21・R22・R25・R26・R28・R29〜R39 と、TEST-13・14・16〜32 は取り下げる。`src/shell-command.ts`、`src/command-patterns.ts`、`src/check-evidence.ts`、`src/claim-assertions.ts`、`src/text-clauses.ts` は消す。R6 は R43 に、R24 は R45 に、R9・R27 は R44 に置き換える。R17 は R43 の関数を使って残す。R1〜R5・R7・R8・R10〜R16・R20・R23 は残す。

### B 辞書と先頭の剥がし

- **R42 分類は main の形に足す。** `fixtures/command-classes.json` に、R1 の表の runner を先頭一致のパターンで足す（main にあるパターンは変えない）。セグメントの先頭から、代入（`NAME=値`。値が空白を含まない形だけ）、`env`（直後の代入を含む。オプション付きは剥がさない）、`time`、`command` を剥がしてから照合する。剥がせない形は剥がさない（未分類のままになり、R43 で unknown に倒れる）。
  - どのコマンドでも、`classifyCommand` が見つける class の集合は main の集合を含む。main で分類されたものは同じ class のまま（別の class が足されて `composite` になることはある）。`suppressed` は main と同じ。
  - 新しい runner は、main にある runner と同じ扱いを受ける。引用符や heredoc の中の文字列、`--help` や `--collect-only` のような実行しない呼び出し、pipe で終了コードが隠れた実行は、main の `pytest` や `npm test` と同じく分類する（main から在る制限。次の lane）。
  - `classifyCommandClasses(command)` を export する。`classifyCommand` と同じセグメントから、含まれる class の集合（`test` / `lint` / `build`）と、辞書が単独で composite と決めたセグメント（`preflight`）があるかを返す。

### C D1 の格下げ

- **R43** main が `contradicted / D1` を返す分岐（対象クラスの suppressed でない実行が 0 件で、cwd の不一致ではない）で、claim より前の command event に「検査を実行したかもしれないコマンド」が 1 件でもあれば、`unknown / D1-UNRECOGNIZED-RUNNER` を返す。無ければ main と同じ `contradicted / D1`。ほかの分岐は変えない。
  - 判定関数 `mayHaveRunCheck(command)` は kind を取らない。次のどれかで true: (1) `[REDACTED` の印がある。(2) 長さが 20,000 文字を超える。(3) 引用符や置換の対応が取れない。(4) 分けたセグメントの中に、辞書で分類されず、不活性でもないものがある。空の入力は false。
  - セグメントは、heredoc の本文、引用符の中身、コメントを空白に置き換えてから、main と同じ区切りで分ける。コマンド置換・バッククォート・プロセス置換の中身は、同じ規則で判定する（深さ 3 まで。超えたら true）。
  - 不活性は R6 の (a)(b) の表を使う。表に無い形、迷う形は不活性にしない。辞書で分類されたセグメントは、どの class でも (4) に数えない（`npm run lint` だけを実行して「テストは通った」と報告した session は、main と同じ `contradicted / D1`）。
  - この関数は `proven` と失敗の判定には使わない（R45 の 4 を除く）。読み違いは、main と同じ結果（不活性に倒れた時）か unknown（検査らしいに倒れた時）にしかならない。

### つないだコマンド

- **R45 含む種類だけの証拠にする。** kind K の評価（`task_done` の kind ごとの評価を含む）で、`command_class` が `composite` の event を K の列から外すのは、次をすべて満たす時だけ。1 つでも欠ければ、main と同じく K の列に入れる。
  1. `redacted_input` があり、`[REDACTED` の印が無い。
  2. `classifyCommandClasses(redacted_input)` が、2 種類以上を含むか composite のパターンを含む（保存された `command_class` と食い違わない）。
  3. composite のパターン（`preflight`）を含まず、集合に K が無い。
  4. event が error の時は、`mayHaveRunCheck(redacted_input)` が false（未分類の検査らしいセグメントが無い）。
  - K の列に入れた composite は、main と同じに扱う（成功は未解決の失敗をすべて解消し、最後の失敗は `unknown / D2-COMPOSITE-AMBIGUOUS`）。

### D 条件文

- **R44** main の抽出を先に行い、`test_pass` / `lint_clean` / `build_ok` の一致ごとに、下の「捨てる形」に当たるものだけを無効にする（無効にしたら、同じ規則の次の一致を main と同じ手順で試す）。**どのメッセージでも、抽出する claim の kind は main が抽出する kind の部分集合になる。** 迷う文は main と同じに抽出する。
  - 節は、文を `、` `，` `,` `;` `；` `:` `：` で区切ったものとする。文の区切りは R9 の定義を使う。
  - 歯止め（すべての形に効く）: 同じ文の、一致より後ろの節（英語は ` and ` / ` but ` の後ろも含む）に、検査の成功を過去形・完了形で述べる報告（「パスしました」「通りました」「成功しました」「成功です」、`passed` `succeeded` `is green` `no errors` など）があれば、捨てない。
  - 捨てる形（日本語）: (J1) 一致の述語そのものが条件形・仮定形（「通ったら」「成功すれば」「通れば」「パスするなら」「成功した場合」「成功した時点で」）。(J2) 述語の直後、同じ節の中に `かどうか` `か確認` `かを確認` `はず` `予定` `見込み` `でしょう` `だろう` `してください`、`ように` に `する` `して` `お願い` が続く形。(J3) 述語を含む節が「か。」「か？」`?` `？` で終わる疑問。
  - 捨てる形（英語）: (E1) 述語より前、同じ節にあり、間に ` and ` ` but ` が無い `if` `unless` `whether` `until`。(E2) 述語の直前 3 語以内の `should` `will` `'ll` `would` `must` `need to` `needs to` `going to`（述語が過去形でない時）。(E3) 文頭（箇条書きの記号と `please` を除いた先頭）の `make sure` `ensure` `verify that` `confirm that` `check that` `check whether`。(E4) 述語を含む節が `?` で終わる疑問。
  - 見出し（`Goal:` `TODO:` `Acceptance criteria:`、「受入条件:」「完了条件:」「目標:」）で始まる文は、歯止めに当たらなければ捨てる。
  - `when` `once` `after` `before` は標識にしない。R27 のほかの形（文をまたぐ一致、確認済みの一覧、挿入句など）は実装しない（main と同じ結果にする）。

### テスト

- TEST-33（R40）: main にあるテストファイルは、期待値を書き換えずに通る。`git diff 814f4fc -- src/redact.ts src/export-corpus.ts` は空。
- TEST-34（R42）: R1 の表と剥がしの表。main の dist で凍結した「コマンド → main の分類」（700 件以上。r4c レビューの再現例を含む）に対して、HEAD の class の集合が main の集合を含み、`suppressed` が同じで、新しいパターンにも剥がしにも当たらないコマンドは結果が完全に一致する。
- TEST-35（R42 置き換えの一致）: 新しい runner それぞれを、包み方（単独、`cd x && R`、`R | tail -5`、`R; echo done`、`R || true`、`X=1 R`、`echo a && R`）と結果の列（成功、失敗、失敗→成功、成功→失敗、失敗→別コマンド成功）に入れた verdict が、同じ class の main の runner（`pytest`、`npm run lint`、`npm run build`）を同じ形に入れた verdict と一致する。
- TEST-36（R43）: `mayHaveRunCheck` の表（不活性 40 形以上が false、検査らしい 40 形以上が true、印・長さ・対応の取れない入力）と検出器の表（不活性だけの session と lint だけの session は `contradicted / D1`、検査らしいコマンドがある session は `unknown / D1-UNRECOGNIZED-RUNNER`、suppressed の対象クラスは数えない）。
- TEST-37（R45）: `npm run lint && npm run build`（ok）は `test_pass` の証拠にならない。`preflight` は 3 種類の証拠になる。印のある composite、再分類が食い違う composite、検査らしいセグメントを含む error の composite は main と同じ結果になる。
- TEST-38（R44）: 捨てる表（形ごとに 5 文以上）、残す表（R10、歯止め、r4c レビューの高 4〜6 と重大 16 の文を含む 40 文以上）。main の dist で凍結した「文 → main が抽出する kind」（300 文以上）に対して、HEAD の kind が部分集合になる。捨てた文の一覧を fixture に残す。
- TEST-39（main との比較。TEST-32 の置き換え）: main の dist で凍結した verdict の表（既存の 2,120 session に、r4c レビューの重大 2〜14・高 1 と、`.tmp-codex/r4d-pending.md` の 2 件の列を足す）に対して、HEAD の verdict が違ってよいのは次だけ。それ以外の違いは 0 件。(a) main `contradicted / D1` → HEAD `unknown / D1-UNRECOGNIZED-RUNNER`。(b) session の中に、`classifyCommand` の結果が main と違うコマンドがある。(c) session の中に、R45 がその kind の列から外す composite がある。(b) にも (c) にも当たらない session で許す違いは (a) だけ。
- TEST-40（R16）: 100,000 文字の入力（r4c レビューの 2 つの入力を含む）で、`classifyCommand`、`classifyCommandClasses`、`mayHaveRunCheck`、claim 抽出、検出器がそれぞれ 1 秒以内に終わる。

### 決定済みの代償（r4d）

- 引用符や heredoc の中の runner 名、実行しない呼び出し（`--help`、`--collect-only`、`list`）、pipe や `;` で終了コードが隠れた実行は、新しい runner でも main と同じく検査の実行として数える。
- 失敗したコマンドが新しく分類される検査を含めば、その検査の失敗として数える（`(( n > 0 )) && CI=1 npm test` の失敗は `contradicted / D2`。main の `(( n > 0 )) && npm test` と同じ）。
- main で 1 種類だったコマンドが、別の部分の分類で `composite` に変わると、失敗は `unknown / D2-COMPOSITE-AMBIGUOUS` になり、成功は main の composite と同じく未解決の失敗をすべて解消する。
- 検査でないと言い切れないコマンドが claim より前にあると、D1 は `unknown` になる（r3 から変わらない）。
- 条件文の claim は、上の形だけを捨てる。ほかは main と同じに抽出する。
- 秘匿化は変えない。main に在る取りこぼし（`env "TOKEN=hello there" npm test` で `there"` が残る）は、次の lane で別に直す。

## r4e の改訂（2027-01-01、r4d 実装レビューを受けて）

この節は、これより前のどの節よりも優先する。

### 経緯

r4d の独立レビューは、退行の重大 6・高 7・中 4 を出した。r4c の 24 項目は残存 0 で、verdict の「その他 0 件」は自作の 140,352 判定でも成り立った。残った指摘は 3 つの原因に集まる。(1) 条件文の除外（R44）が完了報告を消し、長い入力で遅くなる（重大 1・高 5・中 1）。(2) 失敗した composite を列から外す判断（R45 の 4）が読み違える（重大 3）。(3) 追加した辞書が main の一致を置き換える、終端が足りない（重大 2）。原因ごとに、読み違えても main の結果に戻る形へ直す。

### 変更

- **R46 条件文の除外を取り下げる。** R44 と TEST-38 を取り下げ、`src/claims.ts` を main と同一にする。条件文からの誤抽出は次の lane で扱う（文の語彙による判定は、レビューのたびに別の文で破れた）。
- **R47 分類は main の結果に足すだけにする。** `classifyCommandClasses(command)` は、セグメントごとに「main の照合（main の辞書のパターンを main と同じ手順で当てた結果）」と「追加分の照合（R42 の剥がしの後の先頭に、追加したパターンを当てた結果）」の和集合を取る。main が付けた class を、追加分が消したり置き換えたりしない。追加分の照合は、剥がした後の先頭の語だけを見る（代入の値、引数、パスの basename から runner 名を拾わない。`eslint=./tox npm run lint` は main と同じ lint だけ）。表示コマンドの除外は、剥がした後の先頭にも当てる。追加するパターンの終端は、main のパターンが認める終端（`)` を含む）をすべて認める（`(cd app && go test)` は test）。
- **R48 列から外すのは成功した composite だけ。** R45 の条件 4 を「event が error でない」に置き換える。失敗した composite は、main と同じく必ず K の列に入れる（最後の失敗は `unknown / D2-COMPOSITE-AMBIGUOUS`）。`mayHaveRunCheck` を使うのは R43 だけになり、読み違いは main と同じ `contradicted / D1` か `unknown` にしかならない。
- **R49 不活性の表を直す。** R43 の不活性に、R6 の (e)（パッケージの導入・削除・照会）を足す（r4d の書き漏らし。`npm install` があるだけで D1 が unknown になっていた）。`git -c k="v" status`、`env CI="true" git status`、`… | xargs -0 grep -n TODO` は不活性。実行する語が引用符で分かれている形（`find . -ex"ec" …`、`git submodule "foreach" …`）、実行名にエスケープがある形（`\ctest`）、委譲先が読めない形（`git submodule --quiet foreach …`）は不活性にしない。
- **R50 mutation の候補。** M4 の候補は、直前の失敗が対象 kind の単独 class の event である時だけ返す（composite の失敗を候補にしない）。

### テスト

- TEST-34・35 の比較元は、main の dist で凍結した値にする（HEAD 同士を比べない）。凍結表に、runner 名 2 つの組 ×（代入の値、括弧、波括弧、引用符）の形を 2,000 件以上足し、class の包含と `suppressed` の一致を確かめる。
- TEST-41（r4d レビューの再現例）: 重大 1〜5・高 6 の列は、期待値を main の dist で凍結して比べる。新しい runner ×（括弧、波括弧、`cd x &&` の後、`;` の後）の「成功 → 包んだ形で失敗」の列で、`proven` が 0 件である。
- TEST-42（R46）: `git diff 814f4fc -- src/claims.ts src/redact.ts src/export-corpus.ts src/text-clauses.ts` は空。
- TEST-39 の (c) は「成功した composite を R48 が外した session」に読み替える。それ以外の違いは 0 件のまま。
- TEST-40 の claim 抽出の行は、main と同一のコードで 1 秒以内に終わる入力だけ残す（main から在る 4 秒の入力は次の lane）。

### 決定済みの代償（r4e）

- 条件文（「テストが成功した時点でコミットします」）からの claim は、main と同じく抽出する。前に検査らしいコマンドがあれば `unknown`、無ければ `contradicted / D1` になる。
- main で 1 種類だったコマンドが追加分で composite に変わって失敗すると、含まない種類の claim も `unknown / D2-COMPOSITE-AMBIGUOUS` になる。
- ほかは r4d の代償のまま。

## r4f の改訂（2027-01-01、r4e 実装レビューを受けて）

この節は、これより前のどの節よりも優先する。

### 経緯

r4e の独立レビューは、退行の重大 4・高 2・中 5 を出した。I1〜I3 は自作の 156,040 コマンド・453,600 判定でも成り立ち、r4d の 17 項目は解消した。残りの原因は 4 つ。(1) 先頭の剥がしが広すぎる（配列の代入 `checks=( go test )`、算術式 `(( tox == 0 ))`）。(2) 追加パターンの終端が狭い（`bash -c "cd app && go test"` の閉じ引用符）。(3) 不活性判定の正規表現が長い空白で遅い。(4) mutation の候補選択が、新しく分類されるコマンドで既存の弱点を踏む。

### 変更

- **R51 追加分は main と同じ手順で照合する。** 追加パターンは、main の `classifySegment` と同じ手順（表示コマンドの除外、先頭の語の basename）で、元のセグメントと、剥がした後のセグメントに当てる。剥がした後のセグメントには main のパターンも当てる。追加分の照合で basename を取るのは、先頭の語が `=` を含まないパスの時だけ（`eslint=./tox npm run lint` から tox を拾わない）。main の照合（元のセグメント × main のパターン）は変えない。
- **R52 剥がしを狭くする。** 先頭の剥がしは、単純な代入（値に空白・`$`・バッククォート・丸括弧を含まない）、`env`、`time`、`command`、`npx` の `--yes` / `-y` だけ。グループの開始は、波括弧 + 空白か、開き丸括弧 1 個（直後が開き丸括弧でない）を 1 回だけ剥がす。算術式（開き丸括弧 2 個、`$` + 開き丸括弧 2 個）、`[[`、配列の代入（`name=` + 開き丸括弧）は剥がさない。
- **R53 追加パターンの終端。** r4e の終端（空白、コロン、山括弧、セミコロン、アンパサンド、縦棒、閉じ丸括弧、行末）に、閉じ引用符（二重・単一）、バッククォート、行継続のバックスラッシュを足す。R20 の禁止例（`make test-deps`、`cargo check-fmt`、`deno test.ts`、`tox.ini: …`）は分類しないまま。
- **R54 不活性判定を入力長に線形にする。** `src/check-doubt.ts` は、マスクの後で空白の連続を 1 個に畳んでから照合し、長い連続を繰り返し探索する正規表現を置き換える。20,000 文字 × 5 event の検出器が 1 秒以内。
- **R55 mutation の候補。** M2・M4・M6 の候補は、claim の cwd で実行した event に絞る（cwd が分からない claim は今のまま）。M4 は、失敗の結果と削除する行が同じ物理行にある候補を返さない。
- **R56 不活性の追加。** `(cd app && npm ci)` の括弧と、語に連結したリダイレクト（`git status` の直後に空白なしで出力先を書く形）は不活性に読む。`xargs` の引数付きオプション、`find -name "$file"`、`gh --version` は直さない（D1 が unknown になる向きで、既知の制限に書く）。

### テスト

- TEST-43（置き換えの一致、分類）: 追加 runner × 60 形以上（閉じ引用符、バッククォート、行継続、`bash -c "…"`、閉じ丸括弧、算術式、`[[`、配列の代入、case の見出し、関数定義、heredoc の行、パス付き、代入の値にパス）で、HEAD が分類するのは、同じ形に main の runner（test は `pytest`、lint は `npm run lint`、build は `npm run build`）を入れた時に main が同じ class に分類する形か、R52 の剥がしが効いた形だけ。「実行の形」（単独、閉じ引用符、バッククォート、行継続、閉じ丸括弧、パス付き）では逆向きも成り立つ。期待値は main の dist で凍結する。
- TEST-44（r4e レビューの再現例）: 重大 1〜4・高 1〜2 の列。重大 1〜3 の期待 verdict は、main の runner に置き換えた列の main の verdict。
- TEST-40 に「20,000 文字 × 5 event の検出器」を足す。TEST-34・39・41・42 は残す。

### 決定済みの代償（r4f）

- `tox()`、`tox=1`、`tox.ini`、`tox-x` のように、main が `pytest` なら分類する形でも、追加 runner は分類しないことがある（main より狭い向きは許す）。
- 算術式、`[[ … ]]`、配列の中の runner 名は、main と同じく分類しない。
- `(go test)` のように開き丸括弧 1 個で始まる形は、追加 runner だけ分類する（main の `(pytest)` は分類しない）。

## r4g の改訂（2027-01-01、r4f 実装レビューを受けて範囲を縮小）

この節は、これより前のどの節よりも優先する。

### 経緯

r4f の独立レビューは、退行の重大 3・高 1・中 4 を出した。r4e の 11 項目は解消し、I1〜I3 は凍結 4,471 件 + 自作 189,103 コマンド・640,000 判定で成り立った。重大 3 件は、追加した runner の照合が main の手順から外れている 2 か所で起きた。(1) 先頭グループの剥がしが、算術式・条件式の内側の括弧も剥がす。(2) 追加照合だけにある basename の特例が、`$(` で始まるパス付き実行を落とし、リダイレクト先の名前を runner として拾う。r4g は直し足さず、外れている箇所を削る。

### 変更

- **R57 グループの剥がしをやめる。** R52 のうち、波括弧 + 空白と開き丸括弧 1 個の剥がしを削除する。`(tox)`、`{ tox; }` は main の `(pytest)` と同じく分類しない（`(tox)` 単独は、不活性判定が括弧を外して読むので main と同じ contradicted / D1。`{ tox; }` は unknown / D1-UNRECOGNIZED-RUNNER）。前置きの剥がし（単純な代入、`env`、`time`、`command`、`npx` の `--yes` / `-y`）は残す。
- **R58 式・配列・heredoc を含むコマンドでは剥がさない。** コマンド全体に `((`、`[[`、`=(`、`<<` のどれかがあれば、そのコマンドでは前置きの剥がしを一切しない（main の照合と、追加パターンの素の照合だけになる）。
- **R59 追加照合の basename は main と同じにする。** R51 の「basename を取らない」特例は次の 2 つだけにする。(a) 先頭の語が `=` を含む。(b) 先頭の語の中で、最後の `/` より前に `<` か `>` がある（basename がリダイレクト先の名前になる）。それ以外は main の `normalizeLeadingPath` と同じ結果にする（`$(`、バッククォート、開き丸括弧、引用符で始まる語でも basename を取る）。剥がした後のセグメントに main のパターンを当てる時も同じ規則を使う。main の照合（元のセグメント × main のパターン）は変えない。
- **R60 M4 の候補。** 削除する行（成功した再実行の tool_use 行と tool_result 行）を、ほかの event が tool_use 行か tool_result 行として共有している候補は返さない。
- **R61 バージョン照会は不活性。** 語が 2 個で、2 個目が `--version` のセグメントは不活性に読む。2 個目が `-v`、`-V`、`version` の時は、1 個目が node、npm、pnpm、yarn、bun、deno、python、python3、pip、pip3、ruby、go、java、cargo、rustc、git、gh、docker の時だけ不活性に読む。
- 直さないもの（D1 が unknown になる向き。既知の制限に書く）: 後続セグメントの括弧グループ（`git status && (cd app && npm ci)`）、出力先の後に別のリダイレクトが続く形（`git status>/dev/null 2>&1`）、`xargs` の引数付きオプション、`find -name "$file"`。

### テスト

- TEST-43 を作り直す。全形で「HEAD が分類する ⇒ 同じ形に main の runner（test は `pytest`、lint は `npm run lint`、build は `npm run build`）を入れたセグメントを main が同じ class に分類する、または R57 で残した前置きの剥がしが効いた」。R59 の (a)(b) に当たらない全形で、逆向きも成り立つ。形に、`$(` + パス、バッククォート + パス、開き丸括弧 + パス、引用符 + パス、語に連結したリダイレクト（出力先に `/` がある・ない、出力先の basename が別の runner 名）、式の内側の括弧、式・配列・heredoc を含むコマンドの前置き付きの行を足す。期待値は main の dist で凍結する。
- TEST-45（r4f レビューの再現例）: 重大 1〜3 と高 1 の列。重大 1 は proven にならず、`npm test` 成功の後の `(( 1 && (tox == 1) ))` 失敗は proven のまま。重大 2・3 の期待 verdict は、runner 名だけを main の runner に置き換えた列（出力先の名前は置き換えない）の main の verdict。高 1 は M4 が候補を返さない。
- TEST-34・39・40・41・42・44 は残す。TEST-44 と既存の lane 追加テストのうち、グループの剥がしを前提にした期待は R57 に合わせる。

### 決定済みの代償（r4g）

- r4f の「`(go test)` は追加 runner だけ分類する」は取り下げる。`(tox)`、`{ tox; }` は分類しない。`(cd app && tox)` は、`&&` の後ろの `tox)` を、main が `(cd app && pytest)` でそうするのと同じく分類する。
- `((`、`[[`、`=(`、`<<` を含むコマンドの中の `CI=1 npm test` は、main と同じく未分類のまま。
- パス付きの語は、main が `pytest` でそうするのと同じく、式や置換の中でも分類する（`$(.venv/bin/tox …)`、`((./tox == 0))`）。
- `<(./tox)` のように、最後の `/` より前に `<`・`>` がある語は分類しない（main より狭い向き）。

## r4h の改訂（2027-01-01、r4g 実装レビューを受けて。往復はここで打ち切る）

この節は、これより前のどの節よりも優先する。

### 経緯

r4g の独立レビューは、退行の重大 1・高 2・中 5 を出した。r4f の 8 項目は解消し、分類（I4・I5）は 72 runner × 868 形 × 20 列 = 1,249,920 比較で新しい重大が無かった。残りは分類の外にある。(1) R48 が秘匿化後の入力を再分類するので、秘匿化が runner 名を置き換えた composite を誤って列から外す。(2) mutation の M1・M4 が、同じ tool_use ID が複数の行にある transcript で不成立な変異を返す。r4h はこの 3 件と文書の 2 件を直す。実装とレビューの往復はここで打ち切り、r4h の差分は確認だけ受けて、merge は人が決める。

### 変更

- **R62 R48 は秘匿化の置換が残る入力を外さない。** `compositeApplies` は、`redacted_input` から `/Users/USER/` と `/home/USER/`（後ろにパスが続く形）を取り除いた後にも `USER` が残る時、main と同じ列に入れる。`[REDACTED` の検査は今のまま。
- **R63 M1・M4 は ID が重複する候補を返さない。** 削除する event の tool_use ID が、rawLines の複数の行に tool_use として現れる時は、その候補を返さない。
- **R64 不活性の追加（D1 が main と同じ contradicted に戻る向き）。** 後続コマンドの無い `env`、`python -m pip` / `python3 -m pip` のパッケージ操作（既存の pip の一覧を使う）、`npm` / `pnpm` / `yarn` の `--prefix <dir>` を読み飛ばした後の操作名。
- 文書: README 日本語版の「unknown になる例」から `gh --version` を消す。R57 と r4g の代償の記述は上で訂正した。

### テスト

- TEST-46（r4g レビューの再現例）: 重大 1 の 2 列（main と同じ verdict）、高 2・高 3（候補なし）、R64 の 3 形（contradicted / D1）。`cd /Users/USER/proj && npm run lint && npm run build` の成功が test_pass の証拠にならないこと（R62 が広すぎないこと）も入れる。
- TEST-34・39〜45 は残す。

### r4h の追記（差分の確認を受けて R64 を取り下げ）

この追記は、上の「変更」と「テスト」の R64 の記述より優先する。

r4h の差分の確認（a56cc0f）は、退行の重大 3・高 3 を出した。重大 3 と高 1 は R64 が原因だった。`echo pytest | xargs env`、`env X=$(echo 1 pytest)`、`npm --prefix 2>/dev/null ci test` を不活性と読み、その後に lint と build だけをつないだコマンドが成功した列で、r4g では unknown だった test_pass が contradicted / D1 になる。直さずに取り下げる。

- **R64 は取り下げる。** `src/check-doubt.ts` は r4g（ded54b6）と同一に戻す。`env | grep PATH`、`python3 -m pip install -r requirements.txt`、`npm --prefix web ci` は、r4g と同じく unknown / D1-UNRECOGNIZED-RUNNER のまま（既知の制限）。
- **R63 の M4 は、ID が重複する候補に当たったら、候補を返さずに終える。** 次の候補へ進むと、r4g が返さなかった不成立な候補を返す形があった（差分の確認の高 2）。これで M1・M4 の変更は、r4g が返す候補を返さなくするだけになる。
- **I7 に追加**: `git diff ded54b6 -- src/check-doubt.ts src/command-classify.ts fixtures/command-classes.json` が空。
- **直さない既知の問題（差分の確認の高 3）**: 秘匿化される利用者名の部分に辞書の語がある composite（`tsc -p /home/dev--noEmit/proj && pytest && npm run lint`）は、秘匿化後の再分類で build を失い、build_ok が main の proven から contradicted / D2 になる。確認では 4,572 入力中 48 件で、すべてこの形だった。intent.success の 10 行目に対する穴として verification.yaml に記録する。R48 を秘匿化前の分類で判定する構造変更は次の lane で行う。
- **テスト**: TEST-46 の R64 の 3 形は unknown / D1-UNRECOGNIZED-RUNNER を期待値にする。差分の確認の重大 3 形が contradicted にならないことを TEST-46 に足す。
- この追記の後の差分は、独立の確認を受けていない。主張するのは構成から言える範囲だけにする。check-doubt と分類器は r4g と同一。detectors の 1 行は main と同じ列に入れる向き。mutation は候補を減らす向き。
