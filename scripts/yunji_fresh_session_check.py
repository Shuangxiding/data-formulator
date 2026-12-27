#!/usr/bin/env python3
"""Fresh-session acceptance: open the newest session (created from scratch) and
verify the Doubao-style chat surface end to end."""
import json, subprocess, time, glob, os
def ab(args, stdin=None, timeout=60):
    try: return subprocess.run(["agent-browser"]+args, input=stdin, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired: return subprocess.CompletedProcess(args,124,"","timeout")
def parse(out):
    out=out.strip()
    try: return json.loads(out)
    except Exception: pass
    for a,b in [("{","}"),("[","]")]:
        i,j=out.find(a), out.rfind(b)
        if i>=0 and j>i:
            try: return json.loads(out[i:j+1])
            except Exception: pass
    return {"_raw": out[:300]}
def js(code): return parse(ab(["eval","--stdin"], stdin=code).stdout)
def sleep(t): time.sleep(t)
RES=[]
def check(name, ok, detail=""):
    RES.append((name, bool(ok), str(detail)[:160]))
    print(("PASS" if ok else "FAIL"), name, "|", str(detail)[:160], flush=True)

users_root=os.path.expanduser('~/.data_formulator/users')
user_dirs=[d for d in glob.glob(os.path.join(users_root,'*')) if os.path.isdir(d)]
ws_root=os.path.join(user_dirs[0],'workspaces')
sid=sorted(os.listdir(ws_root))[-1]
state=json.load(open(os.path.join(ws_root,sid,'session_state.json')))
print("session:", sid)
check("fresh.state-v5", state.get('__stateVersion')==5, state.get('__stateVersion'))
starter_origins=[e.get('origin') for t in state.get('derivedTables',[])
                 for e in (t.get('derive',{}).get('trigger',{}).get('interaction',[]) or [])
                 if e.get('from')=='user']
check("fresh.state-starter-origin", 'starter' in starter_origins, starter_origins)
ab(["close"]); ab(["open","http://127.0.0.1:5567/"], timeout=90); ab(["set","viewport","1440","900"]); sleep(4)
js("""(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent?.trim()==='中文'); if(b) b.click(); return {ok:true}; })()"""); sleep(1)
js("""(() => { window.dispatchEvent(new CustomEvent('yunji:open-history',{detail:{sessionId:'%s',ts:Date.now()}})); return {ok:true}; })()""" % sid); sleep(5)

d=js("""(() => ({header:document.querySelector('[data-yunji-thread-header]')?.innerText?.replace(/\\n+/g,' | ').slice(0,80)||null,
  users:[...document.querySelectorAll('[data-yunji-msg="user"]')].map(x=>x.innerText.trim().slice(0,40)),
  rows:document.querySelectorAll('[data-yunji-chat-row]').length,
  msgs:document.querySelectorAll('[data-yunji-msg]').length,
  charts:[...document.querySelectorAll('img')].filter(i=>i.naturalWidth>50 && i.closest('[data-yunji-chat-row],[data-yunji-msg]')).length}))()""")
check("fresh.header", d.get("header") and ("Compare 门诊人次" in d["header"]), d.get("header"))
check("fresh.user-bubble-typed-only", d.get("users")==["按月画出各科室门诊人次趋势折线图"], d.get("users"))
check("fresh.charts-rendered", (d.get("charts") or 0) >= 2, d.get("charts"))

# expand first process block -> starter prompt should be folded there as a quiet step
js("""(() => { const p=document.querySelector('[data-yunji-msg="process"] [role="button"]'); p?.click(); return {ok:!!p}; })()"""); sleep(0.8)
d=js("""(() => ({procs:[...document.querySelectorAll('[data-yunji-process-prompt]')].map(x=>x.innerText.trim().slice(0,50)),
  cards:document.querySelectorAll('[data-yunji-msg="process"] .delete-table-btn').length}))()""")
check("fresh.starter-folded-into-process", any("Compare 门诊人次 across 科室" in p for p in (d.get("procs") or [])), d.get("procs"))

# header menu: single thread → no 查看全部 toggle, 数据源（N） present
js("""(() => { const t=document.querySelector('[data-yunji-thread-header] [role="button"]'); t?.click(); return {ok:!!t}; })()"""); sleep(0.8)
menu=js("""(() => [...document.querySelectorAll('[role="menuitem"]')].map(x=>x.innerText.trim()))()""")
check("fresh.menu-items", any("数据源（1）" in m for m in (menu or [])), menu)
# drawer
js("""(() => { const t=document.querySelector('[data-yunji-thread-header] [role="button"]'); t?.click(); return {ok:!!t}; })()"""); sleep(0.8)
js("""(() => { const m=[...document.querySelectorAll('[role="menuitem"]')].find(x=>/数据源/.test(x.textContent||'')); m?.click(); return {ok:!!m}; })()"""); sleep(1.5)
dr=js("""(() => { const d=document.querySelector('[data-yunji-data-drawer]'); const t=d?.innerText||''; return {open:!!d, hasTable:/科室月度门诊统计|dept_outpatient_2026/.test(t), tables:[...d?.querySelectorAll('button')||[]].filter(x=>x.getAttribute('aria-label')==='更多选项').length, text:t.replace(/\\n+/g,' | ').slice(0,90)}; })()""")
check("fresh.drawer-source", dr.get("open") and dr.get("hasTable") and (dr.get("tables") or 0) >= 1, dr)

errs=ab(["errors"]).stdout.strip()
check("fresh.no-console-errors", errs in ("", "No errors"), errs[:120])
passed=sum(1 for _,ok,_ in RES if ok)
print("=== FRESH SUMMARY: %d/%d passed ===" % (passed, len(RES)))
