// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

// Yunji right-hand conversation history, modelled on the WorkBuddy rail.
//
// The rail has exactly two states:
//   1. Idle (always on screen): a slim right-aligned column of short horizontal
//      dashes — one dash per user utterance in the CURRENT session, oldest at
//      the top. The current utterance has a bold dark dash. No text, no title,
//      no trigger button, nothing to dismiss.
//   2. Hover: moving the pointer onto the dash column opens a rounded flyout
//      that lists ALL of the current session's human dialogue at once, from top
//      to bottom and right-aligned, each line ending in its own dash at exactly
//      the same x as the idle dashes. Moving off closes the flyout; the dashes
//      remain. Clicking a line focuses the matching round in the thread pane.
//
// This is deliberately NOT a "recent questions" list and NOT a workspace /
// session switcher: the scope is the whole conversation history of the session
// that is currently open. Messages come from the live redux state (the same
// persisted shape the workspace saver writes), so a session created before this
// rail existed is fully represented without any backfill network calls.
// localStorage live records only supply accurate timestamps for fresh messages.
//
// Backfill helpers below are kept for other callers and for the cross-session
// navigation bridge; the rail itself no longer depends on them.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, Typography, useTheme } from '@mui/material';
import { alpha } from '@mui/material/styles';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { DataFormulatorState } from '../app/dfSlice';
import { store } from '../app/store';
import { textVar } from '../app/layout';
import { apiRequest } from '../app/apiClient';
import { getUrls } from '../app/utils';
import { loadWorkspace, WorkspaceLoadSupersededError } from '../app/workspaceService';
import { dfActions } from '../app/dfSlice';
import { setYunjiSessionView, useYunjiSessionView } from '../app/yunjiSessionView';
import { extractUserUtterances, isListedUtterance, revealUtterance, utteranceIdOf } from '../app/yunjiDialogue';

const STORAGE_KEY = 'yunji.recentQuestions';
const REMOVED_KEY = 'yunji.removedRecentQuestions';
const MAX_ITEMS = 200;
const BACKFILL_THROTTLE_MS = 30_000;
/** Width of the always-on dash column; also the right gutter of the flyout. */
const ANCHOR_WIDTH = 26;
const FLYOUT_WIDTH = 360;
/** Shared row height keeps idle dashes and flyout lines on the same y. */
const ROW_HEIGHT = 40;
/** Cap the rail so a pathological session cannot produce thousands of DOM rows. */
const MAX_RAIL_ITEMS = 200;

export interface RecentQuestion {
    id: string;
    sessionId: string | null;
    text: string;
    ts: number;
}

function keyOf(sessionId: string | null, text: string): string {
    return `${sessionId ?? ''}\u0000${text}`;
}

function readItems(): RecentQuestion[] {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .filter((x: any) => x && typeof x.text === 'string')
            .map((x: any) => ({
                id: String(x.id || ''),
                sessionId: x.sessionId ?? null,
                text: String(x.text),
                ts: Number(x.ts) || Date.now(),
            }))
            .slice(0, MAX_ITEMS);
    } catch {
        return [];
    }
}

function writeItems(items: RecentQuestion[]) {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch { /* storage is best-effort */ }
}

/** Suppression list so a question the user removed is not resurrected by backfill. */
function readRemoved(): Set<string> {
    try {
        const raw = localStorage.getItem(REMOVED_KEY);
        if (!raw) return new Set();
        const parsed = JSON.parse(raw);
        return new Set(Array.isArray(parsed) ? parsed.filter((x: any) => typeof x === 'string') : []);
    } catch {
        return new Set();
    }
}

/** Stable id so repeated backfills never churn the current-item highlight. */
function stableId(sessionId: string, text: string): string {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
    return `bf-${sessionId}-${(h >>> 0).toString(36)}`;
}

function asTs(value: any): number {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
}

function savedAtTs(ws: any): number {
    const d = Date.parse(ws?.saved_at || ws?.created_at || '');
    return Number.isFinite(d) ? d : 0;
}

/** Pull user-authored prompts out of one persisted workspace state. */
function extractQuestions(state: any, sessionId: string): Array<{ text: string; ts: number }> {
    const out: Array<{ text: string; ts: number }> = [];
    const push = (text: any, ts: any) => {
        const s = typeof text === 'string' ? text.trim() : '';
        // Answers / tables / generated prose are far longer than a question.
        if (!s || s.length > 500) return;
        out.push({ text: s, ts: asTs(ts) });
    };

    // The analyst run's original prompt: derive.trigger.interaction
    // [{ from: 'user', to: 'data-agent', role: 'prompt', content, timestamp }].
    for (const table of state?.derivedTables || []) {
        const interaction = table?.derive?.trigger?.interaction;
        if (!Array.isArray(interaction)) continue;
        for (const msg of interaction) {
            if (msg?.from === 'user' && msg?.role === 'prompt') push(msg.content, msg.timestamp);
        }
    }
    // Clarify turns keep the user's message in `prompt`.
    for (const turn of state?.textTurns || []) push(turn?.prompt, turn?.createdAt);
    // Report requests keep theirs in `prompt` too.
    for (const report of state?.generatedReports || []) {
        push(report?.prompt, report?.createdAt || report?.updatedAt);
    }
    // Data-loading assistant / generic chat messages.
    for (const msg of [...(state?.dataLoadingChatMessages || []), ...(state?.messages || [])]) {
        if (msg?.role === 'user') push(msg.content, msg.timestamp);
    }
    return out;
}

let backfillInFlight: Promise<void> | null = null;
let lastBackfillAt = 0;

/**
 * Merge questions from previously saved workspaces into localStorage.
 * Pure front-end: only GET /api/sessions/list and POST /api/sessions/load
 * (read-only), no redux writes, no workspaceLoadGeneration side effects.
 * Kept for compatibility with other callers; the rail no longer needs it.
 */
export function backfillRecentQuestions(force = false): Promise<void> {
    if (backfillInFlight) return backfillInFlight;
    if (!force && Date.now() - lastBackfillAt < BACKFILL_THROTTLE_MS) return Promise.resolve();
    lastBackfillAt = Date.now();
    backfillInFlight = (async () => {
        try {
            const { data } = await apiRequest<{ sessions?: any[] }>(getUrls().SESSION_LIST);
            const queue = [...(data?.sessions || [])];
            const removed = readRemoved();
            const found: RecentQuestion[] = [];

            const worker = async () => {
                while (queue.length) {
                    const ws = queue.shift();
                    const id = String(ws?.id || '');
                    if (!id) continue;
                    try {
                        const res = await apiRequest<{ state?: any }>(getUrls().SESSION_LOAD, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ id }),
                        });
                        const fallback = savedAtTs(ws);
                        for (const q of extractQuestions(res?.data?.state, id)) {
                            found.push({
                                id: stableId(id, q.text),
                                sessionId: id,
                                text: q.text,
                                ts: q.ts || fallback,
                            });
                        }
                    } catch { /* one unreadable workspace must not abort the rest */ }
                }
            };
            // Local service, but keep concurrency bounded for large session lists.
            await Promise.all(Array.from({ length: Math.min(3, queue.length) }, worker));

            const byKey = new Map<string, RecentQuestion>();
            // Live items win: keep their ids and timestamps.
            for (const item of readItems()) byKey.set(keyOf(item.sessionId, item.text), item);
            for (const item of found) {
                const k = keyOf(item.sessionId, item.text);
                if (!byKey.has(k) && !removed.has(k)) byKey.set(k, item);
            }
            const next = [...byKey.values()]
                .filter(item => !removed.has(keyOf(item.sessionId, item.text)))
                .sort((a, b) => b.ts - a.ts)
                .slice(0, MAX_ITEMS);
            writeItems(next);
            window.dispatchEvent(new CustomEvent('yunji:question-list-changed'));
        } catch { /* backfill is best-effort; never break the rail */ }
    })().finally(() => { backfillInFlight = null; });
    return backfillInFlight;
}

/** Record a submitted user question. Safe to call from anywhere. */
export function recordRecentQuestion(text: string) {
    const trimmed = (text || '').trim();
    if (!trimmed) return;
    const sessionId = (store.getState() as any)?.activeWorkspace?.id ?? null;
    try {
        const existing = readItems();
        const removed = readRemoved();
        // A freshly asked question explicitly overrides an earlier removal.
        const k = keyOf(sessionId, trimmed);
        if (removed.has(k)) {
            removed.delete(k);
            localStorage.setItem(REMOVED_KEY, JSON.stringify([...removed]));
        }
        const next: RecentQuestion[] = [
            {
                id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
                sessionId,
                text: trimmed,
                ts: Date.now(),
            },
            ...existing.filter(i => i.text !== trimmed || i.sessionId !== sessionId),
        ].slice(0, MAX_ITEMS);
        writeItems(next);
        window.dispatchEvent(new CustomEvent('yunji:question-list-changed'));
    } catch { /* best-effort */ }
}

/**
 * Always-mounted navigation bridge. Kept for cross-session jumps triggered
 * outside the rail (e.g. the sidebar or navigation checks); the rail itself
 * only ever focuses a round inside the current session.
 */
export const RecentQuestionNavigator: React.FC = () => {
    useEffect(() => {
        const handler = async (e: Event) => {
            const detail = (e as CustomEvent).detail || {};
            const sessionId = detail.sessionId as string | undefined;
            const focus = () => window.dispatchEvent(new CustomEvent('yunji:focus-history', { detail }));
            if (!sessionId) { focus(); return; }
            const current = (store.getState() as any)?.activeWorkspace?.id;
            if (sessionId === current) { focus(); return; }
            store.dispatch(dfActions.setSessionLoading({ loading: true }));
            try {
                const result = await loadWorkspace(sessionId);
                if (result) {
                    store.dispatch(dfActions.loadState({
                        ...result.state,
                        activeWorkspace: {
                            id: sessionId,
                            displayName: result.displayName,
                            readOnly: result.readOnly,
                        },
                    }));
                    // Let the newly loaded thread render before locating the turn.
                    window.setTimeout(focus, 500);
                }
            } catch (error) {
                // A superseded load means another workspace is opening; its
                // own handler owns the loading state and the focus event.
                if (error instanceof WorkspaceLoadSupersededError) return;
            }
            store.dispatch(dfActions.setSessionLoading({ loading: false }));
        };
        window.addEventListener('yunji:open-history', handler);
        return () => window.removeEventListener('yunji:open-history', handler);
    }, []);
    return null;
};

interface DialogueLine {
    id: string;
    text: string;
    ts: number;
}

/** Stable id for a line of human dialogue — shared with the thread anchors. */
function lineId(text: string): string {
    return utteranceIdOf(text);
}

/**
 * WorkBuddy-style conversation history rail.
 *
 * The idle state IS the design: a column of dashes, one per user utterance in
 * the open session, with the current one bold. Dialogue text only appears when
 * the pointer enters the dash column, in a single rounded flyout that lists
 * the whole history at once — no tabs, no "recent" subset, no session list.
 */
export const RecentQuestions: React.FC = () => {
    const theme = useTheme();
    const { t } = useTranslation();
    const state = useSelector((s: DataFormulatorState) => s);
    const sessionId = state.activeWorkspace?.id ?? null;
    const [liveItems, setLiveItems] = useState<RecentQuestion[]>(() => readItems());
    const [open, setOpen] = useState(false);
    const focusedTurnKey = useYunjiSessionView(s => s.focusedTurnKey);
    const focusExpanded = useYunjiSessionView(s => s.focusExpanded);
    // Published by the thread pane; maps each focused round to its ThreadEntry
    // key and the utterance ids it owns, so a click on any line can drive the
    // main pane directly (switch round, then scroll to the exact utterance).
    const rounds = useYunjiSessionView(s => s.rounds);

    // Keep fresh timestamps in sync when another component records a question.
    useEffect(() => {
        const sync = () => setLiveItems(readItems());
        window.addEventListener('yunji:question-list-changed', sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener('yunji:question-list-changed', sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    // Full human-dialogue history of the CURRENT session, oldest first.
    // Same source as the thread pane renders (yunjiDialogue): the prompt that
    // triggered each derivation, a text turn's opening prompt, and the answer
    // the user gave to a turn. Machine-composed prompts (report / ideas
    // templates, a clarify turn's own question) are excluded — they render
    // folded in the process block, not as the user's words.
    const lines = useMemo<DialogueLine[]>(() => {
        const byText = new Map<string, DialogueLine>();
        const add = (text: string, ts: number) => {
            const s = (text || '').trim();
            if (!s) return;
            const id = lineId(s);
            const prev = byText.get(s);
            if (!prev || ts > prev.ts) byText.set(s, { id, text: s, ts });
        };
        const utterances = extractUserUtterances(state);
        const knownTs = new Map<string, number>();
        for (const u of utterances) {
            if (!isListedUtterance(u)) continue;
            const s = (u.text || '').trim();
            if (!s) continue;
            const prev = knownTs.get(s);
            if (prev === undefined || u.ts > prev) knownTs.set(s, u.ts);
            add(u.text, u.ts);
        }
        // localStorage only refreshes the timestamp of a message that is
        // already part of the session state — it never introduces lines of its
        // own. Older builds recorded machine templates (report / explore-ideas
        // prompts) there, which have no anchor in the thread and are not the
        // user's words, so they must not leak into the rail.
        for (const item of liveItems) {
            if (item.sessionId !== sessionId && (item.sessionId || sessionId)) continue;
            const text = (item.text || '').trim();
            const ts = knownTs.get(text);
            if (ts === undefined || item.ts <= ts) continue;
            add(text, item.ts);
        }
        const sorted = [...byText.values()].sort((a, b) => a.ts - b.ts);
        return sorted.slice(-MAX_RAIL_ITEMS);
    }, [state, sessionId, liveItems]);

    // The dash that reads bold: the last utterance of the round on screen
    // (a focused round when one is picked, otherwise the newest line).
    const currentId = useMemo(() => {
        if (focusedTurnKey && rounds.length) {
            const round = rounds.find(r => r.key === focusedTurnKey);
            const ids = round?.utteranceIds || [];
            for (let i = lines.length - 1; i >= 0; i--) {
                if (ids.includes(lines[i].id)) return lines[i].id;
            }
            // A round without an utterance map (legacy / unusual entry): its
            // representative prompt text still names the line.
            if (round?.text) {
                const match = lines.find(l => l.text === round.text
                    || l.text.includes(round.text.slice(0, 18)) || round.text.includes(l.text.slice(0, 18)));
                if (match) return match.id;
            }
        }
        return lines.length ? lines[lines.length - 1].id : null;
    }, [focusedTurnKey, rounds, lines]);

    const focusLine = useCallback((line: DialogueLine) => {
        const revealSoon = () => window.setTimeout(() => revealUtterance(line.id, line.text), 220);

        if (rounds.length > 1) {
            // Multi-round session: switch the thread pane to the round that owns
            // this utterance first (matched by id, then by representative text,
            // then proportionally), then locate the line inside that round.
            let matched = rounds.find(r => (r.utteranceIds || []).includes(line.id));
            if (!matched) {
                const needle = line.text.slice(0, 18);
                matched = rounds.find(r => r.text === line.text
                    || line.text.includes(r.text.slice(0, 18)) || r.text.includes(needle));
            }
            let key: string | null = matched?.key ?? null;
            if (!key) {
                const idx = Math.max(0, lines.findIndex(l => l.id === line.id));
                const pos = Math.min(rounds.length - 1,
                    Math.floor(idx * rounds.length / Math.max(1, lines.length)));
                key = rounds[pos]?.key ?? null;
            }
            if (key && (key !== focusedTurnKey || focusExpanded)) {
                setYunjiSessionView({ focusedTurnKey: key, focusExpanded: false });
                revealSoon();
                return;
            }
        } else if (focusExpanded) {
            // "Show all rounds" is open in a single-thread session: collapse to
            // the focused view, then locate the utterance there.
            setYunjiSessionView({ focusExpanded: false });
            revealSoon();
            return;
        }
        // Already looking at the right round: scroll to the utterance and
        // flash-highlight it in place.
        revealUtterance(line.id, line.text);
    }, [focusedTurnKey, focusExpanded, rounds, lines]);

    const borderColor = theme.palette.divider;
    const surface = theme.palette.background.paper;
    const railLabel = t('sessionHistory.label', { defaultValue: 'Session conversation history' });

    const dash = (isCurrent: boolean) => ({
        width: 10,
        height: isCurrent ? 2 : 1.5,
        flexShrink: 0 as const,
        bgcolor: isCurrent ? theme.palette.text.primary : theme.palette.text.disabled,
        borderRadius: '1px',
    });

    return (
        <Box
            data-yunji-history-rail=""
            data-yunji-history-session={sessionId ?? ''}
            aria-label={railLabel}
            onMouseEnter={() => setOpen(true)}
            onMouseLeave={() => setOpen(false)}
            sx={{
                position: 'absolute',
                right: 12,
                top: 56,
                bottom: 12,
                width: open ? FLYOUT_WIDTH : ANCHOR_WIDTH,
                zIndex: 20,
            }}
        >
            {/* Idle: one dash per utterance. Always visible, never dismissed. */}
            <Box
                data-yunji-history-anchors=""
                sx={{
                    position: 'absolute', right: 0, top: 0, bottom: 0,
                    width: ANCHOR_WIDTH,
                    borderRight: `1px solid ${alpha(theme.palette.text.primary, 0.08)}`,
                    display: 'flex', flexDirection: 'column', alignItems: 'stretch',
                    overflowY: 'auto', overflowX: 'hidden',
                    scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' },
                    pt: '13px', pb: '13px',
                }}
            >
                {lines.map(line => (
                    <Box key={line.id} sx={{
                        height: ROW_HEIGHT, flexShrink: 0, display: 'flex',
                        alignItems: 'center', justifyContent: 'flex-end', pr: '6px',
                    }}>
                        <Box
                            data-yunji-history-anchor={line.id}
                            onClick={() => focusLine(line)}
                            sx={{ ...dash(line.id === currentId), cursor: 'pointer' }}
                        />
                    </Box>
                ))}
            </Box>

            {/* Hover: all human dialogue, one pass, right-aligned, each line
                ending in its dash at the same x as the idle column. */}
            {open && (
                <Box
                    data-yunji-history-flyout=""
                    sx={{
                        position: 'absolute', right: 0, top: 0, bottom: 0,
                        width: FLYOUT_WIDTH,
                        bgcolor: surface,
                        border: `1px solid ${borderColor}`,
                        borderRadius: '16px',
                        boxSizing: 'border-box',
                        pl: 2, pr: '5px', py: 1.5,
                        overflowY: 'auto',
                    }}
                >
                    {lines.length === 0 ? (
                        <Typography sx={{ fontSize: textVar.xs, color: 'text.disabled', textAlign: 'right', py: 1 }}>
                            {t('sessionHistory.empty', { defaultValue: 'No conversation yet' })}
                        </Typography>
                    ) : lines.map(line => {
                        const isCurrent = line.id === currentId;
                        return (
                            <Box
                                key={line.id}
                                data-yunji-history-row={line.id}
                                onClick={() => focusLine(line)}
                                sx={{
                                    display: 'flex', justifyContent: 'flex-end', alignItems: 'center',
                                    gap: 1.25, minHeight: ROW_HEIGHT, pl: 0.5, cursor: 'pointer',
                                    borderRadius: '6px',
                                    '&:hover': { bgcolor: theme.palette.action.hover },
                                }}
                            >
                                <Typography noWrap sx={{
                                    fontSize: textVar.lg, flex: 1, minWidth: 0, textAlign: 'right',
                                    fontWeight: isCurrent ? 500 : 400,
                                    color: isCurrent ? 'text.primary' : 'text.secondary',
                                }}>{line.text.replace(/\*\*/g, '')}</Typography>
                                <Box sx={dash(isCurrent)} />
                            </Box>
                        );
                    })}
                </Box>
            )}
        </Box>
    );
};
