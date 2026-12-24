import { styleText } from "node:util";

type Style = Parameters<typeof styleText>[0];

// Plain when piped or NO_COLOR is set, so scripts and tests see the same text.
const useColor =
  Boolean(process.stdout.isTTY) && process.env.NO_COLOR === undefined;

const paint = (style: Style) => (s: string) =>
  useColor ? styleText(style, s) : s;

export const bold = paint("bold");
export const dim = paint("dim");
export const green = paint("green");
export const yellow = paint("yellow");
export const red = paint("red");
export const cyan = paint("cyan");

/** One line that names the step a command is at. */
export const step = (name: string, detail: string) =>
  console.log(`\n${cyan("›")} ${bold(name)} ${dim(detail)}`);
