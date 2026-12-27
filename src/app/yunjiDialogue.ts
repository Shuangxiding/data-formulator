// Yunji dialogue model shared by the thread pane and the history rail.
//
// The right-hand rail must list exactly the utterances the thread renders as
// the user's own voice, and clicking one must be able to locate it on screen.
// Both sides therefore derive from this single module: the text → id hash used
// for `data-yunji-utterance` anchors, and the ordered list of user utterances
// for a session state (live redux state or a persisted `session_state.json`).

export interface YunjiUtterance {
    /** Stable id derived from the utterance text (`ut-<hash>`). */
    id: string;
    /** Raw utterance text, exactly as stored on the interaction / turn. */
    text: string;
    ts: number;
    /**
     * Provenance: 'starter' opens a session; 'template' / 'clarify_prompt'
     * are composed by the app and fold into the process block; 'answer' is a
     * reply the user gave to a clarify / prompt card.
     */
    origin?: string;
}

/** Stable hash over the utterance text (djb2). */
export function utteranceIdOf(text: string): string {
    const s = (text || '').trim();
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return `ut-${(h >>> 0).toString(36)}`;
}

function asTs(v: any): number {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Every user-voiced utterance of a session state, oldest first.
 *
 * Mirrors what DataThread renders as the user's words:
 *  - the prompt that triggered each derivation (`derive.trigger.interaction`),
 *  - a text turn's opening prompt (a clarify turn's prompt is the AGENT's
 *    question, not the user's voice),
 *  - the answer the user gave to a turn (typed or picked from options), unless
 *    that answer only loaded tables (`loadedTableNodes`),
 *  - user chat messages from the data-loading / plain chat streams.
 */
export function extractUserUtterances(state: any): YunjiUtterance[] {
    const out: YunjiUtterance[] = [];
    const seen = new Set<string>();
    const add = (text: any, ts: any, origin?: string) => {
        const s = typeof text === 'string' ? text.trim() : '';
        if (!s || s.length > 500) return;
        if (seen.has(s)) return;
        seen.add(s);
        out.push({ id: utteranceIdOf(s), text: s, ts: asTs(ts), ...(origin ? { origin } : {}) });
    };

    for (const table of state?.derivedTables || []) {
        for (const m of table?.derive?.trigger?.interaction || []) {
            if (m?.from === 'user' && (m?.role === 'prompt' || m?.role === 'instruction')) {
                add(m.content, m.timestamp, m.origin);
            }
        }
    }

    const loadedByTurn = new Set<string>();
    for (const node of state?.loadedTableNodes || []) {
        if (node?.parentNodeId) loadedByTurn.add(String(node.parentNodeId));
    }
    for (const turn of state?.textTurns || []) {
        if (!turn) continue;
        if (typeof turn.prompt === 'string' && turn.prompt.trim() && turn.textKind !== 'clarify') {
            add(turn.prompt, turn.createdAt);
        }
        if (turn.answered && typeof turn.answer === 'string' && turn.answer.trim()
            && !loadedByTurn.has(String(turn.id))) {
            add(turn.answer, turn.createdAt, turn.answerOrigin);
        }
    }

    for (const msg of [...(state?.dataLoadingChatMessages || []), ...(state?.messages || [])]) {
        if (msg?.role === 'user') add(msg.content, msg.timestamp);
    }

    return out
        .map((u, i) => ({ u, i }))
        .sort((a, b) => (a.u.ts - b.u.ts) || (a.i - b.i))
        .map(x => x.u);
}

/** Rail filter: the user's own words (plus the starter that opened the
 *  session). Machine-composed prompts stay folded inside the process block. */
export function isListedUtterance(u: YunjiUtterance): boolean {
    return u.origin !== 'template' && u.origin !== 'clarify_prompt';
}

export const REVEAL_UTTERANCE_EVENT = 'yunji:reveal-utterance';

/** Ask the thread pane to scroll to (and briefly highlight) an utterance. */
export function revealUtterance(id: string, text?: string) {
    try {
        window.dispatchEvent(new CustomEvent(REVEAL_UTTERANCE_EVENT, {
            detail: { id, text: text || '' },
        }));
    } catch { /* non-browser environment */ }
}