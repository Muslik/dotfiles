// Stand-in for gpui-kit in tests: every element builder accepts any chain of calls and returns itself,
// so a view's render() runs without drawing anything.

/** An element that answers any builder method with itself; `.when(cond, fn)` and `.map(fn)` run `fn` as the real ones do. */
export function el() {
  const element = new Proxy(function () {}, {
    get(_target, key) {
      if (typeof key === "symbol") return undefined;
      if (key === "when") {
        return (condition, build) => {
          if (condition) build(element);
          return element;
        };
      }
      if (key === "map") return (build) => build(element);
      return () => element;
    },
    apply: () => element,
  });
  return element;
}

export const div = el;
export const svg = el;
export const image = el;
export const PathBuilder = { stroke: el };

export class View {}
