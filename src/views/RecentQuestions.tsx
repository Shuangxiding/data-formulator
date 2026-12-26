// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

// Yunji "recent questions" popover — a lightweight, right-aligned history
// panel modelled on the WorkBuddy history flyout. Questions are recorded in
// localStorage so the list survives session switches and page reloads without
// touching redux-persist state. Clicking an entry asks the sidebar to open the
// owning workspace; the thread view scrolls to the matching turn when possible.
//
// Backfill: saved workspaces carry the user's original prompts inside their
// persisted state (derive triggers, clarify turns, report prompts, data-loading
// chat). On mount we read those read-only through /api/sessions/load and merge
// them into the list, so sessions created before this flyout existed still
// show up. This never calls loadWorkspace() — that helper hydrates table
// previews and bumps the workspace-load generation, which would disturb the
// currently open session.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Box, ClickAwayListener, IconButton, Tooltip, Typography, useTheme } from '@mui/material';
import HistoryIcon from '@mui/icons-material/History';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { DataFormulatorState } from '../app/dfSlice';
import { store } from '../app/store';
import { textVar } from '../app/layout';
import { apiRequest } from '../app/apiClient';
import { getUrls } from '../app/utils';
import { loadWorkspace, onWorkspaceListChanged, WorkspaceLoadSupersededError } from '../app/workspaceService';
import { dfActions } from '../app/dfSlice';
import { getYunjiSessionView, setYunjiSessionView, useYunjiSessionView } from '../app/yunjiSessionView';

const STORAGE_KEY = 'yunji.recentQuestions';
const REMOVED_KEY = 'yunji.removedRecentQuestions';
const MAX_ITEMS = 30;
const MAX_REMOVED = 300;
const BACKFILL_THROTTLE_MS = 30_000;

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

function addRemoved(item: RecentQuestion) {
    try {
        const removed = readRemoved();
        removed.add(keyOf(item.sessionId, item.text));
        localStorage.setItem(REMOVED_KEY, JSON.stringify([...removed].slice(-MAX_REMOVED)));
    } catch { /* best-effort */ }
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
 * Merge questions from previously saved workspaces into the flyout.
 * Pure front-end: only GET /api/sessions/list and POST /api/sessions/load
 * (read-only), no redux writes, no workspaceLoadGeneration side effects.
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
        } catch { /* backfill is best-effort; never break the flyout */ }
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
 * Always-mounted navigation bridge. The sidebar's open-history handler only
 * exists once a workspace is open, but the flyout also renders on the landing
 * page — so switching to an owning session must not depend on the sidebar.
 * Mounted next to <RecentQuestions /> at the top level.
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

export const RecentQuestions: React.FC = () => {
    const theme = useTheme();
    const { t } = useTranslation();
    const activeWorkspace = useSelector((state: DataFormulatorState) => state.activeWorkspace);
    const [items, setItems] = useState<RecentQuestion[]>(() => readItems());
    // Shared with the thread pane: the round bar and the flyout read/write the
    // same focus state (design doc §6 state layer).
    const open = useYunjiSessionView(s => s.historyOpen);
    const setOpen = (v: boolean | ((o: boolean) => boolean)) =>
        setYunjiSessionView({ historyOpen: typeof v === 'function'
            ? v(getYunjiSessionView().historyOpen) : v });
    const rounds = useYunjiSessionView(s => s.rounds);
    const focusedTurnKey = useYunjiSessionView(s => s.focusedTurnKey);
    // Two readings of the design doc: cross-session recent questions (default,
    // matches the WorkBuddy screenshot) and the current session's rounds.
    const [mode, setMode] = useState<'recent' | 'rounds'>('recent');
    const [hovered, setHovered] = useState<string | null>(null);
    // The thread pane reports which round it is showing so the flyout can
    // highlight the matching question instead of just the newest one.
    const [focusedText, setFocusedText] = useState<string | null>(null);

    // Keep the list in sync when another component records a question or
    // removes one (same-tab event, no storage event needed).
    useEffect(() => {
        const sync = () => setItems(readItems());
        window.addEventListener('yunji:question-list-changed', sync);
        window.addEventListener('storage', sync);
        return () => {
            window.removeEventListener('yunji:question-list-changed', sync);
            window.removeEventListener('storage', sync);
        };
    }, []);

    // Fill in questions from sessions saved before the flyout existed.
    // Delayed so the first paint / initial workspace load wins the network.
    useEffect(() => {
        const timer = window.setTimeout(() => { void backfillRecentQuestions(); }, 1200);
        const unsub = onWorkspaceListChanged(() => { void backfillRecentQuestions(); });
        return () => { window.clearTimeout(timer); unsub(); };
    }, []);

    useEffect(() => {
        const sync = (e: Event) => setFocusedText(
            String((e as CustomEvent).detail?.text || '').trim() || null);
        window.addEventListener('yunji:turn-focused', sync);
        return () => window.removeEventListener('yunji:turn-focused', sync);
    }, []);

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setOpen(false);
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]);

    const currentId = useMemo(() => {
        const focusMatch = focusedText
            ? items.find(i => i.text === focusedText || focusedText.includes(i.text.slice(0, 18)))
            : null;
        return focusMatch?.id
            ?? items.find(i => i.sessionId && i.sessionId === activeWorkspace?.id)?.id;
    }, [items, activeWorkspace?.id, focusedText]);

    const handleSelect = useCallback((item: RecentQuestion) => {
        setOpen(false);
        const detail = { sessionId: item.sessionId, text: item.text, ts: item.ts };
        // Legacy live items have no owning workspace: locate within the
        // current thread instead of asking the sidebar to switch sessions.
        if (!item.sessionId) {
            window.dispatchEvent(new CustomEvent('yunji:focus-history', { detail }));
            return;
        }
        window.dispatchEvent(new CustomEvent('yunji:open-history', { detail }));
    }, []);

    // Flyout round mode drives the main pane directly through shared state —
    // no workspace reload, no scroll-only fallback.
    const handleSelectRound = useCallback((key: string) => {
        setOpen(false);
        setYunjiSessionView({ focusedTurnKey: key, focusExpanded: false });
    }, []);

    const handleRemove = useCallback((id: string, e: React.MouseEvent) => {
        e.stopPropagation();
        const current = readItems();
        const target = current.find(i => i.id === id);
        if (target) addRemoved(target);
        const next = current.filter(i => i.id !== id);
        writeItems(next);
        setItems(next);
        window.dispatchEvent(new CustomEvent('yunji:question-list-changed'));
    }, []);

    const borderColor = theme.palette.divider;
    const surface = theme.palette.background.paper;
    const panelTitle = t('recentQuestions.title', { defaultValue: 'Recent questions' });

    return (
        <ClickAwayListener onClickAway={() => setOpen(false)}>
            <Box sx={{ position: 'absolute', right: 12, bottom: 12, zIndex: 1150 }}>
                {open && (
                    <Box
                        sx={{
                            position: 'absolute',
                            right: 0,
                            bottom: 42,
                            width: 206,
                            maxHeight: 360,
                            overflowY: 'auto',
                            bgcolor: surface,
                            border: `1px solid ${borderColor}`,
                            borderRadius: '12px',
                            px: 1.25,
                            py: 1,
                            boxShadow: 'none',
                        }}
                    >
                        <Box sx={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 0.75, pb: 0.5 }}>
                            <Typography component="span" onClick={() => setMode('recent')} sx={{
                                fontSize: textVar.xxs, cursor: 'pointer', whiteSpace: 'nowrap',
                                fontWeight: mode === 'recent' ? 500 : 400,
                                color: mode === 'recent' ? 'text.primary' : 'text.disabled',
                                '&:hover': { color: 'text.primary' },
                            }}>{panelTitle}</Typography>
                            <Typography component="span" sx={{ fontSize: textVar.xxs, color: 'text.disabled' }}>·</Typography>
                            <Typography component="span" onClick={() => setMode('rounds')} sx={{
                                fontSize: textVar.xxs, cursor: 'pointer', whiteSpace: 'nowrap',
                                fontWeight: mode === 'rounds' ? 500 : 400,
                                color: mode === 'rounds' ? 'text.primary' : 'text.disabled',
                                '&:hover': { color: 'text.primary' },
                            }}>{t('recentQuestions.tabRounds', { defaultValue: 'Current session rounds' })}</Typography>
                        </Box>
                        {mode === 'rounds' ? (
                            rounds.length === 0 ? (
                                <Typography sx={{ fontSize: textVar.xs, color: 'text.disabled', textAlign: 'right', py: 1 }}>
                                    {t('recentQuestions.emptyRounds', { defaultValue: 'No rounds in this session' })}
                                </Typography>
                            ) : [...rounds].reverse().map(r => {
                                const isCurrent = r.key === focusedTurnKey;
                                return (
                                    <Box key={r.key}
                                        onClick={() => handleSelectRound(r.key)}
                                        onMouseEnter={() => setHovered(r.key)}
                                        onMouseLeave={() => setHovered(null)}
                                        sx={{
                                            display: 'flex', justifyContent: 'flex-end', alignItems: 'center',
                                            gap: 1, py: 0.75, cursor: 'pointer', borderRadius: '6px', px: 0.5,
                                            '&:hover': { bgcolor: theme.palette.action.hover },
                                        }}>
                                        <Typography noWrap sx={{
                                            fontSize: textVar.xs, flex: 1, minWidth: 0, textAlign: 'right',
                                            fontWeight: isCurrent ? 500 : 400,
                                            color: isCurrent ? 'text.primary' : 'text.secondary',
                                        }}>{r.text}</Typography>
                                        <Box sx={{
                                            width: 10, height: hovered === r.key ? 2 : 1.5, flexShrink: 0,
                                            bgcolor: isCurrent ? theme.palette.text.primary : theme.palette.text.disabled,
                                            borderRadius: '1px',
                                        }} />
                                    </Box>
                                );
                            })
                        ) : items.length === 0 ? (
                            <Typography sx={{ fontSize: textVar.xs, color: 'text.disabled', textAlign: 'right', py: 1 }}>
                                {t('recentQuestions.empty', { defaultValue: 'No recent questions' })}
                            </Typography>
                        ) : items.map(item => {
                            const isCurrent = item.id === currentId;
                            const isHovered = hovered === item.id;
                            return (
                                <Box
                                    key={item.id}
                                    onClick={() => handleSelect(item)}
                                    onMouseEnter={() => setHovered(item.id)}
                                    onMouseLeave={() => setHovered(null)}
                                    sx={{
                                        display: 'flex',
                                        justifyContent: 'flex-end',
                                        alignItems: 'center',
                                        gap: 1,
                                        py: 0.75,
                                        cursor: 'pointer',
                                        '&:hover': { bgcolor: theme.palette.action.hover },
                                        borderRadius: '6px',
                                        px: 0.5,
                                    }}
                                >
                                    <Typography noWrap sx={{
                                        fontSize: textVar.xs,
                                        fontWeight: isCurrent ? 500 : 400,
                                        color: isCurrent ? 'text.primary' : 'text.secondary',
                                        flex: 1,
                                        textAlign: 'right',
                                        minWidth: 0,
                                    }}>
                                        {item.text}
                                    </Typography>
                                    <Tooltip title={isHovered ? t('recentQuestions.remove', { defaultValue: 'Remove from history' }) : ''} placement="left">
                                        <Box
                                            onClick={isHovered ? (e) => handleRemove(item.id, e) : undefined}
                                            sx={{
                                                width: 10,
                                                height: isHovered ? 2 : 1.5,
                                                flexShrink: 0,
                                                bgcolor: isCurrent
                                                    ? theme.palette.text.primary
                                                    : theme.palette.text.disabled,
                                                borderRadius: '1px',
                                                cursor: isHovered ? 'pointer' : 'default',
                                            }}
                                        />
                                    </Tooltip>
                                </Box>
                            );
                        })}
                        <Box sx={{
                            position: 'absolute',
                            left: 24,
                            bottom: -6,
                            width: 11,
                            height: 11,
                            bgcolor: surface,
                            borderRight: `1px solid ${borderColor}`,
                            borderBottom: `1px solid ${borderColor}`,
                            transform: 'rotate(45deg)',
                        }} />
                    </Box>
                )}
                <Tooltip title={panelTitle} placement="left">
                    <IconButton
                        size="small"
                        aria-label={panelTitle}
                        onClick={() => setOpen(o => !o)}
                        sx={{
                            bgcolor: surface,
                            border: `1px solid ${borderColor}`,
                            color: open ? 'primary.main' : 'text.secondary',
                            width: 30,
                            height: 30,
                            '&:hover': { bgcolor: theme.palette.action.hover },
                        }}
                    >
                        <HistoryIcon sx={{ fontSize: 16 }} />
                    </IconButton>
                </Tooltip>
            </Box>
        </ClickAwayListener>
    );
};
