import { describe, expect, it } from 'vitest';

import { DF_STATE_VERSION, migrateState } from '../../../../src/app/stateMigrations';

describe('state migrations', () => {
    it('applies the single v3 split, semantic extraction, and legacy cleanup', () => {
        const migrated = migrateState({
            __stateVersion: 1,
            tables: [
                {
                    id: 'source', displayId: 'Source', anchored: true,
                    names: ['amount'], rows: [{ amount: 2 }],
                    metadata: { amount: { type: 'number', semanticType: 'Currency', unit: 'USD', levels: [] } },
                    virtual: { tableId: 'source_workspace', rowCount: 1 },
                },
                {
                    id: 'derived', displayId: 'Derived', anchored: false,
                    names: ['amount'], rows: [{ amount: 2 }],
                    metadata: { amount: { type: 'number', semanticType: 'Currency', levels: ['low', 'high'] } },
                    virtual: { tableId: 'derived_workspace', rowCount: 1 },
                    derive: { source: ['source'], trigger: { tableId: 'source' } },
                },
            ],
            draftNodes: [{ id: 'draft', anchored: true }],
        });

        expect(DF_STATE_VERSION).toBe(6);
        expect(migrated.__stateVersion).toBe(6);
        expect(migrated).not.toHaveProperty('tables');
        expect(migrated.inputTables).toEqual([
            expect.objectContaining({ id: 'source', source: { kind: 'workspace', tableId: 'source_workspace' } }),
        ]);
        expect(migrated.inputTables[0]).not.toHaveProperty('rows');
        expect(migrated.inputTables[0].snapshot.columns[0]).toEqual({ name: 'amount', type: 'number', levels: [] });
        expect(migrated.derivedTables).toEqual([
            expect.objectContaining({
                id: 'derived',
                derive: expect.any(Object),
                metadata: { amount: { type: 'number', levels: [] } },
            }),
        ]);
        expect(migrated.tableSemantics).toEqual([
            { tableId: 'source', fields: { amount: { semanticType: 'Currency', unit: 'USD' } } },
            { tableId: 'derived', fields: { amount: { semanticType: 'Currency', sortOrder: ['low', 'high'] } } },
        ]);
        expect(migrated.draftNodes).toEqual([{
            id: 'draft',
            parentNodeId: '__rootless_thread__',
        }]);
    });

    it('normalizes partial pre-release states into v3 without duplicates', () => {
        const input = { kind: 'input-table', id: 'source', snapshot: { columns: [] } };
        const derived = { id: 'derived', derive: { source: ['source'] } };
        const semantics = { tableId: 'source', fields: { amount: { semanticType: 'Currency' } } };
        const migrated = migrateState({
            __stateVersion: 4,
            inputTables: [input],
            derivedTables: [derived],
            tableSemantics: [semantics],
            tables: [{ id: 'source' }, { id: 'derived', derive: {} }],
        });

        expect(migrated.inputTables).toEqual([input]);
        expect(migrated.derivedTables).toEqual([derived]);
        expect(migrated.tableSemantics).toEqual([semantics]);
        expect(migrated).not.toHaveProperty('tables');
        expect(migrated.__stateVersion).toBe(6);
    });

    it('upgrades an already split pre-release state to v4', () => {
        const migrated = migrateState({
            __stateVersion: 5,
            inputTables: [{ kind: 'input-table', id: 'source' }],
            derivedTables: [],
            tableSemantics: [],
        });

        expect(migrated.__stateVersion).toBe(6);
        expect(migrated.inputTables).toEqual([{ kind: 'input-table', id: 'source' }]);
        expect(migrated.loadedTableNodes).toEqual([]);
    });

    it('moves loaded-table thread edges into reference nodes', () => {
        const migrated = migrateState({
            __stateVersion: 3,
            inputTables: [{
                kind: 'input-table',
                id: 'loaded-orders',
                displayId: 'Loaded orders',
                snapshot: { columns: [] },
                threadParentId: 'textTurn-load',
                addedAt: 42,
            }],
            derivedTables: [],
        });

        expect(migrated.inputTables[0]).not.toHaveProperty('threadParentId');
        expect(migrated.loadedTableNodes).toEqual([{
            kind: 'loaded-table',
            id: 'loaded-table-loaded-orders',
            tableId: 'loaded-orders',
            parentNodeId: 'textTurn-load',
            createdAt: 42,
        }]);
    });

    it('unifies authored table, draft, and report edges on parentNodeId', () => {
        const migrated = migrateState({
            __stateVersion: 4,
            inputTables: [],
            loadedTableNodes: [],
            derivedTables: [{
                id: 'result',
                threadParentId: 'textTurn-answer',
                derive: { trigger: { tableId: 'source' } },
            }],
            draftNodes: [{
                id: 'draft',
                derive: { trigger: { tableId: 'source' } },
            }],
            generatedReports: [{ id: 'report', triggerTableId: 'result' }],
        });

        expect(migrated.derivedTables[0]).toMatchObject({
            id: 'result',
            parentNodeId: 'textTurn-answer',
        });
        expect(migrated.derivedTables[0]).not.toHaveProperty('threadParentId');
        expect(migrated.draftNodes[0].parentNodeId).toBe('source');
        expect(migrated.generatedReports[0].parentNodeId).toBe('result');
        expect(migrated.__stateVersion).toBe(6);
    });
    it('backfills prompt origins for starter questions and UI templates (v5)', () => {
        const migrated = migrateState({
            __stateVersion: 4,
            inputTables: [],
            loadedTableNodes: [],
            derivedTables: [{
                id: 'result',
                parentNodeId: 'ward-los',
                derive: {
                    source: ['ward-los'],
                    trigger: {
                        tableId: 'ward-los',
                        interaction: [
                            { from: 'user', to: 'data-agent', role: 'prompt', content: 'How has 出院人次 changed over 年月?' },
                            { from: 'data-agent', to: 'datarec-agent', role: 'instruction', content: 'chart' },
                        ],
                    },
                },
            }],
            draftNodes: [{
                id: 'draft',
                parentNodeId: 'ward-los',
                derive: {
                    trigger: {
                        interaction: [
                            { from: 'user', to: 'data-agent', role: 'prompt', content: '帮我决定下一步探索什么 —— 请使用 `clarify` 动作给我 3–5 个选项，先不要替我选。\n\n每个选项应该是一个简短、可点击的方向 —— 比如深入某个细节、换个分析角度、放宽视角、引入另一张表，或者试试统计方法。为每个选项增加**非常简短**的一句话推荐理由（不超过 10 个字）。', displayContent: '接下来应该探索什么呢？' },
                            { from: 'user', to: 'data-agent', role: 'prompt', content: '帮我按病区画个柱状图', origin: 'starter' },
                        ],
                    },
                },
            }],
            starterQuestions: {
                'ward-los': {
                    questions: ['Compare 平均住院日 across 病区', 'How has 出院人次 changed over 年月?'],
                    signature: 'ward-los',
                },
            },
            textTurns: [
                { id: 'tpl', textKind: 'explain', answered: true, answer: '撰写一份报告，总结本次探索的主要发现。' },
                { id: 'typed', textKind: 'explain', answered: true, answer: '看平均住院日与出院人次的联动关系' },
            ],
        });

        expect(migrated.__stateVersion).toBe(6);
        expect(migrated.textTurns[0].answerOrigin).toBe('template');
        expect(migrated.textTurns[1]).not.toHaveProperty('answerOrigin');
        expect(migrated.derivedTables[0].derive.trigger.interaction[0].origin).toBe('starter');
        expect(migrated.derivedTables[0].derive.trigger.interaction[1]).not.toHaveProperty('origin');
        // template prompt folded, existing origin preserved, real user prompt left alone
        expect(migrated.derivedTables[0].derive.trigger.interaction).toHaveLength(2);
        expect(migrated.draftNodes[0].derive.trigger.interaction[0].origin).toBe('template');
        expect(migrated.draftNodes[0].derive.trigger.interaction[1].origin).toBe('starter');
    });

    it('tags a template prompt recorded as a turn answer by pre-v6 builds (v6)', () => {
        const ideas = '帮我决定下一步探索什么 —— 请使用 `clarify` 动作给我 3–5 个选项，先不要替我选。\n\n每个选项应该是一个简短、可点击的方向 —— 比如深入某个细节、换个分析角度、放宽视角、引入另一张表，或者试试统计方法。为每个选项增加**非常简短**的一句话推荐理由（不超过 10 个字）。';
        const migrated = migrateState({
            __stateVersion: 5,
            inputTables: [],
            loadedTableNodes: [],
            derivedTables: [],
            textTurns: [
                { id: 't0', textKind: 'explain', answered: true, answer: ideas },
                { id: 't1', textKind: 'clarify', answered: true, answer: '细化清算公式：各机构「最终清算净额」怎么算出来的' },
            ],
        });
        expect(migrated.__stateVersion).toBe(6);
        expect(migrated.textTurns[0].answerOrigin).toBe('template');
        expect(migrated.textTurns[0].answer).toBe(ideas);
        expect(migrated.textTurns[1]).not.toHaveProperty('answerOrigin');
    });

    it('leaves real user prompts alone and is idempotent at the current version (v6)', () => {
        const input = {
            __stateVersion: 6,
            inputTables: [],
            loadedTableNodes: [],
            derivedTables: [{
                id: 'result',
                parentNodeId: 'ward-los',
                derive: {
                    trigger: {
                        interaction: [
                            { from: 'user', to: 'data-agent', role: 'prompt', content: '按病区计算 2026-11 与 2026-09 的平均住院日差值' },
                        ],
                    },
                },
            }],
            starterQuestions: { 'ward-los': { questions: ['How has 出院人次 changed over 年月?'], signature: 'ward-los' } },
        };
        const migrated = migrateState(input);
        expect(migrated).toBe(input);
        expect(migrated.derivedTables[0].derive.trigger.interaction[0]).not.toHaveProperty('origin');
    });
});