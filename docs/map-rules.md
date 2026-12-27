# Map rules

Notepelago works on an ordinary folder of Markdown files without any setup. If your notes follow their own
conventions, override single rules under `mapRules` in `settings.json`. The app has no screen for this yet.

| System | File |
| :--- | :--- |
| Windows | `%APPDATA%\notepelago\settings.json` |
| macOS | `~/Library/Application Support/notepelago/settings.json` |
| Linux | `~/.config/notepelago/settings.json` |

Close the app before editing the file. A key that is missing or has the wrong type keeps its default.

```json
{
  "vaultPath": "C:\\Notes",
  "mapRules": {
    "islandRoots": ["Work/Clients"],
    "labels": { "acme": "Acme Ltd" },
    "readOnly": ["archive/**"]
  }
}
```

## How a note finds its island

The first rule that fits wins:

1. The note names an island itself: `island: Garden` in the frontmatter.
2. The note is in a subfolder of an `islandRoots` folder.
3. The note is in a `folderIslands` folder.
4. The note names an island that already exists, in a `linkFields` field: `project: Garden`.
5. Its folder. A folder that only sorts other folders (`Projects/`, `Areas/`) is not an island; its subfolders are.
6. It was on an island before, and that island still exists.
7. Its file name starts with the name of an island: `garden-plan.md`.
8. It shares a tag with at least two other notes outside every folder.
9. Its links clearly point to one island.

A name in the frontmatter may also be a link: `island: "[[Garden]]"`. If two folders share a name, a note stays where it was.

Everything else lives on the "Loose notes" island. The decision about a folder is
remembered, even while the folder is away, so later notes do not rearrange the map.

## Rules

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `autoIslands` | `true` | Make every folder an island. When off, only `islandRoots`, `folderIslands` and note fields do. |
| `islandRoots` | `[]` | Folders whose subfolders are the islands. Written exactly as on disk. |
| `folderIslands` | `{}` | `{ "Folder/": "island-key" }` |
| `labels` | `{}` | `{ "island-key": "Shown name" }` |
| `islandFields` | `["island"]` | Frontmatter fields that put a note on an island and create it if needed. |
| `linkFields` | `["project"]` | Frontmatter fields that put a note on an island only if it exists. |
| `titleFields` | `["title"]` | Frontmatter fields used as the title before the first heading. |
| `tagIslands` | `true` | A tag shared by three or more notes outside every folder becomes their island. |
| `records` | `[]` | Path prefixes of files written by machines. They are listed in the harbour log and get no house. |
| `recordNotes` | `["AGENTS.md", "CLAUDE.md", "GEMINI.md"]` | Single files treated the same way. |
| `skipFolders` | `["templates", "_templates", "node_modules"]` | Folder names left out of the map. |
| `taskFolders` | `["tasks"]` | Every open note in these folders is a task. The path starts at the notes folder; upper and lower case do not matter. |
| `checkboxTasks` | `true` | `- [ ] Call the mason 📅 2027-03-01` is a task. |
| `gitDates` | `false` | Take missing dates from git history. This runs `git` in your notes folder, so only use it for repositories you trust. |
| `readOnly` | `[]` | Globs the app opens but never writes. |

An island key is the folder path in lower case with `-` instead of spaces; for a subfolder of an `islandRoots` folder it
is the subfolder's name alone.

## Tasks

A task is an open note with a due date, an open note in a task folder, or a dated checkbox. A task whose day is at most
60 days away, or already past, is a boat.

- **Date of a note:** `due_at`, `due`, `due_date`, `deadline`, `target_date` or `hedef` in the frontmatter. In a task
  folder also a `**Due:**`, `**Deadline:**` or `**Hedef:**` line, or a date in the title ("Call the mason 19 June").
- **Date of a checkbox:** `📅 2027-03-01` or `[due:: 2027-03-01]`.
- **Finished:** `status` is `done`, `complete`, `completed`, `closed`, `cancelled`, `archived`, `tamamlandı`, `bitti` or
  `iptal`. Such a note has no tasks.
- **Put aside:** `status` is `on-hold`, `hold`, `paused`, `waiting`, `someday`, `later`, `shelved`, `deferred`, `backlog`,
  `beklemede`, `bekliyor`, `rafta` or `ertelendi`, or the note is in an `Archive` folder. Its tasks, checkboxes included,
  stay in the list and are never late.
