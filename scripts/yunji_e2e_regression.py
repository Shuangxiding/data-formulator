#!/usr/bin/env python3
r"""云集会话视图端到端回归（基线 / 改动后对比用）。

用法:
    python3 scripts/yunji_e2e_regression.py --json /tmp/yunji-e2e-baseline.json
    python3 scripts/yunji_e2e_regression.py --json /tmp/yunji-e2e-after.json --skip-sse
    diff <(jq -r '.[] | "\(.ok) \(.name)"' /tmp/yunji-e2e-baseline.json) \
         <(jq -r '.[] | "\(.ok) \(.name)"' /tmp/yunji-e2e-after.json)

依赖本机 127.0.0.1:5567 服务与 agent-browser CLI。只读为主，唯一写操作是
可选的 SSE 分析师问答（--skip-sse 可关）。结果逐项打印 PASS/FAIL 并存 JSON。
"""

import argparse
import json
import re
import subprocess
import sys
import time

BASE = "http://127.0.0.1:5567"
REPORT_SESSION = "session_20261226_163509_fee7"
OTHER_SESSION = "session_20261226_205043_4047"
REPORT_TITLE = "住院患者风险分层与高危患者科室分布"
SSE_WORKSPACE = "session_20261226_171422_5c8f"
SSE_FILE = "scratch/20252508291_47df6f7e.pdf"

RESULTS = []


def check(name, ok, detail=""):
    RESULTS.append({"name": name, "ok": bool(ok), "detail": str(detail)[:300]})
    print(("PASS" if ok else "FAIL"), name, "|", str(detail)[:200], flush=True)


def sh(cmd, timeout=30):
    try:
        return subprocess.run(cmd, shell=True, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(cmd, 124, "", "timeout")


def curl(args, timeout=30):
    return sh("curl -s --max-time %d %s" % (timeout, " ".join("'%s'" % a for a in args)), timeout + 5)


def ab(args, stdin=None, timeout=40):
    try:
        return subprocess.run(["agent-browser"] + args, input=stdin, capture_output=True,
                              text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, "", "timeout")


def eval_js(js, timeout=40):
    r = ab(["eval", "--stdin"], stdin=js, timeout=timeout)
    out = r.stdout.strip()
    i, j = out.find("{"), out.rfind("}")
    if i >= 0 and j > i:
        try:
            return json.loads(out[i:j + 1])
        except json.JSONDecodeError:
            pass
    return {"_raw": out[:300], "_err": r.stderr.strip()[:200]}


def click(sel):
    return ab(["click", sel])


def sleep(t=1.0):
    time.sleep(t)


# ---------------------------------------------------------------- 服务层
def service_checks():
    h = curl(["-o", "/dev/null", "-w", "%{http_code}", BASE + "/"])
    check("service.home", h.stdout.strip() == "200", h.stdout.strip())

    idx = curl([BASE + "/"])
    m = re.search(r"DataFormulator\.js\?v=(\d+)", idx.stdout)
    check("static.versioned-entry", bool(m), m.group(1) if m else idx.stdout[:120])

    cc = sh("curl -sI --max-time 5 %s/DataFormulator.js" % BASE)
    check("static.no-cache", "no-cache" in cc.stdout.lower(),
          [l.strip() for l in cc.stdout.splitlines() if "cache-control" in l.lower()])

    r = curl([BASE + "/api/agent/list-global-models"], timeout=10)
    try:
        names = [x["model"] for x in json.loads(r.stdout)["data"]]
    except Exception as e:
        names = ["parse-fail: %s" % e]
    check("models.deepseek", "deepseek-chat" in names and "deepseek-reasoner" in names, names)

    r = curl([BASE + "/api/sessions/list"], timeout=10)
    try:
        n = len(json.loads(r.stdout)["data"]["sessions"])
    except Exception:
        n = -1
    check("sessions.list", n > 0, "sessions=%d" % n)


# ---------------------------------------------------------------- 浏览器
def start_browser():
    ab(["close"])
    r = ab(["open", BASE + "/"], timeout=90)
    ab(["set", "viewport", "1440", "900"])
    sleep(3)
    check("browser.launch", "127.0.0.1:5567" in r.stdout, r.stdout.strip()[:120])
    # Land in Chinese for deterministic text assertions.
    eval_js("""(() => {
      if (localStorage.getItem('i18nextLng') === 'en') {
        const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='中文');
        if(b) b.click();
      }
      return {ok:true};
    })()""")
    if "en" == (eval_js("(() => ({l: localStorage.getItem('i18nextLng')}))()").get("l")):
        ab(["reload"])
        sleep(3)


def base_checks():
    d = eval_js("""(() => {
      const hdr=document.querySelector('[data-yunji-thread-header]');
      const q=JSON.parse(localStorage.getItem('yunji.recentQuestions')||'[]');
      return {
        title: document.title,
        lang: localStorage.getItem('i18nextLng'),
        questions: q.length,
        header: hdr?.innerText?.slice(0,160)||null,
        chips: [...document.querySelectorAll('[data-yunji-thread-header] span')].length,
        rail: (()=>{const r=document.querySelector('[data-yunji-history-rail]');
          return !!r && r.offsetParent!==null && r.getBoundingClientRect().width>=200;})(),
        errors: 0
      };
    })()""")
    check("ui.title", d.get("title") == "云集", d.get("title"))
    check("ui.locale-zh", d.get("lang") in (None, "zh", "zh-CN"), d.get("lang"))
    check("ui.recent-questions-backfill", (d.get("questions") or 0) >= 20, d.get("questions"))
    check("ui.history-rail-visible", d.get("rail"), d.get("rail"))


def sidebar_checks():
    # Ensure the sessions tab is expanded.
    eval_js("""(() => {
      const b=[...document.querySelectorAll('button')].find(x=>x.getAttribute('aria-label')==='会话');
      if(b && document.querySelectorAll('.row-actions').length===0) b.click();
      return {ok:true};
    })()""")
    sleep(1)
    d = eval_js("""(() => {
      const rows=[...document.querySelectorAll('.row-actions')].map(a=>a.parentElement);
      const indicator=[...document.querySelectorAll('div')].some(x=>{
        const s=getComputedStyle(x); return s.width==='2px' && s.position==='absolute';
      });
      const meta=[...document.querySelectorAll('*')].filter(e=>e.children.length===0 &&
        /表 ·|图 ·|\\d+ 表/.test(e.textContent||'')).map(e=>e.textContent.trim()).slice(0,3);
      return {
        rows: rows.length,
        hasToday: document.body.innerText.includes('今天'),
        hasCmdK: document.body.innerText.includes('⌘K'),
        indicator, meta,
        currentMeta: rows.length ? rows[0]?.parentElement?.innerText?.replace(/\\n/g,' | ').slice(0,120) : null
      };
    })()""")
    check("sidebar.session-rows", (d.get("rows") or 0) >= 5, d.get("rows"))
    check("sidebar.groups", d.get("hasToday"), d.get("hasToday"))
    check("sidebar.cmdk-hint", d.get("hasCmdK"), d.get("hasCmdK"))
    check("sidebar.selected-indicator", d.get("indicator"), d.get("indicator"))
    check("sidebar.current-meta", bool(d.get("meta")), d.get("meta"))

    # Cmd-K search opens and Esc closes.
    eval_js("""(() => {
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'k',ctrlKey:true,bubbles:true}));
      return {ok:true};
    })()""")
    sleep(1)
    d = eval_js("""(() => ({inputs:[...document.querySelectorAll('input')].map(i=>i.placeholder)}))()""")
    check("sidebar.cmdk-opens-search", any("会话" in (p or "") or "session" in (p or "").lower()
                                         for p in d.get("inputs", [])), d.get("inputs"))
    ab(["press", "Escape"])
    sleep(0.5)


def thread_header_checks():
    d = eval_js("""(() => {
      const hdr=document.querySelector('[data-yunji-thread-header]');
      const txt=hdr?.innerText||'';
      const toggle=[...document.querySelectorAll('[data-yunji-thread-header] *')]
        .some(e=>e.children.length===0 && /折叠数据源|展开数据源/.test(e.textContent||''));
      return {header:txt.slice(0,180), toggle,
        modelOnly:/deepseek-/.test(txt) && !/\\d+\\s*(表|图|报告)/.test(txt), chips:
        [...document.querySelectorAll('[data-yunji-thread-header] span')].length};
    })()""")
    check("header.model-only-meta", bool(d.get("modelOnly")), d.get("header"))
    check("header.chip-row", (d.get("chips") or 0) >= 2, d.get("chips"))
    check("header.collapse-toggle", d.get("toggle"), d.get("toggle"))


def minimal_thread_checks():
    d = eval_js("""(() => {
      const items=[...document.querySelectorAll('[data-thread-item]')];
      const avatars=[...document.querySelectorAll('.data-thread-card div, [data-thread-item] div')]
        .filter(x=>{const s=getComputedStyle(x);return s.width==='22px'&&s.borderRadius==='50%';});
      const grids=[...document.querySelectorAll('div')].filter(x=>getComputedStyle(x).display==='grid'
        && x.querySelector('[data-chart-id]'));
      const questionBlocks=[...document.querySelectorAll('div')].filter(x=>{
        const s=getComputedStyle(x);
        return s.borderTopLeftRadius==='8px' && s.backgroundColor!=='rgba(0, 0, 0, 0)'
          && (x.textContent||'').length>8 && (x.textContent||'').length<300;
      });
      const roundBar=[...document.querySelectorAll('*')].filter(e=>e.children.length===0
        && /第 \\d+ \\/ \\d+ 轮|Round \\d+ \\/ \\d+/.test(e.textContent||'')).map(e=>e.textContent);
      const row=[...document.querySelectorAll('div')].find(x=>{
        const s=getComputedStyle(x);
        return s.display==='flex' && s.flexDirection==='row' && x.querySelector('[data-thread-item]');
      });
      const columnDivs = row ? [...row.children].filter(c=>getComputedStyle(c).flexDirection==='column') : [];
      return {
        items: items.length, avatars: avatars.length,
        threadCards: document.querySelectorAll('.data-thread-card').length,
        shelf: !!document.querySelector('#data-source-shelf-content'),
        grids: grids.length, gridInfo: grids.slice(0,3).map(g=>({
          cols:getComputedStyle(g).gridTemplateColumns, sibs:g.children.length})),
        questionBlocks: questionBlocks.length,
        roundBar, columns: columnDivs.length,
      };
    })()""")
    check("thread.timeline-items", (d.get("items") or 0) > 0 or (d.get("threadCards") or 0) > 0, d)
    check("thread.qa-avatars", (d.get("avatars") or 0) >= 1, d.get("avatars"))
    check("thread.single-round-columns", d.get("columns") == 1, d.get("columns"))
    check("thread.round-bar", len(d.get("roundBar") or []) > 0, d.get("roundBar"))
    check("thread.no-shelf-in-focus", not d.get("shelf"), d.get("shelf"))
    check("thread.chart-grid", (d.get("grids") or 0) >= 1, d.get("gridInfo"))
    check("thread.question-blocks", (d.get("questionBlocks") or 0) >= 1, d.get("questionBlocks"))

    # "Show all" restores the classic multi-column layout (including the shelf).
    eval_js("""(() => {
      const b=[...document.querySelectorAll('button')].find(x=>/显示全部|Show all/.test(x.textContent||''));
      if(b) b.click(); return {clicked:!!b};
    })()""")
    sleep(1)
    d = eval_js("""(() => ({
      shelf:!!document.querySelector('#data-source-shelf-content'),
      roundBar:[...document.querySelectorAll('*')].filter(e=>e.children.length===0 && /第 \\d+ \\/ \\d+ 轮/.test(e.textContent||'')).length,
    }))()""")
    check("thread.show-all-restores-timeline", d.get("shelf") and not d.get("roundBar"), d)
    # Back to the focused round for the remaining checks.
    ab(["reload"])
    sleep(3)
    eval_js("""(() => {
      window.dispatchEvent(new CustomEvent('yunji:open-history',{detail:{sessionId:'%s',text:'按风险等级 risk_level 分组',ts:Date.now()}}));
      return {ok:true};
    })()""" % REPORT_SESSION)
    sleep(4)


def flyout_checks():
    # The history rail is permanent now: no trigger click needed.
    d = eval_js("""(() => {
      const title=[...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='最近提问');
      const tabRound=[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='本会话轮次');
      const bars=[...document.querySelectorAll('div')].filter(x=>{
        const s=getComputedStyle(x); return s.width==='10px' && parseFloat(s.height)<=2.5;
      });
      const width=[...document.querySelectorAll('div')].find(x=>{
        const s=getComputedStyle(x); return s.position==='absolute' && s.width==='206px';
      }) ? '206px' : null;
      const r=document.querySelector('[data-yunji-history-rail]');
      const b=r?.getBoundingClientRect();
      const rail=b?{top:Math.round(b.top), right:Math.round(innerWidth-b.right),
        width:Math.round(b.width), height:Math.round(b.height)}:null;
      const row=[...document.querySelectorAll('[data-yunji-rail-row]')][0];
      const rowText=row?.querySelector('p,span,div');
      return {title, tabRound, bars:bars.length, width, rail,
        rowAlign:rowText?getComputedStyle(rowText).textAlign:null,
        trigger:!!document.querySelector("button[aria-label='最近提问']"),
        panel:!!r};
    })()""")
    check("flyout.title", d.get("title"), d.get("title"))
    check("flyout.round-tab", d.get("tabRound"), d.get("tabRound"))
    check("flyout.design-width", d.get("width") == "206px", d.get("width"))
    check("flyout.dash-marks", (d.get("bars") or 0) >= 3, d.get("bars"))
    r = d.get("rail") or {}
    # top is relative to the DF root container (which itself sits below the
    # app bar), so 56 + ~40 = 96; assert "upper part / right edge" instead of
    # an absolute viewport coordinate.
    check("flyout.top-right-rail", bool(r) and (r.get("top") or 999) <= 140
          and (r.get("top") or 999) < 200
          and (r.get("right") or 999) <= 24 and (r.get("height") or 0) >= 200, d.get("rail"))
    check("flyout.right-aligned-dialogue", d.get("rowAlign") == "right", d.get("rowAlign"))
    check("flyout.no-trigger-button", not d.get("trigger"), d.get("trigger"))

    # Round mode: reading the same shared state as the thread pane.
    d = eval_js("""(() => {
      const tab=[...document.querySelectorAll('span')].find(e=>e.textContent?.trim()==='本会话轮次');
      if(tab) tab.click(); return {clicked:!!tab};
    })()""")
    sleep(0.6)
    d = eval_js("""(() => {
      const rows=[...document.querySelectorAll('div')].filter(x=>{
        const s=getComputedStyle(x); return s.width==='10px' && parseFloat(s.height)<=2.5;
      }).map(x=>x.parentElement);
      const bold=rows.filter(r=>[...r.querySelectorAll('*')].some(e=>e.children.length===0
        && getComputedStyle(e).fontWeight==='500'));
      return {rows:rows.length, bold:bold.length,
        texts:rows.slice(0,3).map(r=>r?.innerText?.slice(0,40))};
    })()""")
    check("flyout.round-rows", (d.get("rows") or 0) >= 1, d)
    check("flyout.round-current", (d.get("bold") or 0) >= 1, d.get("bold"))
    # Switch to the first round through the flyout and check the round bar.
    eval_js("""(() => {
      const dashes=[...document.querySelectorAll('div')].filter(x=>{
        const s=getComputedStyle(x); return s.width==='10px' && parseFloat(s.height)<=2.5;
      });
      const dash=dashes[dashes.length-1];
      if(dash?.parentElement) dash.parentElement.click();
      return {clicked:!!dash};
    })()""")
    sleep(1)
    d = eval_js("""(() => ({
      roundBar:[...document.querySelectorAll('*')].filter(e=>e.children.length===0
        && /第 \\d+ \\/ \\d+ 轮/.test(e.textContent||'')).map(e=>e.textContent),
      closed:![...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='本会话轮次' && e.offsetParent!==null),
    }))()""")
    check("flyout.round-switches-thread",
          any("第 1 /" in (x or "") for x in (d.get("roundBar") or [])), d)

    # Back to the recent tab for the remaining checks; Esc must NOT hide the rail.
    eval_js("""(() => {
      const tab=[...document.querySelectorAll('span')].find(e=>e.textContent?.trim()==='最近提问');
      if(tab) tab.click(); return {clicked:!!tab};
    })()""")
    ab(["press", "Escape"])
    sleep(0.5)
    d = eval_js("""(() => {
      const r=document.querySelector('[data-yunji-history-rail]');
      return {visible: !!r && r.offsetParent!==null && r.getBoundingClientRect().width>=200,
        title:[...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='最近提问'
          && e.offsetParent!==null && e.tagName==='SPAN')};
    })()""")
    check("flyout.always-visible", d.get("visible") and d.get("title"), d)


def navigation_checks():
    # Cross-session jump via the always-mounted navigator.
    eval_js("""(() => {
      window.dispatchEvent(new CustomEvent('yunji:open-history',{detail:{sessionId:'%s',text:'按风险等级 risk_level 分组',ts:Date.now()}}));
      return {ok:true};
    })()""" % REPORT_SESSION)
    sleep(4)
    d = eval_js("""(() => {
      const b=document.querySelector('.MuiBackdrop-root'); const s=b?getComputedStyle(b):null;
      return {header:document.querySelector('[data-yunji-thread-header]')?.innerText?.slice(0,90)||null,
        backdrop:!!b, vis:s?.visibility, opacity:s?.opacity};
    })()""")
    check("nav.cross-session-jump", "患者全息诊疗信息" in (d.get("header") or ""), d.get("header"))
    stuck = d.get("backdrop") and d.get("vis") == "visible" and (float(d.get("opacity") or 0) > 0.05)
    check("nav.no-stuck-backdrop", not stuck, d)


def report_checks():
    eval_js("""(() => {
      const el=[...document.querySelectorAll('*')].find(e=>e.children.length===0 && e.textContent?.includes('%s'));
      const c=el?.closest('[onclick], [role="button"], button')||el?.parentElement;
      if(c) c.click(); return {clicked:!!el};
    })()""" % REPORT_TITLE)
    sleep(2)
    d = eval_js("""(() => { const ed=document.querySelector('.tiptap, .ProseMirror'); return {len:ed?.innerText?.length||0, head:ed?.innerText?.slice(0,50)||null}; })()""")
    check("report.body-rendered", (d.get("len") or 0) > 1000, d)

    # Switch away and back.
    eval_js("""(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='知识库'); if(b) b.click(); return {ok:true}; })()""")
    sleep(1)
    eval_js("""(() => {
      const el=[...document.querySelectorAll('*')].find(e=>e.children.length===0 && e.textContent?.includes('%s'));
      const c=el?.closest('[onclick], [role="button"], button')||el?.parentElement;
      if(c) c.click(); return {clicked:!!el};
    })()""" % REPORT_TITLE)
    sleep(2)
    d = eval_js("""(() => ({len:document.querySelector('.tiptap, .ProseMirror')?.innerText?.length||0}))()""")
    check("report.body-after-switch-back", (d.get("len") or 0) > 1000, d)

    # Jump-to-report action from the sidebar row.
    eval_js("""(() => { const b=document.querySelector("[aria-label='跳转报告']"); if(b) b.click(); return {clicked:!!b}; })()""")
    sleep(3)
    d = eval_js("""(() => ({tiptap:!!document.querySelector('.tiptap, .ProseMirror'), len:document.querySelector('.tiptap, .ProseMirror')?.innerText?.length||0}))()""")
    check("report.jump-from-sidebar", d.get("tiptap") and (d.get("len") or 0) > 1000, d)


def locale_checks():
    eval_js("""(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='EN'); if(b) b.click(); return {ok:true}; })()""")
    ab(["reload"])
    sleep(3)
    d = eval_js("""(() => ({lang:localStorage.getItem('i18nextLng'),
      zhLeak:/折叠数据源|展开数据源|最近提问/.test(document.body.innerText),
      enTitle:[...document.querySelectorAll('p')].some(p=>p.textContent?.trim()==='Recent questions')}))()""")
    check("locale.en-no-chinese-leak", d.get("lang") == "en" and not d.get("zhLeak"), d)
    eval_js("""(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='中文'); if(b) b.click(); return {ok:true}; })()""")
    ab(["reload"])
    sleep(3)
    d = eval_js("""(() => ({lang:localStorage.getItem('i18nextLng')}))()""")
    check("locale.back-to-zh", d.get("lang") in (None, "zh", "zh-CN"), d)


def console_checks():
    r = ab(["errors"])
    out = r.stdout.strip()
    noise = [l for l in out.splitlines() if l.strip() and "No errors" not in l and "[]" not in l]
    check("browser.no-console-errors", len(noise) == 0, noise[:3])


# ---------------------------------------------------------------- SSE 全链路
def sse_check():
    payload = json.dumps({
        "conversation_id": "e2e-regression-attachment",
        "input_tables": [], "primary_tables": [], "charts": [],
        "scratch_files": [SSE_FILE],
        "model": {"id": "global-deepseek-deepseek-chat", "endpoint": "openai",
                  "model": "deepseek-chat", "api_base": "https://api.deepseek.com",
                  "is_global": True},
        "max_iterations": 1,
        "user_question": "根据附件，DRG 综合排名使用了哪 5 项指标？请列出并给出三级综合医院各自的权重。",
    }, ensure_ascii=False)
    tmp = "/tmp/yunji-e2e-sse.txt"
    r = sh("curl -sN --max-time 180 -X POST %s/api/agent/analyst-streaming "
           "-H 'Content-Type: application/json' -H 'X-Workspace-Id: %s' -d '%s' -o %s"
           % (BASE, SSE_WORKSPACE, payload.replace("'", "'\\''"), tmp), timeout=200)
    try:
        text = open(tmp).read()
    except OSError:
        text = ""
    tools = re.findall(r'"tool"\s*:\s*"([^"]+)"', text)
    completions = [l for l in text.splitlines() if '"type": "completion"' in l or '"type":"completion"' in l]
    status = None
    for l in completions:
        m = re.search(r'"status"\s*:\s*"([^"]+)"', l)
        if m:
            status = m.group(1)
    check("sse.attachment-search-tool", "search_attached_documents" in tools, tools[:6])
    check("sse.completion-success", status == "success",
          "status=%s lines=%d rc=%d" % (status, len(text.splitlines()), r.returncode))
    check("sse.no-round-exhaustion", "tool_rounds_exhausted" not in text,
          "exhausted" if "tool_rounds_exhausted" in text else "none")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", default="/tmp/yunji-e2e-result.json")
    ap.add_argument("--skip-sse", action="store_true")
    ap.add_argument("--service-only", action="store_true")
    args = ap.parse_args()

    service_checks()
    if not args.service_only:
        start_browser()
        base_checks()
        navigation_checks()   # enter a session before any header/selection assertions
        sidebar_checks()
        thread_header_checks()
        minimal_thread_checks()
        flyout_checks()
        report_checks()
        locale_checks()
        console_checks()
    if not args.skip_sse and not args.service_only:
        sse_check()
    ab(["close"])

    with open(args.json, "w") as f:
        json.dump(RESULTS, f, ensure_ascii=False, indent=2)
    bad = [r for r in RESULTS if not r["ok"]]
    print("\n=== SUMMARY: %d checks, %d failed ===" % (len(RESULTS), len(bad)))
    for r in bad:
        print("  FAILED:", r["name"], "|", r["detail"])
    print("saved:", args.json)
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
