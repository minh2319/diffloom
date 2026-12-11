# Changelog

## 0.8.0

### Added
- Undo for Git actions, and a Recovery tab that keeps the state before each of them.
- Changelists: group changes, drag files between groups, commit one group on its own. Each can keep a commit message, and one can receive all new changes.
- Include or revert single lines of a change.
- Add selected lines to the older commit they belong to, without a manual rebase.
- History of selected lines, also from before they moved or the file was renamed.
- Warnings before committing conflict markers and debugging leftovers.
- Branch menu with merge, rebase, rename and delete; dialogs for pull and push.
- Log filters for date and for added or removed code.
- Syntax colours, changed words, folding, staging, blame and reverting one change in the unified view.
- Keyboard navigation in the file list.
- Setting to keep commit message suggestions on your computer.
- Support for several repositories in one window.

### Changed
- New look with floating panels, smoother movement, and a layout that fits narrow editor columns.
- Long file lists and long unified diffs only draw what is in view.
- The commit view loads a quarter of the code it used to, and views refresh with fewer Git calls.
- Uses the Git your editor found, and says so when Git is missing.
- Shortcuts and menu names follow your operating system.

### Fixed
- Several cases in which reverting, staging or switching could lose uncommitted work.
- Pull, rebase and merge keep the staged part of your changes.
- Git commands in a terminal no longer fail with "index.lock exists" while DiffLoom refreshes.
- A refresh no longer drops the older commits you had loaded in the log.
- Colours that could not be read in the light theme.

## 0.7.0

- Blame next to the code, and a banner to continue, skip or abort a merge or rebase.

## 0.6.0

- Stash manager, interactive rebase, file history, compare with a branch, light theme.

## 0.5.0

- Git log with branch graph and commit details.

## 0.4.0

- 3-way merge for conflicts.
