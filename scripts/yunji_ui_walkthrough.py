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
      const flyout=[...document.querySelectorAll('div')].filter(x=>{
        const s=getComputedStyle(x); return s.position==='absolute' && s.width==='206px';
      }).length;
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

    # 5. History rail: always visible, right-aligned human dialogue with dashes
    d = js("""(() => {
      const r=document.querySelector('[data-yunji-history-rail]');
      const b=r?.getBoundingClientRect();
      return {
        rail:!!r && r.offsetParent!==null,
        top:b?Math.round(b.top):null, right:b?Math.round(innerWidth-b.right):null,
        height:b?Math.round(b.height):null,
        title:[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='最近提问'),
        tab:[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='本会话轮次'),
        dashes:[...document.querySelectorAll('div')].filter(x=>{const s=getComputedStyle(x);
          return s.width==='10px'&&parseFloat(s.height)<=2.5;}).length,
        align:(()=>{const row=document.querySelector('[data-yunji-rail-row]');
          const p=row?.querySelector('p,span,div'); return p?getComputedStyle(p).textAlign:null;})(),
      };
    })()""")
    check("05.flyout-recent", d.get("rail") and (d.get("top") or 999) <= 140
          and (d.get("top") or 999) < 200
          and (d.get("right") or 999) <= 24 and (d.get("height") or 0) >= 200
          and d.get("title") and d.get("tab") and (d.get("dashes") or 0) >= 3
          and d.get("align") == "right", d)
    shot("05-flyout-recent")

    # 6. Flyout: current-session rounds
    click_text("本会话轮次", "span")
    time.sleep(0.6)
    d = js("""(() => {
      const dashes=[...document.querySelectorAll('div')].filter(x=>{const s=getComputedStyle(x);
        return s.width==='10px'&&parseFloat(s.height)<=2.5;});
      return {rows:dashes.length, texts:dashes.slice(0,4).map(x=>x.parentElement?.innerText?.slice(0,40))};
    })()""")
    check("06.flyout-rounds", (d.get("rows") or 0) >= 1, d)
    shot("06-flyout-rounds")

    # 7. Click a round in the flyout -> main pane switches round
    js("""(() => {
      const dashes=[...document.querySelectorAll('div')].filter(x=>{const s=getComputedStyle(x);
        return s.width==='10px'&&parseFloat(s.height)<=2.5;});
      dashes[dashes.length-1]?.parentElement?.click(); return {ok:true};
    })()""")
    time.sleep(1.2)
    s = state()
    check("07.round-jump", any("第 1 /" in (x or "") for x in (s.get("round") or [])), s.get("round"))
    shot("07-round-jump")

    # 8. Round bar: next round, then show all
    click_text("下一轮", "button")
    time.sleep(0.8)
    s1 = state()
    check("08.next-round", len(s1.get("round") or []) == 1, s1.get("round"))
    click_text("显示全部", "button")
    time.sleep(0.8)
    s2 = state()
    check("08.show-all", not s2.get("round"), s2)
    shot("08-show-all")

    # 9. Chip collapse / expand
    before = s2.get("chips")
    click_text("折叠数据源", "span")
    time.sleep(0.6)
    collapsed = state().get("chips")
    click_text("展开数据源", "span")
    time.sleep(0.6)
    expanded = state().get("chips")
    check("09.chip-collapse", collapsed is not None and expanded is not None
          and collapsed < expanded, "before=%s collapsed=%s expanded=%s" % (before, collapsed, expanded))
    shot("09-chip-expand")

    # 10. Jump to report from the session row menu
    js("""(() => { const b=document.querySelector("[aria-label='跳转报告']"); if(b) b.click(); return {clicked:!!b}; })()""")
    time.sleep(3)
    s = state()
    check("10.jump-report", s.get("tiptap") and (s.get("reportLen") or 0) > 100, s)
    shot("10-report")

    # 11. Locale switch: flyout copy in English
    click_text("EN", "button")
    time.sleep(1.2)
    ab(["reload"])
    time.sleep(3)
    d = js("""(() => ({
      lang:localStorage.getItem('i18nextLng'),
      title:[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='Recent questions'),
      tab:[...document.querySelectorAll('span')].some(e=>e.textContent?.trim()==='Current session rounds'),
      rail:!!document.querySelector('[data-yunji-history-rail]'),
      zhLeak:document.body.innerText.includes('折叠数据源'),
    }))()""")
    check("11.en-locale", d.get("title") and d.get("tab") and d.get("rail") and not d.get("zhLeak"), d)
    shot("11-en-flyout")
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
          const b=[...document.querySelectorAll('button')].find(x=>/开始与助手对话|发送|Send/.test(x.getAttribute('aria-label')||x.textContent||''));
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
        shot("13-after-run")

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
