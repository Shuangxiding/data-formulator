import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    dispatch: vi.fn(),
    apiRequest: vi.fn(),
    updateWorkspaceMeta: vi.fn(),
    state: {
        activeWorkspace: { id: 'ws-1', displayName: 'Untitled Session' },
        inputTables: [{ id: 'orders', displayId: '订单' }],
        derivedTables: [],
        textTurns: [] as any[],
        draftNodes: [
            {
                derive: {
                    trigger: {
                        interaction: [
                            {
                                from: 'user',
                                role: 'instruction',
                                content: '分析销售趋势',
                            },
                        ],
                    },
                },
            },
        ],
        globalModels: [
            {
                id: 'global-1',
                endpoint: 'openai',
                model: 'gpt-4o',
                is_global: true,
            },
        ],
        models: [
            {
                id: 'user-1',
                endpoint: 'openai',
                model: 'gpt-4o-mini',
                api_key: 'sk-user',
                api_base: 'https://api.openai.com/v1',
            },
        ],
        selectedModelId: 'global-1',
    },
}));

vi.mock('react-redux', () => ({
    useDispatch: () => mocks.dispatch,
    useSelector: (selector: any) => selector(mocks.state),
}));

vi.mock('../../../../src/app/dfSlice', () => ({
    dfActions: {
        setActiveWorkspace: (payload: any) => ({ type: 'setActiveWorkspace', payload }),
    },
    dfSelectors: {
        getAllModels: (state: any) => [...(state.globalModels ?? []), ...(state.models ?? [])],
        getAllTables: (state: any) => [...(state.inputTables ?? []), ...(state.derivedTables ?? [])],
    },
}));

vi.mock('../../../../src/app/utils', () => ({
    getUrls: () => ({
        WORKSPACE_NAME: '/api/agent/workspace-name',
    }),
}));

vi.mock('../../../../src/app/apiClient', () => ({
    apiRequest: (...args: any[]) => mocks.apiRequest(...args),
}));

vi.mock('../../../../src/app/workspaceService', () => ({
    updateWorkspaceMeta: (...args: any[]) => mocks.updateWorkspaceMeta(...args),
}));

import { isUntitledWorkspaceName, useWorkspaceAutoName } from '../../../../src/app/useWorkspaceAutoName';

function AutoNameHarness() {
    useWorkspaceAutoName();
    return null;
}

describe('useWorkspaceAutoName', () => {
    beforeEach(() => {
        mocks.dispatch.mockReset();
        mocks.apiRequest.mockReset();
        mocks.updateWorkspaceMeta.mockReset();
        mocks.state.activeWorkspace = { id: 'ws-1', displayName: 'Untitled Session' };
        mocks.state.selectedModelId = 'global-1';
        mocks.apiRequest.mockResolvedValue({ data: { display_name: '销售分析' } });
        mocks.updateWorkspaceMeta.mockResolvedValue(undefined);
    });

    afterEach(() => {
        cleanup();
    });

    it('recognizes the workspace placeholder name', () => {
        expect(isUntitledWorkspaceName('Untitled Session')).toBe(true);
        expect(isUntitledWorkspaceName('Sales Analysis')).toBe(false);
    });

    it('names the workspace from the first user question without an LLM call', async () => {
        render(<AutoNameHarness />);

        await waitFor(() => {
            expect(mocks.dispatch).toHaveBeenCalledWith({
                type: 'setActiveWorkspace',
                payload: { id: 'ws-1', displayName: '分析销售趋势' },
            });
        });
        expect(mocks.updateWorkspaceMeta).toHaveBeenCalledWith('ws-1', '分析销售趋势');
        // Zero-cost title: the first question is truncated locally, no model call.
        expect(mocks.apiRequest).not.toHaveBeenCalled();
    });

    it('truncates a long first question to 24 characters with an ellipsis', async () => {
        mocks.state.draftNodes = [{
            derive: {
                trigger: {
                    interaction: [{
                        from: 'user',
                        role: 'instruction',
                        content: '请帮我深入分析一下各病区平均住院日与出院人次之间的相关关系并给出建议',
                    }],
                },
            },
        }];
        try {
            render(<AutoNameHarness />);
            const full = '请帮我深入分析一下各病区平均住院日与出院人次之间的相关关系并给出建议';
            const expected = `${full.slice(0, 24)}…`;
            await waitFor(() => {
                expect(mocks.dispatch).toHaveBeenCalledWith({
                    type: 'setActiveWorkspace',
                    payload: { id: 'ws-1', displayName: expected },
                });
            });
        } finally {
            mocks.state.draftNodes = [{
                derive: {
                    trigger: {
                        interaction: [{
                            from: 'user',
                            role: 'instruction',
                            content: '分析销售趋势',
                        }],
                    },
                },
            }];
        }
    });

    it('does not auto-name a custom workspace name', async () => {
        mocks.state.activeWorkspace = { id: 'ws-1', displayName: 'My Analysis' };

        render(<AutoNameHarness />);

        await waitFor(() => expect(mocks.apiRequest).not.toHaveBeenCalled());
    });
});
