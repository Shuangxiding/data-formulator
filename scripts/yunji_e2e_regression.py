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
    # Results are usually JSON objects, but list results (e.g. menu items) are
    # valid JSON too — try the earliest of "{" / "[" so arrays aren't dropped.
    cands = [(out.find("{"), out.rfind("}")), (out.find("["), out.rfind("]"))]
    cands = sorted((i, j) for (i, j) in cands if i >= 0 and j > i)
    for i, j in cands:
        try:
            return json.loads(out[i:j + 1])
        except json.JSONDecodeError:
            continue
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
    # Land in Chinese for deterministic text assertions. The language code can
    # be plain "en" or a region variant like "en-US" (browser-detected), so
    # always test the prefix rather than equality.
    eval_js("""(() => {
      const lang = String(localStorage.getItem('i18nextLng') || '');
      if (!lang.toLowerCase().startsWith('zh')) {
        const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='中文');
        if(b) b.click();
      }
      return {ok:true};
    })()""")
    sleep(1)
    if not str(eval_js("(() => ({l: localStorage.getItem('i18nextLng')}))()").get("l") or "").lower().startswith("zh"):
        ab(["reload"])
        sleep(3)


def base_checks():
    d = eval_js("""(() => {
      const hdr=document.querySelector('[data-yunji-thread-header]');
      return {
        title: document.title,
        lang: localStorage.getItem('i18nextLng'),
        legacyRecent: [...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='最近提问'),
        header: hdr?.innerText?.slice(0,160)||null,
        chips: [...document.querySelectorAll('[data-yunji-thread-header] span')].length,
        rail: (()=>{const r=document.querySelector('[data-yunji-history-rail]');
          return !!r && r.offsetParent!==null && r.getBoundingClientRect().width>=20;})(),
        errors: 0
      };
    })()""")
    check("ui.title", d.get("title") == "云集", d.get("title"))
    check("ui.locale-zh", str(d.get("lang") or "zh").lower().startswith("zh"), d.get("lang"))
    check("ui.no-legacy-recent-questions", not d.get("legacyRecent"), d.get("legacyRecent"))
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
    # Doubao-style header (十期): centred title + caret, no model / chips / collapse link.
    d = eval_js("""(() => {
      const hdr=document.querySelector('[data-yunji-thread-header]');
      const txt=hdr?.innerText||'';
      const toggle=[...document.querySelectorAll('[data-yunji-thread-header] *')]
        .some(e=>e.children.length===0 && /折叠数据源|展开数据源/.test(e.textContent||''));
      const t=hdr?.querySelector('p, span');
      let centered=false;
      if (hdr && t) {
        const r=hdr.getBoundingClientRect(), b=t.getBoundingClientRect();
        centered=Math.abs((b.left+b.right)/2-(r.left+r.right)/2) < 60;
      }
      return {header:txt.slice(0,180), toggle,
        hasModel:/deepseek-/.test(txt), centered,
        menuBtn: !!hdr?.querySelector('button, [role="button"]')};
    })()""")
    check("header.no-model", not d.get("hasModel"), d.get("header"))
    check("header.no-collapse-toggle", not d.get("toggle"), d.get("toggle"))
    check("header.title-centred", bool(d.get("centered")), d.get("header"))
    check("header.menu-trigger", bool(d.get("menuBtn")), d.get("header"))


def minimal_thread_checks():
    d = eval_js("""(() => {
      const items=[...document.querySelectorAll('[data-thread-item]')];
      const avatars=[...document.querySelectorAll('[data-yunji-msg="assistant"] img')]
        .filter(x=>Math.round(x.getBoundingClientRect().width)===28);
      const grids=[...document.querySelectorAll('div')].filter(x=>getComputedStyle(x).display==='grid'
        && x.querySelector('[data-chart-id]'));
      const questionBlocks=[...document.querySelectorAll('div')].filter(x=>{
        const s=getComputedStyle(x);
        return (s.borderTopLeftRadius==='18px' || s.borderTopLeftRadius==='8px') && s.backgroundColor!=='rgba(0, 0, 0, 0)'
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
    check("thread.no-round-bar", len(d.get("roundBar") or []) == 0, d.get("roundBar"))
    check("thread.no-shelf-in-focus", not d.get("shelf"), d.get("shelf"))
    check("thread.chart-grid", (d.get("grids") or 0) >= 1, d.get("gridInfo"))
    check("thread.question-blocks", (d.get("questionBlocks") or 0) >= 1, d.get("questionBlocks"))

    # Doubao-style chat surface (十期): user bubbles right, assistant avatar prose,
    # folded process block, 24px composer, and the data drawer behind 「数据」.
    d = eval_js("""(() => {
      const users=[...document.querySelectorAll('[data-yunji-msg="user"]')];
      const assts=[...document.querySelectorAll('[data-yunji-msg="assistant"]')];
      const procs=[...document.querySelectorAll('[data-yunji-msg="process"]')];
      const ub=users[0]?.__proto__ && users[0]?.getBoundingClientRect();
      const host=users[0]?.parentElement?.getBoundingClientRect();
      const bubble=users[0]?getComputedStyle(users[0]):null;
      const composer=document.querySelector('[data-yunji-composer]');
      const cs=composer?getComputedStyle(composer):null;
      const avatars=[...document.querySelectorAll('[data-yunji-msg="assistant"] img')]
        .filter(x=>Math.round(x.getBoundingClientRect().width)===28);
      return {users:users.length, assts:assts.length, procs:procs.length,
        avatars:avatars.length,
        bubbleRadius:bubble?.borderTopLeftRadius||null,
        rightAligned: ub&&host ? Math.abs(ub.right-host.right)<48 : null,
        composerRadius: cs?.borderRadius||null,
        send:!!document.querySelector('[data-yunji-send]'),
        composerButtons:document.querySelectorAll('[data-yunji-composer] button').length};
    })()""")
    check("chat.user-bubble", (d.get("users") or 0) >= 1 and d.get("bubbleRadius") == "18px", d)
    check("chat.user-right-aligned", d.get("rightAligned"), d)
    check("chat.assistant-prose", (d.get("assts") or 0) >= 1 and (d.get("avatars") or 0) >= 1, d)
    check("chat.process-block", (d.get("procs") or 0) >= 1, d.get("procs"))
    # Composer was restored to the pre-stage-ten design at the user's request
    # (12px radius card, attach / report / ideas icon buttons + send arrow).
    check("chat.composer", d.get("composerRadius") == "12px" and d.get("send")
          and (d.get("composerButtons") or 0) >= 3, d)

    # Process block expands to real steps.
    eval_js("""(() => { const p=document.querySelector('[data-yunji-msg="process"] [role="button"]'); p?.click(); return {ok:!!p}; })()""")
    sleep(0.6)
    d = eval_js("""(() => ({steps:document.querySelectorAll('[data-yunji-process-step]').length}))()""")
    check("chat.process-expands", (d.get("steps") or 0) >= 1, d)

    # Data drawer opens from the title ▾ menu's 「数据源（N）」 item (the composer
    # 「数据」 button was removed together with the Doubao composer).
    eval_js("""(() => { const t=document.querySelector('[data-yunji-thread-header] [role="button"]'); t?.click(); return {ok:!!t}; })()""")
    sleep(0.6)
    eval_js("""(() => { const m=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/数据源|Data sources/.test(x.textContent||'')); m?.click(); return {ok:!!m}; })()""")
    sleep(1.2)
    d = eval_js("""(() => ({drawer:!!document.querySelector('[data-yunji-data-drawer]')}))()""")
    check("chat.data-drawer-opens", bool(d.get("drawer")), d)

    # Drawer row menu + section collapse/expand (non-destructive only).
    # The embedded shelf mounts lazily (17 sources on this session), so poll
    # for the row overflow button before clicking it.
    for _ in range(12):
        d = eval_js("""(() => {
          const d=document.querySelector('[data-yunji-data-drawer]'); if(!d) return {ready:false};
          return {ready:!![...d.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'')==='更多选项')};
        })()""")
        if d.get("ready"): break
        sleep(0.5)
    d = eval_js("""(() => {
      const d=document.querySelector('[data-yunji-data-drawer]'); if(!d) return {open:false};
      const more=[...d.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'')==='更多选项');
      more?.click(); return {open:true, more:!!more};
    })()""")
    sleep(0.8)
    items = eval_js("""(() => [...document.querySelectorAll('[role="menuitem"]')].map(m=>(m.innerText||'').replace(/\\s+/g,' ').trim()))()""")
    rows = items if isinstance(items, list) else []
    check("chat.drawer-row-menu", len(rows) >= 3, rows)
    ab(["press", "Escape"]); sleep(0.4)
    # Collapse the source section, confirm it folds, then expand it back.
    d1 = eval_js("""(() => {
      const d=document.querySelector('[data-yunji-data-drawer]'); if(!d) return {open:false};
      const col=[...d.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'')==='收起');
      col?.click(); return {clicked:!!col};
    })()""")
    sleep(0.7)
    d2 = eval_js("""(() => {
      const d=document.querySelector('[data-yunji-data-drawer]'); if(!d) return {open:false};
      const exp=[...d.querySelectorAll('button')].find(x=>(x.getAttribute('aria-label')||'')==='展开');
      const folded = (d.innerText||'').replace(/\\s+/g,' ');
      exp?.click();
      return {folded, hasExpand:!!exp};
    })()""")
    sleep(0.7)
    d3 = eval_js("""(() => {
      const d=document.querySelector('[data-yunji-data-drawer]'); if(!d) return {open:false};
      const back=(d.innerText||'').replace(/\\s+/g,' ');
      return {backLen: back.length, moreButtons:[...d.querySelectorAll('button')].filter(x=>(x.getAttribute('aria-label')||'')==='更多选项').length};
    })()""")
    check("chat.drawer-collapse-expand", bool(d1.get("clicked")) and bool(d2.get("hasExpand"))
          and not d3.get("moreButtons") is None and (d3.get("moreButtons") or 0) >= 1, {"folded": d2.get("folded"), "after": d3})
    ab(["press", "Escape"])
    sleep(0.5)

    # Multi-round toggle in the title ▾ menu: 「查看全部 N 轮」→ classic all-rounds
    # view (no chat rows) → menu becomes 「回到单轮视图」→ back to the chat surface.
    sleep(0.5)
    eval_js("""(() => { const t=document.querySelector('[data-yunji-thread-header] [role="button"]'); t?.click(); return {ok:!!t}; })()""")
    sleep(0.8)
    d = eval_js("""(() => {
      const m=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/查看全部|All \\d+ round/.test(x.textContent||''));
      m?.click(); return {found:!!m};
    })()""")
    sleep(1.5)
    d2 = eval_js("""(() => {
      const t=document.querySelector('[data-yunji-thread-header] [role="button"]'); t?.click();
      return {chatRows: document.querySelectorAll('[data-yunji-chat-row]').length};
    })()""")
    sleep(0.8)
    items = eval_js("""(() => [...document.querySelectorAll('[role="menuitem"]')].map(m=>(m.innerText||'').replace(/\\s+/g,' ').trim()))()""")
    rows = items if isinstance(items, list) else []
    back_item = [x for x in rows if "回到单轮" in x]
    check("chat.all-rounds-toggle", bool(d.get("found")) and (d2.get("chatRows") or 0) == 0 and bool(back_item),
          {"menu": rows, "chatRows": d2.get("chatRows")})
    if back_item:
        eval_js("""(() => { const m=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/回到单轮/.test(x.textContent||'')); m?.click(); return {ok:!!m}; })()""")
        sleep(1.2)
        d3 = eval_js("""(() => ({chatRows: document.querySelectorAll('[data-yunji-chat-row]').length}))()""")
        check("chat.back-to-round", (d3.get("chatRows") or 0) > 0, d3)
    ab(["press", "Escape"]); sleep(0.3)

    # Back to the focused round for the remaining checks.
    ab(["reload"])
    sleep(3)
    eval_js("""(() => {
      window.dispatchEvent(new CustomEvent('yunji:open-history',{detail:{sessionId:'%s',text:'按风险等级 risk_level 分组',ts:Date.now()}}));
      return {ok:true};
    })()""" % REPORT_SESSION)
    sleep(4)


def flyout_checks():
    """WorkBuddy-style rail: idle dashes only, hover opens ALL current-session dialogue."""
    # 1) Idle state: a slim dash column, no text, no tabs, no trigger button.
    d = eval_js("""(() => {
      const r=document.querySelector('[data-yunji-history-rail]');
      const b=r?.getBoundingClientRect();
      const anchors=[...document.querySelectorAll('[data-yunji-history-anchor]')];
      const dashes=anchors.map(a=>{const s=getComputedStyle(a);
        return {w:s.width,h:parseFloat(s.height)};});
      return {
        rail:!!r && r.offsetParent!==null,
        rect:b?{top:Math.round(b.top),right:Math.round(innerWidth-b.right),
          width:Math.round(b.width),height:Math.round(b.height)}:null,
        anchors:anchors.length, dashes,
        flyout:!!document.querySelector('[data-yunji-history-flyout]'),
        recentTitle:[...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='最近提问'),
        roundTab:[...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='本会话轮次'),
        trigger:!!document.querySelector("button[aria-label='最近提问']"),
        label:r?.getAttribute('aria-label')||null
      };
    })()""")
    check("flyout.idle-dashes-only", d.get("rail") and not d.get("flyout")
          and not d.get("recentTitle") and not d.get("roundTab"), d)
    check("flyout.one-dash-per-utterance", (d.get("anchors") or 0) >= 3
          and all(x.get("w") == "10px" and x.get("h", 9) <= 2.5 for x in (d.get("dashes") or [])),
          "anchors=%s" % d.get("anchors"))
    r = d.get("rect") or {}
    check("flyout.top-right-rail", bool(r) and (r.get("top") or 999) <= 140
          and (r.get("right") or 999) <= 24 and (r.get("height") or 0) >= 200
          and (r.get("width") or 999) <= 48, d.get("rect"))
    check("flyout.current-bold-dash", any(x.get("h", 0) >= 2 for x in (d.get("dashes") or [])),
          d.get("dashes")[:5])
    check("flyout.no-trigger-button", not d.get("trigger"), d.get("trigger"))
    check("flyout.zh-aria-label", d.get("label") == "本会话对话历史", d.get("label"))

    # 2) Real hover on the dash column -> one flyout with the whole history.
    ab(["hover", "[data-yunji-history-anchors]"])
    sleep(0.7)
    d = eval_js("""(() => {
      const f=document.querySelector('[data-yunji-history-flyout]');
      const rows=[...document.querySelectorAll('[data-yunji-history-row]')];
      const s=f?getComputedStyle(f):null;
      const row=rows[0];
      const txt=row?.querySelector('p');
      const dash=row?.lastElementChild;
      const a=document.querySelector('[data-yunji-history-anchor]');
      return {
        opened:!!f && f.offsetParent!==null,
        rows:rows.length,
        radius:s?.borderRadius||null,
        align:txt?getComputedStyle(txt).textAlign:null,
        texts:rows.slice(0,3).map(x=>x.innerText?.slice(0,40)),
        bold:rows.filter(x=>[...x.querySelectorAll('*')].some(e=>e.children.length===0
          && getComputedStyle(e).fontWeight==='500')).length,
        dashW:dash?getComputedStyle(dash).width:null,
        dashX:dash?Math.round(innerWidth-dash.getBoundingClientRect().right):null,
        anchorX:a?Math.round(innerWidth-a.getBoundingClientRect().right):null,
        dashY:dash?Math.round(dash.getBoundingClientRect().top):null,
        anchorY:a?Math.round(a.getBoundingClientRect().top):null,
        tabs:[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='本会话轮次'),
      };
    })()""")
    idle_anchors = eval_js("(() => ({n:document.querySelectorAll('[data-yunji-history-anchor]').length}))()").get("n") or 0
    check("flyout.hover-opens", d.get("opened"), d)
    check("flyout.lists-all-dialogue", (d.get("rows") or 0) >= 3 and d.get("rows") == idle_anchors,
          "rows=%s anchors=%s" % (d.get("rows"), idle_anchors))
    check("flyout.right-aligned-dialogue", d.get("align") == "right", d.get("align"))
    check("flyout.rounded-card", d.get("radius") == "16px", d.get("radius"))
    check("flyout.current-line-bold", (d.get("bold") or 0) >= 1, d.get("bold"))
    check("flyout.dash-aligns-with-anchor", d.get("dashW") == "10px"
          and d.get("dashX") is not None and abs((d.get("dashX") or 0) - (d.get("anchorX") or 0)) <= 2,
          "dash=%s anchor=%s" % (d.get("dashX"), d.get("anchorX")))
    check("flyout.row-aligns-vertically", d.get("dashY") is not None
          and abs((d.get("dashY") or 0) - (d.get("anchorY") or 0)) <= 3,
          "dashY=%s anchorY=%s" % (d.get("dashY"), d.get("anchorY")))
    check("flyout.no-mode-tabs", not d.get("tabs"), d.get("tabs"))

    # 3) Click the oldest line -> thread pane focuses round 1 (the last round's
    # report text disappears; the round bar is gone by design).
    before = eval_js("""(() => ({n:document.querySelectorAll('[data-yunji-msg]').length}))()""")
    js_out = eval_js("""(() => {
      const row=document.querySelector('[data-yunji-history-row]');
      if(row) row.click(); return {clicked:!!row, text:row?.innerText?.slice(0,40)};
    })()""")
    sleep(1.2)
    round_re = r"第 \d+ \/ \d+ 轮"
    d = eval_js("""(() => ({
      n:document.querySelectorAll('[data-yunji-msg]').length,
      lastAssistant:[...document.querySelectorAll('[data-yunji-msg="assistant"]')].slice(-1)[0]?.innerText?.slice(0,120)||null,
      roundBar:[...document.querySelectorAll('*')].filter(e=>e.children.length===0
        && new RegExp(%s).test(e.textContent||'')).length,
    }))()""" % json.dumps(round_re))
    check("flyout.click-focuses-round", js_out.get("clicked") and (d.get("n") or 0) >= 1
          and (d.get("n") or 0) <= (before.get("n") or 1)
          and (d.get("roundBar") or 0) == 0
          and "报告已生成" not in (d.get("lastAssistant") or ""),
          "clicked=%s before=%s after=%s" % (js_out.get("text"), before.get("n"), d))

    # 4) Move off -> only the dashes remain; Esc / click-away never hides them.
    ab(["hover", "body"])
    sleep(0.6)
    ab(["press", "Escape"])
    sleep(0.4)
    d = eval_js("""(() => {
      const r=document.querySelector('[data-yunji-history-rail]');
      return {visible:!!r && r.offsetParent!==null,
        flyout:!!document.querySelector('[data-yunji-history-flyout]'),
        anchors:document.querySelectorAll('[data-yunji-history-anchor]').length,
        label:r?.getAttribute('aria-label')||null};
    })()""")
    check("flyout.hover-closes", d.get("visible") and not d.get("flyout")
          and (d.get("anchors") or 0) >= 3, d)
    check("flyout.always-visible", d.get("visible") and d.get("label") == "本会话对话历史", d)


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
      railLabel:document.querySelector('[data-yunji-history-rail]')?.getAttribute('aria-label')||null}))()""")
    check("locale.en-no-chinese-leak", str(d.get("lang") or "").lower().startswith("en") and not d.get("zhLeak"), d)
    check("locale.en-rail-label", d.get("railLabel") == "Session conversation history", d.get("railLabel"))
    eval_js("""(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='中文'); if(b) b.click(); return {ok:true}; })()""")
    ab(["reload"])
    sleep(3)
    d = eval_js("""(() => ({lang:localStorage.getItem('i18nextLng')}))()""")
    check("locale.back-to-zh", str(d.get("lang") or "zh").lower().startswith("zh"), d)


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
    # The agent may finish with a completion event or with an optional
    # "interact" follow-up whose trajectory already carries the final answer.
    # Both prove the answer was delivered; tool_rounds_exhausted does not.
    interacts = [l for l in text.splitlines()
                 if '"type": "interact"' in l or '"type":"interact"' in l]
    answer_ok = any("三级综合医院" in l and "0.45" in l for l in interacts)
    check("sse.completion-success", status == "success" or answer_ok,
          "status=%s interact=%s lines=%d rc=%d"
          % (status, len(interacts), len(text.splitlines()), r.returncode))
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
