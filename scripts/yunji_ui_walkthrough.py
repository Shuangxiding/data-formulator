#!/usr/bin/env python3
"""云集会话视图操作界面化测试（真实点击 + 逐步截图 + 断言）。

与 yunji_e2e_regression.py 的分工：回归脚本做覆盖面，本脚本按人在界面里
的点击顺序走一遍三视图（左栏 / 主区 / 右侧浮层），每步留一张截图，便于
人工复核观感。用法：

    python3 scripts/yunji_ui_walkthrough.py
    python3 scripts/yunji_ui_walkthrough.py --out /tmp/xxx
"""

import argparse
import json
import os
import subprocess
import time

BASE = "http://127.0.0.1:5567/"
RESULTS = []
SHOTS = []
OUT = "/tmp/yunji-ui-walkthrough"


def ab(args, stdin=None, timeout=60):
    try:
        return subprocess.run(["agent-browser"] + args, input=stdin,
                              capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return subprocess.CompletedProcess(args, 124, "", "timeout")


def js(code):
    r = ab(["eval", "--stdin"], stdin=code)
    out = r.stdout.strip()
    i, j = out.find("{"), out.rfind("}")
    if i >= 0 and j > i:
        try:
            return json.loads(out[i:j + 1])
        except json.JSONDecodeError:
            pass
    return {"_raw": out[:300]}


def click(sel):
    return ab(["click", sel])


def click_text(text, tag="*"):
    """Click a real element by its exact trimmed text (DOM-level click)."""
    return js("""(() => {
      const els=[...document.querySelectorAll(%s)].filter(x=>x.textContent?.trim()===%s);
      const e=els[els.length-1];
      const c=e?.closest('button') || e;
      if(c) c.click();
      return {clicked:!!c, text:e?.textContent?.trim()||null};
    })()""" % (json.dumps(tag), json.dumps(text)))


def shot(name):
    path = os.path.join(OUT, name + ".png")
    r = ab(["screenshot", path])
    SHOTS.append(path)
    return path if os.path.exists(path) else None


def check(name, ok, detail=""):
    RESULTS.append({"name": name, "ok": bool(ok), "detail": str(detail)[:260]})
    print(("PASS" if ok else "FAIL"), name, "|", str(detail)[:180], flush=True)


def state():
    return js("""(() => {
      const hdr=document.querySelector('[data-yunji-thread-header]');
      const round=[...document.querySelectorAll('*')].filter(e=>e.children.length===0
        && /第 \\d+ \\/ \\d+ 轮|Round \\d+ \\/ \\d+/.test(e.textContent||'')).map(e=>e.textContent);
      const flyout=document.querySelectorAll('[data-yunji-history-flyout]').length;
      return {
        header:hdr?.innerText?.replace(/\\n+/g,' | ').slice(0,120)||null,
        round, flyout,
        items:document.querySelectorAll('[data-thread-item]').length,
        chips:[...document.querySelectorAll('[data-yunji-thread-header] span')].length,
        rows:document.querySelectorAll('.row-actions').length,
        tiptap:!!document.querySelector('.tiptap, .ProseMirror'),
        reportLen:document.querySelector('.tiptap, .ProseMirror')?.innerText?.length||0,
      };
    })()""")


def main():
    global OUT
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=OUT)
    ap.add_argument("--skip-live-question", action="store_true")
    args = ap.parse_args()
    OUT = args.out
    os.makedirs(OUT, exist_ok=True)

    # 1. Landing page
    ab(["close"])
    ab(["open", BASE])
    time.sleep(3)
    # Deterministic Chinese locale: a fresh browser profile reports en-US as
    # the detected language, which would translate the sidebar aria-labels and
    # break every text-based assertion below.
    js("""(() => {
      const lang=String(localStorage.getItem('i18nextLng')||'');
      if(!lang.toLowerCase().startsWith('zh')){
        const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='中文');
        if(b) b.click();
      }
      return {ok:true};
    })()""")
    time.sleep(1)
    if not str(js("(() => ({l: localStorage.getItem('i18nextLng')}))()").get("l") or "").lower().startswith("zh"):
        ab(["reload"])
        time.sleep(3)
    s = state()
    check("01.landing", s.get("header") is None and not s.get("round"), s)
    shot("01-landing")

    # 2. Open the sessions sidebar tab
    click("[aria-label='会话']")
    time.sleep(1)
    s = state()
    check("02.sidebar-sessions", (s.get("rows") or 0) >= 5, s.get("rows"))
    shot("02-sidebar-sessions")

    # 3. Ctrl+K search, type a filter, escape
    ab(["press", "Control+k"])
    time.sleep(0.6)
    d = js("""(() => ({inputs:[...document.querySelectorAll('input')].map(i=>i.placeholder).filter(Boolean)}))()""")
    check("03.cmdk-search", any("会话" in (x or "") or "session" in (x or "").lower()
                                for x in d.get("inputs", [])), d)
    inp = "input[placeholder*='会话'], input[placeholder*='session']"
    ab(["fill", inp, "神经"])
    time.sleep(0.6)
    d = js("""(() => ({value:document.querySelector("input[placeholder*='会话'],input[placeholder*='session']")?.value||null,
      rows:document.querySelectorAll('.row-actions').length}))()""")
    check("03.search-filters", d.get("value") == "神经", d)
    shot("03-cmdk-search")
    ab(["press", "Escape"])
    time.sleep(0.5)

    # 4. Open a session by clicking its row
    d = js("""(() => {
      const rows=[...document.querySelectorAll('.row-actions')].map(a=>a.parentElement);
      const r=rows.find(x=>x?.innerText?.includes('神经内科数据分析报告'));
      if(r?.firstElementChild) r.firstElementChild.click();
      return {clicked:!!r?.firstElementChild};
    })()""")
    time.sleep(4)
    s = state()
    check("04.open-session", "神经内科数据分析" in (s.get("header") or ""), s.get("header"))
    shot("04-session-open")

    # 5. History rail idle: only dashes, one per utterance in this session
    d = js("""(() => {
      const r=document.querySelector('[data-yunji-history-rail]');
      const b=r?.getBoundingClientRect();
      const anchors=[...document.querySelectorAll('[data-yunji-history-anchor]')];
      return {
        rail:!!r && r.offsetParent!==null,
        top:b?Math.round(b.top):null, right:b?Math.round(innerWidth-b.right):null,
        height:b?Math.round(b.height):null, width:b?Math.round(b.width):null,
        anchors:anchors.length,
        dashes:anchors.filter(a=>{const s=getComputedStyle(a);
          return s.width==='10px'&&parseFloat(s.height)<=2.5;}).length,
        bold:anchors.filter(a=>parseFloat(getComputedStyle(a).height)>=2).length,
        flyout:!!document.querySelector('[data-yunji-history-flyout]'),
        recent:[...document.querySelectorAll('span,p')].some(e=>e.textContent?.trim()==='最近提问'),
        tab:[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='本会话轮次'),
      };
    })()""")
    check("05.rail-idle-dashes-only", d.get("rail") and not d.get("flyout")
          and not d.get("recent") and not d.get("tab")
          and (d.get("anchors") or 0) >= 3 and d.get("anchors") == d.get("dashes")
          and (d.get("bold") or 0) >= 1 and (d.get("width") or 999) <= 48
          and (d.get("top") or 999) <= 140 and (d.get("right") or 999) <= 24
          and (d.get("height") or 0) >= 200, d)
    shot("05-rail-idle")

    # 6. Hover the dash column -> one flyout listing ALL current-session dialogue
    ab(["hover", "[data-yunji-history-anchors]"])
    time.sleep(0.8)
    d = js("""(() => {
      const f=document.querySelector('[data-yunji-history-flyout]');
      const rows=[...document.querySelectorAll('[data-yunji-history-row]')];
      const txt=rows[0]?.querySelector('p');
      const dash=rows[0]?.lastElementChild;
      const anchor=document.querySelector('[data-yunji-history-anchor]');
      return {
        flyout:!!f && f.offsetParent!==null, rows:rows.length,
        anchors:document.querySelectorAll('[data-yunji-history-anchor]').length,
        radius:f?getComputedStyle(f).borderRadius:null,
        align:txt?getComputedStyle(txt).textAlign:null,
        texts:rows.slice(0,3).map(x=>x.innerText?.slice(0,40)),
        bold:rows.filter(x=>[...x.querySelectorAll('*')].some(e=>e.children.length===0
          && getComputedStyle(e).fontWeight==='500')).length,
        dashX:dash?Math.round(innerWidth-dash.getBoundingClientRect().right):null,
        anchorX:anchor?Math.round(innerWidth-anchor.getBoundingClientRect().right):null,
        dashY:dash?Math.round(dash.getBoundingClientRect().top):null,
        anchorY:anchor?Math.round(anchor.getBoundingClientRect().top):null,
      };
    })()""")
    check("06.hover-lists-all-dialogue", d.get("flyout") and (d.get("rows") or 0) >= 3
          and d.get("rows") == d.get("anchors") and d.get("align") == "right"
          and d.get("radius") == "16px" and (d.get("bold") or 0) >= 1
          and abs((d.get("dashX") or 0) - (d.get("anchorX") or 0)) <= 2
          and abs((d.get("dashY") or 0) - (d.get("anchorY") or 0)) <= 3, d)
    shot("06-history-flyout")

    # 7. Click the oldest line in the flyout -> main pane focuses round 1
    before_n = js("""(() => ({n:document.querySelectorAll('[data-yunji-msg]').length}))()""").get("n") or 1
    click("[data-yunji-history-row]")
    time.sleep(1.2)
    d = js("""(() => ({
      n: document.querySelectorAll('[data-yunji-msg]').length,
      lastAssistant: [...document.querySelectorAll('[data-yunji-msg="assistant"]')].slice(-1)[0]?.innerText?.slice(0,120)||'',
    }))()""")
    check("07.round-jump", (d.get("n") or 0) >= 1 and (d.get("n") or 0) <= before_n
          and "报告已生成" not in (d.get("lastAssistant") or ""), d)
    shot("07-round-jump")
    ab(["hover", "body"])
    time.sleep(0.5)
    d = js("""(() => ({
      flyout:!!document.querySelector('[data-yunji-history-flyout]'),
      anchors:document.querySelectorAll('[data-yunji-history-anchor]').length,
    }))()""")
    check("07.hover-away-closes-flyout", not d.get("flyout") and (d.get("anchors") or 0) >= 3, d)

    # 8. Doubao chat surface: right bubbles, assistant prose, folded process, composer
    d = js("""(() => {
      const users=[...document.querySelectorAll('[data-yunji-msg="user"]')];
      const assts=[...document.querySelectorAll('[data-yunji-msg="assistant"]')];
      const procs=[...document.querySelectorAll('[data-yunji-msg="process"]')];
      const ub=users[0]?.getBoundingClientRect(); const host=users[0]?.parentElement?.getBoundingClientRect();
      const cs=document.querySelector('[data-yunji-composer]');
      return {users:users.length, assts:assts.length, procs:procs.length,
        radius: users[0]?getComputedStyle(users[0]).borderTopLeftRadius:null,
        right: ub&&host ? Math.abs(ub.right-host.right)<48 : null,
        composer: cs?getComputedStyle(cs).borderRadius:null,
        send: !!document.querySelector('[data-yunji-send], [data-yunji-stop]'),
        round: [...document.querySelectorAll('*')].filter(e=>e.children.length===0 && /第 \\d+ \\/ \\d+ 轮/.test(e.textContent||'')).length};
    })()""")
    # rounds that start from a clarify/explain turn have no user bubble for
    # this node (the question lives in the folded process block), so the
    # bubble assertions only apply when a user bubble exists.
    bubble_ok = (d.get("users") or 0) == 0 or (d.get("radius") == "18px" and d.get("right"))
    # Composer was restored to the pre-stage-ten design (12px radius) at the
    # user's request; the chat surface checks around it stay.
    check("08.chat-surface", bubble_ok
          and (d.get("assts") or 0) >= 1 and (d.get("procs") or 0) >= 1
          and d.get("composer") == "12px" and d.get("send") and (d.get("round") or 0) == 0, d)
    shot("08-chat-surface")

    # 8b. Process block expands to steps
    js("""(() => { const p=document.querySelector('[data-yunji-msg="process"] [role="button"]'); p?.click(); return {ok:!!p}; })()""")
    time.sleep(0.6)
    d = js("""(() => ({steps:document.querySelectorAll('[data-yunji-process-step]').length}))()""")
    check("08b.process-expands", (d.get("steps") or 0) >= 1, d)
    shot("08b-process-expanded")

    # 9. Data drawer opens from the title ▾ menu's 「数据源（N）」 item
    js("""(() => { const t=document.querySelector('[data-yunji-thread-header] [role="button"]'); t?.click(); return {ok:!!t}; })()""")
    time.sleep(0.6)
    d = js("""(() => { const m=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/数据源|Data sources/.test(x.textContent||'')); m?.click(); return {ok:!!m}; })()""")
    time.sleep(1.2)
    d = js("""(() => ({drawer:!!document.querySelector('[data-yunji-data-drawer]')}))()""")
    check("09.data-drawer", d.get("drawer"), d)
    shot("09-data-drawer")
    ab(["press", "Escape"])
    time.sleep(0.6)

    # 10. Jump to report from the session row menu
    js("""(() => { const b=document.querySelector("[aria-label='跳转报告']"); if(b) b.click(); return {clicked:!!b}; })()""")
    time.sleep(3)
    s = state()
    check("10.jump-report", s.get("tiptap") and (s.get("reportLen") or 0) > 100, s)
    shot("10-report")

    # 11. Locale switch: no Chinese leak, rail label translated, dashes intact
    click_text("EN", "button")
    time.sleep(1.2)
    ab(["reload"])
    time.sleep(3)
    d = js("""(() => ({
      lang:localStorage.getItem('i18nextLng'),
      label:document.querySelector('[data-yunji-history-rail]')?.getAttribute('aria-label')||null,
      rail:!!document.querySelector('[data-yunji-history-rail]'),
      anchors:document.querySelectorAll('[data-yunji-history-anchor]').length,
      zhLeak:document.body.innerText.includes('折叠数据源'),
    }))()""")
    check("11.en-locale", str(d.get("lang") or "").lower().startswith("en") and d.get("label") == "Session conversation history"
          and d.get("rail") and (d.get("anchors") or 0) >= 3 and not d.get("zhLeak"), d)
    shot("11-en-rail")
    ab(["press", "Escape"])
    d = js("""(() => {const r=document.querySelector('[data-yunji-history-rail]');
      return {visible:!!r && r.offsetParent!==null};})()""")
    check("11.rail-not-dismissed", d.get("visible"), d)
    click_text("中文", "button")
    time.sleep(1)
    ab(["reload"])
    time.sleep(3)

    # 12. Live-draft protection: submit a real question and watch the run
    if not args.skip_live_question:
        js("""(() => { window.__errs=[]; const o=console.error;
          console.error=(...a)=>{try{window.__errs.push(a.map(String).join(' | ').slice(0,300));}catch(e){} o(...a);};
          return {ok:true}; })()""")
        click("[aria-label='会话']")
        time.sleep(0.8)
        js("""(() => {
          const rows=[...document.querySelectorAll('.row-actions')].map(a=>a.parentElement);
          const r=rows.find(x=>x?.innerText?.includes('神经内科数据分析报告'));
          if(r?.firstElementChild) r.firstElementChild.click(); return {ok:true};
        })()""")
        time.sleep(4)
        d = js("""(() => ({
          inputs:[...document.querySelectorAll('textarea,input[type=text]')]
            .map(x=>({tag:x.tagName, ph:x.placeholder||'', aria:x.getAttribute('aria-label')||''})),
        }))()""")
        check("12.composer-present", len(d.get("inputs") or []) > 0, d)
        # Type via real keyboard into the first visible textarea/editor
        typed = ab(["fill", "textarea", "用一句话总结当前会话的数据内容"])
        if typed.returncode != 0 or "error" in (typed.stderr or "").lower():
            ab(["fill", "input[type=text]", "用一句话总结当前会话的数据内容"])
        time.sleep(0.5)
        sent = js("""(() => {
          const b=document.querySelector('[data-yunji-send]')
            || [...document.querySelectorAll('button')].find(x=>/开始与助手对话|发送|Send|探索|Explore/.test(x.getAttribute('aria-label')||x.textContent||''));
          if(b && !b.disabled) { b.click(); return {clicked:true, disabled:false}; }
          return {clicked:false, disabled:!!b?.disabled};
        })()""")
        if not sent.get("clicked"):
            ab(["press", "Enter"])
        time.sleep(3)
        s = state()
        # During a live run focus mode is disabled: round bar must disappear,
        # so the running round is never hidden behind another one.
        d = js("""(() => ({errs:(window.__errs||[]).slice(0,3),
          round:[...document.querySelectorAll('*')].filter(e=>e.children.length===0
            && /第 \\d+ \\/ \\d+ 轮/.test(e.textContent||'')).length,
          working:/正在|working|thinking|生成/i.test(document.body.innerText)}))()""")
        check("12.live-draft-no-focus-round", (d.get("round") or 0) == 0, d)
        check("12.no-console-errors", not d.get("errs"), d.get("errs"))
        shot("12-live-run")
        # Give the run a bounded window to settle, then capture the final view.
        time.sleep(12)
        s = state()
        check("12.after-run-stable", (s.get("items") or 0) > 0, s)
        # A newly asked question becomes a new dash + a new dialogue line.
        ab(["hover", "[data-yunji-history-anchors]"])
        time.sleep(0.6)
        d = js("""(() => ({
          rows:[...document.querySelectorAll('[data-yunji-history-row]')].map(x=>x.innerText),
          anchors:document.querySelectorAll('[data-yunji-history-anchor]').length,
        }))()""")
        # Same question text may already exist from an earlier run; the rail
        # de-duplicates by text, so assert the live question IS in the history.
        check("12.new-question-in-history", (d.get("anchors") or 0) >= 4
              and any("用一句话总结当前会话的数据内容" in (x or "") for x in (d.get("rows") or [])),
              "anchors=%s rows=%s" % (d.get("anchors"), (d.get("rows") or [])[:2]))
        shot("13-after-run")
        ab(["hover", "body"])

    errs = ab(["console", "--json"]).stdout
    report = {"results": RESULTS, "screenshots": SHOTS,
              "passed": sum(1 for r in RESULTS if r["ok"]), "total": len(RESULTS)}
    with open(os.path.join(OUT, "walkthrough.json"), "w") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    print("\n=== SUMMARY: %d/%d passed, %d screenshots ==="
          % (report["passed"], report["total"], len(SHOTS)))
    for r in RESULTS:
        if not r["ok"]:
            print("  FAILED:", r["name"], r["detail"])
    print("output:", OUT)


if __name__ == "__main__":
    main()
