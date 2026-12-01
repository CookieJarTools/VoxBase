# Where each module came from

VoxBase lives beside the apps it grew out of; it does not replace them. Each module started as a copy or a
port of one of them, so a fix or feature in the original has to be brought across by hand. This page records
the commit each port was taken from. To catch a module up, diff the original from that commit to its current
one, bring the changes over, and update the commit here.

| Module | Original | Ported from | What VoxBase holds |
| --- | --- | --- | --- |
| Voxear | VoxearLauncher | shared, not ported | Nothing of its own: `app/src-tauri` depends on the launcher's `crates/voxear_launcher` from its GitHub repository at the commit pinned in `app/src-tauri/Cargo.toml`. Moving that `rev` on takes launcher fixes into VoxBase. `.cargo/config.toml.example` builds against a checkout beside this one instead. Only the UI is a port: the launcher's React UI at `1d667be` (2026-11-30), moved onto the shell's dialogs and menus. |
| Git | CrumbTree | `99bdb97` (v0.2.0) | `app/src/modules/git`: CrumbTree's git logic, parsers and screens, calling a Rust runner instead of Node. Compact Mode and the `crumbtree://` scheme left out. |
| Code | Whisk | `bc306c8` (v0.3.2 + 1) | `app/src/modules/editor` and `app/src-tauri/src/editor`: Whisk's editor. Its commit view, push/pull and branch switching go to the Git module; compact mode and the updater left out. |
| Mail | Postie (EmailTool) | `97b4c0b` (v0.1.4) | `crates/voxbase_mail`: Postie's mail back end, made to build on Windows and run without the daemon. The screens are a React rewrite of Postie's egui ones. |

Issues and Notes are VoxBase's own.

## What is shared while both run

Nothing here needs carrying across by hand:

- Voxear: the launcher's data folder (`~/.local/share/voxear`, `%LOCALAPPDATA%\Voxear`).
- Git: CrumbTree's `config.json`, when it exists.
- Code: `~/.whisk/settings.json`, project `.whisk/` files, and `~/.whisk/plugins` and `debuggers`. Whisk reads
  and writes that settings file from the commit after `bc306c8` that adds `src/store/shared.ts`.
- Mail: Postie's `settings.json` and `credentials.json`, when `~/.config/postie` exists. The mail cache is
  copied once and then kept apart.
