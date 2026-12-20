export const el = () => {
  const p = new Proxy(function () {}, {
    get: (_t, k) =>
      k === "when"
        ? (c, f) => {
            if (c) f(p);
            return p;
          }
        : k === "map"
          ? (f) => f(p)
          : typeof k === "symbol"
            ? undefined
            : () => p,
    apply: () => p,
  });
  return p;
};
export const div = el,
  svg = el,
  image = el;
export class View {}
export const PathBuilder = { stroke: el };
