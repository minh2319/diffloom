# DiffLoom — Progress & Architecture Handoff

> **Current Version:** `0.8.0` (`main` branch)  
> **Target:** JetBrains WebStorm / IntelliJ IDEA–grade Git suite natively inside **Antigravity IDE**, **VS Code**, **Cursor**, and **Windsurf** (~544 KB `.vsix`, zero JVM overhead, zero `.idea` clutter).  
> **Checks:** `npm run typecheck`, `npm test` and `npm run build`, also run by CI on Linux, Windows and macOS.

---

## 1. Completed Milestones & Version History

| Version | Commit | Highlights |
|---|---|---|
| **v0.1.0 – v0.2.2** | `1bbb22f` → `f3577fc` | Core extension host + React/Zustand/CodeMirror 6 webview, Dual Side-by-Side Diff with curved SVG connector ribbons, Unified diff, editable Working Tree (`Cmd+S`), per-hunk stage/unstage & revert (`>>`), collapse unchanged regions, overview ruler, branch switcher/creator, Fetch/Pull/Push, native `.git` watcher + flicker-free background refresh, commit history popover, security path/symlink guards. |
| **v0.3.0** | `183245e` | WebStorm-native single-sidebar layout (Commit Tool Window directly in Activity Bar; clicking a file opens 100% full-width Diff in editor area). |
| **v0.3.1** | `5b50d42` | Bundled self-hosted **JetBrains Mono** (`.woff2` only: `latin`, `latin-ext`, `vietnamese`; weights 400/500/600 + italic) fixing CodeMirror `baseTheme` Courier fallback; authentic **JetBrains New UI Dark** surface/border/syntax palette; borderless flat toolbar buttons; rounded tree selection; fixed pane-header text clipping. |
| **v0.3.2** | `ab14505` | **✨ Suggest** Commit Message button in Commit panel: 2-tier engine using `vscode.lm` when host IDE exposes a model, with instant zero-quota local diff analyzer (`commitSuggest.ts`) supporting Conventional Commits, scope inference, and Vietnamese/English Markdown heading & symbol extraction. |
| **v0.3.3** | `03f1bfe` | Complete JetBrains-style **Right-Click Context Menu** (+ hover `⋯` trigger) on Files, Folders, and Groups (`Show Diff`, `Jump to Source`, `Add/Remove from Commit`, `Rollback/Restore`, `Delete Untracked`, `Add to .gitignore`, `Copy Path/Name`, `Reveal in Finder`, batch folder/group rollback & delete with preview confirmation modal). |
| **v0.3.4** | `01e5700` | **Intra-word character diff refinement** (`refineModifiedPair` using code-point-safe `diffArrays` so e.g. `Workspace` → `Workswwpace` pinpoints only `ww`) + higher-clarity JetBrains diff line & inline highlight contrast. |
| **v0.4.0** | `c80c513` | **3-Way Merge Conflict Resolver**: detects unmerged states (`UU`, `AA`, `DD`, `DU`, `UD`, `AU`, `UA`), dedicated `Merge Conflicts` group at top of Sidebar, reads Git stages `:1:`/`:2:`/`:3:` + branch labels, 3-column `Yours \| Result \| Theirs` CodeMirror layout with **dual curved SVG bridges**, `>>` / `<<` / `✕` (supports 2-click Accept Both), 1-click **Apply Non-Conflicting**, **Accept All Yours/Theirs**, `Undo`/`Reset`, Modify/Delete & Binary conflict handlers, **Apply & Mark Resolved** (`git add` + auto-jump to next conflict). |
| **v0.5.0** | `9ef4c70` | **Git Log & Swim-Lane Branch Graph**: virtualized scrolling graph (`gitGraph.ts`), multi-lane Bezier curves, `--decorate=full` ref chips (`HEAD`, local, remote, tag), IntelliJ filter bar (`Text/Hash`, `Branch`, `Author`, `Path`), Commit Inspector + changed files list, embedded **Side-by-Side Commit Diff** & editable **Compare with Local**, right-click commit actions (`Cherry-Pick`, `Revert`, `New Branch from Here…`, `Checkout`, `Reset Soft/Mixed/Hard`). |
| **v0.6.0** | `fc8d2ec` | **Stash / Shelf Manager** (`Stash` tab: create with/without untracked, browse tracked + `stash@{n}^3` untracked files, preview Side-by-Side Diff, Apply/Pop/Drop), **Interactive Rebase drag-and-drop modal** (`pick/reword/squash/fixup/drop` via non-interactive `GIT_SEQUENCE_EDITOR`/`GIT_EDITOR`), **Show File History**, **Compare with Branch (`vs HEAD ▾`)**, **Multi-select** (`Cmd/Ctrl+Click`, `Shift+Click`) with batch context menu, **`F7 / Shift+F7` cross-file auto-advance**, and **JetBrains Islands Light Theme** (auto-synced with host IDE + manual `Auto/Light/Dark` toggle). |
| **v0.7.0** | `d2c2ed5` | **Git Blame / Annotate** toggleable CodeMirror 6 gutter (`gitBlame.ts`, age heat bars `heat-0..4`, `Local` uncommitted badge, consecutive commit grouping, click-to-jump to commit in Git Log) + **Active Operation Banner** (`OperationBanner.tsx`) auto-detecting in-progress `merge`, `rebase` (with step `N/M`), `cherry-pick`, and `revert` with **`Continue`**, **`Skip`**, and 2-step **`Abort`**. |

---

## 2. Architecture & File Map

```text
src/
├── shared/                        # Pure TypeScript engines (unit-tested without VS Code)
│   ├── protocol.ts                # RPC request/response/event union types & guards
│   ├── diffEngine.ts              # Line diff + word/intra-word char diff + CRLF handling
│   ├── hunkPatch.ts               # Per-hunk index state annotation & partial staging patcher
│   ├── mergeEngine.ts             # 3-way merge region builder, Accept/Ignore/Non-Conflicting & edit remapping
│   └── gitGraph.ts                # Deterministic topological swim-lane layout engine
│
├── extension/                     # VS Code / Antigravity extension host (bundled by esbuild)
│   ├── extension.ts               # Activation, commands, status bar, watchers, vscode.git hook
│   ├── git/
│   │   ├── gitRunner.ts           # Safe execFile('git', ...) runner & path traversal/symlink guard
│   │   ├── gitStatus.ts           # Porcelain v2 parser, 2-way diff loader, 3-way stage 1/2/3 loader, operation detector
│   │   ├── gitOps.ts              # Stage/unstage, discard/batch discard, .gitignore, commit, branch, remote, merge/op continue/skip/abort
│   │   ├── gitLog.ts              # Paginated git log, commit detail, commit diff, compare-with-local/branch, cherry-pick/revert/reset
│   │   ├── gitStash.ts            # Stash list/create/files/diff (including ^3 untracked)/apply/pop/drop
│   │   ├── gitRebase.ts           # Rebase plan loader & non-interactive GIT_SEQUENCE_EDITOR/GIT_EDITOR runner
│   │   ├── gitFixup.ts            # Moves selected lines into an older commit, built from new objects (no rebase, files untouched)
│   │   ├── gitBlame.ts            # git blame --line-porcelain parser & heat-map buckets
│   │   ├── commitSuggest.ts       # 2-tier commit message generator (vscode.lm + local heuristic)
│   │   └── repoWatcher.ts         # Native fs.watch on .git/HEAD, .git/index, refs
│   └── panel/
│       ├── DiffLoomPanel.ts       # Main editor WebviewPanel (Diff / Merge / Git Log / Stash)
│       ├── DiffLoomSidebarView.ts # Activity Bar WebviewViewProvider (Commit sidebar)
│       ├── rpcDispatcher.ts       # Central RPC router & GitError serialization
│       └── webviewHtml.ts         # CSP-hardened HTML shell, vscode.lm adapter
│
└── webview/                       # React 18 + Zustand + CodeMirror 6 app (bundled by Vite)
    ├── App.tsx                    # Shell, host theme observer, global F5/Cmd+R/F7 shortcuts, tab routing
    ├── bridge/vscodeBridge.ts     # Typed postMessage RPC client with 30s timeout & event bus
    ├── store/repoStore.ts         # Single Zustand store for sidebar, diff, merge, log, stash, blame, operations
    ├── lib/
    │   ├── changesTree.ts         # 3-group tree builder (Merge Conflicts / Changes / Unversioned) + single-child dir compaction
    │   ├── diffGeometry.ts        # Cubic Bezier SVG ribbon paths & piecewise anchor scroll mapping
    │   ├── foldRegions.ts         # Unchanged region collapse calculator
    │   └── debouncedFlusher.ts    # Editable pane draft flush guard
    ├── components/
    │   ├── TopToolbar.tsx         # Diff | Git Log | Stash switcher, branch popover, Fetch/Pull/Push, Theme toggle
    │   ├── OperationBanner.tsx    # Active Merge/Rebase/Cherry-Pick/Revert Continue/Skip/Abort bar
    │   ├── CommitSidebar.tsx      # Changes tree, multi-select, right-click menu, Suggest, History, Commit box
    │   ├── ContextMenu.tsx        # Viewport-clamped JetBrains popup menu
    │   ├── diff/
    │   │   ├── DiffWorkspace.tsx  # Diff header (vs Branch, WS mode, Blame, font size, Save/Revert)
    │   │   ├── SideBySideDiff.tsx # Dual CodeMirror 6 editors, synced scroll, Compartment Blame gutter
    │   │   ├── UnifiedDiff.tsx    # Unified diff: blame, staging, revert; draws only rows in view
    │   │   ├── DiffBridge.tsx     # Center curved SVG ribbons + per-hunk stage checkbox & revert pill
    │   │   ├── OverviewRuler.tsx  # Right-edge clickable hunk scrollbar ruler
    │   │   └── cmExtensions.ts    # Theme-reactive CodeMirror styles, diff/merge decorations, Blame gutter
    │   ├── merge/
    │   │   ├── ThreeWayMergeView.tsx # 3 synchronized CodeMirror editors + toolbar + binary/modify-delete handlers
    │   │   └── MergeBridge.tsx    # Left/Right SVG bridges with >> / << / ✕ buttons
    │   ├── log/
    │   │   ├── GitLogWorkspace.tsx   # Virtualized swim-lane graph, filters, commit inspector, embedded diff drawer
    │   │   └── InteractiveRebaseModal.tsx # Drag-and-drop interactive rebase editor
    │   └── stash/
    │       └── StashWorkspace.tsx # Stash/Shelf creator, list, file browser, and diff preview
    └── styles/
        ├── fonts.css              # Self-hosted JetBrains Mono .woff2 @font-face declarations
        └── jetbrains.css          # JetBrains New UI Dark + Islands Light CSS variables & layout
```

---

## 3. Important Engineering Invariants (Read Before Editing)

1. **No Shell Execution for Git:** All Git commands go through `execFile('git', args)` in `src/extension/git/gitRunner.ts`. Always validate hashes (`/^[0-9a-f]{4,40}$/i`), stash refs (`/^stash@\{\d+\}$/`), branch names (reject leading `-`, spaces, `..`), and paths (`resolveSafeRepoPath` with symlink/traversal checks).
2. **Keep `MUTATING_REQUEST_TYPES` in Sync:** Any new RPC request that modifies Git state MUST be added to `MUTATING_REQUEST_TYPES` in `src/shared/protocol.ts` so both Sidebar and Main Panel auto-refresh immediately.
3. **Webview Font & Asset Paths:** `vite.config.ts` MUST keep `base: './'` so CSS `url(./jetbrains-mono-*.woff2)` resolves inside VS Code webview CSP. Never import `.woff` files in `fonts.css` (keep `.woff2` only).
4. **Live Dark/Light CodeMirror Theming:** `jetbrainsEditorTheme` and `jetbrainsHighlightStyle` in `src/webview/components/diff/cmExtensions.ts` use CSS custom properties (`var(--jb-*)`) so theme switches update all mounted CodeMirror instances instantaneously without remounting.
5. **Dual Surface Architecture:** Both Sidebar (`data-surface="sidebar"`) and Main Panel (`data-surface="diff"`) load the same Vite bundle and coordinate through host events (`focusFile`, `openTab`, `refreshRequested`). Sidebar skips `loadFileDiff` to stay fast.
6. **Packaging Output:** `npm run package` runs `vsce package --no-dependencies` and automatically copies `diffloom-<version>.vsix` to `~/Downloads/`.

---

## 4. Development Commands

```bash
npm run typecheck   # Type-check extension host + webview (strict TypeScript)
npm test            # Unit tests and integration tests against real Git repositories
npm run build       # Build dist/extension.js (esbuild) + dist/webview/ (Vite)
npm run package     # Package .vsix and copy automatically to ~/Downloads/
```

---

## 5. Open Work

Done in 0.8.0: see `CHANGELOG.md`.

1. See whether loading language packs on demand makes `SideBySideDiff.js` (835 KB) noticeably smaller.
2. Measure a repository with thousands of changed files before and after the refresh changes.
3. A release workflow once the Marketplace publisher and the Open VSX namespace exist.
