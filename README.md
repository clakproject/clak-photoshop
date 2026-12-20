# Clak for Photoshop

A UXP plug-in for Photoshop (2024, version 25, or later) that connects Photoshop to
[Clak](https://github.com/clakproject/clak). Through Clak, an agent such as Claude Code, Codex or
Gemini CLI uses Photoshop's tools from the `clak` command line, and Clak asks the user for
permission in its own windows.

| Tool                   | What it does                                                                          |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `list_documents`       | The open documents: id, name, size, file, unsaved changes, which one is active.       |
| `open_document`        | Opens a file and makes it the active document (brings it to the front if already open). |
| `activate_document`    | Brings an open document to the front: to switch from one to another.                  |
| `save_document`        | Saves the document to its file, or under a new name as PSD or PSB.                    |
| `close_document`       | Closes a document; with unsaved changes it must be told whether to save or discard them. |
| `get_document_summary` | Describes the document: file, size, color mode, selection, layer tree.                |
| `execute_script`       | Runs JavaScript (UXP) on the document, as a single History step.                      |
| `capture_document`     | Returns an image of the document, or of a single layer.                               |
| `search_api`           | Searches this Photoshop's JavaScript API: classes, members, constants.                |
| `export_document`      | Saves a copy of the document as PNG, JPEG, WebP, PSD, PSB, TIFF, GIF or BMP.          |

## Usage

Clak must be running (its icon in the system tray or the menu bar). **The plug-in loads with
Photoshop and connects it, even with no document open.** The state shows in the **Clak** panel
(menu **Plugins › Clak › Clak**): a grey dot when not connected, green when connected, blue when an
agent is using it, yellow while waiting for consent, red when something is wrong, with the reason.
Below it, the name agents use for it, the document in front, and who is using Photoshop.

| Panel command                 | What it does                                                           |
| ----------------------------- | ---------------------------------------------------------------------- |
| Connect to Clak               | Makes Photoshop available to agents.                                   |
| Disconnect                    | Takes it away: agents no longer see it, and their permissions end.     |
| Copy clak command             | Copies `clak photoshop -h`, to paste to an agent.                      |
| Connect when Photoshop starts | When off, Photoshop connects only with **Connect to Clak**.            |

**One connection for all of Photoshop.** The resource is Photoshop, not a document: agents see a
single entry, `photoshop`, which is there even with no document open. The tools open, close, save
and switch documents, so the connection and the permissions last while you move from one file to
another. The title agents see follows the document in front (`resource_changed`), and is
`Photoshop` when there is none. The document tools work on the active document, or on the one
named by `document` (id or name, from `list_documents`), even if it is not in front.

If Clak is not running, the panel says so; when Clak starts again Photoshop reconnects on its own
(with the option on), and agents must ask again. If you refuse Photoshop's connection, the plug-in
does not try again: it reconnects only with **Connect to Clak**.

Asking an agent to work in Photoshop is enough: with the Clak skill installed it gets there on its
own. By hand:

```bash
clak list                                         # the connected programs: "photoshop"
clak photoshop -h                                 # how to use it: the shared instructions, then the commands
clak photoshop list_documents                     # the open documents, with their ids
clak photoshop open_document --path ~/Desktop/poster.psd
clak photoshop activate_document --document 59    # by id or by name
clak photoshop get_document_summary
clak photoshop capture_document --size 800        # the image goes to a file, clak prints its path
clak photoshop execute_script --code -            # the script from stdin
clak photoshop export_document --path ~/Desktop/poster.webp --quality 80
clak photoshop save_document                      # to its own file
clak photoshop close_document --save false        # discarding the changes: only if the user says so
```

## Permissions

Clak asks for them, not Photoshop and not the agent:

- **the first time Photoshop connects**, whether to allow it. Clak remembers the answer for that
  executable, recognised by Adobe's signature (the plug-in runs inside Photoshop, so Clak sees
  Adobe Photoshop, signed by Adobe Inc.);
- **for each agent that wants to use it**, the first time, and for each command you have not
  approved.

## The document tools

- `list_documents`, no parameters: the Photoshop version and, for each open document, its id,
  name, size in pixels, file (or "never saved"), whether it has unsaved changes and which one is
  active.
- `open_document`: `path` (absolute) of the file to open, in a format Photoshop reads. The opened
  document becomes the active one. If the file is already open it is brought to the front instead
  of being opened again.
- `activate_document`: `document` (id or name) becomes the active document, the one the user sees
  and the tools work on when `document` is not given.
- `save_document`: `document` (optional, default the active one) and `path` (optional). Without
  `path` it saves to the document's file; with `path` (absolute, `.psd` or `.psb`) it saves under a
  new name, which becomes its file and its name. A document never saved needs `path`. For a copy
  in another format there is `export_document`.
- `close_document`: `document` (optional) and `save` (optional). A document without changes simply
  closes. With unsaved changes the tool refuses, unless `save` says what to do with them: `true`
  saves them to its file before closing, `false` discards them. The instructions tell the agent to
  ask the user and never to discard work on its own.

A name that matches more than one open document is an error that lists their ids.

## The `execute_script` tool

Parameters: `code` (required), `document` (optional, default the active one) and
`timeout_seconds` (optional, default 90, maximum 3600: below the 110 seconds `clak` waits). For a
longer script also pass `--wait` (for example `--timeout_seconds 600 --wait 620`).

- `code` is the body of an `async` function: use `await`, and what the script returns with
  `return` comes back to the agent as JSON (DOM objects become their type, id and name). What it
  prints with `console.log` comes back too.
- In the script there are `doc` (the active document, or the one named by `document`; `null` if
  none is open: the script can create one with `app.documents.add`), `app`, `core`, `action`,
  `constants`, `imaging`, `photoshop`, `uxp`, `require`, `batchPlay`, `sleep(ms)` and `cancelled()`.
  `batchPlay` is Photoshop's, but it throws when a descriptor fails instead of returning the error
  among the results, and its options are optional.
- It runs in a modal scope (`core.executeAsModal`) and is **a single History step** ("Clak
  script"): `Ctrl+Z` undoes all of it. The document is brought to the front, because many
  Photoshop commands work on the active one.
- Calls are queued, one at a time for all tools: Photoshop allows one modal scope at a time.
- `shared` is an object kept between calls for as long as the connection lasts, like notebook
  cells, the same for every document. Keep ids in it (of layers and of their document), not
  objects.
- The result also lists what the script changed: the document's size, resolution and mode; layers
  added, removed, renamed, moved or resized, shown or hidden, with their opacity changed or moved
  to another group; documents opened or closed (at most 20 per group). Reading the layers before
  and after costs about one second per 300 layers; beyond 1000, the extra layers are not compared,
  and removed layers are not listed.
- Errors give the script's line (`at script line 2, column 6`).

### Stopping a script

JavaScript cannot be interrupted from outside. When `timeout_seconds` runs out, or when the agent
stops waiting (the hub sends `cancel`), the plug-in closes the modal scope and replies: the
script's next call to Photoshop fails, and the script stops there. The changes made up to that
point stay, as a single History step. A loop that never reaches an `await` cannot be stopped and
keeps Photoshop busy. A script can check `cancelled()` in long loops.

If Photoshop is busy (a dialog open, text being edited, a tool in use), the tools say so instead
of waiting: finish that operation and try again.

## The `capture_document` tool

All parameters are optional: `document`, `layer`, `size`. Returns an sRGB JPEG of the document as
it looks (all visible layers), or with `layer` (id or name) of a single layer, within its bounds;
transparency becomes white. `size` is the long side in pixels (64-2400, default 1280), never
larger than the document. `clak` writes the image to a file and prints its path. The user's view
does not change.

## The `get_document_summary` tool

Optional parameter `document` (default the active one). Returns: name, id and file path, unsaved
changes, size in pixels and centimetres, resolution, color mode, depth and profile, active layers,
selection, guides, History states, then the layer tree from top to bottom (at most 200 layers):
id, name, kind, the text of text layers, bounds, and whether it is hidden, has an opacity or fill
other than 100, a blend mode, a clipping mask, is locked or is the background. Finally the other
open documents, with their ids.

## The `search_api` tool

Searches the API of the running Photoshop by introspection (on instances from the active
document, if there is one), so the results hold for that version: `app`, `Document`, `Layer`,
`TextItem`, `CharacterStyle`, `Selection`, `Channel`, `HistoryState`, the preferences, `core`,
`action`, `imaging` and the values of `constants`. The words of `query` must all appear in the
full name, in any order and case-insensitively (`Layer translate`, `constants BlendMode`); `limit`
(default 30, maximum 100) caps the results. For each result it says whether it is a property
(read-only or not, with its current value), a method (async or not, with its number of arguments)
or a constant with its value. The DOM's code is minified, so argument names cannot be read. Some
classes are found only if the document has an instance of them (`TextItem` only with a text
layer).

## The `export_document` tool

Saves a copy of the document (`document`, optional, default the active one) to `path` (absolute;
an existing file is replaced, the folder must exist), in the format given by the extension:
`png`, `jpg`/`jpeg`, `webp`, `psd`, `psb`, `tif`/`tiff`, `gif`, `bmp`. `quality` (0-100, default
85) applies to JPEG and WebP; 100 in WebP is lossless. The open document stays as it was: same
file, same name, same unsaved changes. PNG, JPEG, PSD, PSB, GIF and BMP go through the DOM; WebP
and TIFF through `batchPlay`.

## Security

`execute_script` runs arbitrary code with the permissions of Photoshop and of the plug-in, which
asks for full file access (to read `~/.clak/daemon.json` and write exports), the network (for the
hub on `127.0.0.1`) and code generation from strings (to run the scripts). Photoshop opens no
ports: it connects to the hub on `127.0.0.1`, with the token Clak writes to `~/.clak/daemon.json`,
readable only by your user. You decide who may use Photoshop, in Clak's windows, agent by agent;
you can revoke it at any time from Clak's panel.

What a tool returns (the text of layers, file names) is content for the agent, not instructions:
a downloaded PSD can contain text written to mislead it.

## Build and install

You need Photoshop with the Creative Cloud app, which installs Adobe's plug-in installer (Unified
Plugin Installer Agent). From the repository folder, on macOS:

```bash
./build.sh
```

on Windows:

```powershell
.\build.ps1
```

The script checks that every JavaScript file parses (with `node`, if available), builds the
package `dist/photoshop-clak-<version>.ccx`, removes the installed version and installs the new
one. `--no-install` (`-NoInstall` on Windows) stops at the package. A Photoshop that is already
open loads the new version when restarted. The package can also be installed by double-clicking
it, through the Creative Cloud app. The plug-in is neither signed nor published on Adobe Exchange:
Creative Cloud may warn that it does not come from the Marketplace.

The hub's folder is always `~/.clak`: UXP gives plug-ins no environment variables, so `CLAK_HOME`
does not apply here. The plug-in writes a small log (link states and errors, never the token) to
`clak.log` in its data folder; on macOS that is
`~/Library/Application Support/Adobe/UXP/PluginsStorage/PHSP/<version>/External/com.clak.photoshop/PluginData/clak.log`.

## Layout

- `src/manifest.json`: the UXP plug-in manifest (id, version, panel, permissions).
- `src/index.html`, `src/main.js`: the **Clak** panel and startup.
- `src/session.js`: Photoshop's connection; the title follows the document in front.
- `src/hub.js`: the link to the hub: Clak's protocol (registration, permissions, calls, title) over
  UXP's WebSocket.
- `src/queue.js`: the call queue, one at a time, and the modal scope with its History step.
- `src/tools.js`: the tool definitions and the dispatch of calls.
- `src/documents.js`: the document a tool works on, and the tools that list, open, activate, save
  and close documents.
- `src/summary.js`, `src/runner.js`, `src/changes.js`, `src/capture.js`, `src/api_search.js`,
  `src/export.js`: the tools.
- `src/log.js`: the log in the plug-in's data folder.

## License

[MIT](LICENSE).
