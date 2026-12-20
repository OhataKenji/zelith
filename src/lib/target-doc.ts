// Only these constants can become elements. All other output is Svelte text.
const blocks = ["p", "ul", "ol", "li", "pre", "h1", "h2", "h3", "h4", "h5", "h6", "table"] as const;
const tags = [
  ...blocks,
  "code",
  "var",
  "b",
  "strong",
  "em",
  "i",
  "sup",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
] as const;
type Element = { tag: (typeof tags)[number]; children: DocNode[] };
export type DocNode =
  | string
  | Element
  | { tag: "br" }
  | { tag: "aside"; title: string; children: DocNode[] };

const entities: Record<string, string> = {
  lt: "<",
  gt: ">",
  amp: "&",
  quot: '"',
  apos: "'",
  "#39": "'",
  nbsp: "\u00a0",
};

function decode(text: string) {
  return text.replace(/&(lt|gt|amp|quot|apos|#39|nbsp);/g, (_, name: string) => entities[name]!);
}

// In HTML code and hidden elements, only HTML can close the current element.
const html = /<!--.*?(?:-->|(?![\s\S]))|<(?<closing>\/?)(?<name>[a-z][\w-]*)(?:\s[^<>]*)?\/?>/gis;
const fence = /^[ \t]*(?<fence>`{3,}|~{3,})(?![`~])[^\n]*\n(?<block>.*?)^[ \t]*\k<fence>[ \t]*\r?$/;
const myst =
  /^[ \t]*(?<delimiter>:{3,}|`{3,}|~{3,})\{(?:(?<directive>note|tip|important|warning|caution|danger|hint|attention|error|seealso)|(?<change>versionadded|versionchanged|deprecated))\}(?:[ \t]+(?<version>[^\s]+))?[ \t]*\r?\n(?<content>.*?)^[ \t]*\k<delimiter>[ \t]*\r?$/;
const rst =
  /^(?<indent>[ \t]*)\.\.[ \t]+(?<notice>note|tip|important|warning|caution|danger|hint|attention|error)::(?=[ \t]|$)(?<first>[^\r\n]*)(?<rest>(?:\r?\n(?:[ \t]*$|\k<indent>[ \t]+[^\r\n]*))*)/;

function dedent(text: string) {
  const lines = text.split(/\r?\n/);
  let margin = Infinity;
  for (const line of lines) {
    if (line.trim()) margin = Math.min(margin, line.search(/\S/));
  }
  return lines
    .map((line) => line.slice(margin))
    .join("\n")
    .trim();
}

// A code span may wrap, but must not swallow the next paragraph or list item.
const inline =
  /(?:\{(?:obj|flag|type|any|rule)\})?(?<!`)(?<ticks>`{1,2})(?!`)(?<code>(?:[^`\n]|\n(?![ \t]*(?:$|[-+*]\s|\d+[.)]\s)))+)\k<ticks>(?!`)/;
const item = /(?:^|\r?\n)(?:[ \t]*\r?\n)?[ \t]*(?<bullet>[-+*]|\d+[.)])[ \t]+(?=\S)/;
const boundary = /(?<end>\r?\n[ \t]*\r?\n|\r?\n(?=:::|<(?:p|ul|ol|pre|h[1-6]|table)\b))/;
// Keep Bazel globs and names like __pkg__ literal. Skip code when finding the closing mark.
const emphasis =
  /(?<![\w*_])(?<mark>\*{1,3}|_)(?![\s*_/.])(?<label>(?:[^`\n]|`[^`\n]+`)+?)(?<!\s)\k<mark>(?![\w*_])/;
const tokens = new RegExp(
  [html, myst, rst, fence, inline, item, emphasis, boundary].map((r) => r.source).join("|"),
  "gims",
);

export function targetDoc(source: string): DocNode[] {
  return parse(source, 32);
}

function parse(source: string, depth: number): DocNode[] {
  const body: DocNode[] = [];
  const stack: Element[] = [];
  let hidden = "";
  let offset = 0;
  let markdownList: "ul" | "ol" | undefined;

  function push(node: DocNode) {
    (stack.at(-1)?.children ?? body).push(node);
  }

  function append(text: string) {
    if (!text || hidden) return;
    push(decode(text));
  }

  function close(tag: Element["tag"]) {
    // An inner list must not close its parent item.
    const index = stack.findLastIndex(
      (el) => el.tag === tag || (tag === "li" && (el.tag === "ul" || el.tag === "ol")),
    );
    if (stack[index]?.tag === tag) stack.length = index;
  }

  function open(tag: Element["tag"], selfClosing = false) {
    if (blocks.some((block) => block === tag)) close("p");
    if (tag === "li") close("li");
    // Bound recursion in the rendering snippet for deeply nested input.
    if (stack.length >= depth) return;
    const element: Element = { tag, children: [] };
    push(element);
    if (!selfClosing) stack.push(element);
  }

  function skip(raw: string, key: string, closing: string) {
    if (hidden) {
      if (closing && key === hidden) hidden = "";
      return true;
    }
    if (key === "a" || key === "img") return true;
    if (!["script", "style", "iframe", "svg", "math"].includes(key)) return false;
    if (!closing && !raw.endsWith("/>")) hidden = key;
    return true;
  }

  function htmlTag(raw: string, key: string, closing: string) {
    if (skip(raw, key, closing)) return;
    if (key === "br") {
      if (!closing) push({ tag: "br" });
      return;
    }
    const tag = tags.find((candidate) => candidate === key);
    if (!tag) return append(raw);
    if (closing) return close(tag);
    open(tag, raw.endsWith("/>"));
  }

  function setList(next?: "ul" | "ol") {
    if (markdownList === next) return;
    if (markdownList) close(markdownList);
    if (next) open(next);
    markdownList = next;
  }

  function emphasize(raw: string, mark: string, label: string) {
    const both = mark === "***";
    const remaining = depth - stack.length - (both ? 2 : 1);
    if (remaining < 0) return append(raw);
    const children = parse(label, remaining);
    if (both) return push({ tag: "strong", children: [{ tag: "em", children }] });
    push({ tag: mark.length === 2 ? "strong" : "em", children });
  }

  function admonition(raw: string, groups: Record<string, string>) {
    const { directive, notice, change, version, content, first, rest } = groups;
    const remaining = depth - stack.length - 1;
    if (remaining < 0 || Boolean(change) !== Boolean(version)) return append(raw);
    const text =
      content !== undefined
        ? dedent(content)
        : [first.trim(), dedent(rest)].filter(Boolean).join("\n");
    if (!text && !version) return append(raw);
    const kind = (directive ?? notice ?? change).toLowerCase();
    const labels: Record<string, string> = {
      seealso: "See also",
      versionadded: "Added in",
      versionchanged: "Changed in",
      deprecated: "Deprecated since",
    };
    const title = version ? `${labels[kind]} ${version}` : (labels[kind] ?? kind);
    push({ tag: "aside", title, children: parse(text, remaining) });
  }

  function markdown(raw: string, groups: Record<string, string>) {
    const { code, block, bullet, end, mark, label } = groups;
    if (mark) return emphasize(raw, mark, label);
    if (code !== undefined) {
      return push({ tag: "code", children: [decode(code.replace(/\r?\n/g, " "))] });
    }
    if (bullet) {
      setList(/^\d/.test(bullet) ? "ol" : "ul");
      return open("li");
    }

    // A blank line or fenced block ends the current Markdown list.
    setList();
    if (end) return append(raw);
    close("p");
    if (groups.content !== undefined || groups.notice) {
      return admonition(raw, groups);
    }
    push({ tag: "pre", children: [{ tag: "code", children: [block] }] });
  }

  while (offset < source.length) {
    const literal = hidden || stack.some(({ tag }) => tag === "code" || tag === "pre");
    const lexer = literal ? html : tokens;
    lexer.lastIndex = offset;
    const match = lexer.exec(source);
    if (!match) break;
    append(source.slice(offset, match.index));
    offset = lexer.lastIndex;
    const { name, closing } = match.groups!;
    if (name) htmlTag(match[0], name.toLowerCase(), closing);
    else if (!match[0].startsWith("<!--")) markdown(match[0], match.groups!);
  }
  append(source.slice(offset));
  return body;
}
