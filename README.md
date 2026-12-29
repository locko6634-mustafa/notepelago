<p align="center"><img src="assets/icon.svg" width="96" alt=""></p>
<h1 align="center">Notepelago</h1>

<p align="center">Your folder of Markdown notes as a group of islands.<br>
Every topic is an island, every note is a house, and a house never moves by itself.</p>

<p align="center">
  <a href="https://mustafaayverdi.com/notepelago/"><b>Try it in the browser</b></a> &nbsp;·&nbsp;
  <a href="https://github.com/locko6634-mustafa/notepelago/releases/latest"><b>Download for Windows</b></a> &nbsp;·&nbsp;
  <a href="#run-it-from-source">Run from source</a>
</p>

[![A short tour: from all islands to one house, into the note and back](docs/media/tour.webp)](docs/media/notepelago.mp4)

The tour and the pictures show made-up notes. The browser demo uses the same notes, and nothing you type there leaves the tab.

## Why islands?

Graph views of notes look good, but they are laid out again as notes come and go, so you cannot learn them. You know
where your desk drawer is because it stays where it is. Notepelago does the same for notes: a new note gets a free spot,
and everything else stays put. After a while you go to the note instead of searching for it.

What you see always means something:

| On the map | In your notes |
| :--- | :--- |
| Island | A topic. Normally a folder; no setup needed. |
| House | A note. The house of an island's main note is the big one. |
| Light in the windows | Written recently |
| Fog | A topic nobody has touched for a long time |
| Sailing boat | An open task with a date in the next 60 days. It comes closer as the day approaches and turns red when it is late. |
| Dashed line on the water | A ferry route between topics whose notes link to each other most |

| | |
| :---: | :---: |
| ![One island up close, with the names of its houses](docs/media/island.webp) | ![A note open beside its house, with lines to linked notes](docs/media/note.webp) |
| ![The editor with file tree, tabs and backlinks](docs/media/editor.webp) | ![The welcome page with a folder button and a sample notes button](docs/media/welcome.webp) |

## What you can do

- **Find a note** by its name, by another name from its properties, by `#tag`, or by words in its text. <kbd>Ctrl</kbd>+<kbd>F</kbd>
  on the map; the map turns to the island.
- **Read and tick** in the panel beside the house, and open the editor with <kbd>Ctrl</kbd>+<kbd>E</kbd>.
- **Send out a boat.** *Add task* asks for a text and a date. In the note it is one ordinary line, which you can also type
  yourself:

  ```md
  - [ ] Call the harbour office 📅 2027-03-14
  ```

- **Rename and move without breaking links.** Wiki links and Markdown links to the note follow, and links in the note that
  moves keep working. You see how many notes change before it happens.

<kbd>F1</kbd> on the map explains every sign and lists the keys. <kbd>Ctrl</kbd>+<kbd>P</kbd> opens the command palette.

A topic is normally a folder: `Garden/Beds.md` is a house on the island *Garden*. Notes in no folder stand together on an
island of their own.

## Your files stay yours

Notepelago opens an ordinary folder of `.md` files, including an existing Obsidian vault. There is no import, no database
and no account.

- **Nothing is overwritten silently.** Every save checks that the file is still the one you opened. If another program
  changed it, you choose which version stays.
- **Earlier versions are kept.** Before a file is renamed or deleted, and at most every 5 minutes while you write, a copy
  goes to a recovery folder outside your notes (up to 50 per file, for 30 days). Removing a large part of a text or a change
  by another program always keeps one. Deleted notes go to the recycle bin, and *File recovery* in the command palette
  lists them too.
- **Text that cannot be saved is not lost.** While a conflict or a locked file is waiting for you, what you type is copied
  to file recovery every few seconds.
- **It works offline.** The app blocks its own network access. A web link in a note opens in your browser when you click it.

The editor understands wiki links, embeds, callouts, properties, tags, backlinks, templates and daily notes. In an
Obsidian vault it uses the daily note and template folders you have set there, and
your date format if it is made of `YYYY`, `MM` and `DD`. The interface is in English or Turkish.

## Install

**Windows 10 and 11:** download `Notepelago-Setup-1.1.0.exe` from the
[latest release](https://github.com/locko6634-mustafa/notepelago/releases/latest) and run it. You do not need Node.js or
anything else.

The installer is **not code signed**, so Windows shows "Windows protected your PC" the first time. Choose *More info* and
then *Run anyway*, or build it yourself from source. The SHA-256 of the file is in the release notes.

### Run it from source

You need Node.js 22.12 or newer. This is also the way to try it on macOS and Linux.

```sh
git clone https://github.com/locko6634-mustafa/notepelago.git
cd notepelago
npm install
npm start
```

On the first start, choose a folder or open the sample notes.

## How it is built

Plain JavaScript modules, [three.js](https://threejs.org) for the map, [CodeMirror 6](https://codemirror.net) for the
editor and Electron for the desktop. There is no UI framework.

- **The map is computed, not drawn by hand.** The name of a topic is the seed of its island, so the same topic always has
  the same coast. Terrain, houses and sea are generated in a worker; the page only uploads the result.
- **Places are data.** `js/map/layout.js` stores a spot per note. An island grows in steps and its houses keep their
  relative place. The spot of a missing note is kept for 90 days, in case it comes back.
- **One map builder for two worlds.** `js/graph` is pure code that turns files into islands, links and tasks. The desktop
  app runs it in a worker thread, the demo runs it in the browser.
- **Notes are untrusted input.** The page runs under a strict content security policy without Node access, note HTML goes
  through DOMPurify, and files from your folder are served in a sandbox. The page cannot choose which folder is read.

| Folder | Content |
| :--- | :--- |
| `electron/` | Main process: window, file layer, protocol, settings |
| `js/graph/` | Notes to islands, links and tasks |
| `js/map/` | The 3D map and its panels |
| `js/notes/` | Editor, reading view, file tree, search |
| `js/demo/` | The browser demo: notes in memory behind the same interface |
| `samples/` | The made-up notes, in English and Turkish |

```sh
npm test            # unit tests
npm run test:app    # end to end test in the real app, on temporary made-up notes
npm run demo        # static browser demo in dist/demo
npm run dist        # Windows installer in dist/
```

Folders and tasks work without setup. If your notes follow their own conventions, see [map rules](docs/map-rules.md).

## Known limits

- The only installer is for Windows, and it is not signed. The automated tests also run on Linux; macOS has not been tested.
- There is no sync, no mobile app and no automatic update.
- It does not run Obsidian plugins, and it shows math, Mermaid diagrams and links to single blocks (`^id`) as plain text.
  Pictures are shown but cannot be pasted in. Only files ending in `.md` are notes. Canvas files open as a read only list of their cards.
- The map needs WebGL 2. Without it you get a list of topics, and reading and editing work as usual.
- One island with thousands of notes takes long to build: about 15 seconds for 1,500 notes and 40 for 5,000 on my computer.
  Folders that hold a few hundred notes each are no problem.
- Every save compares the file once more right before it is replaced. If another program saves the same note in that very
  instant, about a millisecond, its text can still be replaced.
- Files must be UTF-8. Others open read only.
- `mapRules` can only be changed in the settings file, not in the app.

## Related work

[Hypernovum](https://github.com/Pardesco/hypernovum) is the closest project I know: it shows an Obsidian vault as a 3D city
and focuses on working with coding agents. Notepelago is a separate app for reading and writing, built around places that
do not change.

## Licence

[MIT](LICENSE). The bundled packages and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
