/**
 * Position holds keep acted-on rows anchored in their previous visual slot while the user stays
 * in the same list scope (lane + view + filters), so rows do not jump away under the cursor.
 */

export interface PositionHold {
  scopeKey: string;
  id: string;
  afterId: string | null;
  beforeId: string | null;
  at: number;
}

export class PositionHoldStore {
  private holds = new Map<string, PositionHold>();
  private activeScope: string | null = null;

  /** Captures an item's neighboring anchors in `orderedIds` before an in-place update. */
  capture(scopeKey: string, id: string, orderedIds: string[], now = Date.now()) {
    if (this.activeScope && this.activeScope !== scopeKey) {
      this.holds.clear();
    }
    this.activeScope = scopeKey;
    const idx = orderedIds.indexOf(id);
    if (idx < 0) return;
    this.holds.set(id, {
      scopeKey,
      id,
      afterId: idx > 0 ? orderedIds[idx - 1] : null,
      beforeId: idx + 1 < orderedIds.length ? orderedIds[idx + 1] : null,
      at: now,
    });
  }

  /** Clears holds if scope changed or explicitly released. */
  clear(scopeKey?: string) {
    if (!scopeKey || this.activeScope !== scopeKey) {
      this.holds.clear();
      this.activeScope = scopeKey ?? null;
    }
  }

  /** Re-splices any held items still present in `rows` back beside their captured neighbor. */
  apply<T>(scopeKey: string, rows: T[], idOf: (row: T) => string): T[] {
    if (!this.holds.size || this.activeScope !== scopeKey) {
      if (this.activeScope && this.activeScope !== scopeKey) this.holds.clear();
      return rows;
    }
    const byId = new Map<string, T>();
    for (const r of rows) byId.set(idOf(r), r);
    const activeHolds = [...this.holds.values()].filter((h) => h.scopeKey === scopeKey && byId.has(h.id));
    if (!activeHolds.length) return rows;

    const heldIds = new Set(activeHolds.map((h) => h.id));
    const base = rows.filter((r) => !heldIds.has(idOf(r)));
    const out = [...base];

    for (const hold of activeHolds) {
      const item = byId.get(hold.id)!;
      let insertAt = -1;
      if (hold.afterId) {
        const afterIdx = out.findIndex((r) => idOf(r) === hold.afterId);
        if (afterIdx >= 0) insertAt = afterIdx + 1;
      }
      if (insertAt < 0 && hold.beforeId) {
        const beforeIdx = out.findIndex((r) => idOf(r) === hold.beforeId);
        if (beforeIdx >= 0) insertAt = beforeIdx;
      }
      if (insertAt < 0) insertAt = out.length;
      out.splice(insertAt, 0, item);
    }
    return out;
  }
}
