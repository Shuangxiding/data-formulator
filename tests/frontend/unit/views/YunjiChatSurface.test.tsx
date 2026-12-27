// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

/**
 * Unit tests for the Doubao-style chat surface (yizhu-yunji-doubao-chat-ui-redesign
 * v0.1): ThreadHeader, YunjiDataSourceDrawer, and InteractionEntryCard's
 * in-process prompt branch.
 */

import React from 'react';
import '@testing-library/jest-dom/vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    state: {
        activeWorkspace: { id: 'ws-1', displayName: '病区平均住院日' },
        inputTables: [{ id: 't1' }, { id: 't2' }],
        generatedReports: [] as any[],
    },
    dispatch: vi.fn(),
}));

vi.mock('react-redux', () => ({
    useDispatch: () => mocks.dispatch,
    useSelector: (selector: (state: any) => unknown) => selector(mocks.state),
}));

vi.mock('react-i18next', () => ({
    initReactI18next: { type: '3rdParty', init: () => {} },
    useTranslation: () => ({
        t: (key: string, opts?: any) => opts?.defaultValue ?? key,
    }),
}));

// The drawer embeds SourceTableShelf (heavy); stub it with a marker element.
vi.mock('../../../../src/views/SourceTableShelf', () => ({
    SourceTableShelf: ({ inputTables }: { inputTables: any[] }) => (
        <div data-testid="shelf" data-count={(inputTables || []).length} />
    ),
}));

import { ThreadHeader } from '../../../../src/views/ThreadHeader';
import { YunjiDataSourceDrawer } from '../../../../src/views/YunjiDataSourceDrawer';
import { InteractionEntryCard } from '../../../../src/views/InteractionEntryCard';
import { getYunjiSessionView, setYunjiSessionView } from '../../../../src/app/yunjiSessionView';

beforeEach(() => {
    mocks.dispatch.mockReset();
    mocks.state.activeWorkspace = { id: 'ws-1', displayName: '病区平均住院日' };
    mocks.state.inputTables = [{ id: 't1' }, { id: 't2' }];
    mocks.state.generatedReports = [];
    setYunjiSessionView({ rounds: [], focusExpanded: false, historyOpen: false, focusedTurnKey: null });
});

afterEach(() => {
    act(() => {
        setYunjiSessionView({ rounds: [], focusExpanded: false, historyOpen: false, focusedTurnKey: null });
    });
});

function openHeaderMenu() {
    // The centred title button is the first role=button inside the header.
    const header = document.querySelector('[data-yunji-thread-header]') as HTMLElement;
    const titleBtn = header.querySelector('[role="button"]') as HTMLElement;
    fireEvent.click(titleBtn);
    return header;
}

describe('ThreadHeader', () => {
    it('renders the centred session title and the more button without any model name', () => {
        render(<ThreadHeader />);
        const header = document.querySelector('[data-yunji-thread-header]') as HTMLElement;
        expect(header).toBeInTheDocument();
        expect(screen.getByText('病区平均住院日')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '更多' })).toBeInTheDocument();
        expect(header.textContent).not.toMatch(/deepseek|gpt-/i);
    });

    it('falls back to 云集 when the workspace has no display name', () => {
        mocks.state.activeWorkspace = null as any;
        render(<ThreadHeader />);
        expect(screen.getByText('云集')).toBeInTheDocument();
    });

    it('opens the menu with 数据源（N） and dispatches yunji:open-sources on click', async () => {
        const received: Event[] = [];
        const listener = (e: Event) => received.push(e);
        window.addEventListener('yunji:open-sources', listener);
        try {
            render(<ThreadHeader />);
            openHeaderMenu();
            const item = await screen.findByText('数据源（2）');
            fireEvent.click(item);
            expect(received).toHaveLength(1);
        } finally {
            window.removeEventListener('yunji:open-sources', listener);
        }
    });

    it('hides "查看全部 N 轮" for a single-round session and toggles focusExpanded when multi-round', async () => {
        const { unmount } = render(<ThreadHeader />);
        openHeaderMenu();
        expect(screen.queryByText(/查看全部/)).toBeNull();
        unmount();

        act(() => {
            setYunjiSessionView({
                rounds: [
                    { key: 'r1', text: '第一轮', sessionId: 'ws-1' },
                    { key: 'r2', text: '第二轮', sessionId: 'ws-1' },
                    { key: 'r3', text: '第三轮', sessionId: 'ws-1' },
                ],
            });
        });
        render(<ThreadHeader />);
        openHeaderMenu();
        const all = await screen.findByText('查看全部 3 轮');
        fireEvent.click(all);
        expect(getYunjiSessionView().focusExpanded).toBe(true);

        // Menu now offers the way back to the single-round view.
        openHeaderMenu();
        const back = await screen.findByText('回到单轮视图');
        fireEvent.click(back);
        expect(getYunjiSessionView().focusExpanded).toBe(false);
    });

    it('shows 查看报告 only when a finished report exists and focuses it', async () => {
        mocks.state.generatedReports = [{ id: 'r-gen', status: 'generating' }];
        const { unmount } = render(<ThreadHeader />);
        openHeaderMenu();
        expect(screen.queryByText('查看报告')).toBeNull();
        unmount();

        mocks.state.generatedReports = [
            { id: 'r-old', status: 'done' },
            { id: 'r-new', status: 'done' },
            { id: 'r-gen', status: 'generating' },
        ];
        render(<ThreadHeader />);
        openHeaderMenu();
        const item = await screen.findByText('查看报告');
        fireEvent.click(item);
        expect(mocks.dispatch).toHaveBeenCalledWith(
            expect.objectContaining({
                type: expect.stringMatching(/focused/i),
                payload: { type: 'report', reportId: 'r-new' },
            }),
        );
    });
});

describe('YunjiDataSourceDrawer', () => {
    it('stays closed until yunji:open-sources fires, then lists the sources and closes', async () => {
        render(<YunjiDataSourceDrawer />);
        expect(document.querySelector('[data-yunji-data-drawer]')).toBeNull();

        act(() => {
            window.dispatchEvent(new CustomEvent('yunji:open-sources'));
        });

        const body = await waitFor(() => {
            const el = document.querySelector('[data-yunji-data-drawer]');
            expect(el).toBeTruthy();
            return el as HTMLElement;
        });
        expect(screen.getByText('数据源')).toBeInTheDocument();
        expect(screen.getByText('2 张表')).toBeInTheDocument();
        const shelf = screen.getByTestId('shelf');
        expect(shelf).toHaveAttribute('data-count', '2');
        expect(body).toContainElement(shelf);

        fireEvent.click(screen.getByRole('button', { name: '关闭' }));
        await waitFor(() => {
            expect(document.querySelector('[data-yunji-data-drawer]')).toBeNull();
        });
    });
});

describe('InteractionEntryCard prompt folding', () => {
    it('renders a plain user prompt as a user bubble (data-yunji-msg="user")', () => {
        render(<InteractionEntryCard entry={{
            from: 'user', to: 'data-agent', role: 'prompt', content: '按病区画平均住院日柱状图',
        } as any} minimal />);
        const bubble = document.querySelector('[data-yunji-msg="user"]');
        expect(bubble).toBeTruthy();
        expect(bubble?.textContent).toContain('按病区画平均住院日柱状图');
        expect(document.querySelector('[data-yunji-process-prompt]')).toBeNull();
    });

    it('renders an origin-tagged prompt as a quiet process step, not a user message', () => {
        for (const origin of ['starter', 'template', 'clarify_prompt'] as const) {
            const { unmount } = render(<InteractionEntryCard entry={{
                from: 'user', to: 'data-agent', role: 'prompt',
                content: 'How has 出院人次 changed over 年月?', origin,
            } as any} minimal inProcess />);
            expect(document.querySelector('[data-yunji-msg="user"]')).toBeNull();
            const step = document.querySelector('[data-yunji-process-prompt]');
            expect(step?.textContent).toContain('How has 出院人次 changed over 年月?');
            unmount();
        }
    });
});