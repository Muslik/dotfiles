// @ts-check
// Cyrillic to Latin, for branch names made from task titles.
/** @type {Record<string, string>} */
const MAP = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};
/**
 * A branch-name slug of `text`: Latin, lowercase, words joined by "-", [bracketed] parts dropped, cut at a word within `max`.
 * @param {string | null | undefined} text
 * @param {number} [max]
 * @returns {string}
 */
export function slug(text, max = 40) {
  const latin = [...(text ?? "").toLowerCase()].map((c) => MAP[c] ?? c).join("");
  const s = latin
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s.length <= max ? s : s.slice(0, max).replace(/-[^-]*$/, "");
}
