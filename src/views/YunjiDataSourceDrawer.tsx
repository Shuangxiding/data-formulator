// Yunji data-source drawer — Doubao-style side panel that hosts the workspace's
// source tables (yizhu-yunji-doubao-chat-ui-redesign v0.1 §3.3). The chip row
// that used to sit under the thread title moved here; it reuses the existing
// SourceTableShelf so every per-table action (rename / refresh / metadata /
// delete / add data) keeps working unchanged.

import React, { useEffect, useState } from 'react';
import { Box, Chip, Drawer, IconButton, Typography, useTheme } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { useSelector } from 'react-redux';
import { useTranslation } from 'react-i18next';
import type { DataFormulatorState } from '../app/dfSlice';
import { SourceTableShelf } from './SourceTableShelf';

export const YunjiDataSourceDrawer: React.FC = () => {
    const theme = useTheme();
    const { t } = useTranslation();
    const inputTables = useSelector((s: DataFormulatorState) => s.inputTables);
    const [open, setOpen] = useState(false);

    useEffect(() => {
        const handler = () => setOpen(true);
        window.addEventListener('yunji:open-sources', handler);
        return () => window.removeEventListener('yunji:open-sources', handler);
    }, []);

    const tables = inputTables || [];

    return (
        <Drawer
            anchor="right"
            open={open}
            onClose={() => setOpen(false)}
            slotProps={{
                paper: {
                    sx: {
                        width: 380,
                        maxWidth: '92vw',
                        display: 'flex',
                        flexDirection: 'column',
                        p: 1.5,
                        boxSizing: 'border-box',
                        borderLeft: `1px solid ${theme.palette.divider}`,
                    },
                },
            }}
        >
            <Box sx={{
                display: 'flex', alignItems: 'center', gap: 0.75,
                px: 0.5, pb: 1, mb: 0.5, borderBottom: `0.5px solid ${theme.palette.divider}`,
            }}>
                <Typography sx={{ fontSize: 15, fontWeight: 500, color: 'text.primary', flex: 1 }}>
                    {t('chat.dataSourcesTitle', { defaultValue: '数据源' })}
                </Typography>
                <Chip
                    size="small"
                    label={t('threadView.metaTable', { count: tables.length, defaultValue: `${tables.length} 张表` })}
                    sx={{ height: 20, fontSize: 11, backgroundColor: theme.palette.action.hover, color: 'text.secondary' }}
                />
                <IconButton
                    size="small"
                    aria-label={t('app.close', { defaultValue: '关闭' })}
                    onClick={() => setOpen(false)}
                    sx={{ color: 'text.secondary' }}
                >
                    <CloseRoundedIcon sx={{ fontSize: 18 }} />
                </IconButton>
            </Box>
            <Box data-yunji-data-drawer sx={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
                <SourceTableShelf
                    inputTables={tables}
                    highlightedTableIds={[]}
                    minimal={false}
                    sx={{ width: '100%', boxSizing: 'border-box' }}
                />
            </Box>
        </Drawer>
    );
};