function deleteLastCodePoint(input: string): string {
  // A supplementary code point occupies two UTF-16 code units.
  const pair = (input.codePointAt(input.length - 2) ?? 0) > 0xffff;
  return input.slice(0, pair ? -2 : -1);
}

/** Echoes terminal input without inventing output from a target. */
export function interpretConsoleInput(
  input: string,
  text: string,
): { input: string; output: string; exitCode: number | null } {
  let output = "";
  for (const ch of text) {
    switch (ch) {
      case "\x03":
      case "\x04":
        return {
          input,
          output: output + "^" + (ch === "\x03" ? "C" : "D") + "\r\n",
          exitCode: 130,
        };
      case "\r":
      case "\n":
        return { input, output: output + "\r\n", exitCode: 0 };
      case "\x7f":
        input = deleteLastCodePoint(input);
        output += "\b \b";
        break;
      default:
        input += ch;
        output += ch;
    }
  }
  return { input, output, exitCode: null };
}
