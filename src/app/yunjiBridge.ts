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
    | 'df:ask';

export type YunjiBridgeOutboundType =
    | 'df:ready'
    | 'df:session-opened'
    | 'df:table-attached'
    | 'df:ask-accepted'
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
    };
}