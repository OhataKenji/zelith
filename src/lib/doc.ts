const HTML_TAG = /<\/?[a-z][\w-]*(?:\s(?:[^<>"']|"[^"<>]*"|'[^'<>]*')*)?\s*\/?>/gi;
const BLOCK_TAGS = new Set([
  "p",
  "div",
  "section",
  "article",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "table",
  "thead",
  "tbody",
  "tr",
  "blockquote",
]);
const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  "#39": "'",
};

function decodeEntities(text: string): string {
  return text.replace(
    /&(amp|lt|gt|quot|apos|nbsp|#39);/g,
    (entity, name: string) => ENTITIES[name] ?? entity,
  );
}

function blockBoundary(name: string, closing: boolean): string | null {
  if (name === "br") return "\n";
  if (BLOCK_TAGS.has(name)) return "\n\n";
  if (name === "li") return closing ? "\n" : "";
  if (name === "pre") return "\n";
  return null;
}

function tableCellBoundary(name: string, closing: boolean): string | null {
  return name === "td" || name === "th" ? (closing ? "" : " ") : null;
}

function stripTag(tag: string): string {
  const name = /^<\/?([a-z][\w-]*)/i.exec(tag)?.[1].toLowerCase();
  if (!name) return "";
  const closing = tag.startsWith("</");
  return blockBoundary(name, closing) ?? tableCellBoundary(name, closing) ?? "";
}

function normalizeHtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/<\s*(script|style)(?:\s[^>]*)?>[\s\S]*?<\s*\/\s*\1\s*>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\s*\$\{[a-z][\w.#-]*(?:\s+[^}]*)?\}/gi, "")
    .replace(HTML_TAG, stripTag);
}

function normalizeWhitespace(text: string): string {
  return decodeEntities(text)
    .split("\n")
    .map((line) => line.replace(/[\t ]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Converts rule and attribute documentation to displayable plain text. */
export function formatDoc(text: string, attribute = false): { full: string; summary: string } {
  const full = normalizeWhitespace(normalizeHtml(text));
  if (!full) return { full, summary: full };
  const first = full.split("\n\n", 1)[0];
  if (attribute) return { full, summary: first.split(/(?<=[.!?])\s/u, 1)[0] };
  const summary =
    first === full && first.length > 280
      ? first
          .split(/(?<=[.!?])(?=\s)/u)
          .slice(0, 2)
          .join("")
      : first;
  return { full, summary };
}
