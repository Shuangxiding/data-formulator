#!/usr/bin/env bash
# 云集本地开发服务启停脚本（data-formulator，127.0.0.1:5567）。
#
#   scripts/yunji_local_server.sh start|stop|restart|status
#
# 要点：
#  - 首次运行会在仓库根生成 .env（已在 .gitignore 中），写入固定的
#    FLASK_SECRET_KEY 与 DF_CODE_SIGNING_SECRET。生产模式否则每次重启
#    Flask secret 随机 → 旧进程签名的派生表刷新会报 Invalid code_signature。
#  - DEEPSEEK_API_KEY 取环境变量，缺省从 ~/.dsh/.credentials.yaml 的
#    refs.DEEPSEEK_API_KEY 读取，不落 .env。
#  - 可用环境变量覆盖：YUNJI_PORT / YUNJI_HOST / YUNJI_DATA_DIR / YUNJI_LOG
#    / YUNJI_ENV_FILE / YUNJI_DSH_CREDENTIALS。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${YUNJI_PORT:-5567}"
HOST="${YUNJI_HOST:-127.0.0.1}"
DATA_DIR="${YUNJI_DATA_DIR:-$HOME/.data_formulator}"
LOG_FILE="${YUNJI_LOG:-/tmp/data_formulator_${PORT}.log}"
ENV_FILE="${YUNJI_ENV_FILE:-$REPO_ROOT/.env}"
DSH_CREDENTIALS="${YUNJI_DSH_CREDENTIALS:-$HOME/.dsh/.credentials.yaml}"
PY="$REPO_ROOT/.venv/bin/python"

read_dsh_key() {
    # 从 credentials.yaml 的 refs 段读 DEEPSEEK_API_KEY（只取第一处）。
    [ -f "$DSH_CREDENTIALS" ] || return 0
    awk '
        /^refs:/ { in_refs = 1; next }
        in_refs && /^[^ ]/ { in_refs = 0 }
        in_refs && $0 ~ /^[[:space:]]+DEEPSEEK_API_KEY:/ {
            sub(/^[[:space:]]+DEEPSEEK_API_KEY:[[:space:]]*/, "")
            gsub(/^["'"'"']|["'"'"']$/, "")
            print
            exit
        }
    ' "$DSH_CREDENTIALS"
}

ensure_env_file() {
    if [ ! -f "$ENV_FILE" ]; then
        umask 077
        : > "$ENV_FILE"
    fi
    local has_flask has_signing
    has_flask="$(grep -c '^FLASK_SECRET_KEY=' "$ENV_FILE" || true)"
    has_signing="$(grep -c '^DF_CODE_SIGNING_SECRET=' "$ENV_FILE" || true)"
    if [ "$has_flask" = "0" ] || [ "$has_signing" = "0" ]; then
        "$PY" - "$ENV_FILE" <<'PYEOF'
import secrets, sys
path = sys.argv[1]
text = open(path).read()
add = []
if "FLASK_SECRET_KEY=" not in text:
    add.append("FLASK_SECRET_KEY=" + secrets.token_hex(32))
if "DF_CODE_SIGNING_SECRET=" not in text:
    add.append("DF_CODE_SIGNING_SECRET=" + secrets.token_hex(32))
if add:
    with open(path, "a") as f:
        if text and not text.endswith("\n"):
            f.write("\n")
        f.write("\n".join(add) + "\n")
PYEOF
    fi
}

current_pid() {
    lsof -ti "tcp:${PORT}" -sTCP:LISTEN 2>/dev/null | head -n 1 || true
}

stop_server() {
    local pid
    pid="$(current_pid)"
    if [ -z "$pid" ]; then
        echo "未在端口 ${PORT} 找到服务进程"
        return 0
    fi
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do
        [ -z "$(current_pid)" ] && break
        sleep 0.25
    done
    pid="$(current_pid)"
    if [ -n "$pid" ]; then
        kill -9 "$pid" 2>/dev/null || true
        sleep 0.5
    fi
    echo "已停止端口 ${PORT} 上的服务"
}

start_server() {
    if [ ! -x "$PY" ]; then
        echo "找不到虚拟环境 Python: $PY（先创建 .venv 或安装依赖）" >&2
        exit 1
    fi
    ensure_env_file
    set -a
    # shellcheck disable=SC1090
    . "$ENV_FILE"
    set +a

    local dsk="${DEEPSEEK_API_KEY:-}"
    if [ -z "$dsk" ]; then dsk="$(read_dsh_key)"; fi
    if [ -z "$dsk" ]; then
        echo "缺少 DEEPSEEK_API_KEY（环境变量或 ~/.dsh/.credentials.yaml）" >&2
        exit 1
    fi

    ( cd "$REPO_ROOT" && \
      PYTHONPATH=py-src \
      DEEPSEEK_ENABLED=true \
      DEEPSEEK_ENDPOINT=openai \
      DEEPSEEK_API_KEY="$dsk" \
      DEEPSEEK_API_BASE=https://api.deepseek.com \
      DEEPSEEK_MODELS=deepseek-chat,deepseek-reasoner \
      LITELLM_LOCAL_MODEL_COST_MAP=True \
      DATA_FORMULATOR_DESKTOP=1 \
      nohup "$PY" -m data_formulator.app --host "$HOST" --port "$PORT" --sandbox local \
        --disable-custom-models --disable-display-keys --data-dir "$DATA_DIR" \
        > "$LOG_FILE" 2>&1 & )

    for _ in $(seq 1 120); do
        if [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://${HOST}:${PORT}/" || true)" = "200" ]; then
            echo "服务已启动: http://${HOST}:${PORT} (pid $(current_pid), log ${LOG_FILE})"
            return 0
        fi
        sleep 0.5
    done
    echo "服务启动超时，最近日志：" >&2
    tail -n 30 "$LOG_FILE" >&2 || true
    exit 1
}

case "${1:-start}" in
    start)
        if [ -n "$(current_pid)" ]; then
            echo "端口 ${PORT} 已有服务进程 (pid $(current_pid))；如需重启用 restart"
            exit 0
        fi
        start_server
        ;;
    stop) stop_server ;;
    restart)
        stop_server
        start_server
        ;;
    status)
        pid="$(current_pid)"
        if [ -z "$pid" ]; then echo "未运行"; exit 1; fi
        code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 "http://${HOST}:${PORT}/" || true)"
        echo "运行中 pid=${pid} http=${code} http://${HOST}:${PORT}"
        ;;
    *)
        echo "用法: $0 {start|stop|restart|status}" >&2
        exit 2
        ;;
esac