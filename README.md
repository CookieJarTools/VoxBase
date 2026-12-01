# VoxBase

Mail, issues, notes, git, code and the Voxear launcher in one window, for Windows and Linux.

VoxBase lives beside the apps it grew out of rather than replacing them, and shares their settings where they
keep them in files, so nothing is set up twice.

| Module | What it is |
| --- | --- |
| Mail | [Postie](https://github.com/CookieJarTools/Postie): every account in one inbox, offline first |
| Issues | A local tracker: projects, cycles, labels, a list and a board |
| Notes | Linked Markdown notes: `[[links]]`, backlinks, tags, search and a graph |
| Git | [CrumbTree](https://github.com/CookieJarTools/CrumbTree): the commit graph, staging, rebase, worktrees, LFS |
| Code | [Whisk](https://github.com/CookieJarTools/Whisk): an editor with language servers, a debugger and a terminal |
| Voxear | [Voxear Launcher](https://github.com/CookieJarTools/VoxearLauncher): engine versions and projects |

The modules are linked. An issue key such as `VOX-12` opens the issue wherever it is written: in a note, a
commit message or an email subject. Anything can be linked to anything else and shows the link from both ends,
and each module offers what it can do with the others' things: start a branch for an issue, make an issue from
an email, open a repository in the editor.

## Install

Download the latest [release](https://github.com/CookieJarTools/VoxBase/releases/latest).

- **Windows:** run `VoxBase_*_x64-setup.exe`.
- **Linux:** make `VoxBase_*_amd64.AppImage` executable and run it. There is also a `.deb`.

VoxBase updates itself from there: it looks for a newer release when it starts, and installs one when you say
so, after checking it against the signing key built into the app. A copy installed from the `.deb`, or built
from source, is updated the way it was installed.

## Build

Needs Rust, Node, and on Linux the WebKitGTK 4.1 development packages.

```
cd app
npm install
npm run tauri dev
```

`npm run tauri build` makes the installers. It signs the update files, so it needs `TAURI_SIGNING_PRIVATE_KEY`
set; without the key, set `bundle.createUpdaterArtifacts` to `false` in `app/src-tauri/tauri.conf.json` to
build unsigned installers for yourself.

To release, set the version in `Cargo.toml`, `app/package.json` and `app/src-tauri/tauri.conf.json`, then push
a tag `v<version>`. The release workflow builds both systems and publishes them.

[docs/modules.md](docs/modules.md) describes how a module is built, and [docs/upstream.md](docs/upstream.md)
where each one came from.

## Licence

[PolyForm Shield 1.0.0](LICENSE.md).
