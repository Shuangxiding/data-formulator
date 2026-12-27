import { describe, expect, it } from 'vitest';

import { turnChainFoldDecision } from '../../../../src/app/yunjiTurnChain';

const base = {
    chatMode: false,
    chainLength: 2,
    hasLoadedTable: false,
    hasReport: false,
    leadsToLoadedTable: false,
};

describe('turnChainFoldDecision', () => {
    it('never folds a conversation chain in the Doubao-style chat view', () => {
        // The 7-turn clarify/answer chain from session_20261227_171936_c97b.
        const decision = turnChainFoldDecision({ ...base, chatMode: true, chainLength: 7 });
        expect(decision).toEqual({ foldable: false, loadLeadUp: false });
    });

    it('never folds a load lead-up chain in chat view either', () => {
        const decision = turnChainFoldDecision({
            ...base, chatMode: true, chainLength: 4, hasLoadedTable: true, leadsToLoadedTable: true,
        });
        expect(decision.foldable).toBe(false);
    });

    it('keeps the classic timeline folding long conversation chains', () => {
        const decision = turnChainFoldDecision({ ...base, chainLength: 7 });
        expect(decision).toEqual({ foldable: true, loadLeadUp: false });
    });

    it('does not fold short chains or chains that own tables/reports in classic view', () => {
        expect(turnChainFoldDecision({ ...base, chainLength: 2 }).foldable).toBe(false);
        expect(turnChainFoldDecision({ ...base, chainLength: 4, hasLoadedTable: true }).foldable).toBe(false);
        expect(turnChainFoldDecision({ ...base, chainLength: 4, hasReport: true }).foldable).toBe(false);
    });

    it('folds a classic load lead-up chain only when it owns no report', () => {
        expect(turnChainFoldDecision({
            ...base, chainLength: 3, hasLoadedTable: true, leadsToLoadedTable: true,
        })).toEqual({ foldable: true, loadLeadUp: true });
        expect(turnChainFoldDecision({
            ...base, chainLength: 3, hasLoadedTable: true, leadsToLoadedTable: true, hasReport: true,
        }).foldable).toBe(false);
    });
});