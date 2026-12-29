# Contributing

Bug reports and small fixes are welcome. For a new feature, please open an issue first, so that we agree on it before you
spend time on code.

## Reporting a problem

Say what you did, what you expected and what happened, with the version of the app and of your system. If a note causes it,
make up a small note that shows the same problem. Please do not attach your own notes, `graph.json` or the profile folder:
they hold your text and the names of your files.

Security problems go through [SECURITY.md](SECURITY.md), not through an issue.

## Working on the code

```sh
npm install         # also builds vendor/
npm start           # opens the app
npm test            # unit tests
npm run test:app    # the real app on temporary made-up notes
```

Never test with notes you care about. Use a copy and a profile of its own:

| Variable | Meaning |
| :--- | :--- |
| `NOTEPELAGO_VAULT` | Folder to open |
| `NOTEPELAGO_USERDATA` | Profile folder: settings, places on the map, file recovery |

`npm run test:app` moves one made-up note to your recycle bin, because that is what it tests.

What the code sticks to:

- **A note is never lost or overwritten silently.** Changes to `electron/vault.js` or `js/notes/editor/doc-session.js`
  need a test that fails without them.
- **Houses do not move by themselves**, and a new sign on the map has to mean something in the notes.
- Plain JavaScript modules, no framework, no code from the network. Please ask before adding a package.
- Text for the user is English in the code, wrapped in `t()`, with its Turkish line in `js/i18n/tr/`. A test finds missing
  and unused lines. If you do not speak Turkish, leave a draft and say so.
- It must work with the keyboard and with reduced motion.
