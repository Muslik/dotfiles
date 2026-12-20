// The sidebar of every tab: which panel is open there and how wide. The layout has one sidebar, so on a switch of
// tabs this says what to change in it. Pure: the tab row (my-sheet-tabs) asks on every render and does what it says.
// Copied there by workbench/sync.py.

const SETTLE = 600; // ms the layout gets to follow before what it shows counts again

// Global panels (Agents) have their own column, the same on every tab: they are neither remembered nor opened here.
export class SideKeeper {
  constructor(sides = {}, global = []) {
    this.global = global;
    this.sides = Object.fromEntries(Object.entries(sides).filter(([, side]) => !global.includes(side?.id)));  // tab -> { id, px }, only tabs with an open panel
    this.tab = undefined;
    this.last = null;           // what the tab in view has: { id, px } or null
    this.away = null;           // its panel, put aside while the folder has no use for it
    this.useful = null;         // the open panel, once it had a use here
    this.pending = null;        // { id, until }: asked of the layout
    this.handled = null;        // the last opening seen (its time)
  }

  // now: the panel in view or null; enabled: panels with a use here; asked: the last opening { id, tab, at }.
  // Returns { show, px } or { hide: true }, or null. `changed` says sides are to be saved.
  step({ tab, now, px, enabled, asked, time, known }) {
    this.changed = false;
    if (!tab) return null;
    if (this.global.includes(asked?.id)) asked = null;
    const opened = asked?.tab === tab && asked.at !== this.handled;
    if (opened) this.handled = asked.at;
    if (tab !== this.tab) {
      const first = this.tab === undefined;
      if (!first) this.leave(known);
      this.tab = tab;
      this.away = this.useful = this.pending = null;
      if (first) {
        this.handled = asked?.at ?? null;
        this.last = now ? { id: now, px } : null;
        return null;
      }
      if (opened) {
        this.last = { id: asked.id, px };
        this.pending = { id: asked.id, until: time + SETTLE };
        return null;
      }
      const want = this.last = this.sides[tab] ?? null;
      if (want && enabled.includes(want.id)) return now === want.id && px === want.px ? null : this.show(want, time);
      this.away = want;
      return now ? this.hide(time) : null;
    }
    if (this.pending && now !== this.pending.id && time < this.pending.until) return null;
    this.pending = null;
    if (opened || now) {
      if (now && this.away) this.away = null;
    } else if (this.away && enabled.includes(this.away.id)) {
      const back = this.away;
      this.away = null;
      return this.show(back, time);
    }
    if (now && enabled.includes(now)) this.useful = now;
    else if (now && this.useful === now) {
      this.last = this.away = { id: now, px };
      this.useful = null;
      return this.hide(time);
    }
    this.last = this.away ?? (now ? { id: now, px } : null);
    return null;
  }

  leave(known) {
    const next = Object.fromEntries(Object.entries(this.sides).filter(([id]) => id !== this.tab && known.has(id)));
    if (this.last && known.has(this.tab)) next[this.tab] = this.last;
    this.changed = JSON.stringify(next) !== JSON.stringify(this.sides);
    this.sides = next;
  }

  show({ id, px }, time) {
    this.pending = { id, until: time + SETTLE };
    return { show: id, px };
  }

  hide(time) {
    this.pending = { id: null, until: time + SETTLE };
    return { hide: true };
  }
}
