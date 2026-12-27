// Copyright (c) Microsoft Corporation.
// Licensed under the MIT License.

import type { DictTable } from '../components/ComponentType';

/**
 * Pick the table the chat composer / analyst request should treat as focused
 * when the focused object doesn't resolve to one.
 *
 * In the Doubao-style chat view a freshly opened saved session has
 * `focusedId == null`, and closing a root-level text turn clears focus — so
 * without a fallback the composer's send button stays disabled and
 * `exploreFromChat` bails out on any table-bearing workspace.
 *
 * Prefer the newest derived table (the latest analysis result); when the
 * workspace only holds loaded root tables (e.g. a session whose data came
 * from a data-loading plan and has not produced a chart yet), fall back to
 * the newest table so the conversation can continue.
 */
export function fallbackFocusedTableId(
    tables: Pick<DictTable, 'id' | 'derive'>[],
    minimalThreadView: boolean,
): string | undefined {
    if (!minimalThreadView) return undefined;
    const derived = tables.filter(t => t.derive);
    if (derived.length) return derived[derived.length - 1].id;
    return tables.length ? tables[tables.length - 1].id : undefined;
}