import { LanguageSupport } from '@codemirror/language';
import { highlightCode, tagHighlighter } from '@lezer/highlight';
import type { InlineSpan } from '../../shared/protocol';
import { jetbrainsHighlightStyle, languageExtensionForPath } from '../components/diff/cmExtensions';

const MAX_CHARS = 500_000;

export interface TokenStyle {
  color?: string;
  fontWeight?: string;
  fontStyle?: string;
  textDecoration?: string;
}

export interface Token {
  from: number;
  to: number;
  style: TokenStyle;
}

// The class names are only positions in this list, so the colors stay defined in one place
const specs = jetbrainsHighlightStyle.specs;
const highlighter = tagHighlighter(specs.map((s, i) => ({ tag: s.tag, class: String(i) })));
const styles: TokenStyle[] = specs.map(({ tag: _tag, ...style }) => style as TokenStyle);

/** Syntax colors for each line, or null when the language is unknown or the text too large */
export function highlightLines(text: string, path: string): Token[][] | null {
  const support = languageExtensionForPath(path);
  if (!(support instanceof LanguageSupport) || text.length > MAX_CHARS) {
    return null;
  }
  const lines: Token[][] = [[]];
  let column = 0;
  highlightCode(
    text,
    support.language.parser.parse(text),
    highlighter,
    (code, classes) => {
      if (classes) {
        lines[lines.length - 1].push({
          from: column,
          to: column + code.length,
          style: Object.assign({}, ...classes.split(' ').map((c) => styles[Number(c)])),
        });
      }
      column += code.length;
    },
    () => {
      lines.push([]);
      column = 0;
    },
  );
  return lines;
}

export interface LinePart {
  text: string;
  style?: TokenStyle;
  changed: boolean;
}

/** Cuts a line wherever its color or its changed state changes */
export function splitLine(text: string, tokens: Token[], spans: InlineSpan[]): LinePart[] {
  const cuts = new Set([0, text.length]);
  for (const { from, to } of [
    ...tokens,
    ...spans.map((s) => ({ from: s.startCol, to: s.endCol })),
  ]) {
    cuts.add(Math.min(from, text.length));
    cuts.add(Math.min(to, text.length));
  }
  const sorted = [...cuts].sort((a, b) => a - b);
  return sorted.slice(1).map((end, i) => {
    const start = sorted[i];
    return {
      text: text.slice(start, end),
      style: tokens.find((t) => t.from <= start && t.to >= end)?.style,
      changed: spans.some((s) => s.startCol <= start && s.endCol >= end),
    };
  });
}
