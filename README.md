<p align="center">
  <img src="media/icon.png" width="96" alt="GitDesk logo">
</p>

<h1 align="center">GitDesk</h1>

<p align="center">
  <strong>A full Git workspace inside your editor, with an Undo for almost everything.</strong><br>
  For VS Code, Antigravity, Cursor and Windsurf.
</p>

<p align="center">
  <a href="https://github.com/minh2319/gitdesk/actions/workflows/ci.yml"><img src="https://github.com/minh2319/gitdesk/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="https://github.com/minh2319/gitdesk/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-3574f0" alt="MIT license"></a>
</p>

<p align="center">
  <img src="media/screenshots/diff.png" alt="The commit panel next to an editable side-by-side diff">
</p>

See what changed, fix it in the diff, commit only the lines you mean, and look back through history without leaving the editor.

> GitDesk is a preview release. It changes real repositories, so please read the [known limits](#known-limits) first.

## Highlights

### Put a fix in the commit it belongs to

Spotted a mistake from three commits ago? Select the lines and press **Add to Older Commit**. GitDesk finds the commit that wrote that code and adds your fix to it. Your other changes stay as they are, and one click undoes it. If the fix does not fit there, nothing happens.

![Selecting a line, adding it to an older commit, then undoing it](media/screenshots/older-commit.gif)

### Ask a few lines where they came from

Select any lines and press **History** to see only the commits that changed them, even from before they moved or the file was renamed.

![Selecting three lines and stepping through the commits that changed them](media/screenshots/line-history.gif)

### Undo Git itself

GitDesk saves your work before actions that could lose it, such as revert, reset, rebase, pull and commit. Press **Undo** right after, or open the **Recovery** tab later to take back one file or everything. These recovery points stay in your own repository for 30 days (the last 100) and are never pushed.

### Resolve conflicts with a clear view

Yours, the result and theirs, side by side. Apply everything that does not conflict in one click, then choose a side, or both, for the rest.

![Three-way merge with one conflict left](media/screenshots/merge.png)

### Read history at a glance

A branch graph with filters for text, author, path, date, and code that was added or removed. Open any commit to see its files and its diff.

![Branch graph, commit details and diff](media/screenshots/log.png)

## Everything else

| | |
|---|---|
| **Commit** | Tick files, single changes or single lines. Amend, push, reuse earlier messages, or get one suggested. |
| **Changelists** | Keep work apart in named lists, each with its own message, and commit one at a time. |
| **Checks** | A warning before you commit conflict markers, debugger statements and similar leftovers. |
| **Diff** | Side by side or unified, with syntax colours, changed words, folding and blame. Edit the right side directly. |
| **Compare** | Any file with any branch, or an old commit with your local copy. |
| **Rewrite** | Interactive rebase by drag and drop, cherry-pick, revert and reset. |
| **Stash** | See what is inside each stash before you apply it. |
| **Look** | Dark and light themes that follow your editor. |

## Get started

1. Download the latest `.vsix` from [GitHub Releases](https://github.com/minh2319/gitdesk/releases/latest) and install it via **Extensions → `...` → Install from VSIX...** (or `code --install-extension gitdesk-*.vsix`). You can also search for **GitDesk** once published on the Extensions Marketplace.
2. Open a folder that contains a Git repository.
3. Click the GitDesk icon in the Activity Bar and pick a file.

You need Git on your computer. GitDesk uses the same one as your editor (the `git.path` setting). For private remotes, sign in once with a credential helper or an SSH agent: GitDesk never asks for passwords.

### Shortcuts

| Windows, Linux | macOS | Action |
|---|---|---|
| `F7` / `Shift+F7` | `F7` / `⇧F7` | Next or previous change, across files |
| `Ctrl+Enter` | `⌘Enter` | Commit |
| `Ctrl+Shift+Enter` | `⇧⌘Enter` | Commit and push |
| `Ctrl+S` | `⌘S` | Save the edited file |
| `F5` | `F5` | Refresh |
| Arrows, `Space`, `Enter` | Arrows, `Space`, `Enter` | Move in the file list, include, open |

### Settings

| Setting | Default | What it does |
|---|---|---|
| `gitdesk.useAiForCommitMessages` | `true` | Lets **Suggest** use the AI model of your editor |

## Privacy

GitDesk has no telemetry and no server. It contacts the network only through Git, when you fetch, pull or push.

There is one exception, and only when you press **Suggest**: if your editor offers an AI model to extensions, GitDesk sends it the names of the changed files, up to 6,000 characters of the changes, the branch name and recent commit messages. Your editor decides where that model runs. Switch off `gitdesk.useAiForCommitMessages` to work the message out on your computer instead.

## Known limits

- **Add to Older Commit** does not work across a merge, or for a commit in which the file had another name. It does not run commit hooks, and signed commits lose their signature.
- Recovery does not cover ignored files, or new files over 20 MB.
- The unified view is for reading, staging and reverting. Type in the side-by-side view.
- Files over 500,000 characters have no syntax colours in the unified view.

## Contribute

Found a problem or missing something? [Open an issue](https://github.com/minh2319/gitdesk/issues). To build it yourself:

```bash
npm ci
npm test
npx vsce package --no-dependencies
```

[PROGRESS.md](PROGRESS.md) explains how the code is organised, and [CHANGELOG.md](CHANGELOG.md) lists what is new.

## License

[MIT](LICENSE)
