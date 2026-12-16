// Only these constants can become elements. All other output is Svelte text.
const tags = [
  "code",
  "pre",
  "var",
  "b",
  "strong",
  "em",
  "i",
  "sup",
  "p",
  "ul",
  "ol",
  "li",
] as const;
type Element = { tag: (typeof tags)[number]; children: DocNode[] };
export type DocNode = string | Element | { tag: "br" };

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

export function attributeDoc(source: string): DocNode[] {
  const body: DocNode[] = [];
  const stack: Element[] = [];
  let hidden = "";
  let offset = 0;

  function append(text: string) {
    if (!text || hidden) return;
    const value = decode(text);
    (stack.at(-1)?.children ?? body).push(value);
  }

  function inlineCode(raw: string, code: string) {
    if (stack.some(({ tag }) => tag === "code" || tag === "pre")) return append(raw);
    const value = decode(code);
    (stack.at(-1)?.children ?? body).push({ tag: "code", children: [value] });
  }

  function close(tag: Element["tag"]) {
    // An inner list must not close its parent item.
    const index = stack.findLastIndex(
      (el) => el.tag === tag || (tag === "li" && (el.tag === "ul" || el.tag === "ol")),
    );
    if (stack[index]?.tag === tag) stack.length = index;
  }

  function format(raw: string, key: string, closing: string) {
    const tag = tags.find((candidate) => candidate === key);
    if (!tag) return append(raw);
    const block = ["p", "ul", "ol", "li", "pre"].includes(tag);
    if (closing) return close(tag);
    if (block) close("p");
    if (tag === "li") close("li");
    // Bound recursion in the rendering snippet for deeply nested input.
    if (stack.length >= 32) return;
    const element: Element = { tag, children: [] };
    (stack.at(-1)?.children ?? body).push(element);
    if (!raw.endsWith("/>")) stack.push(element);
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

  function consume([raw, closing, name, code]: RegExpMatchArray) {
    if (raw.startsWith("<!--")) return;
    const key = name?.toLowerCase();
    if (skip(raw, key, closing)) return;
    if (code !== undefined) return inlineCode(raw, code);
    if (key === "br") {
      if (closing) return;
      (stack.at(-1)?.children ?? body).push({ tag: "br" });
      return;
    }
    format(raw, key, closing);
  }

  // Recognize a small documentation syntax. Never reparse decoded text as markup.
  const tokens = /<!--.*?(?:-->|$)|<([/]?)([a-z][\w-]*)(?:\s[^<>]*)?\/?>|`([^`\n]+)`/gis;
  for (const match of source.matchAll(tokens)) {
    append(source.slice(offset, match.index));
    consume(match);
    offset = match.index + match[0].length;
  }
  append(source.slice(offset));
  return body;
}
