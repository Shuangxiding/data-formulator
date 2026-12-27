// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import { describe, expect, it } from 'vitest';
import { fallbackFocusedTableId } from '../../../../src/app/yunjiFocusFallback';

describe('fallbackFocusedTableId', () => {
    it('prefers the newest derived table when one exists', () => {
        const tables = [
            { id: 'root-a' },
            { id: 'root-b' },
            { id: 'derived-1', derive: { source: ['root-a'] } },
            { id: 'derived-2', derive: { source: ['root-b'] } },
        ];
        expect(fallbackFocusedTableId(tables as any, true)).toBe('derived-2');
    });

    it('falls back to the newest loaded root table when no derived table exists', () => {
        const tables = [
            { id: 'root-a' },
            { id: 'root-b' },
        ];
        expect(fallbackFocusedTableId(tables as any, true)).toBe('root-b');
    });

    it('returns undefined for an empty workspace', () => {
        expect(fallbackFocusedTableId([], true)).toBeUndefined();
    });

    it('stays undefined in the classic thread view', () => {
        const tables = [{ id: 'root-a' }, { id: 'derived-1', derive: { source: ['root-a'] } }];
        expect(fallbackFocusedTableId(tables as any, false)).toBeUndefined();
    });
});