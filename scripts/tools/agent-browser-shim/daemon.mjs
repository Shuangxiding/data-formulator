import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Resolve Playwright: explicit env → local node_modules → npx cache → global npm root.
function resolvePlaywright() {
  const explicit = process.env.PLAYWRIGHT_MODULE;
  if (explicit && fs.existsSync(explicit)) return explicit;
  try {
    const req = createRequire(import.meta.url);
    const pkg = req.resolve('playwright/package.json');
    const entry = path.join(path.dirname(pkg), 'index.mjs');
    if (fs.existsSync(entry)) return entry;
  } catch { /* not installed locally */ }
  const roots = [path.join(os.homedir(), '.npm', '_npx'), '/usr/local/lib/node_modules', '/usr/lib/node_modules'];
  if (process.env.npm_config_prefix) roots.push(path.join(process.env.npm_config_prefix, 'lib', 'node_modules'));
  for (const root of roots) {
    let dirs = [];
    try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => path.join(root, d.name)); }
    catch { dirs = [root]; }
    for (const dir of dirs) {
      for (const cand of [path.join(dir, 'node_modules', 'playwright', 'index.mjs'), path.join(dir, 'playwright', 'index.mjs')]) {
        if (fs.existsSync(cand)) return cand;
      }
    }
  }
  return null;
}

const pwEntry = resolvePlaywright();
if (!pwEntry) {
  console.error('agent-browser-shim: Playwright not found. Install it (`npx playwright install chromium`) or set PLAYWRIGHT_MODULE=/path/to/playwright/index.mjs');
  process.exit(1);
}
const { chromium } = await import(pathToFileURL(pwEntry).href);

const STATE_DIR = process.env.AGENT_BROWSER_SHIM_DIR || path.join(os.tmpdir(), 'agent-browser-shim');
const PORT = parseInt(process.env.AGENT_BROWSER_SHIM_PORT || '9311', 10);
fs.mkdirSync(STATE_DIR, { recursive: true });

let browser = null;
let context = null;
let page = null;
let consoleMsgs = [];
let pageErrors = [];

function attach(p) {
  p.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') consoleMsgs.push({ type: m.type(), text: m.text().slice(0, 400) }); });
  p.on('pageerror', e => pageErrors.push(String(e).slice(0, 400)));
}

async function ensureBrowser() {
  if (browser) return;
  browser = await chromium.launch({ headless: true });
  context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
}

async function pickVisible(sel) {
  const loc = page.locator(sel);
  const n = await loc.count();
  for (let i = 0; i < n; i++) {
    const l = loc.nth(i);
    if (await l.isVisible().catch(() => false)) return l;
  }
  return n ? loc.first() : null;
}

const handlers = {
  async open(args) {
    await ensureBrowser();
    if (page) { try { await page.close(); } catch {} }
    consoleMsgs = []; pageErrors = [];
    page = await context.newPage();
    attach(page);
    await page.goto(args[0], { waitUntil: 'load', timeout: 60000 });
    return { stdout: page.url() };
  },
  async reload() {
    if (!page) throw new Error('no page');
    await page.reload({ waitUntil: 'load', timeout: 60000 });
    return { stdout: 'reloaded ' + page.url() };
  },
  async set(args) {
    if (args[0] === 'viewport') {
      if (page) await page.setViewportSize({ width: parseInt(args[1], 10), height: parseInt(args[2], 10) });
    }
    return { stdout: 'ok' };
  },
  async eval(args, stdin) {
    if (!page) throw new Error('no page');
    const v = await page.evaluate(stdin);
    return { stdout: JSON.stringify(v === undefined ? null : v) };
  },
  async click(args) {
    if (!page) throw new Error('no page');
    const sel = args[0];
    try {
      const l = await pickVisible(sel);
      if (!l) throw new Error('not found');
      await l.click({ timeout: 3000 });
    } catch { await page.evaluate((s) => { const e = document.querySelector(s); if (e) e.click(); }, sel); }
    return { stdout: 'clicked' };
  },
  async hover(args) {
    if (!page) throw new Error('no page');
    const sel = args[0];
    try {
      const l = await pickVisible(sel);
      if (!l) throw new Error('not found');
      await l.hover({ timeout: 3000 });
    }
    catch {
      await page.evaluate((s) => {
        const e = document.querySelector(s); if (!e) return;
        const r = e.getBoundingClientRect();
        const opts = { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        e.dispatchEvent(new MouseEvent('mouseover', opts));
        e.dispatchEvent(new MouseEvent('mouseenter', opts));
        e.dispatchEvent(new MouseEvent('mousemove', opts));
      }, sel);
    }
    return { stdout: 'hovered' };
  },
  async press(args) {
    if (!page) throw new Error('no page');
    await page.keyboard.press(args[0]);
    return { stdout: 'pressed' };
  },
  async fill(args) {
    if (!page) throw new Error('no page');
    const [sel, ...rest] = args;
    const text = rest.join(' ');
    const l = await pickVisible(sel);
    if (!l) throw new Error('fill: no element for ' + sel);
    await l.fill(text, { timeout: 5000 });
    return { stdout: 'filled' };
  },
  async screenshot(args) {
    if (!page) throw new Error('no page');
    const p = args[0];
    fs.mkdirSync(p.replace(/\/[^/]+$/, ''), { recursive: true });
    await page.screenshot({ path: p });
    return { stdout: 'saved ' + p };
  },
  async console() {
    return { stdout: JSON.stringify(consoleMsgs) };
  },
  async errors() {
    const all = [...consoleMsgs.filter(m => m.type === 'error').map(m => 'CONSOLE: ' + m.text), ...pageErrors.map(e => 'PAGEERROR: ' + e)];
    return { stdout: all.length ? all.join('\n') : 'No errors' };
  },
  async close() {
    try { if (browser) await browser.close(); } catch {}
    browser = null; context = null; page = null; consoleMsgs = []; pageErrors = [];
    return { stdout: 'closed', after: () => process.exit(0) };
  },
};

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', c => body += c);
  req.on('end', async () => {
    let out = { stdout: '', stderr: '', code: 0, after: null };
    try {
      const { cmd, args, stdin } = JSON.parse(body || '{}');
      const fn = handlers[cmd];
      if (!fn) throw new Error('unknown command: ' + cmd);
      const r = await fn(args || [], stdin || '');
      out.stdout = r.stdout ?? '';
      out.after = r.after || null;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ stdout: out.stdout, stderr: out.stderr, code: out.code }));
      if (out.after) setTimeout(() => { try { out.after(); } catch {} }, 50);
      return;
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ stdout: '', stderr: String(e && e.stack || e).slice(0, 2000), code: 1 }));
    }
  });
});
server.listen(PORT, '127.0.0.1', () => fs.writeFileSync(path.join(STATE_DIR, 'daemon.ready'), String(process.pid)));
