export interface SourcePart {
  text: string;
  color: string;
}

// Match strings before looking for comments or names inside them. Keep line
// endings in the tokens so copying a selection preserves the original source.
const TOKENS = new RegExp(
  [
    /(?<comment>#[^\r\n]*)/,
    /(?<string>[rR]?(?:"""(?:\\[\s\S]|(?!""")[^\\])*(?:"""|$)|'''(?:\\[\s\S]|(?!''')[^\\])*(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?))/,
    /(?<keyword>\b(?:load|for|in|if|else|and|or|not|True|False|None)\b)/,
    /(?<number>\b(?:0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+|\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)\b)/,
    /(?<call>\b[a-zA-Z_]\w*(?=\s*\())/,
    /(?<attribute>\b[a-zA-Z_]\w*(?=\s*=(?!=)))/,
  ]
    .map((pattern) => pattern.source)
    .join("|"),
  "gu",
);

export function highlightBuild(source: string): SourcePart[][] {
  const lines: SourcePart[][] = [];
  let line: SourcePart[] = [];
  function append(text: string, color: string) {
    for (const part of text.split(/(?<=\n)/u)) {
      if (!part) continue;
      line.push({ text: part, color });
      if (part.endsWith("\n")) {
        lines.push(line);
        line = [];
      }
    }
  }

  let offset = 0;
  for (const match of source.matchAll(TOKENS)) {
    append(source.slice(offset, match.index), "plain");
    const color = Object.entries(match.groups ?? {}).find(([, value]) => value !== undefined)?.[0];
    append(match[0], color ?? "plain");
    offset = match.index + match[0].length;
  }
  append(source.slice(offset), "plain");
  if (line.length) lines.push(line);
  return lines;
}
