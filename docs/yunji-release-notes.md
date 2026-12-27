# 云集（Yunji）版本记录

本文件记录喜珊互联基于 data-formulator 的云集分支 `yizhu-dev` 的发布版本。
上游基线：`origin/main` @ `5477f0e`（2026-08-15，microsoft/data-formulator PR #411）。

## yunji-v0.1.0 — 2026-12-27

- 分支：`yizhu-dev`
- 发布提交：`e0e4576`（tag `yunji-v0.1.0` 为文档提交，内容与该功能提交一致）
- 状态版本：`DF_STATE_VERSION = 6`（浏览器加载旧会话时自动迁移）
- 前端产物：`npm run build` → `py-src/data_formulator/dist`

### 这个版本包含

| 提交 | 内容 |
|---|---|
| `25ce40c` | 豆包式对话界面（第十期）：聊天消息角色、过程折叠行、聊天外壳、数据源抽屉、快捷 chips、模板问句标注 origin 折进过程块 |
| `c39a407` | 状态 v5 迁移（历史模板问句/引导问句 origin）、CI 回归入口 + 种子夹具、前端单测 |
| `ba6cfe6` | 新会话验收脚本 + CI `--skip-seed`（不恢复夹具） |
| `d9e4095` | 右侧浮窗行与线程渲染同源（`yunjiDialogue`），点击定位并高亮；聊天列居中、无衬线字体 |
| `a3da37c` | 「思考中」保持聚焦聊天布局、思考行样式重做（15px 正文 + 13px 计时） |
| `49890fb` | 只加载了 root 表、无派生表的会话，焦点兜底（`yunjiFocusFallback`）修复输入后发送按钮不可用 |
| `e0e4576` | 聊天视图不再折叠对话链（`yunjiTurnChain`）；模板问句不再写入 turn.answer；浮窗只列真人话语；v6 迁移修正历史被污染的模板回答 |

### 主要验证（发布时）

- 前端单测：49 文件 / 419 测试通过（`npx vitest run`）；改动文件 `tsc --noEmit` 无报错。
- 真实浏览器（隔离数据副本 + 5568 端口，未污染真实会话）：
  - 长对话会话 7 轮全部可见（首问 + 图 + 7 个回合卡 + 3 条回答气泡），无「N 轮更早的对话」开关、无模板噪声；
  - 右侧浮窗 4 行全为真人话语，点击定位高亮成功；
  - 状态自动迁移 v5 → v6 并落盘；
  - 其余 3 个真实会话回归正常。
- 详细整改记录见 yun-manus 仓库 `docs/yizhu-yunji-doubao-chat-ui-redesign-v0.1.md`（§10.10–§10.14）。

### 运行提示

- 启动：`scripts/yunji_local_server.sh start|restart|status`（默认 5567，`YUNJI_DATA_DIR` 默认 `~/.data_formulator`）。
- 会话状态目录：`~/.data_formulator/users/<user>/workspaces/<session_id>/session_state.json`。