// Yunji session-view state shared by the thread pane and the history rail.
//
// Design doc §6 originally proposed five dfSlice fields. We deliberately keep
// this in a tiny external store instead: dfSlice is persisted by redux-persist
// into localForage and copied into `session_state.json` when a workspace is
// saved. Transient navigation state (which round is focused, whether the
// flyout is open) must never leak into a saved session — restoring a workspace
// on another machine would otherwise restore the wrong round. The store below
// gives both panes the same single source of truth without touching that file.

import { useEffect, useRef, useState } from 'react';

export interface YunjiRoundInfo {
    key: string;
    text: string;
    sessionId: string | null;
    /** Utterance ids (`utteranceIdOf`) that belong to this round's thread. */
    utteranceIds?: string[];
}

export interface YunjiSessionViewState {
    /** Key of the ThreadEntry rendered as the focused round; null = newest. */
    focusedTurnKey: string | null;
    /** "Show all rounds" overrides focus mode for the current view. */
    focusExpanded: boolean;
    /** Reserved: kept for callers of the old click-to-open flyout. */
    historyOpen: boolean;
    /** Current session's rounds, newest last (thread pane focus navigation). */
    rounds: YunjiRoundInfo[];
    /** Index into `rounds` of the visible round, -1 when no round is focused. */
    focusedRoundIndex: number;
}

let state: YunjiSessionViewState = {
    focusedTurnKey: null,
    focusExpanded: false,
    historyOpen: false,
    rounds: [],
    focusedRoundIndex: -1,
};

const listeners = new Set<() => void>();

export function getYunjiSessionView(): YunjiSessionViewState {
    return state;
}

export function setYunjiSessionView(patch: Partial<YunjiSessionViewState>) {
    const next = { ...state, ...patch };
    // Avoid needless renders when nothing actually changed.
    if ((Object.keys(patch) as (keyof YunjiSessionViewState)[]).every(k => {
        const a = (state as any)[k], b = (next as any)[k];
        if (Array.isArray(a) && Array.isArray(b)) {
            return a.length === b.length && a.every((v, i) => v === b[i] ||
                (typeof v === 'object' && JSON.stringify(v) === JSON.stringify(b[i])));
        }
        return a === b;
    })) return;
    state = next;
    listeners.forEach(l => l());
}

/** Subscribe hook — stable snapshot identity is guaranteed by the module store. */
export function useYunjiSessionView<T>(select: (s: YunjiSessionViewState) => T): T {
    const selectRef = useRef(select);
    selectRef.current = select;
    const [value, setValue] = useState<T>(() => select(state));
    useEffect(() => {
        const notify = () => setValue(selectRef.current(state));
        listeners.add(notify);
        notify();
        return () => { listeners.delete(notify); };
    }, []);
    return value;
}

/** Reset transient navigation when the active workspace changes. */
export function resetYunjiSessionView() {
    setYunjiSessionView({
        focusedTurnKey: null,
        focusExpanded: false,
        rounds: [],
        focusedRoundIndex: -1,
    });
}
