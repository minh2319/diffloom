# DiffLoom — JetBrains-Style Git Diff & Commit Extension Design Spec

**Date:** 2026-12-11
**Status:** Draft for User Review
**Target Directory:** `the repository root`
**Target Platforms:** Antigravity IDE, VS Code, Cursor, Windsurf (`.vsix` extension, VS Code API `^1.85.0`)

---

## 1. Purpose & Success Criteria

### Intent
Build an open-source, lightweight VS Code / Antigravity IDE extension (**DiffLoom**) that brings the signature **JetBrains (WebStorm / PhpStorm)** Git status, Commit Tool Window, and Side-by-Side Diff Viewer directly inside VS Code-based IDEs.

### Success Criteria
- Installs cleanly via `.vsix` in **Antigravity IDE**, **VS Code**, **Cursor**, and **Windsurf** on macOS, Windows, and Linux with zero native toolchain dependencies.
- Delivers an unmistakably JetBrains-grade **Side-by-Side Diff Viewer**:
  - Real-time curved SVG connector ribbons linking left (`HEAD`) and right (`Working Tree`) change blocks at 60fps during scrolling and editing.
  - Line-level and word-level intra-line diff highlighting styled after JetBrains New UI (Dark).
  - Editable right-hand pane with syntax highlighting, undo/redo, dirty indicator, `Cmd+S` save-to-disk, and one-click **Open in Editor** jump to the exact line in the host IDE.
  - Inline hunk revert (`>>`) directly in the center SVG bridge gutter (undoable via `Cmd+Z`).
- Delivers a **JetBrains-style Commit Tool Window** with unified `Changes` + `Unversioned Files` tree, tri-state checkboxes backed by Git's staging index, and Commit / Amend workflow.
- Separates the Webview UI from the Extension Host via a clean `GitBridge` interface so the UI remains portable (and testable standalone in a browser or future desktop wrapper).

### Scope & Milestone Split

| Scope | Milestone 1 (MVP — First Implementation) | Milestone 2 (Follow-up) |
|---|---|---|
| **IDE Integration** | Activity Bar sidebar launcher / command (`DiffLoom: Open`), Editor title button for current file, singleton Webview panel (`retainContextWhenHidden: true`), "Open in Editor" at line, `.vsix` packaging | File system watcher auto-refresh (`vscode.workspace.createFileSystemWatcher` + `.git/HEAD` & `.git/index`), status bar changed-files counter |
| **Status & Commit** | Unified `Changes` + `Unversioned Files` tree/flat toggle, filter input, tri-state checkboxes (stage/unstage file & directory), Commit & Amend (`Cmd+Enter`) | Per-hunk stage/unstage checkbox synced with file tri-state |
| **Diff Viewer** | Side-by-Side Dual CodeMirror 6, real-time SVG Bezier connector bridge, line + word-level intra-line diff, syntax highlighting, anchor-synced scrolling, inline hunk revert (`>>`), live editing on right pane (`Cmd+S`), `F7`/`Shift+F7` navigation, Ignore Whitespace selector, Side-by-Side / Unified toggle | Collapsible unchanged regions (expand chunk / expand all), overview scrollbar markers |
| **Branch & Remote** | Current branch pill with `↑ahead ↓behind` indicators, Refresh | Switch / Create Branch popover, Fetch / Pull / Push + Commit and Push |
| **Out of Scope (v2+)** | Git Log branch graph, 3-Way Merge Conflict Resolver, Stash/Shelf UI, Git Blame gutter | Same |

> **Implementation note:** Protocol types and module boundaries below support all of v1 cleanly so Milestone 2 snaps in without refactoring Milestone 1. The first implementation plan covers **Milestone 1**.

---

## 2. System Architecture

```
┌──────────────────────────────────────────────────────────────────────┐
│              Webview UI — React 18 + TypeScript (src/webview/)       │
│  ┌──────────────────┐  ┌──────────────────┐  ┌────────────────────┐  │
│  │ TopToolbar       │  │ CommitSidebar    │  │ DiffWorkspace      │  │
│  │ - RepoSelector   │  │ - FilterBar      │  │ - DiffToolbar      │  │
│  │ - BranchPill     │  │ - ChangesTree    │  │ - Left CM6 (RO)    │  │
│  │ - Refresh/Open   │  │ - CommitBox      │  │ - SVG DiffBridge   │  │
│  └────────┬─────────┘  └────────┬─────────┘  │ - Right CM6 (RW)   │  │
│           └──────────┬──────────┘            └─────────┬──────────┘  │
│                      ▼                                 ▼             │
│            Zustand Store (repoStore)      GitBridge (postMessage)    │
└──────────────────────────────────┬───────────────────────────────────┘
                                   │ Typed RPC (src/shared/protocol.ts)
┌──────────────────────────────────▼───────────────────────────────────┐
│          Extension Host — Node.js + TypeScript (src/extension/)      │
│  ┌─────────────────┐  ┌──────────────────┐  ┌─────────────────────┐  │
│  │ DiffLoomPanel   │  │ git/             │  │ shared/             │  │
│  │ - WebviewPanel  │  │ - gitRunner.ts   │  │ - protocol.ts       │  │
│  │ - Strict CSP    │  │ - gitStatus.ts   │  │ - diffEngine.ts     │  │
│  │ - OpenInEditor  │  │ - gitOps.ts      │  │   (Pure TS, shared) │  │
│  └─────────────────┘  └──────────────────┘  └─────────────────────┘  │
└──────────────────────────────────────────────────────────────────────┘
```

### Build & Packaging Pipeline
- **Extension Host (`src/extension/extension.ts`):** Bundled to `dist/extension.js` (CommonJS, target Node 18+) using `esbuild` for instant cold-start.
- **Webview (`src/webview/main.tsx`):** Bundled to `dist/webview/` using `vite` with predictable asset filenames loaded via `webview.asWebviewUri()`.
- **VSIX Package:** Built via `@vscode/vsce package` producing `diffloom-<version>.vsix` ready for Antigravity IDE / VS Code / Cursor installation.

---

## 3. UI & Visual Specification (JetBrains New UI Dark)

### Palette & Typography
- **Surface hierarchy:** Window canvas `#1E1F22`, sidebars/toolbars `#2B2D30`, subtle dividers `#393B40`, popovers `#313335`, primary accent `#3574F0`.
- **Git status colors:** Modified `#548AF7`, Added/Untracked `#6AAB73`, Deleted `#868A91` (with strikethrough), Renamed `#C77DBB`.
- **Diff highlights (JetBrains New UI / Darcula):**
  - Inserted: line `rgba(73, 156, 84, 0.22)`, word `rgba(73, 156, 84, 0.48)`, SVG ribbon `rgba(73, 156, 84, 0.28)`.
  - Modified: line `rgba(53, 116, 240, 0.20)`, word `rgba(53, 116, 240, 0.48)`, SVG ribbon `rgba(53, 116, 240, 0.28)`.
  - Deleted: line `rgba(134, 138, 145, 0.22)`, word `rgba(134, 138, 145, 0.42)`, SVG ribbon `rgba(134, 138, 145, 0.25)`.
- **Typography:** Compact UI chrome at 12–13px (`-apple-system, BlinkMacSystemFont, Inter, sans-serif`); code editors at 13px / 1.5 line-height (`JetBrains Mono, SF Mono, Menlo, Consolas, monospace`).

### Layout Regions
1. **Top Toolbar (38px):**
   - Left: Workspace Repo selector (auto-detects Git roots in workspace folders; supports multi-repo workspaces) + current branch pill with `↑ahead ↓behind` badge (amber pill on detached HEAD).
   - Right: Refresh (`Cmd+R`), Open current file in host editor; *(M2: Fetch / Pull / Push & Switch/Create Branch popover)*.
2. **Left Pane — Commit Tool Window (resizable 240–480px, default 300px):**
   - Header: Filter input, Tree/Flat toggle, Expand All / Collapse All buttons, total changed file count.
   - Unified Tree:
     - `Changes (N)` — modified, added, deleted, renamed tracked files.
     - `Unversioned Files (M)` — untracked files.
     - Tri-state checkboxes on groups, compacted directories (e.g., `src/components`), and files. Checking runs `git add`; unchecking runs `git restore --staged`. Partially staged files render indeterminate (`—`).
   - Footer Commit Box: Multi-line commit message textarea, `Amend` checkbox (pre-fills last commit message when toggled on), `Commit` button (`Cmd+Enter`), inline status/error banner.
3. **Right Pane — JetBrains Diff Viewer:**
   - Diff Header (36px): File path + status pill, `Shift+F7` / `F7` (previous/next hunk) with `current / total` counter, Side-by-Side / Unified toggle, Ignore Whitespace dropdown (`None`, `Trim`, `Ignore All`), Save status (`• Unsaved` / `Saved`, `Cmd+S`), Open in Editor button, Revert File button (with confirmation).
   - Diff Viewport:
     - **Side-by-Side mode:** Left CodeMirror 6 (read-only `HEAD`) | **44px SVG Diff Bridge** | Right CodeMirror 6 (editable `Working Tree`).
     - **Unified mode:** Single unified diff view with line + word highlights (switching back to Side-by-Side preserves unsaved edits).

---

## 4. Core Technical Design

### 4.1 Shared Protocol (`src/shared/protocol.ts`)
All communication between Webview and Extension Host uses strongly typed request/response RPC messages (`{ id, type, payload }` → `{ id, ok, data | error }`) plus one-way host events (`repoFocusFile`).

Core DTOs:
- `RepoStatus`: `{ repoRoot, repoName, branch: BranchInfo, files: FileChange[] }`
- `FileChange`: `{ path, origPath?, indexStatus, worktreeStatus, stageState: "staged" | "unstaged" | "partial" | "untracked", displayStatus: "modified" | "added" | "deleted" | "renamed" | "untracked" }`
- `DiffHunk`:
  - `id: number`
  - `kind: "insert" | "delete" | "modify"`
  - `leftStart: number`, `leftEnd: number` (0-based half-open line range `[start, end)`; `leftStart === leftEnd` marks the exact gap boundary for pure insertions)
  - `rightStart: number`, `rightEnd: number` (0-based half-open line range `[start, end)`; `rightStart === rightEnd` marks the exact gap boundary for pure deletions)
  - `leftWordSpans: InlineSpan[]`, `rightWordSpans: InlineSpan[]` (each `InlineSpan` carries 0-based `line` index plus UTF-16 `startCol` / `endCol` offsets matching CodeMirror 6 string indexing)
- `DiffDocument`:
  - `path: string`, `origPath?: string`, `kind: "text" | "binary"`, `leftContent: string`, `rightContent: string`, `leftSize: number`, `rightSize: number`, `hunks: DiffHunk[]`, `wordDiffSkipped: boolean`, `lineEnding: "\n" | "\r\n"`, `editable: boolean`

### 4.2 Extension Host Modules (`src/extension/`)

1. **`git/gitRunner.ts`**
   - Executes `git` directly via `child_process.execFile` (no shell interpolation), sets `GIT_TERMINAL_PROMPT=0` and `LC_ALL=C`, enforces `maxBuffer` (20MB) and structured `GitError { code, message, stderr }`.
   - Resolves repository roots via `git rev-parse --show-toplevel`.

2. **`git/gitStatus.ts`**
   - Runs `git status --porcelain=v2 --branch --untracked-files=all -z`.
   - Parses NUL-delimited records safely for filenames containing spaces, quotes, or Unicode characters.
   - Reads base file bytes via `git show HEAD:<origPath>` (returns empty buffer for untracked/newly added files or unborn `HEAD`) and working tree bytes via `fs.promises.readFile` after verifying canonical path containment inside `repoRoot`.

3. **`git/gitOps.ts`**
   - `stageFiles(repoRoot, paths)` → `git add -- <paths>`
   - `unstageFiles(repoRoot, paths)` → `git restore --staged -- <paths>` (falls back to `git rm --cached -- <paths>` when `HEAD` does not exist yet in an unborn repository)
   - `discardFile(repoRoot, path, isUntracked)` → `git checkout -- <path>` or `fs.promises.unlink` for untracked files (after path containment check)
   - `commit(repoRoot, message, amend)` → `git commit -m <message>` (or `--amend`)
   - `getLastCommitMessage(repoRoot)` → `git log -1 --pretty=%B`
   - `writeWorkingFile(repoRoot, path, content, lineEnding)` → restores original `\r\n` if needed and writes safely inside `repoRoot`.

4. **`src/shared/diffEngine.ts` (Pure TS — Shared by Extension Host & Webview)**
   - Zero Node.js or VS Code imports, directly unit-testable in Vitest and runnable directly inside the Webview for zero-latency live re-diffing on keystrokes.
   - Binary detection runs in `gitStatus.ts` on raw file bytes (`0x00` check in first 8KB) before decoding UTF-8, returning `kind: "binary"` when matched.
   - Large-file guard: > 1MB or > 20,000 lines → computes line diff only and sets `wordDiffSkipped: true`.
   - Normalizes `\r\n` to `\n` for diffing while recording original `lineEnding` for lossless saves.
   - Computes line diff using `diff` (`diffArrays` on normalized comparison keys for `none | trim | all` whitespace modes, preserving original text), collapses adjacent remove+add blocks into `modify` hunks, and runs word-level diff (`diffWordsWithSpace`) per `modify` hunk (when each side <= 40 lines) to emit exact per-line UTF-16 `InlineSpan[]`.

5. **`panel/DiffLoomPanel.ts` & `extension.ts`**
   - Registers:
     - Activity Bar container + quick-launch welcome/sidebar view (or one-click open button) + command `diffloom.open` ("DiffLoom: Open JetBrains-Style Git Diff").
     - Editor title action `diffloom.openCurrentFile` ("Open in DiffLoom") that focuses the active file immediately.
   - Strict Webview CSP (`default-src 'none'; img-src ${cspSource} data:; style-src ${cspSource} 'unsafe-inline'; script-src 'nonce-...'`).
   - `openInEditor(repoRoot, relPath, line)` opens the file in the host IDE (`vscode.window.showTextDocument`) and reveals the exact line.

### 4.3 Webview Dual CodeMirror 6 + SVG Diff Bridge (`src/webview/`)

1. **`components/diff/useDiffEditors.ts` & Extensions:**
   - Mounts two CodeMirror 6 `EditorView` instances (`leftView` read-only, `rightView` editable).
   - Custom `StateField` applies line decorations (`cm-diff-insert`, `cm-diff-delete`, `cm-diff-modify`) and inline mark decorations (`cm-diff-word-*`) from `DiffDocument`.
   - Lazy/modular language support via `@codemirror/lang-*` (JS/TS/JSX/TSX, PHP, HTML, CSS, JSON, Markdown, Python, Rust, SQL, XML, YAML) + JetBrains Darcula/New UI syntax highlight theme.

2. **`lib/diffGeometry.ts` (Pure, Unit-Testable Math):**
   - Computes cubic Bezier SVG path strings (`M x0,y0 C cx,y0 cx,y2 x1,y2 L x1,y3 C cx,y3 cx,y1 x0,y1 Z`) from editor `lineBlockAt` vertical pixel coordinates, with viewport culling so only visible hunks are rendered.
   - Computes piecewise-linear anchor-mapped scroll sync between left and right editors so mismatched hunk heights stay visually aligned, protected by an animation-frame lock to prevent scroll feedback loops.

3. **`components/diff/DiffBridge.tsx`:**
   - 44px central gutter column rendering:
     - Full-height `<svg>` with JetBrains color-coded Bezier ribbons.
     - Floating `>>` (**Revert Hunk**) button at the top of each visible hunk: dispatches a standard CodeMirror transaction replacing right lines `[rightStart, rightEnd)` with left lines `[leftStart, leftEnd)` so `Cmd+Z` immediately undoes accidental reverts.

4. **Live Editing Loop:**
   - Editing right CodeMirror marks `hasUnsavedChanges = true` and runs `computeDiff` (debounced 80ms) locally in the Webview for zero-latency ribbon & word-highlight updates.
   - `Cmd+S` sends `writeWorkingFile` to Extension Host, clears dirty flag, and refreshes `RepoStatus`.
   - Switching files with unsaved edits prompts a compact Save / Discard / Cancel dialog.

---

## 5. Error Handling & Edge Cases

| Edge Case | Handling |
|---|---|
| No workspace folder open / folder is not a Git repo | Clean empty state explaining why + "Open Folder" action. |
| Brand-new repo with no commits (`unborn HEAD`) | Treat `HEAD` content as empty; unstage uses `git rm --cached`; Amend checkbox disabled. |
| Detached `HEAD` | Amber branch pill displaying `HEAD @ <short-sha>`. |
| Binary file | Detect `\0` byte in first 8KB; render dedicated Binary File view with left/right byte sizes. |
| Large file (> 1MB or > 20k lines) | Banner warning + skip word-level diff to preserve 60fps responsiveness. |
| Deleted file | Left pane shows `HEAD`, right pane is empty & read-only with "Restore File" button. |
| Untracked file | Left pane empty, right pane editable with full file content; checkbox runs `git add`. |
| Renamed file | Displays `origPath → path` in tree & header; compares `HEAD:<origPath>` vs working `<path>`. |
| CRLF vs LF endings | Diff normalized cleanly; saves preserve original file line endings. |
| Commit hook failure / empty commit | Disable Commit when message is empty or nothing is staged; display full git `stderr` inline on hook failure. |

---

## 6. Testing & Verification Strategy

### Automated Tests (`vitest`)
1. **`gitStatus.test.ts`:** Porcelain v2 `-z` parser tests covering modified, added, deleted, renamed, untracked, partial-staged, Unicode/space filenames, detached HEAD, and unborn HEAD.
2. **`diffEngine.test.ts`:** Line hunks (`insert`/`delete`/`modify`), UTF-16 word spans (including Vietnamese/emoji characters), whitespace ignore modes (`none`/`trim`/`all`), binary detection, and large-file guard.
3. **`gitOps.integration.test.ts`:** Integration tests against real temporary `git init` repos verifying `stageFiles`, `unstageFiles` (including unborn HEAD), `commit`, `amend`, `discardFile`, and `writeWorkingFile` path-containment security.
4. **`changesTree.test.ts`:** Directory compaction, folder-first sorting, filter matching, and tri-state checkbox aggregation.
5. **`diffGeometry.test.ts`:** Cubic Bezier SVG path generation, viewport culling, and piecewise-linear anchor scroll mapping.

### Manual Verification (Antigravity IDE / VS Code)
- Build `dist/` and package `diffloom-0.1.0.vsix` via `@vscode/vsce package`.
- Install `.vsix` in Antigravity IDE (`Extensions → ... → Install from VSIX...`) and open a real Git repository containing modified, added, deleted, renamed, untracked, and binary files.
- Verify: 60fps synchronized scrolling with Bezier ribbons locked to lines, word-level highlights, inline hunk revert (`>>`) + `Cmd+Z` undo, live right-pane edit + `Cmd+S` save, Open in Editor jump, tri-state tree checkboxes matching `git status`, and real Commit / Amend.
