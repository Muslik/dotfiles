#!/usr/bin/env bun
// Feedback for a Plannotator review written by Plannotator's own code, so Herdr's Inbox sends exactly what the
// browser would. Argument: a file holding JSON { markdown, title, subject, annotations: [{ type: "COMMENT" | "DELETION" | "GLOBAL_COMMENT",
// text?, originalText?, start?, end?, isQuickLabel?, quickLabelTip?, images? }], images?: [{ path, name }],
// answers?: [{ line, answer }] (Plannotator's QuestionAnswer for the `:::question` block at that line),
// edit?: { base, text, path? } (the person's edit: a file saved to disk at path, else the plan's "Direct Edits") } with start/end as offsets into markdown. Prints JSON { feedback, annotations }.

const SRC = process.env.PLANNOTATOR_SRC ?? `${process.env.HOME}/.claude/plugins/marketplaces/plannotator`;
const { parseMarkdownToBlocks, exportAnnotations } = await import(`${SRC}/packages/ui/utils/parser.ts`);

const input = JSON.parse(await Bun.file(process.argv[2]).text());
const markdown: string = input.markdown ?? "";
const blocks = parseMarkdownToBlocks(markdown);
const lineAt = (offset: number) => markdown.slice(0, offset).split("\n").length;

const annotations: any[] = (input.annotations ?? []).map((a: any, n: number) => {
  const base = {
    id: `herdr-${n}`,
    type: a.type,
    text: a.text ?? "",
    originalText: a.originalText ?? "",
    createdA: n + 1,
    ...(a.isQuickLabel ? { isQuickLabel: true, ...(a.quickLabelTip ? { quickLabelTip: a.quickLabelTip } : {}) } : {}),
    ...(a.images?.length ? { images: a.images.map((i: any) => ({ path: i.path, name: i.name })) } : {}),
  };
  if (a.type === "GLOBAL_COMMENT") return { ...base, blockId: "", startOffset: 0, endOffset: 0 };
  const line = lineAt(a.start ?? 0);
  const block = blocks.filter((b: any) => b.startLine <= line).at(-1) ?? blocks[0];
  const at = Math.max(0, block?.content.indexOf(base.originalText) ?? 0);
  return { ...base, blockId: block?.id ?? "", startOffset: at, endOffset: at + base.originalText.length };
});

const { buildQuestionAnswerAnnotation } = await import(`${SRC}/packages/core/question-block.ts`);
for (const [n, { line, answer }] of (input.answers ?? []).entries()) {
  const block = blocks.filter((b: any) => b.startLine <= line).at(-1) ?? blocks[0];
  annotations.push({ ...buildQuestionAnswerAnnotation(block?.id ?? "", answer, annotations.length + n + 1), type: "COMMENT" });
}
const images = (input.images ?? []).map((i: any) => ({ path: i.path, name: i.name }));
let feedback = exportAnnotations(blocks, annotations, images, input.title, input.subject);
if (input.edit) {
  const e = input.edit,
    edits = await import(`${SRC}/packages/shared/direct-edits.ts`);
  const name = (e.path ?? "plan.md").split("/").at(-1);
  feedback = e.path
    ? edits.composeFeedbackWithEditSections(
        feedback,
        "",
        edits.buildSavedFileChangesSection([{ path: e.path, basename: name, beforeText: e.base, afterText: e.text }]),
      )
    : edits.composeFeedbackWithDirectEdits(feedback, edits.buildDirectEditsSection(e.base, e.text, false));
}
process.stdout.write(JSON.stringify({ feedback, annotations }));
