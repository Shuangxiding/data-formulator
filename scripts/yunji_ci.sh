#!/usr/bin/env bash
# 云集回归 CI 入口：一条命令跑完 前端单测 → 构建 → 重启服务 → e2e 回归 → 界面走查。
#
#   scripts/yunji_ci.sh                  # 全量（不含 SSE，不调外部模型）
#   scripts/yunji_ci.sh --with-sse       # 额外跑 SSE 全链路（需要 DEEPSEEK_API_KEY + 样例 PDF）
#   scripts/yunji_ci.sh --skip-build     # 复用现有 dist
#   scripts/yunji_ci.sh --skip-seed --skip-e2e --skip-walkthrough   # 空数据目录上只跑单测+构建+服务
#   scripts/yunji_ci.sh --data-dir /tmp/yunji-ci-data   # 用隔离数据目录（自动还原种子会话）
#
# 退出码：0 = 全部通过；1 = 有步骤失败。
# 环境说明：e2e / walkthrough 固定访问 127.0.0.1:5567，因此服务会被重启到最新构建。
set -uo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

SKIP_UNIT=0; SKIP_BUILD=0; SKIP_SEED=0; SKIP_E2E=0; SKIP_WALK=0; WITH_SSE=0
DATA_DIR_OVERRIDE=""
while [ $# -gt 0 ]; do
    case "$1" in
        --skip-unit) SKIP_UNIT=1 ;;
        --skip-build) SKIP_BUILD=1 ;;
        --skip-seed) SKIP_SEED=1 ;;
        --skip-e2e) SKIP_E2E=1 ;;
        --skip-walkthrough) SKIP_WALK=1 ;;
        --with-sse) WITH_SSE=1 ;;
        --data-dir) DATA_DIR_OVERRIDE="${2:-}"; shift ;;
        -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
        *) echo "未知参数: $1" >&2; exit 2 ;;
    esac
    shift
done

PY="${REPO_ROOT}/.venv/bin/python"
[ -x "$PY" ] || PY="python3"
OUT_DIR="${YUNJI_CI_OUT:-/tmp/yunji-ci}"
mkdir -p "$OUT_DIR"
SUMMARY=()
FAILED=0

record() { # name status [detail]
    SUMMARY+=("$(printf '%-14s %-4s %s' "$1" "$2" "${3:-}")")
    [ "$2" = "FAIL" ] && FAILED=1
}

echo "==> [1/5] 前端单测 (vitest)"
if [ "$SKIP_UNIT" = "1" ]; then
    record "unit" SKIP
else
    if NO_COLOR=1 npx vitest run > "$OUT_DIR/unit.log" 2>&1; then
        line="$(grep -E '^\s+Tests\s+' "$OUT_DIR/unit.log" | tail -1 | sed 's/^ *//')"
        record "unit" PASS "$line"
    else
        record "unit" FAIL "见 $OUT_DIR/unit.log"
    fi
fi

echo "==> [2/5] 构建前端 (yarn build)"
if [ "$SKIP_BUILD" = "1" ]; then
    record "build" SKIP
else
    if yarn build > "$OUT_DIR/build.log" 2>&1; then
        record "build" PASS
    else
        record "build" FAIL "见 $OUT_DIR/build.log"
    fi
fi

echo "==> [3/5] 种子会话 + 服务"
if [ -n "$DATA_DIR_OVERRIDE" ]; then
    export YUNJI_DATA_DIR="$DATA_DIR_OVERRIDE"
fi
if [ "$SKIP_SEED" = "1" ]; then
    record "seed" SKIP "保留现有会话，不还原种子"
else
    SEED_ARGS=(restore)
    [ -n "${YUNJI_DATA_DIR:-}" ] && SEED_ARGS+=(--data-dir "$YUNJI_DATA_DIR")
    if "$PY" scripts/yunji_seed_fixtures.py "${SEED_ARGS[@]}" > "$OUT_DIR/seed.log" 2>&1; then
        record "seed" PASS "$(tail -1 "$OUT_DIR/seed.log")"
    else
        record "seed" FAIL "见 $OUT_DIR/seed.log"
    fi
fi
if scripts/yunji_local_server.sh restart > "$OUT_DIR/server.log" 2>&1; then
    record "server" PASS "$(grep '服务已启动' "$OUT_DIR/server.log" | tail -1)"
else
    record "server" FAIL "见 $OUT_DIR/server.log"
    printf '%s\n' "${SUMMARY[@]}"
    exit 1
fi

export PATH="$REPO_ROOT/scripts/tools/agent-browser-shim:$PATH"
export AGENT_BROWSER_SHIM_PORT="${AGENT_BROWSER_SHIM_PORT:-9312}"
export AGENT_BROWSER_SHIM_DIR="${AGENT_BROWSER_SHIM_DIR:-$OUT_DIR/ab-shim}"

echo "==> [4/5] e2e 回归"
if [ "$SKIP_E2E" = "1" ]; then
    record "e2e" SKIP
else
    E2E_ARGS=(--json "$OUT_DIR/e2e.json")
    [ "$WITH_SSE" = "1" ] || E2E_ARGS+=(--skip-sse)
    if "$PY" scripts/yunji_e2e_regression.py "${E2E_ARGS[@]}" > "$OUT_DIR/e2e.log" 2>&1; then
        line="$(grep '=== SUMMARY' "$OUT_DIR/e2e.log" | tail -1)"
        record "e2e" PASS "$line"
    else
        record "e2e" FAIL "$(grep '=== SUMMARY' "$OUT_DIR/e2e.log" | tail -1; echo "见 $OUT_DIR/e2e.log")"
    fi
fi

echo "==> [5/5] 界面走查"
if [ "$SKIP_WALK" = "1" ]; then
    record "walkthrough" SKIP
else
    if "$PY" scripts/yunji_ui_walkthrough.py --out "$OUT_DIR/walkthrough" --skip-live-question > "$OUT_DIR/walkthrough.log" 2>&1; then
        line="$(grep '=== SUMMARY' "$OUT_DIR/walkthrough.log" | tail -1)"
        record "walkthrough" PASS "$line"
    else
        record "walkthrough" FAIL "$(grep '=== SUMMARY' "$OUT_DIR/walkthrough.log" | tail -1; echo "见 $OUT_DIR/walkthrough.log")"
    fi
fi

echo
echo "================ 云集回归结果 ================"
printf '%s\n' "${SUMMARY[@]}"
echo "日志目录: $OUT_DIR"
exit "$FAILED"