// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';
import { DataFormulatorState, dfActions } from './dfSlice';
import { updateWorkspaceMeta } from './workspaceService';
import { AppDispatch } from './store';

export function isUntitledWorkspaceName(displayName: string | undefined): boolean {
    return displayName === 'Untitled Session';
}

/** Truncate the first user question into a compact, single-line session title.
 *  Zero cost: no LLM call (yizhu-yunji-session-ui-design-v0.1 §5.1 / §7). */
function titleFromFirstQuery(query: string): string {
    const cleaned = (query || '')
        .replace(/[#*`>|[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
    if (!cleaned) return '';
    return cleaned.length > 24 ? `${cleaned.slice(0, 24)}…` : cleaned;
}

/**
 * Names a workspace from its first user question once it holds something worth
 * naming, if it still has the placeholder name. Users can rename later via the
 * session row's inline edit; this only supplies the initial, memorable title.
 */
export function useWorkspaceAutoName() {
    const dispatch = useDispatch<AppDispatch>();
    const activeWorkspace = useSelector((state: DataFormulatorState) => state.activeWorkspace);
    const draftNodes = useSelector((state: DataFormulatorState) => state.draftNodes);
    const textTurns = useSelector((state: DataFormulatorState) => state.textTurns);
    const calledRef = useRef(false);
    const lastWsIdRef = useRef<string | null>(null);

    useEffect(() => {
        // Reset when workspace changes
        if (activeWorkspace?.id !== lastWsIdRef.current) {
            calledRef.current = false;
            lastWsIdRef.current = activeWorkspace?.id ?? null;
        }

        // Only auto-name once per workspace, and only the placeholder name.
        if (calledRef.current) return;
        if (!activeWorkspace) return;
        if (!isUntitledWorkspaceName(activeWorkspace.displayName)) return;

        // Prefer clarify turns: a draft is deleted when its run completes, so
        // its interaction log may already be gone.
        const turnPrompt = [...textTurns]
            .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
            .map(turn => turn.prompt)
            .find(prompt => !!prompt);
        const firstInteraction = draftNodes
            .flatMap(n => n.derive?.trigger?.interaction || [])
            .find(entry => entry.from === 'user' && (entry.role === 'prompt' || entry.role === 'instruction'));
        const title = titleFromFirstQuery(turnPrompt || firstInteraction?.content || '');
        // A session with data but no question yet keeps its placeholder name.
        if (!title) return;

        calledRef.current = true;
        const wsId = activeWorkspace.id;
        dispatch(dfActions.setActiveWorkspace({ id: wsId, displayName: title }));
        updateWorkspaceMeta(wsId, title).catch(() => {});
    }, [activeWorkspace, draftNodes, textTurns]);
}
