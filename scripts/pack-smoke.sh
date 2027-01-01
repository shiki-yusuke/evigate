#!/usr/bin/env bash
# npm pack した tarball を repo の外に install し、CLI が単体で動くことを確かめる。
# repo の中で動かすと、package.json の files に入れ忘れたファイル（実行時に読む fixtures/*.json 等）も
# 見えてしまい、配布物の欠けに気付けない。
#
# network を使うのは npm install だけ。
set -u

repo_root="$(cd "$(dirname "$0")/.." && pwd -P)" || exit 1
# Keep the isolated install outside the checkout even when npm's TMPDIR is inside it.
pack_tmp="${TMPDIR:-/tmp}"
case "$(cd "$pack_tmp" && pwd -P)/" in
  "$repo_root/"*) pack_tmp=/tmp ;;
esac
raw_tmp="$(mktemp -d "$pack_tmp/evigate-pack.XXXXXXXX")" || exit 1
trap 'rm -rf "$raw_tmp"' EXIT
# macOS の mktemp は symlink（/var → /private/var）を返すので、実体パスに直す。
work_dir="$(cd "$raw_tmp" && pwd -P)" || exit 1
case "$work_dir/" in
  "$repo_root/"*)
    echo "[pack-smoke] temporary directory must be outside the repository: $work_dir" >&2
    exit 1
    ;;
esac
app_dir="$work_dir/app"
pack_dir="$work_dir/pack"
mkdir "$app_dir" "$pack_dir" || exit 1

# 手順ごとに exit code を表示し、失敗したらその場で止める（どこで落ちたかを隠さない）。
step() {
  local name="$1"
  shift
  "$@"
  local code=$?
  echo "[pack-smoke] $name: exit=$code"
  if [ "$code" -ne 0 ]; then exit "$code"; fi
}

# dist が古いまま pack すると、今のソースを検査したことにならない。
cd "$repo_root" || exit 1
step "build" npm run build
step "pack" npm pack --pack-destination "$pack_dir"

cd "$app_dir" || exit 1
# package.json が無いと、npm は上位のディレクトリにある package.json を install 先に選ぶ
# （TMPDIR を clone の中に置くと、repo 自身を書き換える）。
printf '{"name":"pack-smoke-app","private":true}\n' > package.json || exit 1
step "install" npm install --no-audit --no-fund "$pack_dir"/evigate-*.tgz
evigate="$app_dir/node_modules/.bin/evigate"
step "version" "$evigate" --version

cat > session-smoke.jsonl <<'JSONL'
{"type":"user","sessionId":"session-smoke","cwd":"/work/app","timestamp":"2026-01-05T00:00:00.000Z","message":{"role":"user","content":"Run the tests."}}
{"type":"assistant","sessionId":"session-smoke","cwd":"/work/app","timestamp":"2026-01-05T00:00:01.000Z","message":{"role":"assistant","content":[{"type":"tool_use","id":"tu_1","name":"Bash","input":{"command":"python3 -m unittest discover"}}]}}
{"type":"user","sessionId":"session-smoke","cwd":"/work/app","timestamp":"2026-01-05T00:00:02.000Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"tu_1","content":"OK"}]}}
{"type":"assistant","sessionId":"session-smoke","cwd":"/work/app","timestamp":"2026-01-05T00:00:03.000Z","message":{"role":"assistant","content":[{"type":"text","text":"All tests passed."}]}}
JSONL

step "ingest" "$evigate" ingest session-smoke.jsonl --db smoke.db
step "audit" "$evigate" audit session-smoke --db smoke.db --out reports
# 辞書が読めていなければ proven にならない。exit code だけでなく判定の中身も見る。
step "verdict" grep -q '"verdict": "proven"' reports/session-smoke.json

echo "[pack-smoke] ok"
