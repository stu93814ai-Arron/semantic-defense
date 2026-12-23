#!/usr/bin/env bash
# 每個工作區套件：有 typecheck 腳本就跑它（例如 console 的 tsc --noEmit），否則有 tsconfig.json 就 tsc --noEmit
# 各套件皆 --noEmit，不寫共用產物，故並行。失敗即停：逐一 wait 每個子行程 PID 並檢查結束碼。
set -euo pipefail
cd "$(dirname "$0")/.."

tmpdir=$(mktemp -d "${TMPDIR:-/tmp}/sd-typecheck-XXXXXX")
cleanup() { rm -rf "${tmpdir:?}"; }
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM

pids=()
logs=()

for d in packages/*/ apps/*/; do
  [ -d "$d" ] || continue
  log="$tmpdir/${d//\//_}.log"
  logs+=("$log")
  (
    if node -e 'process.exit(require("./'"$d"'package.json").scripts?.typecheck?0:1)' 2>/dev/null; then
      echo "typecheck: $d（套件腳本）"
      (cd "$d" && pnpm run -s typecheck)
    elif [ -f "$d/tsconfig.json" ]; then
      echo "typecheck: $d"
      pnpm exec tsc --noEmit -p "$d"
    fi
  ) >"$log" 2>&1 &
  pids+=("$!")
done

rc=0
for i in "${!pids[@]}"; do
  if ! wait "${pids[$i]}"; then
    rc=1
  fi
  cat "${logs[$i]}"
done
exit "$rc"
