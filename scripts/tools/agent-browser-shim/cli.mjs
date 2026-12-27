import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STATE_DIR = process.env.AGENT_BROWSER_SHIM_DIR || path.join(os.tmpdir(), 'agent-browser-shim');
const PORT = parseInt(process.env.AGENT_BROWSER_SHIM_PORT || '9311', 10);
fs.mkdirSync(STATE_DIR, { recursive: true });

const argv = process.argv.slice(2);
const cmd = argv[0];
const args = argv.slice(1);
let stdin = '';
if (!process.stdin.isTTY) {
  try { stdin = fs.readFileSync(0, 'utf8'); } catch {}
}

function post(payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => {
      let b = ''; res.on('data', c => b += c); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    });
    req.on('error', reject); req.write(data); req.end();
  });
}

async function tryRun() { return post({ cmd, args, stdin }); }

(async () => {
  let out;
  try { out = await tryRun(); }
  catch (e) {
    const logFile = path.join(STATE_DIR, 'daemon.log');
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] spawning daemon\n`);
    const fd = fs.openSync(logFile, 'a');
    const child = spawn(process.execPath, [path.join(HERE, 'daemon.mjs')], { detached: true, stdio: ['ignore', fd, fd] });
    child.unref();
    let ok = false;
    for (let i = 0; i < 60; i++) {
      await new Promise(r => setTimeout(r, 500));
      try { out = await tryRun(); ok = true; break; } catch {}
    }
    if (!ok) { process.stderr.write('daemon failed to start\n'); process.exit(2); }
  }
  if (out.stdout) process.stdout.write(out.stdout + (out.stdout.endsWith('\n') ? '' : '\n'));
  if (out.stderr) process.stderr.write(out.stderr + '\n');
  process.exit(out.code || 0);
})();
