#!/usr/bin/env bun
// The `:::question` blocks of a Markdown document as Plannotator reads them, so Herdr draws the same forms the browser
// does. Argument: a file holding the Markdown. Prints JSON [{ blockId, line, kind, prompt, context, choices, key, recommendation }].

const SRC = process.env.PLANNOTATOR_SRC ?? `${process.env.HOME}/.claude/plugins/marketplaces/plannotator`;
const { parseMarkdownToBlocks } = await import(`${SRC}/packages/ui/utils/parser.ts`);
const { indexQuestionBlocks } = await import(`${SRC}/packages/core/question-block.ts`);

const markdown = await Bun.file(process.argv[2]).text();
process.stdout.write(
  JSON.stringify(
    indexQuestionBlocks(parseMarkdownToBlocks(markdown)).map((q: any) => ({
      blockId: q.blockId,
      line: q.line,
      kind: q.question.kind,
      prompt: q.question.prompt,
      context: q.question.context ?? "",
      key: q.question.key,
      recommendation: q.question.recommendation ?? null,
      choices: q.question.choices.map((c: any) => ({
        label: c.label,
        description: c.description ?? null,
        settled: Boolean(c.settled),
        recommended: Boolean(c.recommended),
      })),
    })),
  ),
);
