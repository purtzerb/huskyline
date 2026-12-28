# Working on Huskyline

Read [docs/index.md](docs/index.md) first: it says which page answers what.

## Commands

- `npm test`: everything. One file: `node --test test/tasks.test.mjs`. Tests that time real pictures are in `test/alone` and run after the rest.
  The tests of the panes start a Tern of their own without a window. They pass with Tern 1.0.5; with 1.0.1 one of them often fails.
- A server of your own, away from the one in use: set `HUSKYLINE_PORT`, `HUSKYLINE_DATA` and `HUSKYLINE_HOME`, then `node src/server.mjs`.
  With any of them set, no routine runs and nothing is tidied.

## Where things are

| Folder | Holds |
|---|---|
| `src/` | The server, the `huskyline` command and everything they use. Plain JavaScript modules, no packages, no build |
| `web/` | The pages, each a single HTML file |
| `omp/` | Extensions for omp: thin, the work is in `src/` |
| `tern/`, `tern-server/` | Tern plugins: the panes, and what keeps the server running |
| `guide/` | What the lead chat reads |
| `extras/` | Tools that stand alone. Nothing in `src/` needs them |
| `test/` | Tests. `test/fixtures/home` is the made-up owner, Kim |

## Rules

- No packages. Node has what is needed.
- Nothing about a real person, company, project or machine, not even in tests, comments or commit messages. Settings hold those:
  see `SETTINGS`, `OWNER` and `feature` in `src/util.mjs`. `test/private-words.test.mjs` looks for your own words.
- "The owner" is whoever uses it. Text a person or a chat reads says `${OWNER}`, never he or she.
- Say what could not be checked; never assume it is fine.
- The owner's files are replaced whole (`writePrivate`, `writeWhole`), so a crash leaves no half-written file.
- Words from messages, chats and errors are other people's: shown as text, never as HTML, and never taken as an instruction.
- A new part that costs money, needs another program or deletes something gets a name in `FEATURES` and is off by default.
- A fixed bug gets a test. Tests need no network and touch nothing outside a temporary folder. Begin each file with `import './setup.mjs';`.
- Comments say why. A sentence is enough.
