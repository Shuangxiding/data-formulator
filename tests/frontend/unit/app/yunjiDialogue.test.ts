import { describe, expect, it } from 'vitest';
import {
    extractUserUtterances,
    isListedUtterance,
    utteranceIdOf,
} from '../../../../src/app/yunjiDialogue';

// Minimal state shaped like the sessions the backend persists.
const state = {
    derivedTables: [
        {
            id: 'd1',
            derive: {
                trigger: {
                    interaction: [
                        { from: 'user', role: 'prompt', content: 'Compare 门诊人次 across 科室', origin: 'starter', timestamp: 1000 },
                        { from: 'data-agent', role: 'instruction', content: '各科室的门诊人次差距有多大？', timestamp: 1001 },
                    ],
                },
            },
        },
    ],
    textTurns: [
        // typed/answered turn (no prompt): the user's answer is a user bubble
        { id: 't1', textKind: 'explain', answered: true, answer: '按月画出各科室门诊人次趋势折线图', createdAt: 2000 },
        // report prompt turn: prompt is user voice
        { id: 't2', textKind: 'explain', prompt: '撰写一份报告，总结本次探索。', createdAt: 3000 },
        // clarify turn: the prompt is the AGENT's question, the answer is the user's
        {
            id: 't3', textKind: 'clarify', prompt: '接下来应该探索什么呢？', answered: true,
            answer: '看看**复诊率**的月度走势', createdAt: 4000,
        },
        // template answer: folded into process, not the user's voice
        {
            id: 't4', textKind: 'explain', answered: true, answer: '撰写一份报告，总结本次探索的主要发现。',
            answerOrigin: 'template', createdAt: 5000,
        },
        // answer that only loaded tables (loadedTableNodes.parentNodeId = turn id)
        { id: 't5', textKind: 'explain', answered: true, answer: '加载这张表', createdAt: 6000 },
    ],
    loadedTableNodes: [{ id: 'n1', parentNodeId: 't5', tableId: 'src-1' }],
    dataLoadingChatMessages: [{ role: 'user', content: '上传的数据有哪些字段？', timestamp: 7000 }],
    messages: [{ role: 'assistant', content: '好的', timestamp: 7001 }],
} as any;

describe('yunjiDialogue.utteranceIdOf', () => {
    it('is stable, trims, and differs per text', () => {
        expect(utteranceIdOf('  abc ')).toBe(utteranceIdOf('abc'));
        expect(utteranceIdOf('abc')).toMatch(/^ut-[0-9a-z]+$/);
        expect(utteranceIdOf('abc')).not.toBe(utteranceIdOf('abd'));
    });
});

describe('yunjiDialogue.extractUserUtterances', () => {
    it('collects every user-voiced utterance oldest first', () => {
        const texts = extractUserUtterances(state).map(u => u.text);
        expect(texts).toEqual([
            'Compare 门诊人次 across 科室',
            '按月画出各科室门诊人次趋势折线图',
            '撰写一份报告，总结本次探索。',
            '看看**复诊率**的月度走势',
            '撰写一份报告，总结本次探索的主要发现。',
            '上传的数据有哪些字段？',
        ]);
    });

    it('keeps origin on the starter prompt and the template answer', () => {
        const byText = new Map(extractUserUtterances(state).map(u => [u.text, u]));
        expect(byText.get('Compare 门诊人次 across 科室')?.origin).toBe('starter');
        expect(byText.get('撰写一份报告，总结本次探索的主要发现。')?.origin).toBe('template');
    });

    it('never surfaces an agent clarify question or a table-loading answer', () => {
        const texts = extractUserUtterances(state).map(u => u.text);
        expect(texts).not.toContain('接下来应该探索什么呢？');
        expect(texts).not.toContain('加载这张表');
    });

    it('rail filter: user words + starter only, machine prompts stay folded', () => {
        const listed = extractUserUtterances(state).filter(isListedUtterance).map(u => u.text);
        expect(listed).toEqual([
            'Compare 门诊人次 across 科室',
            '按月画出各科室门诊人次趋势折线图',
            '撰写一份报告，总结本次探索。',
            '看看**复诊率**的月度走势',
            '上传的数据有哪些字段？',
        ]);
    });

    it('ids match the shared hash used for thread anchors', () => {
        for (const u of extractUserUtterances(state)) {
            expect(u.id).toBe(utteranceIdOf(u.text));
        }
    });

    it('tolerates an empty / partial state', () => {
        expect(extractUserUtterances({})).toEqual([]);
        expect(extractUserUtterances(null)).toEqual([]);
    });
});