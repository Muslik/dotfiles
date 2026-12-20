// @ts-check
import { exec } from "herdr";

// Highlighting runs in `bat` (native, outside Herdr's script budget, which a JS highlighter overran
// at ~100 lines). With the `ansi` theme bat paints with the 16 terminal colors, which map straight onto
// the Herdr theme's ansi0..15. Without bat the diff stays uncolored.

const SGR = /\x1b\[([0-9;]*)m/g;

/** @typedef {{ text: string, kind: string | null }} Token a run of text and its theme color name (ansi0..15), or null */

/** @param {string} output @param {number} count @returns {Token[][]} */
function parseAnsi(output, count) {
  const lines = output
    .replace(/\n$/, "")
    .split("\n")
    .map((line) => {
      /** @type {Token[]} */
      const tokens = [];
      /** @type {string | null} */
      let color = null,
        last = 0;
      for (const m of line.matchAll(SGR)) {
        if (m.index > last) tokens.push({ text: line.slice(last, m.index), kind: color });
        const codes = m[1] === "" ? [0] : m[1].split(";").map(Number);
        for (let i = 0; i < codes.length; i++) {
          const code = codes[i];
          if (code === 38 || code === 48) {
            // Extended colors: 38;5;n (n 0..15 are the theme's ansi colors) or 38;2;r;g;b.
            if (codes[i + 1] === 5) {
              if (code === 38) color = codes[i + 2] < 16 ? `ansi${codes[i + 2]}` : null;
              i += 2;
            } else if (codes[i + 1] === 2) {
              if (code === 38) color = null;
              i += 4;
            }
          } else if (code === 0 || code === 39) color = null;
          else if (code >= 30 && code <= 37) color = `ansi${code - 30}`;
          else if (code >= 90 && code <= 97) color = `ansi${code - 82}`;
        }
        last = m.index + m[0].length;
      }
      if (last < line.length) tokens.push({ text: line.slice(last), kind: color });
      return tokens;
    });
  while (lines.length < count) lines.push([]);
  return lines.slice(0, count);
}

/**
 * Highlights lines of file `path` in one bat run, so constructs spanning lines stay right.
 * @param {string} path the file's name, for bat to pick the language
 * @param {string[]} lines
 * @returns {Promise<Token[][] | null>} one token list per line, or null without bat
 */
export async function highlightLines(path, lines) {
  if (!lines.length) return [];
  const r = await exec(
    "sh",
    ["-c", 'printf "%s" "$1" | bat --file-name "$2" --theme ansi --color always --style plain --paging never', "sh", lines.join("\n"), path],
    { timeout: 10000 },
  ).catch(/** @returns {null} */ () => null);
  if (!r || r.code !== 0) return null;
  return parseAnsi(r.stdout, lines.length);
}

/**
 * The color of a token kind in theme `t`.
 * @param {Record<string, string>} t
 * @param {string | null} kind
 * @returns {string | null}
 */
export const tokenColor = (t, kind) => (kind ? t[kind] : null);
