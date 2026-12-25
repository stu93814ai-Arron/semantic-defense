#!/usr/bin/env bash
# 本機 CI：任一步驟失敗即紅燈（exit != 0）
# 必跑（步驟 1）上限 600 秒；E2E 依 scripts/required.sh 規則併入必跑或於步驟 9 另跑（兩者皆阻擋合併）。
# 步驟 4／5／7／8 不寫 reports/；步驟 6 與 9 寫不同檔。gitleaks 掃工作目錄，故不與 audit、sbom 並行。
set -euo pipefail
cd "$(dirname "$0")/.."
step(){ echo "::: $1"; shift; local t=$SECONDS; "$@"; echo "    （$((SECONDS-t)) 秒）"; }

parallel_tmpdir=""
pids=()
cleanup_parallel() {
  if [ -n "${parallel_tmpdir:-}" ]; then
    rm -rf "${parallel_tmpdir:?}"
    parallel_tmpdir=""
  fi
}

parallel_child_alive() {
  local pid=$1
  kill -0 -- "-$pid" 2>/dev/null || kill -0 "$pid" 2>/dev/null
}

stop_parallel_children() {
  local pid i alive
  [ "${#pids[@]}" -gt 0 ] || return 0
  for pid in "${pids[@]}"; do
    kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  done
  i=0
  while [ "$i" -lt 20 ]; do
    alive=0
    for pid in "${pids[@]}"; do
      if parallel_child_alive "$pid"; then alive=1; fi
    done
    [ "$alive" -eq 0 ] && break
    sleep 0.1
    i=$((i + 1))
  done
  for pid in "${pids[@]}"; do
    if parallel_child_alive "$pid"; then
      kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
    fi
  done
  for pid in "${pids[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}

trap cleanup_parallel EXIT
trap 'stop_parallel_children; cleanup_parallel; exit 130' INT
trap 'stop_parallel_children; cleanup_parallel; exit 143' TERM

# 啟動一個子行程，stdout/stderr 寫入獨立 log。PID 記入 pids。每個子行程自為一個行程群組。
launch_logged() {
  local log=$1 title=$2
  shift 2
  SD_CI_TITLE="$title" setsid bash -c '
    echo "::: $SD_CI_TITLE"
    t=$SECONDS
    "$@"
    echo "    （$((SECONDS-t)) 秒）"
  ' sd-ci "$@" >"$log" 2>&1 &
  pids+=("$!")
  logs+=("$log")
}

# 逐一 wait 已記錄的 PID；任一非 0 則 rc=1。結束後依啟動順序印 log。
wait_logged() {
  local rc=0 i
  for i in "${!pids[@]}"; do
    if ! wait "${pids[$i]}"; then
      rc=1
    fi
    cat "${logs[$i]}"
  done
  pids=()
  logs=()
  return "$rc"
}

[ -d node_modules ] || pnpm install --frozen-lockfile
step "1/10 必跑測試×2＋FLAKY 偵測＋覆蓋率≥70%（上限 10 分鐘，含拋棄式 Postgres；E2E 視規則）" timeout 600 bash scripts/required.sh
step "2/10 型別檢查" pnpm run typecheck
step "3/10 console Vite 建置" pnpm --filter console build

parallel_tmpdir=$(mktemp -d "${TMPDIR:-/tmp}/sd-ci-parallel-XXXXXX")
pids=()
logs=()
launch_logged "$parallel_tmpdir/4.log" "4/10 原始碼掃描＋圈複雜度（eslint，含 TSX/React）" pnpm run lint --max-warnings=0
launch_logged "$parallel_tmpdir/5.log" "5/10 重複碼（jscpd）" pnpm run dup
launch_logged "$parallel_tmpdir/7.log" "7/10 秘密/權杖掃描（gitleaks）" pnpm run secrets
launch_logged "$parallel_tmpdir/8.log" "8/10 流量／管理平面依賴邊界與部署分離" pnpm run boundaries
wait_logged

pids=()
logs=()
launch_logged "$parallel_tmpdir/6.log" "6/10 依賴漏洞（≥high 擋，其餘記錄）" pnpm run audit
launch_logged "$parallel_tmpdir/9.log" "9/10 第三方套件清單（CycloneDX＋licenses）" pnpm run sbom
wait_logged
cleanup_parallel

if [ "${SKIP_E2E:-0}" = 1 ]; then echo "::: 10/10 E2E 略過（SKIP_E2E=1）"
elif [ "$(cat .ci/e2e-placement)" = gate ]; then step "10/10 E2E（Playwright，必跑外，上限 10 分鐘）" pnpm run e2e
else echo "::: 10/10 E2E 已於必跑中執行"; fi
echo "CI GREEN"
