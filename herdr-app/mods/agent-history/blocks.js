// A Markdown document cut into the blocks Plannotator annotates: headings, paragraphs, list items, code, tables,
// quotes, rules and images. Each keeps where it is in the source, so notes stay offsets into the whole document.
// { start, end, kind, text, label, image? } with text = md.slice(start, end).

/**
 * @typedef {"question" | "directive" | "heading" | "paragraph" | "item" | "code" | "table" | "quote" | "rule" | "image"} Kind
 * @typedef {{ start: number, end: number, kind: Kind, text: string, label: string, line: number, endLine: number,
 *   level?: number, heading?: string, image?: { alt: string, src: string } }} Block
 *   line, endLine: 1-based, the first and last line of the source · level, heading: a heading's · image: a picture's
 */

const FENCE = /^\s{0,3}(```|~~~)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const ITEM = /^(\s{0,3})([-*+]|\d{1,9}[.)])\s+/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE = /^\s*\|/;
const QUOTE = /^\s{0,3}>/;
const DIRECTIVE = /^\s{0,3}:::([a-z][a-z-]*)\s*$/,
  DIRECTIVE_END = /^\s{0,3}:::\s*$/;
const IMAGE = /^!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)$/;

/** @type {Record<Kind, string>} */
const LABEL = {
  question: "question",
  directive: "callout",
  heading: "heading",
  paragraph: "paragraph",
  item: "list item",
  code: "code block",
  table: "table",
  quote: "quote",
  rule: "rule",
  image: "image",
};
/** @param {string} line */
const indent = (line) => line.match(/^\s*/)[0].length;
/** @param {string} line */
const blank = (line) => !line.trim();

/**
 * The document cut into blocks, in order.
 * @param {string} md
 * @returns {Block[]}
 */
export function blocks(md) {
  const lines = md.split("\n"),
    /** @type {number[]} */
    at = [];
  for (let i = 0, o = 0; i < lines.length; i++) {
    at.push(o);
    o += lines[i].length + 1;
  }
  /** @type {Block[]} */
  const out = [];
  /** @param {Kind} kind @param {number} from @param {number} to the line after the last */
  const push = (kind, from, to) => {
    const start = at[from],
      end = at[to - 1] + lines[to - 1].length,
      text = md.slice(start, end);
    /** @type {Block} */
    const block = { start, end, kind, text, label: LABEL[kind], line: from + 1, endLine: to };
    if (kind === "heading") {
      const h = text.match(HEADING);
      block.level = h[1].length;
      block.heading = h[2].replace(/[*_`]/g, "").trim();
    }
    const img = kind === "paragraph" && text.trim().match(IMAGE);
    if (img) Object.assign(block, { kind: "image", label: LABEL.image, image: { alt: img[1], src: img[2] } });
    out.push(block);
  };
  /** @param {string} line */
  const starts = (line) =>
    DIRECTIVE.test(line) || FENCE.test(line) || HEADING.test(line) || ITEM.test(line) || RULE.test(line) || TABLE.test(line) || QUOTE.test(line);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (blank(line)) {
      i++;
      continue;
    }
    const from = i;
    if (DIRECTIVE.test(line)) {
      const name = line.match(DIRECTIVE)[1];
      for (i++; i < lines.length && !DIRECTIVE_END.test(lines[i]); i++);
      push(name.startsWith("question") ? "question" : "directive", from, Math.min(i + 1, lines.length));
      i++;
    } else if (FENCE.test(line)) {
      const mark = line.trim().match(/^(`{3,}|~{3,})/)[1],
        close = new RegExp(`^\\s{0,3}${mark[0] === "`" ? "`" : "~"}{${mark.length},}\\s*$`);
      for (i++; i < lines.length && !close.test(lines[i]); i++);
      push("code", from, Math.min(i + 1, lines.length));
      i++;
    } else if (HEADING.test(line)) {
      push("heading", from, ++i);
    } else if (RULE.test(line)) {
      push("rule", from, ++i);
    } else if (TABLE.test(line)) {
      while (i < lines.length && TABLE.test(lines[i])) i++;
      push("table", from, i);
    } else if (QUOTE.test(line)) {
      while (i < lines.length && QUOTE.test(lines[i])) i++;
      push("quote", from, i);
    } else if (ITEM.test(line)) {
      const base = indent(line);
      let end = ++i,
        fence = false;
      while (i < lines.length) {
        const l = lines[i];
        if (FENCE.test(l)) fence = !fence;
        if (!fence && !blank(l) && indent(l) <= base && (ITEM.test(l) || starts(l) || indent(l) < base + 2)) break;
        if (!fence && blank(l) && (i + 1 >= lines.length || (!blank(lines[i + 1]) && indent(lines[i + 1]) <= base))) break;
        i++;
        if (!blank(l)) end = i;
      }
      push("item", from, end);
      i = end;
    } else {
      while (i < lines.length && !blank(lines[i]) && (i === from || !starts(lines[i]))) i++;
      push("paragraph", from, i);
    }
  }
  return out;
}

/**
 * One line about a block, for the Pinpoint label: `list item: "Хук PermissionRequest…"`.
 * @param {Block} b
 * @param {number} [n] the most letters of its text
 * @returns {string}
 */
export function blockLabel(b, n = 32) {
  const text =
    b.kind === "image"
      ? b.image.alt || b.image.src.split("/").at(-1)
      : b.text
          .replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/, "")
          .replace(/[`*_|]/g, "")
          .replace(/\s+/g, " ")
          .trim();
  return `${b.label}: “${text.length > n ? `${text.slice(0, n - 1)}…` : text}”`;
}
