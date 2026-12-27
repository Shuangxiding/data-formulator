// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

// Yunji thread header — Doubao-style conversation chrome (yizhu-yunji-doubao-chat-ui-redesign
// v0.1 §3.3). One 48px bar: the session title centred with a dropdown caret, and a
// single "more" button on the right that opens the same menu. Data sources, the
// model name and the round-navigation bar no longer live here — the source list
// moved to the data drawer (opened from the composer / this menu), the model to
// the composer's bottom row, and "view all rounds" into this menu.
//
// Pure presentation: reads redux state, writes only transient view state
// (yunjiSessionView store) / dispatches focus for "jump to report".

import React, { useMemo, useRef, useState } from 'react';
import { Box, IconButton, ListItemIcon, Menu, MenuItem, Tooltip, Typography, useTheme } from '@mui/material';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import MoreHorizIcon from '@mui/icons-material/MoreHoriz';
import ArticleOutlinedIcon from '@mui/icons-material/ArticleOutlined';
import TableChartOutlinedIcon from '@mui/icons-material/TableChartOutlined';
import ViewAgendaOutlinedIcon from '@mui/icons-material/ViewAgendaOutlined';
import { useDispatch, useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import { dfActions, type DataFormulatorState } from '../app/dfSlice';
import { setYunjiSessionView, useYunjiSessionView } from '../app/yunjiSessionView';

export const ThreadHeader: React.FC = () => {
    const theme = useTheme();
    const { t } = useTranslation();
    const dispatch = useDispatch();
    const activeWorkspace = useSelector((s: DataFormulatorState) => s.activeWorkspace);
    const inputTables = useSelector((s: DataFormulatorState) => s.inputTables);
    const generatedReports = useSelector((s: DataFormulatorState) => s.generatedReports);
    const rounds = useYunjiSessionView(s => s.rounds);
    const focusExpanded = useYunjiSessionView(s => s.focusExpanded);

    const [menuAnchor, setMenuAnchor] = useState<HTMLElement | null>(null);
    const titleRef = useRef<HTMLDivElement | null>(null);
    const moreRef = useRef<HTMLButtonElement | null>(null);

    const title = activeWorkspace?.displayName || t('threadView.fallbackTitle', { defaultValue: '云集' });
    const tableCount = useMemo(() => (inputTables || []).length, [inputTables]);
    const latestReport = useMemo(() => {
        const reports = (generatedReports || []).filter(r => r.status !== 'generating');
        return reports.length ? reports[reports.length - 1] : null;
    }, [generatedReports]);

    const openMenu = (event: React.MouseEvent<HTMLElement>) => setMenuAnchor(event.currentTarget);
    const closeMenu = () => setMenuAnchor(null);
    const roundCount = rounds.length;

    return (
        <Box data-yunji-thread-header sx={{
            position: 'relative',
            flexShrink: 0,
            height: 48,
            px: 1.5,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderBottom: `0.5px solid ${theme.palette.divider}`,
            backgroundColor: theme.palette.background.paper,
            minWidth: 0,
        }}>
            {/* Centred title + caret opens the session menu. */}
            <Box
                ref={titleRef}
                component="div"
                role="button"
                aria-label={t('threadView.menuAria', { defaultValue: '会话菜单' })}
                aria-haspopup="menu"
                onClick={openMenu}
                sx={{
                    display: 'inline-flex', alignItems: 'center', gap: 0.25,
                    maxWidth: '72%', minWidth: 0,
                    px: 1, py: 0.5, borderRadius: '8px', cursor: 'pointer',
                    '&:hover': { backgroundColor: theme.palette.action.hover },
                }}
            >
                <Typography noWrap sx={{
                    fontSize: 15, fontWeight: 500, color: theme.palette.text.primary,
                    minWidth: 0,
                }}>{title}</Typography>
                <ExpandMoreRoundedIcon sx={{
                    fontSize: 18, color: theme.palette.text.disabled, flexShrink: 0,
                    transition: 'transform 0.15s', transform: menuAnchor ? 'rotate(180deg)' : 'none',
                }} />
            </Box>

            <Tooltip title={t('threadView.more', { defaultValue: '更多' })}>
                <IconButton
                    ref={moreRef}
                    size="small"
                    aria-label={t('threadView.more', { defaultValue: '更多' })}
                    onClick={openMenu}
                    sx={{
                        position: 'absolute', right: 8,
                        color: theme.palette.text.secondary,
                        '&:hover': { color: theme.palette.text.primary, backgroundColor: theme.palette.action.hover },
                    }}
                >
                    <MoreHorizIcon sx={{ fontSize: 20 }} />
                </IconButton>
            </Tooltip>

            <Menu
                anchorEl={menuAnchor}
                open={!!menuAnchor}
                onClose={closeMenu}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                transformOrigin={{ vertical: 'top', horizontal: 'center' }}
                slotProps={{ paper: { sx: { minWidth: 188, mt: 0.5, borderRadius: '12px', border: `1px solid ${theme.palette.divider}` } } }}
            >
                {roundCount > 1 && (
                    <MenuItem dense onClick={() => {
                        setYunjiSessionView({ focusExpanded: !focusExpanded });
                        closeMenu();
                    }}>
                        <ListItemIcon><ViewAgendaOutlinedIcon sx={{ fontSize: 18 }} /></ListItemIcon>
                        <Typography sx={{ fontSize: 13 }}>
                            {focusExpanded
                                ? t('threadView.backToRound', { defaultValue: '回到单轮视图' })
                                : t('threadView.allRounds', { count: roundCount, defaultValue: `查看全部 ${roundCount} 轮` })}
                        </Typography>
                    </MenuItem>
                )}
                <MenuItem dense onClick={() => {
                    window.dispatchEvent(new CustomEvent('yunji:open-sources'));
                    closeMenu();
                }}>
                    <ListItemIcon><TableChartOutlinedIcon sx={{ fontSize: 18 }} /></ListItemIcon>
                    <Typography sx={{ fontSize: 13 }}>
                        {t('threadView.dataSources', { count: tableCount, defaultValue: `数据源（${tableCount}）` })}
                    </Typography>
                </MenuItem>
                {latestReport && (
                    <MenuItem dense onClick={() => {
                        dispatch(dfActions.setFocused({ type: 'report', reportId: latestReport.id }));
                        closeMenu();
                    }}>
                        <ListItemIcon><ArticleOutlinedIcon sx={{ fontSize: 18 }} /></ListItemIcon>
                        <Typography sx={{ fontSize: 13 }}>
                            {t('threadView.jumpReport', { defaultValue: '查看报告' })}
                        </Typography>
                    </MenuItem>
                )}
            </Menu>
        </Box>
    );
};