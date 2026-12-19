import { openOverlay, closeOverlay } from "herdr";

const open = new Map();
const closedAt = new Map();

export function toggleOverlay(key, spec) {
  if (open.has(key)) {
    closeOverlay(open.get(key));
    open.delete(key);
    return;
  }
  if (Date.now() - (closedAt.get(key) ?? 0) < 400) return;
  open.set(key, openOverlay(spec));
}

export function overlayClosed(key) {
  if (!open.has(key)) return;
  open.delete(key);
  closedAt.set(key, Date.now());
}
