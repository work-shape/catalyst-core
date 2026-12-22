// A fence whose text begins with a blank line becomes `<pre><code>` whose text begins with a
// line break. Passing the tree through the HTML parser drops that line break, as HTML does
// right after `<pre>`, though in Markdown it is part of the text. The first plugin notes which
// blocks begin with one before the parser runs, the second puts back what went missing.

/** The part of a hast node these plugins read and write. */
interface CodeNode {
  type: string;
  tagName?: string;
  value?: string;
  children?: CodeNode[];
  position?: { start?: { offset?: number } };
}

/** Per Markdown text: where in it the code blocks start whose text begins with a line break. */
const leadingBreaks = new WeakMap<object, Set<number>>();

/** Runs before the HTML parser: notes the code blocks whose text begins with a line break. */
export function noteCodeLeadingBreaks() {
  return (tree: CodeNode, file?: object) => {
    if (!file) {
      return;
    }
    const starts = new Set<number>();
    eachCodeBlock(tree, (start, code) => {
      if (code.children?.[0]?.value?.startsWith("\n")) {
        starts.add(start);
      }
    });
    leadingBreaks.set(file, starts);
  };
}

/** Runs after sanitizing: gives each noted code block back the line break it began with. */
export function restoreCodeLeadingBreaks() {
  return (tree: CodeNode, file?: object) => {
    const starts = file ? leadingBreaks.get(file) : undefined;
    if (!starts?.size) {
      return;
    }
    eachCodeBlock(tree, (start, code) => {
      if (!starts.has(start)) {
        return;
      }
      const first = code.children?.[0];
      if (first?.type === "text") {
        if (!first.value?.startsWith("\n")) {
          first.value = `\n${first.value ?? ""}`;
        }
      } else {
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
