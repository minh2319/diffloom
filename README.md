# DiffLoom

A full Git workspace inside VS Code, Antigravity, Cursor and Windsurf: commit window, editable side-by-side diff, 3-way merge, branch graph, stash, and an Undo for the Git actions that usually have none.

DiffLoom is a preview release. It changes real repositories, so please [read the limits](#known-limits) first.

![Side-by-side diff with the commit panel](media/screenshots/diff.png)

## What you can do

### Undo Git actions
DiffLoom saves your work before every action that could lose it: revert, reset, rebase, pull, branch switch, commit. Press **Undo** right after, or open the **Recovery** tab later to see what differs and take back one file or everything. Entries stay in your own repository for 30 days (the last 100) and are never pushed.

### Commit exactly what you mean
- Tick files, single changes, or single lines into the commit.
- Keep work apart with **changelists**: drag files between lists, choose the one that new changes go to, and commit a list on its own with its own message.
- Get a warning before you commit conflict markers, debugger statements and similar leftovers.
- **Add to Older Commit**: select lines, and DiffLoom finds the commit that wrote that code and adds your change to it. If it does not fit there, nothing happens.
- Amend, commit and push, reuse earlier messages, or let DiffLoom suggest one.

![Adding a change to the commit that wrote the code](media/screenshots/older-commit.png)

### Read and edit diffs
- Side by side with connecting ribbons, or unified. Syntax colours and changed words in both.
- The right side is editable. Save with `Ctrl+S` / `⌘S`, or put back a change with one click.
- Compare with any branch, ignore whitespace, fold unchanged code, and show blame next to the code.
- `F7` and `Shift+F7` walk through all changes in all files.

### Resolve conflicts
Yours, result and theirs in three columns. Accept either side or both, apply everything that does not conflict in one click, then continue, skip or abort the merge or rebase from the banner.

### Explore history
- Branch graph with filters for text, author, path, date, and code that was added or removed.
- Interactive rebase by drag and drop, cherry-pick, revert, reset, and a new branch from any commit.
- History of a single file, or of the lines you select, also from before they moved or the file was renamed.
- A stash manager that shows what is inside each stash.

![Branch graph, commit details and diff](media/screenshots/log.png)

## Getting started

1. Open a folder that contains a Git repository.
2. Click the DiffLoom icon in the Activity Bar.
3. Pick a file to see its diff.

You need Git on your computer. DiffLoom uses the same one as your editor (the `git.path` setting). For private remotes, sign in once with a credential helper or an SSH agent: DiffLoom never asks for passwords.

| Key | Action |
|---|---|
| `F7` / `Shift+F7` | Next / previous change |
| `Ctrl+Enter` / `⌘Enter` | Commit |
| `Ctrl+Shift+Enter` / `⇧⌘Enter` | Commit and push |
| `Ctrl+S` / `⌘S` | Save the edited file |
| `F5` | Refresh |
| Arrows, `Space`, `Enter` | Move in the file list, include, open |

## Settings

| Setting | Default | |
|---|---|---|
| `diffloom.useAiForCommitMessages` | `true` | Lets **Suggest** use the AI model of your editor |

## Privacy

DiffLoom has no telemetry and no server. It contacts the network only through Git, when you fetch, pull or push.

There is one exception, and only when you press **Suggest**: if your editor offers an AI model to extensions, DiffLoom sends it the names of the changed files, up to 6,000 characters of the changes, the branch name and recent commit messages. Your editor decides where that model runs. Switch off `diffloom.useAiForCommitMessages` to work the message out on your computer instead.

## Known limits

- Add to Older Commit does not work across a merge, or for a commit in which the file had another name. It does not run commit hooks, and signed commits lose their signature.
- Recovery does not cover ignored files, or new files over 20 MB.
- The unified view is for reading, staging and reverting; type in the side-by-side view.
- Files over 500,000 characters have no syntax colours in the unified view.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
```

After a build, run the editor with `--extensionDevelopmentPath=<this folder>`. `PROGRESS.md` describes the architecture.

## License

MIT. Bundled libraries and fonts are listed in `THIRD_PARTY_NOTICES.txt`.

DiffLoom is inspired by the Git tools in JetBrains IDEs. It is an independent project, not affiliated with or endorsed by JetBrains. JetBrains and the names of its products are trademarks of JetBrains s.r.o.
