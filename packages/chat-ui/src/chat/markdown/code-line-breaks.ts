// A fence whose text begins with a blank line becomes `<pre><code>` whose text begins with a
// line break. hast-util-raw 9.2 drops that line break when it passes the tree through the HTML
// parser, though a browser keeps it inside `<code>` and in Markdown it is part of the text. The
// first plugin notes the text of each block that begins with one before the parser runs, the
// second puts back the one line break that went missing.

/** The part of a hast node these plugins read and write. */
interface CodeNode {
  type: string;
  tagName?: string;
  value?: string;
  children?: CodeNode[];
  position?: { start?: { offset?: number } };
}

/**
 * Per Markdown text: where in it the code blocks start whose text begins with a line break,
 * each with the text it began with.
 */
const leadingBreaks = new WeakMap<object, Map<number, string>>();

/** Runs before the HTML parser: notes the code blocks whose text begins with a line break. */
export function noteCodeLeadingBreaks() {
  return (tree: CodeNode, file?: object) => {
    if (!file) {
      return;
    }
    const starts = new Map<number, string>();
    eachCodeBlock(tree, (start, code) => {
      const first = code.children?.[0];
      if (first?.type === "text" && first.value?.startsWith("\n")) {
        starts.set(start, first.value);
      }
    });
    leadingBreaks.set(file, starts);
  };
}

/**
 * Runs after sanitizing: gives each noted code block back the line break it began with, only
 * where exactly that one is missing, so a parser that keeps it is left alone.
 */
export function restoreCodeLeadingBreaks() {
  return (tree: CodeNode, file?: object) => {
    const starts = file ? leadingBreaks.get(file) : undefined;
    if (!starts?.size) {
      return;
    }
    eachCodeBlock(tree, (start, code) => {
      const before = starts.get(start);
      if (before === undefined) {
        return;
      }
      const first = code.children?.[0];
      if (first?.type === "text") {
        if (`\n${first.value ?? ""}` === before) {
          first.value = before;
        }
      } else if (before === "\n") {
        code.children = [{ type: "text", value: "\n" }, ...(code.children ?? [])];
      }
    });
  };
}

/** Each `code` that is the first element of a `pre`, with where the `pre` starts. */
function eachCodeBlock(node: CodeNode, visit: (start: number, code: CodeNode) => void): void {
  for (const child of node.children ?? []) {
    if (child.type !== "element") {
      continue;
    }
    if (child.tagName === "pre") {
      const code = child.children?.find((part) => part.type === "element");
      const start = child.position?.start?.offset;
      if (code?.tagName === "code" && start !== undefined) {
        visit(start, code);
        continue;
      }
    }
    eachCodeBlock(child, visit);
  }
}
