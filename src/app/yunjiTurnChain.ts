// Folding policy for a linear chain of follow-up text turns in the thread pane.
//
// The classic timeline folds long settled chains behind an "N earlier turns"
// toggle to keep the multi-column layout short. The Doubao-style chat view
// (yizhu-yunji-doubao-chat-ui-redesign) is a single scrolling conversation and
// must never fold: the toggle is tagged `process`, so in chat mode it was
// swallowed into the folded "analysis done" block and a 7-turn clarify/answer
// conversation looked as if every middle message had been lost.

export interface TurnChainFoldInput {
    /** Doubao-style chat view (DataThread's CHAT_MODE). */
    chatMode: boolean;
    /** Number of turns in the flattened linear chain. */
    chainLength: number;
    /** Whether any turn in the chain loaded tables (so they render below it). */
    hasLoadedTable: boolean;
    /** Whether any turn in the chain owns a generated report. */
    hasReport: boolean;
    /** Whether the chain ends in (or contains) a turn that loaded tables. */
    leadsToLoadedTable: boolean;
}

export interface TurnChainFoldDecision {
    /** Any folding at all (a toggle row is shown and older turns hidden). */
    foldable: boolean;
    /** The fold exists because the chain leads up to loaded tables. */
    loadLeadUp: boolean;
}

export function turnChainFoldDecision(input: TurnChainFoldInput): TurnChainFoldDecision {
    if (input.chatMode) return { foldable: false, loadLeadUp: false };
    const conversation = input.chainLength > 2 && !input.hasLoadedTable && !input.hasReport;
    const loadLeadUp = input.chainLength > 1 && input.leadsToLoadedTable && !input.hasReport;
    return { foldable: conversation || loadLeadUp, loadLeadUp };
}