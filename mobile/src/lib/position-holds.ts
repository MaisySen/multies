/**
 * Position holds keep acted-on rows anchored in their previous visual slot while the user stays
 * in the same list scope, so rows do not jump unexpectedly under the user's thumb.
 */
export interface MobileHold {
  scopeKey: string;
  id: string;
  afterId: string | null;
  beforeId: string | null;
}

export class MobilePositionHoldStore {
  private holds = new Map<string, MobileHold>();
  private activeScope: string | null = null;

  capture(scopeKey: string, id: string, orderedIds: string[]) {
    if (this.activeScope && this.activeScope !== scopeKey) this.holds.clear();
    this.activeScope = scopeKey;
    const idx = orderedIds.indexOf(id);
    if (idx < 0) return;
    this.holds.set(id, {
      scopeKey,
      id,
      afterId: idx > 0 ? orderedIds[idx - 1] : null,
      beforeId: idx + 1 < orderedIds.length ? orderedIds[idx + 1] : null,
    });
  }

  clear(scopeKey?: string) {
    if (!scopeKey || this.activeScope !== scopeKey) {
      this.holds.clear();
      this.activeScope = scopeKey ?? null;
    }
  }

  apply<T>(scopeKey: string, rows: T[], idOf: (row: T) => string): T[] {
    if (!this.holds.size || this.activeScope !== scopeKey) return rows;
    const byId = new Map<string, T>(rows.map((r) => [idOf(r), r]));
    const active = [...this.holds.values()].filter((h) => h.scopeKey === scopeKey && byId.has(h.id));
    if (!active.length) return rows;
    const heldIds = new Set(active.map((h) => h.id));
    const out = rows.filter((r) => !heldIds.has(idOf(r)));
    for (const h of active) {
      const row = byId.get(h.id)!;
      let at = -1;
      if (h.afterId) {
        const i = out.findIndex((r) => idOf(r) === h.afterId);
        if (i >= 0) at = i + 1;
      }
      if (at < 0 && h.beforeId) {
        const i = out.findIndex((r) => idOf(r) === h.beforeId);
        if (i >= 0) at = i;
      }
      out.splice(at < 0 ? out.length : at, 0, row);
    }
    return out;
  }
}
