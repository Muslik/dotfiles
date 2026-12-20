// Code review feedback written by Plannotator's own exportReviewFeedback, so a review sent from wt-review reads
// exactly as one sent from Plannotator's browser. Argument: JSON CodeAnnotation[]. Prints the feedback text.
// The plugin's checkout has no installed workspaces, so its exporter is bundled once per Plannotator version with
// @plannotator/<package>/<path> resolved to the sources, and kept in the system's temp folder.

import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";

const SRC = process.env.PLANNOTATOR_SRC ?? `${process.env.HOME}/.claude/plugins/marketplaces/plannotator`;
const version = JSON.parse(readFileSync(`${SRC}/package.json`, "utf8")).version;
const out = `${tmpdir()}/herdr-plannotator-review-${version}`;
const bundle = `${out}/exportFeedback.js`;

if (!existsSync(bundle)) {
  const built = await Bun.build({
    entrypoints: [`${SRC}/packages/review-editor/utils/exportFeedback.ts`],
    outdir: out,
    target: "bun",
    format: "esm",
    plugins: [
      {
        name: "plannotator-sources",
        setup(build) {
          build.onResolve({ filter: /^@plannotator\// }, ({ path }) => {
            const [, pkg, ...rest] = path.split("/"),
              base = `${SRC}/packages/${pkg}/${rest.join("/") || "index"}`;
            const hit = [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base].find((p) => existsSync(p));
            return hit ? { path: hit } : undefined;
          });
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "Couldn't bundle Plannotator's review exporter");
}

const { exportReviewFeedback } = await import(bundle);
process.stdout.write(exportReviewFeedback(JSON.parse(process.argv[2] ?? "[]")));
