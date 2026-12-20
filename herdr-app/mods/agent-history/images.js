import { div, image } from "gpui-kit";
import { v_flex } from "gpui-base";
import { appHome, exec, settings } from "herdr";
import { TEXT } from "./lib/ui/tokens.js";

// A picture a reviewed document shows. image() reads only from Herdr's own folder, so the file is copied (or downloaded)
// to data/plans/img/<hash>.<ext> and measured. Resolves { path, width, height } with path relative to Herdr's folder.

/**
 * @typedef {Record<import("./lib/ui/tokens.js").ThemeColor, import("./lib/ui/tokens.js").Color>} Theme
 * @typedef {{ path: string, width: number, height: number }} Picture path: relative to Herdr's folder; size in pixels
 * @typedef {{ path: string, name: string }} Attachment a picture sent with the feedback: an absolute path
 * @typedef {any} El a gpui element
 */

const DIR = "data/plans/img";
/** @param {string} s */
const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36);
};
/** @param {string} src */
const ext = (src) => (src.split(/[?#]/)[0].match(/\.(png|jpe?g|gif|webp|svg)$/i)?.[1] ?? "png").toLowerCase();

/**
 * Where a picture's src points: a URL, or an absolute path (a relative one from `base`); null when it can't say.
 * @param {string} src
 * @param {string | null} base the document's folder
 * @returns {string | null}
 */
export function resolveSrc(src, base) {
  if (/^https?:\/\//i.test(src)) return src;
  const path = decodeURIComponent(src.replace(/^file:\/\//, ""));
  if (path.startsWith("/")) return path;
  return base?.startsWith("/") ? `${base.replace(/\/$/, "")}/${path.replace(/^\.\//, "")}` : null;
}

/**
 * The picture copied (or downloaded) into Herdr's folder and measured.
 * @param {string} src
 * @param {string | null} base the document's folder
 * @returns {Promise<Picture>}
 */
export async function fetchImage(src, base) {
  const from = resolveSrc(src, base);
  if (!from) throw new Error("no folder to resolve the picture from");
  const rel = `${DIR}/${hash(from)}.${ext(from)}`,
    to = `${appHome()}/${rel}`;
  await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
  const got = /^https?:/i.test(from)
    ? await exec("curl", ["-fsSL", "--proto", "=https,http", "--max-time", "15", "--max-filesize", "20000000", "-o", to, "--", from], { timeout: 20000 })
    : await exec("cp", ["--", from, to]);
  if (got.code !== 0) throw new Error(got.stderr.trim() || "couldn't read the picture");
  const size = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", to]).catch(() => /** @type {import("herdr").ExecResult | null} */ (null));
  const width = Number(size?.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]),
    height = Number(size?.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
  return { path: rel, width: width || 800, height: height || 450 };
}

// A picture to send with the feedback, kept as a file of Herdr's: a local file stays where it is; a URL is downloaded;
// "clipboard" saves the picture on the clipboard (macOS). Resolves { path, name }.
/**
 * A picture to send with the feedback.
 * @param {string} from a path, a URL or "clipboard"
 * @returns {Promise<Attachment>}
 */
export async function attachment(from) {
  await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
  if (from === "clipboard") {
    const to = `${appHome()}/${DIR}/clip-${Date.now().toString(36)}.png`;
    const r = await exec("osascript", [
      "-e",
      `set f to open for access POSIX file "${to}" with write permission`,
      "-e",
      "write (the clipboard as «class PNGf») to f",
      "-e",
      "close access f",
    ]);
    if (r.code !== 0) throw new Error("No picture on the clipboard");
    return { path: to, name: "clipboard.png" };
  }
  if (/^https?:\/\//i.test(from))
    return { path: `${appHome()}/${(await fetchImage(from, null)).path}`, name: from.split(/[?#]/)[0].split("/").at(-1) || "picture" };
  const path = from.replace(/^file:\/\//, "").replace(/^~(?=\/)/, (await exec("sh", ["-c", 'printf %s "$HOME"'])).stdout);
  if (!path.startsWith("/")) throw new Error("Give a full path or a URL");
  const ok = await exec("test", ["-f", path]);
  if (ok.code !== 0) throw new Error("No such file");
  return { path, name: path.split("/").at(-1) };
}

// A picture of a review at full size in a window: fitted to it; a click (or Esc) closes it.
/**
 * A picture fitted to its window.
 * @param {Theme} t
 * @param {Picture & { alt?: string }} p
 * @param {{ width: number, height: number } | undefined} size the window's, once measured
 * @param {() => void} close
 * @param {(size: { width: number, height: number }, cx: any) => void} onSize
 * @returns {El}
 */
export function pictureView(t, p, size, close, onSize) {
  const z = Number(settings().zoom) || 1,
    W = (size?.width ?? 1200) / z - 40,
    H = (size?.height ?? 800) / z - 60;
  const k = Math.min(1, W / p.width, H / p.height),
    w = Math.round(p.width * k),
    h = Math.round(p.height * k);
  return v_flex()
    .id("picture")
    .size_full()
    .items_center()
    .justify_center()
    .gap(8)
    .bg(t.background)
    .cursor_pointer()
    .on_size_change((s, cx) => onSize(s, cx))
    .on_click(() => close())
    .child(image(p.path).w(w).h(h))
    .when(Boolean(p.alt), (el) => el.child(div().text_size(TEXT.body).text_color(t.dim).child(p.alt)));
}
