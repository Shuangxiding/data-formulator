// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

/**
 * 云集（Data Formulator）× 云曦 Manus（DSH Desktop）集成桥。
 *
 * 通道约定（详见 yun-manus/docs/yizhu-df-dsh-integration-v0.1.md）：
 *   - Host（Cordis Client 插件）用 postMessage 向本 iframe 下发指令：
 *       { __yunji: 'dsh', type: 'df:ping' | 'df:open-session' | 'df:attach-table' | 'df:ask', requestId?, ... }
 *   - 本页处理完回一条：
 *       { __yunji: 'df', type: 'df:ready' | 'df:session-opened' | 'df:table-attached' | 'df:ask-accepted' | 'df:error', requestId?, ... }
 *   - 深链：`?session=<id>` 打开即加载该会话（供 DSH 右侧 Browser / 独立标签页复用）。
 *   - 结果回传不走 postMessage：Agent 侧 MCP 工具 `df_get_session_result` 直接拉
 *     `/api/sessions/load`，postMessage 只做 UI 同步。
 *
 * 所有动作都落在云集自身已有的能力上：loadWorkspace + loadState（切换会话）、
 * LIST_TABLES → buildDictTableFromWorkspace → addTableToStore（挂表）、
 * `yunji:ask` 事件 → SimpleChartRecBox.exploreFromChat（把问题送进云集自己的分析管线）。
 */

import { store } from './store';
import { dfActions, fetchColumnStats, fetchFieldSemanticType } from './dfSlice';
import { loadWorkspace } from './workspaceService';
import { apiRequest } from './apiClient';
import { getUrls } from './utils';
import { buildDictTableFromWorkspace } from './tableThunks';
import type { DataFormulatorState } from './dfSlice';

export const YUNJI_DSH_CHANNEL = 'dsh';
export const YUNJI_DF_CHANNEL = 'df';

export type YunjiBridgeInboundType =
    | 'df:ping'
    | 'df:open-session'
    | 'df:attach-table'
    | 'df:ask'
    | 'df:answer-clarification';

export type YunjiBridgeOutboundType =
    | 'df:ready'
    | 'df:session-opened'
    | 'df:table-attached'
    | 'df:ask-accepted'
    | 'df:clarify-answered'
    | 'df:clarify'
    | 'df:error';

export interface YunjiBridgeMessage {
    __yunji?: string;
    type?: string;
    requestId?: string;
    sessionId?: string;
    tableName?: string;
    displayId?: string;
    question?: string;
    [key: string]: unknown;
}

export interface YunjiBridgeContext {
    getState: () => DataFormulatorState;
    dispatch: (action: any) => any;
    loadWorkspace: typeof loadWorkspace;
    listTables: () => Promise<any[]>;
    buildTable: typeof buildDictTableFromWorkspace;
    fetchSemanticType: (table: any) => any;
    fetchStats: (table: any) => any;
    ask: (question: string) => { accepted: boolean; reason?: string };
}

/** 默认上下文：全部复用云集现有实现。 */
export function defaultYunjiBridgeContext(): YunjiBridgeContext {
    return {
        getState: () => store.getState() as DataFormulatorState,
        dispatch: (action) => store.dispatch(action),
        loadWorkspace,
        listTables: async () => {
            const { data } = await apiRequest(getUrls().LIST_TABLES, { method: 'GET' });
            return Array.isArray(data?.tables) ? data.tables : [];
        },
        buildTable: buildDictTableFromWorkspace,
        fetchSemanticType: (table) => fetchFieldSemanticType(table as any),
        fetchStats: (table) => fetchColumnStats(table as any),
        ask: (question) => {
            if (typeof window === 'undefined') return { accepted: false, reason: 'no window' };
            // 窄屏/右侧栏布局下先切回「线程」页签：用户能看到提问与思考过程（并确保 DataFormulator 做了响应）
            try { window.dispatchEvent(new CustomEvent('yunji:show-thread')); } catch { /* ignore */ }
            const detail: { prompt: string; accepted: boolean; reason?: string } = {
                prompt: question,
                accepted: false,
            };
            window.dispatchEvent(new CustomEvent('yunji:ask', { detail }));
            return detail;
        },
    };
}

/* ------------------------------------------------------------------ */
/* actions                                                             */
/* ------------------------------------------------------------------ */

/** 切换云集当前会话：复用 RecentQuestions 的 `yunji:open-history` 加载逻辑。 */
export async function bridgeOpenSession(
    sessionId: string,
    ctx: YunjiBridgeContext,
): Promise<{ sessionId: string; alreadyActive: boolean }> {
    const id = String(sessionId || '').trim();
    if (!id) throw new Error('sessionId 不能为空');
    const current = (ctx.getState() as any)?.activeWorkspace?.id;
    if (current === id) return { sessionId: id, alreadyActive: true };
    const result = await ctx.loadWorkspace(id);
    if (!result) throw new Error(`云集会话不存在：${id}`);
    ctx.dispatch(dfActions.loadState({
        ...result.state,
        activeWorkspace: {
            id,
            displayName: result.displayName || id,
            readOnly: result.readOnly,
        },
    }));
    return { sessionId: id, alreadyActive: false };
}

/** 把工作区里已有的一张表挂进当前会话的 inputTables（已存在则只聚焦）。 */
export async function bridgeAttachTable(
    params: { tableName?: string; displayId?: string; focus?: boolean },
    ctx: YunjiBridgeContext,
): Promise<{ tableName: string; tableId: string; displayId?: string; alreadyPresent: boolean }> {
    const name = String(params.tableName || '').trim();
    if (!name) throw new Error('tableName 不能为空');
    const state = ctx.getState() as any;
    const flows: any[] = [
        ...(Array.isArray(state.inputTables) ? state.inputTables : []),
        ...(Array.isArray(state.derivedTables) ? state.derivedTables : []),
        ...(Array.isArray(state.draftNodes) ? state.draftNodes : []),
    ];
    const existing = flows.find((t) => t && (t.id === name || t.virtual?.tableId === name || t.source?.tableId === name));
    if (existing) {
        if (params.focus !== false) ctx.dispatch(dfActions.setFocused({ type: 'table', tableId: existing.id }));
        return {
            tableName: name,
            tableId: existing.id,
            displayId: existing.displayId || existing.id,
            alreadyPresent: true,
        };
    }
    const tables = await ctx.listTables();
    const wsTable = tables.find((t: any) => t?.name === name);
    if (!wsTable) throw new Error(`云集工作区里没有数据表：${name}`);
    const table = ctx.buildTable(wsTable, undefined);
    if (params.displayId) table.displayId = String(params.displayId);
    ctx.dispatch(dfActions.addTableToStore(table));
    ctx.dispatch(ctx.fetchSemanticType(table));
    ctx.dispatch(ctx.fetchStats(table));
    if (params.focus !== false) ctx.dispatch(dfActions.setFocused({ type: 'table', tableId: table.id }));
    return {
        tableName: name,
        tableId: table.id,
        displayId: table.displayId,
        alreadyPresent: false,
    };
}

/** 把问题送进云集自己的分析管线（SimpleChartRecBox 监听 `yunji:ask`）。 */
export function bridgeAskQuestion(question: string, ctx: YunjiBridgeContext): { accepted: boolean; reason?: string } {
    const prompt = String(question || '').trim();
    if (!prompt) return { accepted: false, reason: '问题为空' };
    return ctx.ask(prompt);
}

export interface PendingClarifyItem {
    /** 旧版草稿型追问（draftNode.status='clarifying'）所在 draftId */
    draftId?: string;
    /** 新版文本轮次型追问（textTurn.textKind='clarify' 且未回答）的 turnId */
    turnId?: string;
    actionId?: string;
    kind: 'clarify' | 'explain';
    content?: string;
    prompt?: string;
    questions: Array<{
        text: string;
        responseType?: 'single_choice' | 'free_text';
        options?: Array<{ label: string; value?: string }>;
    }>;
}

function normalizeClarifyQuestions(raw: any): PendingClarifyItem['questions'] {
    return (Array.isArray(raw) ? raw : [])
        .filter((q: any) => q && typeof q.text === 'string')
        .map((q: any) => ({
            text: q.text,
            ...(q.responseType ? { responseType: q.responseType } : {}),
            ...(Array.isArray(q.options) && q.options.length ? {
                options: q.options.map((o: any) => (typeof o === 'string'
                    ? { label: o }
                    : { label: String(o?.label ?? ''), ...(o?.value !== undefined ? { value: o.value } : {}) })),
            } : {}),
        }));
}

/**
 * 从 store state 里提取「等待用户回答」的澄清/解释追问。两种形态都认：
 *   1. 文本轮次型（现行）：textTurns 里 textKind='clarify' 且 !answered，问题在 options[]（{text,responseType,options}）；
 *   2. 草稿型（旧）：draftNodes 里 derive.status='clarifying' 且带 pendingClarification，
 *      问题在 derive.trigger.interaction 最近一条 clarify/explain 项里（与 SimpleChartRecBox 同源）。
 */
export function describePendingClarifications(state: any): PendingClarifyItem[] {
    const out: PendingClarifyItem[] = [];
    const turns: any[] = Array.isArray(state?.textTurns) ? state.textTurns : [];
    for (const t of turns) {
        if (!t || t.textKind !== 'clarify' || t.answered) continue;
        out.push({
            turnId: t.id,
            ...(t.actionId ? { actionId: t.actionId } : {}),
            kind: 'clarify',
            ...(typeof t.prompt === 'string' && t.prompt ? { prompt: t.prompt.slice(0, 300) } : {}),
            ...(typeof t.content === 'string' ? { content: t.content } : {}),
            questions: normalizeClarifyQuestions(t.options),
        });
    }
    const drafts: any[] = Array.isArray(state?.draftNodes) ? state.draftNodes : [];
    for (const d of drafts) {
        const derive = d?.derive;
        if (!derive || derive.status !== 'clarifying' || !derive.pendingClarification) continue;
        const interaction: any[] = Array.isArray(derive.trigger?.interaction) ? derive.trigger.interaction : [];
        let entry: any = null;
        for (let i = interaction.length - 1; i >= 0; i--) {
            const e = interaction[i];
            if (e && (e.role === 'clarify' || e.role === 'explain')) { entry = e; break; }
        }
        out.push({
            draftId: d.id,
            ...(d.actionId ? { actionId: d.actionId } : {}),
            kind: entry?.role === 'explain' ? 'explain' : 'clarify',
            ...(entry?.content ? { content: String(entry.content) } : {}),
            questions: normalizeClarifyQuestions(entry?.clarificationQuestions),
        });
    }
    return out;
}

/** 把 structured responses 拼成一条给云集/后端用的回答文本（多题按题号一行一条，自由补充追加在后）。 */
export function composeClarifyAnswerText(responses: any[]): string {
    const list: any[] = Array.isArray(responses) ? responses : [];
    const picks = list
        .filter((r) => r && Number.isFinite(Number(r.question_index)) && Number(r.question_index) >= 0 && r.answer)
        .sort((a, b) => Number(a.question_index) - Number(b.question_index))
        .map((r) => `${Number(r.question_index) + 1}. ${String(r.answer).trim()}`);
    const free = list
        .filter((r) => r && r.answer && !(Number.isFinite(Number(r.question_index)) && Number(r.question_index) >= 0))
        .map((r) => String(r.answer).trim());
    return [...picks, ...free].filter(Boolean).join('\n');
}

/** 追问之后用户（或 Agent 经桥）给出的最新一条回复文本；没有则空串。 */
export function describeClarifyReply(state: any, draftId: string): string {
    const drafts: any[] = Array.isArray(state?.draftNodes) ? state.draftNodes : [];
    const d = drafts.find((x: any) => x && x.id === draftId);
    const interaction: any[] = Array.isArray(d?.derive?.trigger?.interaction) ? d.derive.trigger.interaction : [];
    for (let i = interaction.length - 1; i >= 0; i--) {
        const e = interaction[i];
        if (e && e.from === 'user' && e.role === 'prompt' && typeof e.content === 'string' && e.content.trim()) return e.content.trim();
    }
    return '';
}

/* ------------------------------------------------------------------ */
/* dispatcher                                                          */
/* ------------------------------------------------------------------ */

/**
 * 处理一条来自 Host 的消息，返回要回给 Host 的载荷；非本协议消息返回 null。
 * 纯函数式入口，便于单测直接传假 ctx。
 */
export async function handleYunjiBridgeMessage(
    raw: YunjiBridgeMessage | null | undefined,
    ctx: YunjiBridgeContext,
): Promise<YunjiBridgeMessage | null> {
    if (!raw || typeof raw !== 'object') return null;
    if (raw.__yunji !== YUNJI_DSH_CHANNEL) return null;
    const type = String(raw.type || '') as YunjiBridgeInboundType;
    const requestId = typeof raw.requestId === 'string' ? raw.requestId : undefined;
    const base = { __yunji: YUNJI_DF_CHANNEL, requestId };

    try {
        if (type === 'df:ping') {
            const active = (ctx.getState() as any)?.activeWorkspace;
            return {
                ...base,
                type: 'df:ready',
                sessionId: active?.id || null,
                displayName: active?.displayName || null,
            };
        }
        if (type === 'df:open-session') {
            const res = await bridgeOpenSession(String(raw.sessionId || ''), ctx);
            return { ...base, type: 'df:session-opened', ...res };
        }
        if (type === 'df:attach-table') {
            const res = await bridgeAttachTable({
                tableName: raw.tableName as string | undefined,
                displayId: raw.displayId as string | undefined,
                focus: raw.focus !== false,
            }, ctx);
            return { ...base, type: 'df:table-attached', ...res };
        }
        if (type === 'df:ask') {
            const res = bridgeAskQuestion(String(raw.question || ''), ctx);
            if (!res.accepted) {
                return { ...base, type: 'df:error', error: res.reason || '云集当前无法接收提问' };
            }
            return { ...base, type: 'df:ask-accepted' };
        }
        if (type === 'df:answer-clarification') {
            const responses = Array.isArray(raw.responses) ? (raw.responses as any[]) : [];
            if (!responses.length) return { ...base, type: 'df:error', error: 'responses 不能为空' };
            const pending = describePendingClarifications(ctx.getState());
            if (!pending.length) return { ...base, type: 'df:error', error: '云集当前没有待回答的澄清追问' };
            const p0 = pending[0];
            if (p0.turnId) {
                // 文本轮次型 clarify：把回答交给 SimpleChartRecBox 按「用户点击选项/输入回复」同一路径续跑
                if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                    window.dispatchEvent(new CustomEvent('yunji:clarify-answer', { detail: { turnId: p0.turnId, responses } }));
                }
                return { ...base, type: 'df:clarify-answered', accepted: true, turnId: p0.turnId };
            }
            // 草稿型追问：复用 SimpleChartRecBox 的 resumeFromClarification（它监听该事件后按用户提交同一路径继续分析）
            if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                window.dispatchEvent(new CustomEvent('yunji:clarify-answer', { detail: { responses } }));
            }
            return { ...base, type: 'df:clarify-answered', accepted: true, draftId: p0.draftId };
        }
        return { ...base, type: 'df:error', error: `未知指令：${type}` };
    } catch (e: any) {
        return { ...base, type: 'df:error', error: e && e.message ? e.message : String(e) };
    }
}

/* ------------------------------------------------------------------ */
/* install (AppShell effect)                                           */
/* ------------------------------------------------------------------ */

function embeddedInParent(): boolean {
    try {
        return typeof window !== 'undefined' && window.parent && window.parent !== window;
    } catch {
        return false;
    }
}

function postToHost(message: YunjiBridgeMessage): void {
    if (!embeddedInParent()) return;
    try {
        window.parent.postMessage(message, '*');
    } catch { /* ignore */ }
}

/** 深链 `?session=<id>`：打开即切到该会话。 */
export async function applyYunjiDeepLink(ctx: YunjiBridgeContext): Promise<string | null> {
    if (typeof window === 'undefined') return null;
    let sessionId = '';
    try {
        sessionId = new URL(window.location.href).searchParams.get('session') || '';
    } catch { /* ignore */ }
    if (!sessionId) return null;
    try {
        await bridgeOpenSession(sessionId, ctx);
        return sessionId;
    } catch (e) {
        console.warn('[yunji-bridge] deep link session failed:', e);
        return null;
    }
}

/**
 * 挂载消息桥（AppShell 里 `useEffect(() => installYunjiBridge(), [])`）。
 * 返回清理函数；支持 StrictMode 重复挂载。
 */
export function installYunjiBridge(ctx: YunjiBridgeContext = defaultYunjiBridgeContext()): () => void {
    if (typeof window === 'undefined') return () => {};

    const onMessage = (event: MessageEvent) => {
        // 只接受父窗口（Host 页面）或自身窗口发来的消息
        if (embeddedInParent() && event.source !== window.parent) return;
        const data = event.data as YunjiBridgeMessage | null;
        if (!data || data.__yunji !== YUNJI_DSH_CHANNEL) return;
        void handleYunjiBridgeMessage(data, ctx).then((reply) => {
            if (reply) postToHost(reply);
        });
    };
    window.addEventListener('message', onMessage);

    // 追问回传：store 里出现 / 解除「待回答的澄清追问」时，主动向宿主发一条 df:clarify 通知
    // （单向通知，不是请求-应答；宿主据此记录并供 Agent 侧读取）。
    // 覆盖两种追问形态：文本轮次型（turnId）与旧草稿型（draftId）。
    let lastPendingKey = '';
    const clarifyKeyOf = (p: PendingClarifyItem) => (p.turnId || p.draftId || '') + ':' + p.questions.map((q) => q.text).join('|');
    const notifyClarify = () => {
        try {
            const state = ctx.getState() as any;
            const sessionId = state?.activeWorkspace?.id || null;
            const pending = describePendingClarifications(state);
            const key = pending.map(clarifyKeyOf).join(';');
            if (key) {
                if (key !== lastPendingKey) {
                    lastPendingKey = key;
                    const p0 = pending[0];
                    postToHost({
                        __yunji: YUNJI_DF_CHANNEL,
                        type: 'df:clarify',
                        phase: 'pending',
                        sessionId,
                        ...(p0.turnId ? { turnId: p0.turnId } : {}),
                        ...(p0.draftId ? { draftId: p0.draftId } : {}),
                        kind: p0.kind,
                        items: pending,
                    });
                }
                return;
            }
            if (lastPendingKey) {
                const id = lastPendingKey.split(':')[0];
                lastPendingKey = '';
                // 先按文本轮次找（现行形态）
                const turns: any[] = Array.isArray(state?.textTurns) ? state.textTurns : [];
                const turn = turns.find((x: any) => x && x.id === id);
                if (turn) {
                    const answered = Boolean(turn.answered);
                    postToHost({
                        __yunji: YUNJI_DF_CHANNEL,
                        type: 'df:clarify',
                        phase: answered ? 'answered' : 'cancelled',
                        sessionId,
                        turnId: id,
                        answer: answered ? String(turn.answer || '') || undefined : undefined,
                    });
                    return;
                }
                // 再按旧草稿型找；找不到的文本轮次（如已切走会话/被清理）按 turnId 报 cancelled，不误标成 draftId
                if (id.startsWith('textTurn_')) {
                    postToHost({
                        __yunji: YUNJI_DF_CHANNEL,
                        type: 'df:clarify',
                        phase: 'cancelled',
                        sessionId,
                        turnId: id,
                    });
                    return;
                }
                const drafts: any[] = Array.isArray(state?.draftNodes) ? state.draftNodes : [];
                const d = drafts.find((x: any) => x && x.id === id);
                const status = d?.derive?.status || 'gone';
                const cancelled = status === 'interrupted' || status === 'error' || status === 'gone';
                const reply = cancelled ? '' : describeClarifyReply(state, id);
                postToHost({
                    __yunji: YUNJI_DF_CHANNEL,
                    type: 'df:clarify',
                    phase: cancelled ? 'cancelled' : 'answered',
                    sessionId,
                    draftId: id,
                    answer: reply || undefined,
                });
            }
        } catch { /* ignore */ }
    };
    let unsubStore: any = null;
    try { unsubStore = store.subscribe(notifyClarify); } catch { /* ignore */ }
    notifyClarify();

    // 就绪宣告 + 深链切换（串行，切换完成后补一条 ready）
    void (async () => {
        let deepLinked: string | null = null;
        try {
            deepLinked = await applyYunjiDeepLink(ctx);
        } catch { /* already logged */ }
        const active = (ctx.getState() as any)?.activeWorkspace;
        postToHost({
            __yunji: YUNJI_DF_CHANNEL,
            type: 'df:ready',
            sessionId: active?.id || null,
            displayName: active?.displayName || null,
            deepLinked: deepLinked || undefined,
            href: window.location.href,
        });
    })();

    return () => {
        window.removeEventListener('message', onMessage);
        try { if (typeof unsubStore === 'function') unsubStore(); } catch { /* ignore */ }
    };
}