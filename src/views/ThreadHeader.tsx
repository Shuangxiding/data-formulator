// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

// Yunji thread header — the content-pane chrome for the minimal thread view
// (yizhu-yunji-session-ui-design-v0.1 §5.2). Pure presentation: reads redux
// state, never writes it. Collapse preference is a localStorage flag so the
// redux-persist session_state.json structure stays untouched.

import React, { useMemo, useState } from 'react';
import { Box, Typography, useTheme } from '@mui/material';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { DataFormulatorState } from '../app/dfSlice';

const COLLAPSE_KEY = 'yunji.sourcesCollapsed';

/** Session ids look like `session_20261226_205043_4047`; reuse their timestamp
 *  as a cheap, dependency-free "started at" label. */
function sessionTime(id: string | undefined): string | null {
    if (!id) return null;
    const m = id.match(/(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/);
    if (!m) return null;
    return `${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
}

export const ThreadHeader: React.FC = () => {
    const theme = useTheme();
    const { t } = useTranslation();
    const activeWorkspace = useSelector((s: DataFormulatorState) => s.activeWorkspace);
    const inputTables = useSelector((s: DataFormulatorState) => s.inputTables);
    const charts = useSelector((s: DataFormulatorState) => s.charts);
    const reports = useSelector((s: DataFormulatorState) => s.generatedReports);
    const models = useSelector((s: DataFormulatorState) => s.models);
    const globalModels = useSelector((s: DataFormulatorState) => s.globalModels);
    const selectedModelId = useSelector((s: DataFormulatorState) => s.selectedModelId);

    const [collapsed, setCollapsed] = useState(() => {
        try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
    });
    const toggleCollapsed = () => setCollapsed(prev => {
        const next = !prev;
        try { localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0'); } catch { /* best-effort */ }
        return next;
    });

    const title = activeWorkspace?.displayName || t('threadView.fallbackTitle', { defaultValue: '云集' });
    const modelName = useMemo(() => {
        const all = [...(globalModels || []), ...(models || [])];
        const m = all.find(x => x.id === selectedModelId) ?? all[0];
        return m?.model || m?.id || null;
    }, [models, globalModels, selectedModelId]);
    const started = sessionTime(activeWorkspace?.id);
    const tableNames = useMemo(() => {
        const seen = new Set<string>();
        return (inputTables || [])
            .map(t => t.displayId || t.id)
            .filter(n => { if (seen.has(n)) return false; seen.add(n); return true; });
    }, [inputTables]);

    const meta = [
        modelName,
        started,
        t('threadView.metaTable', { count: (inputTables || []).length }),
        t('threadView.metaChart', { count: (charts || []).length }),
        t('threadView.metaReport', { count: (reports || []).length }),
    ].filter(Boolean).join(' · ');

    const mutedBg = theme.palette.action.hover;
    const border = theme.palette.divider;

    return (
        <Box data-yunji-thread-header sx={{
            flexShrink: 0,
            px: 1.5, pt: 1, pb: 0.75,
            borderBottom: `0.5px solid ${border}`,
            backgroundColor: theme.palette.background.paper,
            minWidth: 0,
        }}>
            <Box sx={{ display: 'flex', alignItems: 'baseline', gap: 1, minWidth: 0 }}>
                <Typography noWrap sx={{
                    fontSize: 15, fontWeight: 500, color: theme.palette.text.primary,
                    flex: 1, minWidth: 0,
                }}>{title}</Typography>
                {meta && <Typography noWrap sx={{
                    fontSize: 11, fontWeight: 400, color: theme.palette.text.disabled,
                    flexShrink: 0, maxWidth: '55%',
                }}>{meta}</Typography>}
            </Box>

            {/* Data sources collapsed to a single row of chips. */}
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mt: 0.75, minWidth: 0 }}>
                {!collapsed && (
                    <Box sx={{
                        display: 'flex', alignItems: 'center', gap: 0.5,
                        flex: 1, minWidth: 0, overflowX: 'auto',
                        scrollbarWidth: 'none', '&::-webkit-scrollbar': { display: 'none' },
                    }}>
                        {tableNames.length === 0 ? (
                            <Typography sx={{ fontSize: 11, color: theme.palette.text.disabled }}>
                                {t('threadView.noSources', { defaultValue: '暂无数据源' })}
                            </Typography>
                        ) : tableNames.map(n => (
                            <Box key={n} component="span" sx={{
                                flexShrink: 0, maxWidth: 180, overflow: 'hidden',
                                textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                                px: 0.75, py: 0.25, borderRadius: '8px',
                                fontSize: 12, fontWeight: 400,
                                backgroundColor: mutedBg, color: theme.palette.text.secondary,
                            }}>{n}</Box>
                        ))}
                    </Box>
                )}
                {collapsed && <Box sx={{ flex: 1 }} />}
                <Box component="span" onClick={toggleCollapsed} sx={{
                    flexShrink: 0, cursor: 'pointer', fontSize: 11,
                    color: theme.palette.primary.main,
                    '&:hover': { textDecoration: 'underline' },
                }}>{collapsed
                    ? t('threadView.expandSources', { defaultValue: '展开数据源' })
                    : t('threadView.collapseSources', { defaultValue: '折叠数据源' })
                }</Box>
            </Box>
        </Box>
    );
};
