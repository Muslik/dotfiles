export const state = { tab: "a", ran: [], panes: [], shared: {}, layout: null };

const find = (node, id) => (!node ? null : node.id === id ? node : (node.children ?? []).reduce((found, child) => found ?? find(child, id), null));

export const layout = () => state.layout;
export const shared = (key) => state.shared[key];
export const setShared = (key, value) => {
  state.shared[key] = value;
};
export const panes = () => state.panes;
export const agents = () => [];
export const notify = () => {};
export const openOverlay = () => {};
export const exec = async () => ({ code: 0 });
export const spaces = () => [{ id: "s", active: true, machine: null, tabs: [{ id: state.tab, active: true }] }];

export const run = (name, args) => {
  state.ran.push([name, args]);
  if (name === "layout.show" || name === "layout.hide") find(state.layout, args.id).hidden = name === "layout.hide";
  if (name === "layout.select") find(state.layout, args.stack).active = args.child;
};
