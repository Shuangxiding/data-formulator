import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    applyYunjiDeepLink,
    handleYunjiBridgeMessage,
    type YunjiBridgeContext,
} from '../../../../src/app/yunjiBridge';

// 单元测试只验证桥的协议与动作编排；store / 网络都在假 ctx 里替换。
function makeCtx(overrides: Partial<YunjiBridgeContext> = {}, state: any = {}) {
    const baseState: any = {
        activeWorkspace: null,
        inputTables: [],
        derivedTables: [],
        draftNodes: [],
        ...state,
    };
    const ctx: YunjiBridgeContext = {
        getState: () => baseState,
        dispatch: vi.fn((action: any) => action),
        loadWorkspace: vi.fn(async (id: string) => ({
            state: { inputTables: [], derivedTables: [], charts: [], textTurns: [] },
            displayName: '会话 ' + id,
            readOnly: false,
        })) as any,
        listTables: vi.fn(async () => ([
            { name: 'sales_2026', row_count: 12, columns: [{ name: 'month', type: 'string' }] },
        ])) as any,
        buildTable: vi.fn((wsTable: any) => ({
            kind: 'table',
            id: wsTable.name,
            displayId: wsTable.name,
            names: ['month'],
            metadata: {},
            rows: [],
            virtual: { tableId: wsTable.name, rowCount: wsTable.row_count },
        })) as any,
        fetchSemanticType: vi.fn((t: any) => ({ type: 'semantic', t })),
        fetchStats: vi.fn((t: any) => ({ type: 'stats', t })),
        ask: vi.fn((q: string) => ({ accepted: true })),
        ...overrides,
    };
    return ctx;
}

describe('yunjiBridge protocol', () => {
    it('ignores messages from other channels', async () => {
        const ctx = makeCtx();
        expect(await handleYunjiBridgeMessage(null, ctx)).toBeNull();
        expect(await handleYunjiBridgeMessage({ __yunji: 'other', type: 'df:ping' }, ctx)).toBeNull();
        expect(await handleYunjiBridgeMessage({ type: 'df:ping' }, ctx)).toBeNull();
    });

    it('df:ping replies df:ready with the active session', async () => {
        const ctx = makeCtx({}, { activeWorkspace: { id: 's1', displayName: '门诊分析' } });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:ping', requestId: 'r1' }, ctx);
        expect(reply).toMatchObject({
            __yunji: 'df', type: 'df:ready', requestId: 'r1',
            sessionId: 's1', displayName: '门诊分析',
        });
    });

    it('df:open-session loads the workspace and switches activeWorkspace', async () => {
        const ctx = makeCtx({}, { activeWorkspace: { id: 'old' } });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:open-session', requestId: 'r2', sessionId: 's2' }, ctx);
        expect(ctx.loadWorkspace).toHaveBeenCalledWith('s2');
        expect(reply).toMatchObject({ type: 'df:session-opened', sessionId: 's2', alreadyActive: false });
        const loaded = (ctx.dispatch as any).mock.calls.find(([a]: any) => a.type === 'dataFormulatorSlice/loadState');
        expect(loaded?.[0].payload.activeWorkspace).toMatchObject({ id: 's2', displayName: '会话 s2', readOnly: false });
    });

    it('df:open-session is a no-op when the session is already active', async () => {
        const ctx = makeCtx({}, { activeWorkspace: { id: 's2' } });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:open-session', sessionId: 's2' }, ctx);
        expect(ctx.loadWorkspace).not.toHaveBeenCalled();
        expect(reply).toMatchObject({ type: 'df:session-opened', sessionId: 's2', alreadyActive: true });
    });

    it('df:open-session reports df:error when the workspace cannot be loaded', async () => {
        const ctx = makeCtx({ loadWorkspace: vi.fn(async () => null) as any });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:open-session', requestId: 'r3', sessionId: 'missing' }, ctx);
        expect(reply).toMatchObject({ type: 'df:error', requestId: 'r3' });
        expect(String(reply?.error)).toContain('missing');
    });

    it('df:attach-table builds the table and dispatches add/focus/semantic/stats', async () => {
        const ctx = makeCtx();
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:attach-table', requestId: 'r4', tableName: 'sales_2026' }, ctx);
        expect(ctx.listTables).toHaveBeenCalled();
        expect(ctx.buildTable).toHaveBeenCalledWith(
            expect.objectContaining({ name: 'sales_2026' }), undefined);
        const types = (ctx.dispatch as any).mock.calls.map(([a]: any) => a.type);
        expect(types).toContain('dataFormulatorSlice/addTableToStore');
        expect(types).toContain('dataFormulatorSlice/setFocused');
        expect(ctx.fetchSemanticType).toHaveBeenCalled();
        expect(ctx.fetchStats).toHaveBeenCalled();
        expect(reply).toMatchObject({
            type: 'df:table-attached', tableName: 'sales_2026', tableId: 'sales_2026', alreadyPresent: false,
        });
    });

    it('df:attach-table only focuses an already attached table', async () => {
        const ctx = makeCtx({}, { inputTables: [{ id: 'sales_2026', displayId: '销售表' }] });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:attach-table', tableName: 'sales_2026' }, ctx);
        expect(ctx.listTables).not.toHaveBeenCalled();
        expect(ctx.buildTable).not.toHaveBeenCalled();
        expect(reply).toMatchObject({ type: 'df:table-attached', alreadyPresent: true, displayId: '销售表' });
    });

    it('df:attach-table reports df:error when the table is not in the workspace', async () => {
        const ctx = makeCtx({ listTables: vi.fn(async () => []) as any });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:attach-table', requestId: 'r5', tableName: 'nope' }, ctx);
        expect(reply).toMatchObject({ type: 'df:error', requestId: 'r5' });
        expect(String(reply?.error)).toContain('nope');
    });

    it('df:ask forwards the trimmed question and reports acceptance', async () => {
        const ctx = makeCtx();
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:ask', requestId: 'r6', question: '  按月画销售趋势  ' }, ctx);
        expect(ctx.ask).toHaveBeenCalledWith('按月画销售趋势');
        expect(reply).toMatchObject({ type: 'df:ask-accepted', requestId: 'r6' });
    });

    it('df:ask converts a rejection reason into df:error', async () => {
        const ctx = makeCtx({ ask: vi.fn(() => ({ accepted: false, reason: '云集正在分析上一条问题，请稍候' })) });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:ask', requestId: 'r7', question: '继续' }, ctx);
        expect(reply).toMatchObject({ type: 'df:error', requestId: 'r7', error: '云集正在分析上一条问题，请稍候' });
    });

    it('df:ask rejects an empty question without calling ask', async () => {
        const ctx = makeCtx();
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:ask', question: '   ' }, ctx);
        expect(ctx.ask).not.toHaveBeenCalled();
        expect(reply).toMatchObject({ type: 'df:error' });
    });

    it('unknown instructions answer with df:error', async () => {
        const ctx = makeCtx();
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:whatever', requestId: 'r8' }, ctx);
        expect(reply).toMatchObject({ type: 'df:error', requestId: 'r8' });
    });
});

describe('yunjiBridge deep link', () => {
    const original = window.location.href;
    beforeEach(() => { window.history.replaceState({}, '', '/'); });
    afterEach(() => { window.history.replaceState({}, '', original); });

    it('returns null without ?session=', async () => {
        const ctx = makeCtx();
        expect(await applyYunjiDeepLink(ctx)).toBeNull();
        expect(ctx.loadWorkspace).not.toHaveBeenCalled();
    });

    it('opens the session named by ?session=', async () => {
        window.history.replaceState({}, '', '/?session=deep-1');
        const ctx = makeCtx();
        expect(await applyYunjiDeepLink(ctx)).toBe('deep-1');
        expect(ctx.loadWorkspace).toHaveBeenCalledWith('deep-1');
    });

    it('swallows load errors so the app still boots', async () => {
        window.history.replaceState({}, '', '/?session=broken');
        const ctx = makeCtx({ loadWorkspace: vi.fn(async () => { throw new Error('boom'); }) as any });
        expect(await applyYunjiDeepLink(ctx)).toBeNull();
    });
});