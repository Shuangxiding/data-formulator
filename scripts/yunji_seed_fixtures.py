#!/usr/bin/env python3
"""云集回归测试的种子数据：采集 / 还原 e2e + walkthrough 依赖的样例会话。

回归脚本（scripts/yunji_e2e_regression.py、scripts/yunji_ui_walkthrough.py）依赖
几个固定的样例会话（workspace）。它们是本地使用过程中产生的真实会话，本脚本把它
们固化到仓库 `tests/fixtures/yunji/`，换机器/清空数据目录后可以一条命令还原。

用法:
    python3 scripts/yunji_seed_fixtures.py capture          # 从本机数据目录采集到仓库
    python3 scripts/yunji_seed_fixtures.py verify           # 校验仓库里的 fixture 完整
    python3 scripts/yunji_seed_fixtures.py restore          # 把 fixture 还原到本机数据目录
    python3 scripts/yunji_seed_fixtures.py restore --data-dir /tmp/ci-data --force

采集时的瘦身（只动副本，不改本机原会话）:
  - data/ 下 >100KB 且不以 `d_` 开头的输入表 parquet（demo_* 演示数据）只保留前
    `--max-parquet-rows` 行（默认 50）；派生表 d_* 原样保留（图表渲染要用）。
  - scratch/ 下的附件（如 26MB PDF）默认不采集；SSE 回归需要时用 --keep-scratch。
"""

import argparse
import getpass
import json
import os
import shutil
import sys
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_FIXTURES = REPO_ROOT / "tests" / "fixtures" / "yunji"
DEFAULT_DATA_DIR = Path(os.environ.get("DATA_FORMULATOR_HOME", str(Path.home() / ".data_formulator")))

# 回归脚本依赖的样例会话（session id → 用途）。
SESSIONS = {
    "session_20261226_160647_4277": "病区平均住院日：单轮聚焦视图、starter 折叠、图卡、过程展开",
    "session_20261226_133457_078e": "模板问句历史会话（探索建议模板 / clarify）、侧栏第 5 行",
    "session_20261226_163509_fee7": "患者全息诊疗信息 · SRM2023：2 轮、17 个数据源、报告正文",
    "session_20261226_205043_4047": "神经内科数据分析报告：3 轮、11 个数据源",
    "session_20261226_171422_5c8f": "神经内科数据分析：4 轮、3 个数据源、多轮菜单、walkthrough",
}
SHRINK_THRESHOLD_BYTES = 100 * 1024
SHRINK_KEEP_PREFIX = "d_"


def find_user_dir(data_dir: Path, user: str | None) -> Path | None:
    users_root = data_dir / "users"
    if user:
        candidate = users_root / user
        return candidate if candidate.is_dir() else None
    if not users_root.is_dir():
        return None
    dirs = [d for d in users_root.iterdir() if d.is_dir()]
    if len(dirs) == 1:
        return dirs[0]
    # 单用户 localhost 模式下的目录名是 sanitize("local:" + os username)。
    guess = "local" + getpass.getuser()
    for d in dirs:
        if d.name == guess:
            return d
    return None


def shrink_parquet(path: Path, max_rows: int) -> tuple[int, int] | None:
    """把大输入表 parquet 截成前 max_rows 行；返回 (原字节数, 新字节数)。失败返回 None。"""
    before = path.stat().st_size
    try:
        import pandas as pd  # noqa: F401
        import pyarrow.parquet as pq
    except Exception:
        return None
    try:
        table = pq.read_table(path)
        if table.num_rows <= max_rows:
            return None
        df = table.slice(0, max_rows).to_pandas()
        df.to_parquet(path, index=False)
    except Exception as exc:  # 损坏文件不拦，保留原样
        print(f"  ! 跳过截断 {path.name}: {exc}")
        return None
    return before, path.stat().st_size


def copy_session(src: Path, dst: Path, max_rows: int, keep_scratch: bool) -> dict:
    if dst.exists():
        shutil.rmtree(dst)
    shutil.copytree(
        src,
        dst,
        ignore=shutil.ignore_patterns(".workspace.lock", "__pycache__"),
    )
    info = {"session": src.name, "shrunk": [], "scratch_dropped": False}
    scratch = dst / "scratch"
    if scratch.exists() and not keep_scratch:
        shutil.rmtree(scratch)
        info["scratch_dropped"] = True
    data_dir = dst / "data"
    if data_dir.is_dir() and max_rows > 0:
        for p in sorted(data_dir.glob("*.parquet")):
            if p.name.startswith(SHRINK_KEEP_PREFIX):
                continue
            if p.stat().st_size <= SHRINK_THRESHOLD_BYTES:
                continue
            res = shrink_parquet(p, max_rows)
            if res:
                info["shrunk"].append({"file": p.name, "before": res[0], "after": res[1]})
    return info


def cmd_capture(args):
    data_dir = Path(args.data_dir).expanduser()
    user_dir = find_user_dir(data_dir, args.user)
    if not user_dir:
        print(f"找不到用户目录: {data_dir}/users/*")
        return 1
    ws_root = user_dir / "workspaces"
    out = Path(args.out).expanduser()
    out.mkdir(parents=True, exist_ok=True)

    manifest = {
        "description": "云集回归测试样例会话（由 scripts/yunji_seed_fixtures.py capture 生成）",
        "capturedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "maxParquetRows": args.max_rows,
        "keepScratch": bool(args.keep_scratch),
        "sessions": [],
    }
    missing = []
    for sid, purpose in SESSIONS.items():
        src = ws_root / sid
        if not src.is_dir():
            missing.append(sid)
            continue
        info = copy_session(src, out / sid, args.max_rows, args.keep_scratch)
        info["purpose"] = purpose
        manifest["sessions"].append(info)
        print(f"captured {sid}: {len(info['shrunk'])} tables shrunk"
              + (", scratch dropped" if info["scratch_dropped"] else ""))
    if missing:
        print(f"缺少会话: {missing}")
        return 1
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2))
    total = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    print(f"fixtures written to {out} ({total / 1024 / 1024:.1f} MB)")
    return 0


def cmd_verify(args):
    fx = Path(args.fixtures).expanduser()
    manifest_path = fx / "manifest.json"
    if not manifest_path.is_file():
        print(f"缺少 {manifest_path}")
        return 1
    manifest = json.loads(manifest_path.read_text())
    ok = True
    for info in manifest.get("sessions", []):
        sid = info["session"]
        d = fx / sid
        state = d / "session_state.json"
        if not d.is_dir() or not state.is_file():
            print(f"MISSING {sid}")
            ok = False
            continue
        try:
            json.loads(state.read_text())
        except Exception as exc:
            print(f"BAD JSON {sid}: {exc}")
            ok = False
    print("fixtures OK" if ok else "fixtures INCOMPLETE")
    return 0 if ok else 1


def cmd_restore(args):
    fx = Path(args.fixtures).expanduser()
    manifest_path = fx / "manifest.json"
    if not manifest_path.is_file():
        print(f"缺少 {manifest_path}（先跑 capture，或检查是否在仓库根执行）")
        return 1
    manifest = json.loads(manifest_path.read_text())
    data_dir = Path(args.data_dir).expanduser()
    user_dir = find_user_dir(data_dir, args.user)
    if user_dir is None:
        # 全新数据目录：按 localhost 单用户规则推断目录名。
        user_dir = data_dir / "users" / (args.user or ("local" + getpass.getuser()))
    ws_root = user_dir / "workspaces"
    ws_root.mkdir(parents=True, exist_ok=True)

    restored = skipped = 0
    for info in manifest.get("sessions", []):
        sid = info["session"]
        src = fx / sid
        dst = ws_root / sid
        if dst.exists():
            if not args.force:
                skipped += 1
                continue
            shutil.rmtree(dst)
        shutil.copytree(src, dst)
        restored += 1
        print(f"restored {sid}")
    print(f"fixtures restored to {ws_root}: {restored} restored, {skipped} kept existing")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("capture", help="从本机数据目录采集 fixture")
    p.add_argument("--data-dir", default=str(DEFAULT_DATA_DIR))
    p.add_argument("--user", default=None)
    p.add_argument("--out", default=str(DEFAULT_FIXTURES))
    p.add_argument("--max-parquet-rows", dest="max_rows", type=int, default=50)
    p.add_argument("--keep-scratch", action="store_true")
    p.set_defaults(func=cmd_capture)

    p = sub.add_parser("verify", help="校验 fixture 完整")
    p.add_argument("--fixtures", default=str(DEFAULT_FIXTURES))
    p.set_defaults(func=cmd_verify)

    p = sub.add_parser("restore", help="还原 fixture 到数据目录")
    p.add_argument("--fixtures", default=str(DEFAULT_FIXTURES))
    p.add_argument("--data-dir", default=str(DEFAULT_DATA_DIR))
    p.add_argument("--user", default=None)
    p.add_argument("--force", action="store_true")
    p.set_defaults(func=cmd_restore)

    args = ap.parse_args()
    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())