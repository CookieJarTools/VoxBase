# How VoxBase is put together

VoxBase is one Tauri 2 window holding six modules: Mail, Issues, Notes, Git, Code and Voxear. The shell gives
each module a place in the sidebar, the main area and the command palette. A module owns everything else
about itself.

## Layout

```
crates/voxbase_core/        issues and notes: SQLite, no window, unit-tested
crates/<other>/             a module's window-free logic, when it has enough to deserve a crate
../VoxearLauncher/crates/voxear_launcher   the launcher's core, shared with the launcher itself
app/src-tauri/src/
  lib.rs                    the window, and the one Tauri command, `call`
  backend.rs                Ctx (shared state, events) and the router
  bridge.rs                 debug builds only: the same commands over HTTP for a browser tab
  <module>.rs               a module's commands (or <module>/mod.rs once it grows)
app/src/
  shell/                    title bar, sidebar, palette, dialogs, menus, toasts, icons
  theme/                    tokens.css, global.css, app.css (Voxear's components), shell.css
  lib/backend.ts            call() and listen()
  lib/format.ts             ago(), bytes(), fuzzy(), hueOf(), pretty()
  modules/index.ts          the list of modules
  modules/<id>/index.tsx    a module's ModuleDef (default export), plus all of its own files
```

## Back end

The window sends every request through one command. `call('git.status', { repo })` reaches
`git::dispatch(ctx, state, "status", args)`:

```rust
pub struct State { /* what the module keeps between commands */ }
impl State { pub fn new(ctx: &Arc<Ctx>) -> Result<Self> }
pub fn dispatch(ctx: &Arc<Ctx>, state: &State, command: &str, args: Value) -> Result<Value>
```

- Read arguments with `backend::args::<T>(value)?` into a `#[serde(rename_all = "camelCase")]` struct.
  Return with `backend::reply(value)` or `backend::done()`. End the match with `unknown("<module>", command)`.
- `dispatch` runs on a blocking thread pool, so it may block. Anything long-lived (a sync worker, a terminal,
  a language server) runs on a thread the module starts, and reports through `ctx.emit("event-name", payload)`.
  Keep an `Arc<Ctx>` clone for that. Prefix event names with the module: `git-progress`, `mail-changed`.
- Errors are `anyhow`. The message reaches the user as it is, so write it for them: say what couldn't be done
  and why, in plain words.
- A module's files live under `ctx.home.join("<module>")`.
- `State` must be `Send + Sync`; put changing state behind a `Mutex`.
- Add crates under the module's `# --- <module> ---` heading in `app/src-tauri/Cargo.toml`, or in the
  module's own crate. Leave the root `Cargo.toml` alone: `crates/*` is already a member.
- Windows and Linux both matter. No Unix-only API without a `cfg` and a Windows counterpart.

Because commands don't depend on Tauri, the debug build can serve them over HTTP (`voxbase --bridge`, or
`VOXBASE_DEV_BRIDGE=1` beside the window) and the front end runs against the real back end in a browser at
`http://localhost:1440`. Tauri plugins (file dialogs, opener) only exist inside the window: check `inTauri`
from `lib/backend.ts` and offer a text field or do nothing in a browser.

## Front end

`modules/<id>/index.tsx` default-exports a `ModuleDef` (`shell/modules.ts`):

- `View` fills the main area. It stays mounted once opened and is hidden while another module is in front.
- `Nav` is the module's own navigation, shown in the sidebar under the module list.
- `useBadge` is a hook returning the count beside the module's name.
- `commands()` returns palette entries; `onKey(event)` handles shortcuts while the module is in front and no
  text field has focus.

State is a zustand store per module. Styles are plain CSS in the module's folder, imported from its
`index.tsx`, with class names prefixed by the module (`git-`, `mail-`). Colours, radii, spacing and type sizes
come from `theme/tokens.css`; never write a raw colour for chrome.

Shared pieces to use rather than rebuild:

- `shell/store.ts`: `toast`, `fail` (for `.catch(fail)`), `confirm`, `prompt`, `menuAt`, `useShell`.
- `shell/Icon.tsx`: stroke icons. Add a path there when one is missing.
- `theme/app.css`: `.btn` (`-primary`, `-ghost`, `-danger`, `-sm`), `.icon-btn`, `.input`, `.search`,
  `.field`/`.label`, `.chip`, `.dialog` + `.overlay`, `.menu`, `.empty`, `.banner`, `.progress`, `.switch`,
  `.segmented`, `.row`, `kbd`.
- `theme/shell.css`: `.bar` (a module's top strip), `.split`/`.pane`, `.scroll`, `.nav-heading`, `.nav-item`,
  `.nav-dot`.

The shell keeps `Ctrl+K` (palette) and `Ctrl+1`…`Ctrl+6` (modules) for itself.

## Look

Voxear's design system, tuned towards Linear: near-black neutral surfaces told apart by lightness rather than
borders, one indigo accent used sparingly, Inter at 13px, 36px rows in dense lists (`--row-dense`), hairline
dividers (`--line-faint`), short ease-out motion. Text is sentence case. Buttons start with a verb.

## Links between modules

Modules never import each other. They meet in `shell/links.ts`, where everything that can be pointed at has
a reference, `kind:id`:

| Reference | Owner |
| --- | --- |
| `issue:12`, or `issue:VOX-12` where a key is written in text | Issues |
| `note:5`, or `note:=Title` for a `[[Title]]` written outside the notes | Notes |
| `commit:<repository>@<hash>`, `branch:<repository>@<name>`, `repo:<path>` | Git |
| `file:<path>` or `file:<path>:<line>` | Code |
| `project:<folder>` | Voxear |
| `mail:<id>` | Mail |

A module takes part by registering, as its code loads:

- `registerLinkKind({ kind, label, icon, describe, open, search })` for each kind it owns. With that, any
  module can show the thing (`describeRef`), jump to it (`openRef`), and offer it in the "Link to…" picker.
- `registerAction([kinds], { label, icon, run })` for what it can do with another module's things: Git adds
  "Start a branch for this issue" to issues, Code adds "Open in Code" to repositories, projects and files.
  A module puts `...actionsFor(ref)` in the menu of each of its own things to pick these up.
- `registerMentions({ label, find })` to say where a piece of text such as an issue key turns up in its
  things. `<Mentions text="VOX-12" />` shows every module's answers.

Stored links (`links.add(a, b)`, shown by `<Linked of={ref} />`) are pairs of references in VoxBase's database,
visible from both ends. `<RefText>` and `<Prose>` turn issue keys in plain text and Markdown into links, for
the project keys that exist. A new kind also needs an entry in `OWNERS` in `shell/links.ts`, so its module is
loaded the first time one of its references is met.
