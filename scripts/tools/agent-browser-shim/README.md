# agent-browser-shim

A tiny drop-in for the `agent-browser` CLI that the Yunji UI scripts
(`scripts/yunji_e2e_regression.py`, `scripts/yunji_ui_walkthrough.py`) drive.
It speaks the same sub-command surface the scripts use
(`open`, `reload`, `set viewport`, `eval --stdin`, `click`, `hover`, `press`,
`fill`, `screenshot`, `console`, `errors`, `close`) but is backed by a
headless Playwright Chromium daemon, so the scripts can run on machines
without the real `agent-browser` binary.

## Usage

```bash
# 1. Playwright + Chromium once (not a repo dependency):
npx --yes playwright@latest install chromium

# 2. Put the shim first on PATH and run a script:
export PATH="$PWD/scripts/tools/agent-browser-shim:$PATH"
python3 scripts/yunji_e2e_regression.py --skip-sse
```

Notes:

- Playwright is auto-discovered from `node_modules`, the npx cache
  (`~/.npm/_npx/*/node_modules/playwright/index.mjs`) or the global npm root.
  Override with `PLAYWRIGHT_MODULE=/abs/path/to/playwright/index.mjs`.
- The first call spawns a detached daemon (`daemon.mjs`, default port 9311,
  state under `$TMPDIR/agent-browser-shim`); `agent-browser close` shuts it
  down. `AGENT_BROWSER_SHIM_PORT` / `AGENT_BROWSER_SHIM_DIR` override the
  port / state directory.
- Click/hover/fill prefer the first *visible* match and fall back to a DOM
  `.click()` so hidden duplicates in the DOM don't break the scripts.
