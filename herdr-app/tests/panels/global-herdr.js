// herdr for global.test.js: layout commands change the layout at once.
const H = globalThis.H;
const find = (n, id) => (!n ? null : n.id === id ? n : (n.children ?? []).reduce((f, c) => f ?? find(c, id), null));
export const layout = () => H.layout,
  shared = (k) => H.shared[k],
  setShared = (k, v) => {
    H.shared[k] = v;
  },
  panes = () => H.panes ?? [],
  agents = () => [],
  notify = () => {},
  openOverlay = () => {},
  exec = async () => ({ code: 0 });
export const spaces = () => [{ id: "s", active: true, machine: null, tabs: [{ id: H.tab, active: true }] }];
export const run = (name, a) => {
  H.ran.push([name, a]);
  if (name === "layout.show" || name === "layout.hide") find(H.layout, a.id).hidden = name === "layout.hide";
  if (name === "layout.select") find(H.layout, a.stack).active = a.child;
};
