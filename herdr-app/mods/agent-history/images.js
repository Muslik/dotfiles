import { appHome, exec } from "herdr";

// A picture a reviewed document shows. image() reads only from Herdr's own folder, so the file is copied (or downloaded)
// to data/plans/img/<hash>.<ext> and measured. Resolves { path, width, height } with path relative to Herdr's folder.

const DIR = "data/plans/img";
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(36); };
const ext = (src) => (src.split(/[?#]/)[0].match(/\.(png|jpe?g|gif|webp|svg)$/i)?.[1] ?? "png").toLowerCase();

export function resolveSrc(src, base) {
  if (/^https?:\/\//i.test(src)) return src;
  const path = decodeURIComponent(src.replace(/^file:\/\//, ""));
  if (path.startsWith("/")) return path;
  return base?.startsWith("/") ? `${base.replace(/\/$/, "")}/${path.replace(/^\.\//, "")}` : null;
}

export async function fetchImage(src, base) {
  const from = resolveSrc(src, base);
  if (!from) throw new Error("no folder to resolve the picture from");
  const rel = `${DIR}/${hash(from)}.${ext(from)}`, to = `${appHome()}/${rel}`;
  await exec("mkdir", ["-p", `${appHome()}/${DIR}`]);
  const got = /^https?:/i.test(from)
    ? await exec("curl", ["-fsSL", "--proto", "=https,http", "--max-time", "15", "--max-filesize", "20000000", "-o", to, "--", from], { timeout: 20000 })
    : await exec("cp", ["--", from, to]);
  if (got.code !== 0) throw new Error(got.stderr.trim() || "couldn't read the picture");
  const size = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", to]).catch(() => null);
  const width = Number(size?.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]), height = Number(size?.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
  return { path: rel, width: width || 800, height: height || 450 };
}
