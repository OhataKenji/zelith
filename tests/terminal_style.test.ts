import { test } from "node:test";
import assert from "node:assert/strict";
import { TERMINAL_THEME } from "../src/lib/terminal_style.ts";

// WCAG relative luminance.
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const linear = channels.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// These text contrast thresholds exclude the palette's two black entries.
const NORMAL = ["red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
const BRIGHT = [
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

test("ANSI colors stay readable as text on the terminal background", () => {
  for (const name of NORMAL) {
    const ratio = contrast(TERMINAL_THEME[name], TERMINAL_THEME.background);
    assert.ok(ratio >= 4.5, `${name} ${TERMINAL_THEME[name]} is ${ratio.toFixed(2)}:1`);
  }
  // Brights carry emphasis, not body text; the floor keeps them off pastel.
  for (const name of BRIGHT) {
    const ratio = contrast(TERMINAL_THEME[name], TERMINAL_THEME.background);
    assert.ok(ratio >= 3.5, `${name} ${TERMINAL_THEME[name]} is ${ratio.toFixed(2)}:1`);
  }
});

test("the terminal foreground meets the normal text contrast floor", () => {
  const ratio = contrast(TERMINAL_THEME.foreground, TERMINAL_THEME.background);
  assert.ok(ratio >= 4.5, `Default terminal foreground is ${ratio.toFixed(2)}:1`);
});
