import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { php } from '@codemirror/lang-php';
import { python } from '@codemirror/lang-python';
import { rust } from '@codemirror/lang-rust';
import { sql } from '@codemirror/lang-sql';
import { xml } from '@codemirror/lang-xml';
import { yaml } from '@codemirror/lang-yaml';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import {
  RangeSetBuilder,
  StateEffect,
  StateField,
  type Extension,
} from '@codemirror/state';
import {
  Decoration,
  EditorView,
  gutter,
  GutterMarker,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import type { BlameLineInfo, DiffHunk, MergeHunk } from '../../../shared/protocol';

export interface DiffDecorationPayload {
  hunks: DiffHunk[];
  side: 'left' | 'right';
  activeHunkIndex: number;
}

export interface FoldRangeSpec {
  id: string;
  start: number;
  end: number;
  lineCount: number;
}

export interface FoldEffectPayload {
  regions: FoldRangeSpec[];
  onExpand: (id: string) => void;
}

export const setDiffDecorationsEffect = StateEffect.define<DiffDecorationPayload>();
export const setFoldRegionsEffect = StateEffect.define<FoldEffectPayload>();

export interface MergeDecorationPayload {
  hunks: MergeHunk[];
  pane: 'left' | 'center' | 'right';
  activeHunkIndex: number;
}

export const setMergeDecorationsEffect = StateEffect.define<MergeDecorationPayload>();

class UnchangedFoldWidget extends WidgetType {
  constructor(
    private readonly regionId: string,
    private readonly lineCount: number,
    private readonly onExpand: (id: string) => void,
  ) {
    super();
  }

  eq(other: UnchangedFoldWidget): boolean {
    return this.regionId === other.regionId && this.lineCount === other.lineCount;
  }

  toDOM(): HTMLElement {
    const bar = document.createElement('div');
    bar.className = 'cm-diff-fold-bar';
    bar.textContent = `⋯  ${this.lineCount} unchanged lines (click to expand)  ⋯`;
    bar.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.onExpand(this.regionId);
    });
    return bar;
  }

  ignoreEvent(): boolean {
    return false;
  }
}

function buildFoldDecorations(
  doc: { lines: number; line: (n: number) => { from: number; to: number } },
  payload: FoldEffectPayload,
): DecorationSet {
  const sorted = [...payload.regions].sort((a, b) => a.start - b.start);
  const builder = new RangeSetBuilder<Decoration>();

  for (const r of sorted) {
    const firstLine = r.start + 1;
    const lastLine = r.end;
    if (firstLine < 1 || lastLine > doc.lines || firstLine > lastLine) {
      continue;
    }
    const from = doc.line(firstLine).from;
    const to = doc.line(lastLine).to;
    builder.add(
      from,
      to,
      Decoration.replace({
        widget: new UnchangedFoldWidget(r.id, r.lineCount, payload.onExpand),
        block: true,
      }),
    );
  }
  return builder.finish();
}

export const foldUnchangedField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setFoldRegionsEffect)) {
        next = buildFoldDecorations(tr.state.doc, effect.value);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function buildDecorations(
  doc: { lines: number; line: (n: number) => { from: number; to: number; length: number } },
  payload: DiffDecorationPayload,
): DecorationSet {
  const { hunks, side, activeHunkIndex } = payload;

  interface MarkEntry {
    from: number;
    to: number;
    deco: Decoration;
    priority: number;
  }
  const entries: MarkEntry[] = [];

  for (let idx = 0; idx < hunks.length; idx++) {
    const hunk = hunks[idx];
    const start = side === 'left' ? hunk.leftStart : hunk.rightStart;
    const end = side === 'left' ? hunk.leftEnd : hunk.rightEnd;
    const isActive = idx === activeHunkIndex;

    const lineClass =
      hunk.kind === 'insert'
        ? 'cm-diff-insert'
        : hunk.kind === 'delete'
          ? 'cm-diff-delete'
          : 'cm-diff-modify';

    for (let l = start; l < end; l++) {
      const lineNum = l + 1;
      if (lineNum < 1 || lineNum > doc.lines) {
        continue;
      }
      const line = doc.line(lineNum);
      const cls = isActive && l === start ? `${lineClass} cm-diff-active-top` : lineClass;
      entries.push({
        from: line.from,
        to: line.from,
        deco: Decoration.line({ class: cls }),
        priority: 0,
      });
    }

    const spans = side === 'left' ? hunk.leftWordSpans : hunk.rightWordSpans;
    const wordClass =
      hunk.kind === 'insert'
        ? 'cm-diff-word-insert'
        : hunk.kind === 'delete'
          ? 'cm-diff-word-delete'
          : 'cm-diff-word-modify';

    for (const span of spans) {
      const lineNum = span.line + 1;
      if (lineNum < 1 || lineNum > doc.lines) {
        continue;
      }
      const line = doc.line(lineNum);
      const from = line.from + Math.max(0, Math.min(span.startCol, line.length));
      const to = line.from + Math.max(0, Math.min(span.endCol, line.length));
      if (to > from) {
        entries.push({
          from,
          to,
          deco: Decoration.mark({ class: wordClass }),
          priority: 1,
        });
      }
    }
  }

  entries.sort((a, b) => a.from - b.from || a.priority - b.priority || a.to - b.to);

  const builder = new RangeSetBuilder<Decoration>();
  for (const e of entries) {
    builder.add(e.from, e.to, e.deco);
  }
  return builder.finish();
}

export const diffDecorationsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setDiffDecorationsEffect)) {
        next = buildDecorations(tr.state.doc, effect.value);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

function buildMergeDecorations(
  doc: { lines: number; line: (n: number) => { from: number } },
  payload: MergeDecorationPayload,
): DecorationSet {
  const { hunks, pane, activeHunkIndex } = payload;
  const entries: Array<{ from: number; cls: string }> = [];

  for (let idx = 0; idx < hunks.length; idx++) {
    const h = hunks[idx];
    const start = pane === 'left' ? h.leftStart : pane === 'right' ? h.rightStart : h.resultStart;
    const end = pane === 'left' ? h.leftEnd : pane === 'right' ? h.rightEnd : h.resultEnd;
    const isActive = idx === activeHunkIndex;

    let baseCls: string;
    if (pane === 'left') {
      if (h.leftState !== 'pending') {
        baseCls = 'cm-merge-resolved';
      } else {
        baseCls = h.kind === 'conflict' ? 'cm-merge-conflict' : 'cm-merge-left';
      }
    } else if (pane === 'right') {
      if (h.rightState !== 'pending') {
        baseCls = 'cm-merge-resolved';
      } else {
        baseCls = h.kind === 'conflict' ? 'cm-merge-conflict' : 'cm-merge-right';
      }
    } else {
      const bothHandled = h.leftState !== 'pending' && h.rightState !== 'pending';
      const conflictPending =
        h.kind === 'conflict' && h.leftState === 'pending' && h.rightState === 'pending';
      if (conflictPending) {
        baseCls = 'cm-merge-conflict';
      } else if (bothHandled || h.leftState === 'applied' || h.rightState === 'applied') {
        baseCls = 'cm-merge-resolved';
      } else if (h.kind === 'left') {
        baseCls = 'cm-merge-left';
      } else if (h.kind === 'right') {
        baseCls = 'cm-merge-right';
      } else {
        baseCls = 'cm-merge-both';
      }
    }

    for (let l = start; l < end; l++) {
      const lineNum = l + 1;
      if (lineNum < 1 || lineNum > doc.lines) {
        continue;
      }
      const line = doc.line(lineNum);
      entries.push({
        from: line.from,
        cls: isActive && l === start ? `${baseCls} cm-diff-active-top` : baseCls,
      });
    }
  }

  entries.sort((a, b) => a.from - b.from);
  const builder = new RangeSetBuilder<Decoration>();
  let lastFrom = -1;
  for (const e of entries) {
    if (e.from === lastFrom) {
      continue;
    }
    lastFrom = e.from;
    builder.add(e.from, e.from, Decoration.line({ class: e.cls }));
  }
  return builder.finish();
}

export const mergeDecorationsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, tr) {
    let next = decorations.map(tr.changes);
    for (const effect of tr.effects) {
      if (effect.is(setMergeDecorationsEffect)) {
        next = buildMergeDecorations(tr.state.doc, effect.value);
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

class BlameGutterMarker extends GutterMarker {
  constructor(
    private readonly info: BlameLineInfo | null,
    private readonly continuation: boolean,
    private readonly onClickCommit?: (hash: string) => void,
  ) {
    super();
  }

  eq(other: BlameGutterMarker): boolean {
    return (
      this.info?.hash === other.info?.hash &&
      this.info?.line === other.info?.line &&
      this.continuation === other.continuation
    );
  }

  toDOM(): HTMLElement {
    const el = document.createElement('div');
    if (!this.info) {
      el.className = 'cm-blame-cell empty';
      return el;
    }
    el.className = `cm-blame-cell heat-${this.info.heat}${this.info.uncommitted ? ' uncommitted' : ''}${this.continuation ? ' cont' : ''}`;
    el.title = `${this.info.shortHash} · ${this.info.author} · ${this.info.dateShort}\n${this.info.summary}${this.info.uncommitted ? '' : '\nClick to inspect commit in Git Log'}`;

    if (!this.continuation) {
      const dateSpan = document.createElement('span');
      dateSpan.className = 'cm-blame-date';
      dateSpan.textContent = this.info.dateShort;

      const authorSpan = document.createElement('span');
      authorSpan.className = 'cm-blame-author';
      const firstToken = this.info.author.split(/\s+/)[0] ?? this.info.author;
      authorSpan.textContent = firstToken.length > 10 ? `${firstToken.slice(0, 9)}…` : firstToken;

      el.appendChild(dateSpan);
      el.appendChild(authorSpan);
    }

    if (!this.info.uncommitted && this.onClickCommit) {
      const hash = this.info.hash;
      const cb = this.onClickCommit;
      el.style.cursor = 'pointer';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        cb(hash);
      });
    }

    return el;
  }
}

export function createBlameGutter(
  lines: BlameLineInfo[],
  onClickCommit?: (hash: string) => void,
): Extension {
  const byLine = new Map<number, BlameLineInfo>();
  for (const item of lines) {
    byLine.set(item.line, item);
  }

  return gutter({
    class: 'cm-blame-gutter',
    lineMarker(view, block) {
      const lineNum = view.state.doc.lineAt(block.from).number;
      const info = byLine.get(lineNum) ?? null;
      const prevInfo = lineNum > 1 ? byLine.get(lineNum - 1) ?? null : null;
      const isContinuation = Boolean(info && prevInfo && prevInfo.hash === info.hash);
      return new BlameGutterMarker(info, isContinuation, onClickCommit);
    },
    initialSpacer() {
      return new BlameGutterMarker(
        {
          line: 1,
          hash: '0',
          shortHash: '0000000',
          author: 'AuthorName',
          dateIso: '',
          dateShort: '2026-12-11',
          summary: '',
          uncommitted: false,
          heat: 2,
        },
        false,
      );
    },
  });
}

// Theme-aware JetBrains Syntax Palette (responds instantaneously to Dark / Light theme)
export const jetbrainsHighlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.modifier, t.controlKeyword, t.moduleKeyword], color: 'var(--jb-syn-keyword)', fontWeight: '500' },
  { tag: [t.operator, t.punctuation], color: 'var(--jb-text-code)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--jb-syn-string)' },
  { tag: [t.number, t.integer, t.float], color: 'var(--jb-syn-number)' },
  { tag: [t.bool, t.null, t.atom], color: 'var(--jb-syn-keyword)', fontWeight: '500' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--jb-syn-comment)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--jb-syn-function)' },
  { tag: [t.typeName, t.className, t.namespace], color: 'var(--jb-syn-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--jb-syn-type)' },
  { tag: [t.variableName], color: 'var(--jb-text-code)' },
  { tag: [t.tagName], color: 'var(--jb-syn-tag)' },
  { tag: [t.regexp], color: 'var(--jb-syn-number)' },
  { tag: [t.heading], color: 'var(--jb-syn-function)', fontWeight: '600' },
  { tag: [t.strong], color: 'var(--jb-text)', fontWeight: '600' },
  { tag: [t.emphasis], color: 'var(--jb-text-code)', fontStyle: 'italic' },
  { tag: [t.monospace], color: 'var(--jb-syn-string)' },
  { tag: [t.link, t.url], color: 'var(--jb-syn-function)', textDecoration: 'underline' },
]);

export const jetbrainsEditorTheme: Extension = [
  EditorView.theme(
    {
      '&': {
        backgroundColor: 'var(--jb-canvas)',
        color: 'var(--jb-text-code)',
        fontFamily: 'var(--jb-font-mono)',
        fontSize: 'var(--jb-code-font-size)',
      },
      '.cm-scroller': {
        fontFamily: 'var(--jb-font-mono)',
        lineHeight: '1.58',
        fontVariantLigatures: 'contextual',
        fontFeatureSettings: '"liga" 1, "calt" 1',
      },
      '.cm-content': {
        fontFamily: 'var(--jb-font-mono)',
        caretColor: 'var(--jb-text)',
        padding: '4px 0',
      },
      '.cm-gutters': {
        fontFamily: 'var(--jb-font-mono)',
        backgroundColor: 'var(--jb-canvas)',
        color: 'var(--jb-cm-gutter-text)',
        borderRight: '1px solid var(--jb-cm-gutter-border)',
      },
      '.cm-activeLineGutter': {
        backgroundColor: 'var(--jb-cm-active-line)',
        color: 'var(--jb-text-muted)',
      },
      '.cm-cursor, .cm-dropCursor': {
        borderLeftColor: 'var(--jb-text)',
        borderLeftWidth: '1.5px',
      },
      '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: 'var(--jb-cm-selection)',
      },
      '.cm-activeLine': {
        backgroundColor: 'var(--jb-cm-active-line)',
      },
      '.cm-panels': {
        backgroundColor: 'var(--jb-chrome)',
        color: 'var(--jb-text)',
      },
      '.cm-panels.cm-panels-top': {
        borderBottom: '1px solid var(--jb-border)',
      },
      '.cm-searchMatch': {
        backgroundColor: 'rgba(213, 183, 120, 0.28)',
        outline: '1px solid rgba(213, 183, 120, 0.6)',
      },
    },
    { dark: true },
  ),
  syntaxHighlighting(jetbrainsHighlightStyle),
];

export function languageExtensionForPath(filePath: string): Extension {
  const lower = filePath.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.')) : '';
  switch (ext) {
    case '.ts':
      return javascript({ typescript: true });
    case '.tsx':
      return javascript({ typescript: true, jsx: true });
    case '.jsx':
      return javascript({ jsx: true });
    case '.js':
    case '.mjs':
    case '.cjs':
      return javascript();
    case '.php':
    case '.phtml':
      return php();
    case '.html':
    case '.htm':
    case '.vue':
    case '.svelte':
      return html();
    case '.css':
    case '.scss':
    case '.less':
      return css();
    case '.json':
    case '.jsonc':
      return json();
    case '.md':
    case '.mdx':
      return markdown();
    case '.py':
      return python();
    case '.rs':
      return rust();
    case '.sql':
      return sql();
    case '.xml':
    case '.svg':
      return xml();
    case '.yaml':
    case '.yml':
      return yaml();
    default:
      return [];
  }
}
