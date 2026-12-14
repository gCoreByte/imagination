# imagination

Disclaimer: This software is almost fully vibe-coded and should not be opened to the Internet. It is intended to be used locally.

---

Sketch roughly what you're imagining in the browser, and let an AI agent read it, change it and comment on it over MCP. Every saved change is a version you can compare with any other. It works with any MCP client, such as Claude Code or Codex. With the redline code review tool, you can also attach sketches to a review, draw what you mean from a review comment, and have Claude build a sketch in a repository.

imagination runs only on your machine. It listens on `127.0.0.1` only, every API call needs a token, and the page loads nothing from the internet.

## Requirements

- Node.js 20 or newer
- A clone of redline next to imagination. imagination uses redline's Claude runner through `file:../redline` in `package.json`.
- Claude Code, for **Send to Claude**. Any MCP client can read and edit sketches.

## Install

Clone both repositories into the same folder, then install imagination:

```bash
git clone <redline repository URL> ~/redline
git clone <imagination repository URL> ~/imagination
cd ~/redline && npm install
cd ~/imagination && npm install
```

### Add imagination to your shell

Link the command so every shell finds it:

```bash
npm link
```

To remove it later, run `npm unlink -g imagination`. If `npm link` can't write to npm's global folder, add imagination's `bin` folder to your `PATH` instead.

For zsh, add this line to `~/.zshrc`, and for bash to `~/.bashrc`:

```bash
export PATH="$HOME/imagination/bin:$PATH"
```

For fish, run this once:

```bash
fish_add_path ~/imagination/bin
```

Open a new terminal and run `imagination open` to check it. To keep the hub running after you log in, run `imagination service install`.

## Connect your agent

`imagination mcp` speaks MCP over stdio and starts the hub in the background if it isn't running. Run `imagination claude-config` to print the commands below with full paths, plus an HTTP address for clients that connect to a URL.

For Claude Code, run:

```bash
claude mcp add --scope user imagination -- imagination mcp
```

For Codex, add this to `~/.codex/config.toml`:

```toml
[mcp_servers.imagination]
command = "imagination"
args = ["mcp"]
```

For any other MCP client, run `imagination mcp` as a stdio server.

Edits and comments from an agent are tagged with its name. imagination takes the name from the `IMAGINATION_AGENT` or `REDLINE_AGENT` environment variable, then from the name the MCP client reports, such as Claude Code or Codex. Over HTTP, add `?agent=<name>` to the MCP URL.

Then ask your agent things like:

- "Look at my *Checkout* sketch and tell me what's missing."
- "Review the onboarding sketch and comment on anything confusing."
- "Add an error state to the login sketch."
- "Sketch three layout options for the settings page."
- "What changed between v2 and v4 of the dashboard sketch?"

## Draw

Open http://127.0.0.1:4747 (or run `imagination open`), enter a title and click **New sketch**.

| Tool | Key | Use it to |
|---|---|---|
| Select | `V` | Click or drag a box around elements to select them. Drag to move them, drag the corner handle to resize a box, and press Delete to remove them. Double-click a shape to type a caption in it. |
| Pen | `P` | Draw freehand |
| Box, Ellipse | `R`, `O` | Drag out a shape. Press `F` to fill new shapes. |
| Arrow, Line | `A`, `L` | Drag from start to end |
| Text | `T` | Click and type. Press Enter to finish, or Shift+Enter for a new line. |
| Eraser | `E` | Click or drag over elements to delete them |
| Comment | `C` | Click the sketch to pin a redline comment. Click inside a shape to attach the comment to it, so it follows the shape when you move it. |
| Pan | `H` | Drag to move around. You can also hold Space, or scroll. Pinch or ⌘-scroll to zoom. |

Pick a color or stroke width with an element selected to restyle it. Give an element a **Label** in the side panel ("search field", "payment step") to tell the agent what it is. Labels aren't drawn.

Other shortcuts: `⌘Z` / `⇧⌘Z` undo and redo, `⌘D` duplicates, `⌘A` selects everything, arrow keys nudge (with Shift, by 10), `⌘0` fits the sketch to the screen.

## Versions

Your drawing saves as you go. To keep a snapshot you can compare against, type what changed and click **Save version** (`⌘S`).

When an agent edits a sketch, the edit becomes a separate version that carries the agent's name. If you have unsaved drawing at that moment, it's saved first as a version of yours, so you can always compare your sketch with the agent's change. A notice appears when an agent saves a version. Click **Compare with previous** in it to see what changed.

In the **Versions** tab:

- Click **View** to look at an old version. From there, click **Restore this version** to make it current again (as a new version, so nothing is lost).
- Click **Compare with …** to compare two versions. **Overlay** draws the newer version over the older one: green is added, orange is changed (with a faint outline where it used to be), red dashed is removed. **Side by side** shows them next to each other. Pick other versions from the dropdowns at the top.

## Comments

Comments work the same way as in redline. They're pinned to the sketch with a numbered red marker and listed in the **Comments** tab. Click a comment to jump to its pin, or a pin to find its comment.

- Click inside a shape to pin the comment to it. The pin follows the shape when you move it.
- Agent comments have a purple edge, the agent's name and a kind: **Issue**, **Suggestion**, **Question** or **Nit**.
- Use **Reply**, **Edit**, **Resolve** or **Reopen**, and **Delete** on each comment. Tick **Show resolved** to see resolved ones.
- A comment shows **Reopened** if it was resolved and then opened again, and **Outdated** if the shape it was pinned to was deleted. It shows **Changed since resolved** when that shape changed after the comment was resolved, so you can check the fix is still there.

## Send to Claude

Click **Send to Claude** to open the Claude panel. Like redline, it runs Claude Code headless and shows what Claude does as it works. Pick a task:

- **Update the sketch:** Claude works through your open comments. It changes the drawing (saved as Claude versions you can compare) and resolves or replies to each comment. It can only use imagination, so it can't touch your files.
- **Build it in a repository:** pick a repository, then click **Build in redline**. redline attaches the sketch to that repository's review and starts a Claude run that builds what the sketch shows. The redline page opens in a new tab with the run in its Claude panel, where you answer Claude's questions and review its changes.

Pick **Ask me** to approve anything beyond the task in the panel, or **Auto mode** to let Claude Code's auto mode decide. Both tasks use your redline config (`~/.config/redline/config.json`) for the Claude CLI and model.

## With redline

Run both hubs and they find each other. In redline:

- Open the ⋯ menu and click **Attach a sketch** to attach a new or existing sketch to the review. Attached sketches show at the top of the review.
- Click **Sketch** on a review comment to draw what you mean. The sketch opens in imagination, linked to that comment, and shows where it came from.
- Click **Send to Claude** to send your comments as usual. Claude reads the attached and linked sketches too. Pick **Build the sketches** to have Claude build them.

`redline list` and `REVIEW.md` tell Claude which sketches to read, so `/redline` in Claude Code reads them too, as long as imagination is connected to Claude Code.

## What the agent can do

| Tool | What it does |
|---|---|
| `list_sketches` | Lists sketches with their latest version and open comment count |
| `read_sketch` | Returns a picture of the sketch plus its elements as JSON, an outline, comments and version history. Reads your unsaved drawing too, or any version. |
| `create_sketch` | Starts a sketch, optionally already drawn |
| `edit_sketch` | Adds, updates, moves, deletes or reorders elements, saved as one Claude version. If any op fails, nothing changes. |
| `list_versions`, `compare_versions` | Lists versions, and compares two of them as a list plus an overlay picture |
| `restore_version` | Makes an old version current again |
| `add_comment`, `reply_comment`, `resolve_comment` | Review comments, pinned to an element or a spot. `resolve_comment` also reopens. |

## Where things are stored

Everything lives under `~/.imagination/` (move it with `IMAGINATION_HOME`):

| Path | What |
|---|---|
| `sketches/<id>/meta.json` | Title, dates and the latest version number |
| `sketches/<id>/draft.json` | The current drawing, including unsaved changes |
| `sketches/<id>/versions/0001.json` … | Saved versions, with author and message |
| `sketches/<id>/comments.json` | Comments and replies |
| `trash/` | Deleted sketches. Delete a folder here to remove a sketch for good. |
| `token` | The API token (readable only by you) |
| `hub.json` | How to reach the running hub, which redline reads |
| `hub.log` | The background hub's log |
| `runs/` | Working folder for Claude runs started from imagination |

## CLI

| Command | What it does |
|---|---|
| `imagination` / `imagination serve` | Run the hub in the foreground |
| `imagination start` | Start the hub in the background if it isn't running |
| `imagination open [sketch-id]` | Open the hub or a sketch in your browser |
| `imagination mcp` | MCP server over stdio, for your agent |
| `imagination claude-config` | Print the commands that connect your agent |
| `imagination service install [--dry-run]` / `uninstall` | Let launchd keep the hub running after you log in |

The hub uses port 4747. Set `IMAGINATION_PORT` to change it.

## Develop

```bash
npm test
```

`public/shared.js` holds the element model, ops, diffing and the SVG renderer. The browser and the server both use it, so what the agent sees matches what you drew.

## License

MIT. See [LICENSE](LICENSE). The software comes as is, without warranty of any kind.
