import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    applyYunjiDeepLink,
    composeClarifyAnswerText,
    describeClarifyReply,
    describePendingClarifications,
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
describe('yunjiBridge clarification handoff', () => {
    const clarifyState: any = {
        draftNodes: [{
            id: 'd1', kind: 'draft', actionId: 'a1',
            derive: {
                status: 'clarifying',
                pendingClarification: { trajectory: [], completedStepCount: 0, lastCreatedTableId: null },
                trigger: {
                    interaction: [
                        { from: 'user', to: 'data-agent', role: 'prompt', content: '画门诊趋势' },
                        {
                            from: 'data-agent', to: 'user', role: 'clarify', content: '想按哪个时间范围看？',
                            clarificationQuestions: [{
                                text: '看哪几个月？', responseType: 'single_choice',
                                options: [{ label: '近3个月', value: '3m' }, { label: '全年' }],
                            }],
                        },
                    ],
                },
            },
        }],
    };

    it('describePendingClarifications extracts pending questions/options; answered drafts are ignored', () => {
        const items = describePendingClarifications(clarifyState);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ draftId: 'd1', actionId: 'a1', kind: 'clarify', content: '想按哪个时间范围看？' });
        expect(items[0].questions[0]).toMatchObject({ text: '看哪几个月？', responseType: 'single_choice' });
        expect(items[0].questions[0].options).toEqual([{ label: '近3个月', value: '3m' }, { label: '全年' }]);
        expect(describePendingClarifications({ draftNodes: [] })).toEqual([]);
    });

    it('describeClarifyReply returns the latest user reply after the clarify', () => {
        expect(describeClarifyReply(clarifyState, 'd1')).toBe('画门诊趋势');
        const answered: any = JSON.parse(JSON.stringify(clarifyState));
        answered.draftNodes[0].derive.trigger.interaction.push({ from: 'user', to: 'data-agent', role: 'prompt', content: '近3个月' });
        expect(describeClarifyReply(answered, 'd1')).toBe('近3个月');
    });

    it('df:answer-clarification dispatches yunji:clarify-answer with the responses', async () => {
        const ctx = makeCtx({}, clarifyState);
        const heard: any[] = [];
        const handler = (e: Event) => heard.push((e as CustomEvent).detail);
        window.addEventListener('yunji:clarify-answer', handler);
        const reply = await handleYunjiBridgeMessage(
            {
                __yunji: 'dsh', type: 'df:answer-clarification', requestId: 'r9',
                responses: [{ question_index: 0, answer: '近3个月', value: '3m', source: 'option' }],
            }, ctx);
        window.removeEventListener('yunji:clarify-answer', handler);
        expect(reply).toMatchObject({ type: 'df:clarify-answered', accepted: true, draftId: 'd1', requestId: 'r9' });
        expect(heard).toHaveLength(1);
        expect(heard[0].responses[0]).toMatchObject({ question_index: 0, answer: '近3个月', value: '3m', source: 'option' });
    });

    it('text-turn clarify: describes pending options and routes answers with turnId', async () => {
        const turnState: any = {
            textTurns: [{
                id: 'textTurn_exploreDataFromNL_1', textKind: 'clarify', answered: false,
                prompt: '帮我画个图，但还没想好画哪个指标',
                content: '1. 你想画哪个指标？\n2. 画成什么形式？',
                actionId: 'exploreDataFromNL_1',
                options: [
                    { text: '你想画哪个指标？', responseType: 'single_choice', options: [{ label: '门诊人次' }, { label: '收入' }] },
                    { text: '画成什么形式？', responseType: 'single_choice', options: [{ label: '柱状图' }, { label: '折线图' }] },
                ],
            }],
            draftNodes: [],
        };
        const items = describePendingClarifications(turnState);
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ turnId: 'textTurn_exploreDataFromNL_1', actionId: 'exploreDataFromNL_1', kind: 'clarify' });
        expect(items[0].draftId).toBeUndefined();
        expect(items[0].questions.map((q) => q.text)).toEqual(['你想画哪个指标？', '画成什么形式？']);
        expect(items[0].questions[0].options).toEqual([{ label: '门诊人次' }, { label: '收入' }]);
        // 已回答的轮次不再算待答
        const answeredState: any = JSON.parse(JSON.stringify(turnState));
        answeredState.textTurns[0].answered = true;
        answeredState.textTurns[0].answer = '1. 门诊人次';
        expect(describePendingClarifications(answeredState)).toEqual([]);
        // 结构化回答 → 回答事件带 turnId + responses
        const ctx = makeCtx({}, turnState);
        const heard: any[] = [];
        const handler = (e: Event) => heard.push((e as CustomEvent).detail);
        window.addEventListener('yunji:clarify-answer', handler);
        const reply = await handleYunjiBridgeMessage(
            {
                __yunji: 'dsh', type: 'df:answer-clarification', requestId: 'r12', turnId: 'textTurn_exploreDataFromNL_1',
                responses: [
                    { question_index: 0, answer: '门诊人次', source: 'option' },
                    { question_index: 1, answer: '折线图', source: 'option' },
                ],
            }, ctx);
        window.removeEventListener('yunji:clarify-answer', handler);
        expect(reply).toMatchObject({ type: 'df:clarify-answered', accepted: true, turnId: 'textTurn_exploreDataFromNL_1', requestId: 'r12' });
        expect(reply.draftId).toBeUndefined();
        expect(heard).toHaveLength(1);
        expect(heard[0].turnId).toBe('textTurn_exploreDataFromNL_1');
        expect(heard[0].responses).toHaveLength(2);
        expect(heard[0].responses[1]).toMatchObject({ question_index: 1, answer: '折线图', source: 'option' });
        // composeClarifyAnswerText 拼文本
        expect(composeClarifyAnswerText(heard[0].responses)).toBe('1. 门诊人次\n2. 折线图');
    });

    it('df:answer-clarification errors when nothing is pending or responses are empty', async () => {
        const ctx = makeCtx({}, { draftNodes: [] });
        const reply = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:answer-clarification', requestId: 'r10', responses: [{ question_index: 0, answer: 'x' }] }, ctx);
        expect(reply).toMatchObject({ type: 'df:error', requestId: 'r10' });
        const reply2 = await handleYunjiBridgeMessage(
            { __yunji: 'dsh', type: 'df:answer-clarification', requestId: 'r11', responses: [] }, ctx);
        expect(reply2).toMatchObject({ type: 'df:error', requestId: 'r11' });
    });
});
