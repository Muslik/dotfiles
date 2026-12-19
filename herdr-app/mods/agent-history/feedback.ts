#!/usr/bin/env bun
// Feedback for a Plannotator review written by Plannotator's own code, so Herdr's Inbox sends exactly what the
// browser would. Argument: a file holding JSON { markdown, title, subject, annotations: [{ type: "COMMENT" | "DELETION" | "GLOBAL_COMMENT",
// text?, originalText?, start?, end?, isQuickLabel?, quickLabelTip? }], images?: [{ path, name }] } with start/end as offsets into markdown. Prints JSON { feedback, annotations }.

const SRC = process.env.PLANNOTATOR_SRC ?? `${process.env.HOME}/.claude/plugins/marketplaces/plannotator`;
const { parseMarkdownToBlocks, exportAnnotations } = await import(`${SRC}/packages/ui/utils/parser.ts`);

const input = JSON.parse(await Bun.file(process.argv[2]).text());
const markdown: string = input.markdown ?? "";
const blocks = parseMarkdownToBlocks(markdown);
const lineAt = (offset: number) => markdown.slice(0, offset).split("\n").length;

const annotations = (input.annotations ?? []).map((a: any, n: number) => {
  const base = { id: `herdr-${n}`, type: a.type, text: a.text ?? "", originalText: a.originalText ?? "", createdA: n + 1,
    ...(a.isQuickLabel ? { isQuickLabel: true, ...(a.quickLabelTip ? { quickLabelTip: a.quickLabelTip } : {}) } : {}),
    ...(a.images?.length ? { images: a.images.map((i: any) => ({ path: i.path, name: i.name })) } : {}) };
  if (a.type === "GLOBAL_COMMENT") return { ...base, blockId: "", startOffset: 0, endOffset: 0 };
  const line = lineAt(a.start ?? 0);
  const block = blocks.filter((b: any) => b.startLine <= line).at(-1) ?? blocks[0];
  const at = Math.max(0, block?.content.indexOf(base.originalText) ?? 0);
  return { ...base, blockId: block?.id ?? "", startOffset: at, endOffset: at + base.originalText.length };
});

const images = (input.images ?? []).map((i: any) => ({ path: i.path, name: i.name }));
process.stdout.write(JSON.stringify({ feedback: exportAnnotations(blocks, annotations, images, input.title, input.subject), annotations }));
