// Stand-in for gpui-kit in tests: every element builder accepts any chain of calls and returns itself,
// so a view's render() runs without drawing anything. Each element records its calls in `.calls`
// ([method, args]) so tests can read what was built: `callsOf(el, "bg")`.

/**
 * An element that answers any builder method with itself; `.when(cond, fn)` and `.map(fn)` run `fn` as the real ones do.
 * @param {unknown} [kind] what made it ("div", "svg", …)
 */
export function el(kind) {
  const calls = [];
  const element = new Proxy(function () {}, {
    get(_target, key) {
      if (typeof key === "symbol") return undefined;
      if (key === "calls") return calls;
      if (key === "kind") return typeof kind === "string" ? kind : "element";
      if (key === "when") {
        return (condition, build) => {
          if (condition) build(element);
          return element;
        };
      }
      if (key === "map") return (build) => build(element);
      return (...args) => {
        calls.push([key, args]);
        return element;
      };
    },
    apply: () => element,
  });
  return element;
}

/** The arguments of every `method` call on `element`. */
export const callsOf = (element, method) => element.calls.filter(([name]) => name === method).map(([, args]) => args);

/** `element` and every element under it (through .child / .children). */
export function tree(element) {
  const kids = element.calls.flatMap(([name, args]) => (name === "child" ? args : name === "children" ? args.flat() : [])).filter((kid) => kid?.calls);
  return [element, ...kids.flatMap(tree)];
}

/** Every text child under `element`, in order. */
export const texts = (element) =>
  tree(element).flatMap((node) =>
    node.calls.filter(([name, [arg]]) => name === "child" && (typeof arg === "string" || typeof arg === "number")).map(([, [arg]]) => String(arg)),
  );

export const div = () => el("div");
export const svg = (path) => {
  const element = el("svg");
  element.path(path);
  return element;
};
export const image = (path) => {
  const element = el("image");
  element.path(path);
  return element;
};
export const PathBuilder = { stroke: el };

export class View {}
