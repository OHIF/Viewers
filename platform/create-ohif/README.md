# create-ohif

Scaffold OHIF Viewer extensions and modes, and migrate them to a new release.
It needs Node 24 or later.

## Usage

    pnpm create ohif my-extension
    node platform/create-ohif/bin/create-ohif.mjs codemod ./modes/my-mode ./config/app-config.js --dry-run

## Running a local copy

`pnpm create ohif` always downloads create-ohif from npm. To run the copy in an
OHIF checkout instead (to test unreleased changes, or before a version is
published), call its entry point with Node:

    node <checkout>/platform/create-ohif/bin/create-ohif.mjs my-ext --template extension

The options are the same, and edits to the checkout take effect on the next run.
`codemod` and `migrate` parse source files, so they need the checkout's
dependencies (`pnpm install`).

## Arguments

```
create-ohif [name] [options]
create-ohif migrate <path> [--dry-run]
create-ohif codemod <path...> [--dry-run]

  -t, --template <workspace|extension|mode|deployment>
      --scope <@scope>   prepended when the positional name is unscoped; quote it ('@acme')
      --modules <csv>    extension only; subset of: viewport,panel,commands,sopClassHandler,toolbar,hangingProtocol
      --in-tree          scaffold into extensions/|modes/ of the enclosing OHIF checkout
      --dir <path>       parent folder for the new package's folder (default: the
                         current folder); ignored with --in-tree
  -y, --yes              non-interactive; requires name and --template;
                         defaults: modules=viewport, description auto
      --help             print this message
      --version          print the create-ohif version
```

When arguments are omitted (and stdin is a TTY), an interactive prompt flow
collects the name, template, extension modules, and description. Non-TTY
stdin implies `--yes` semantics.

## Migrating to OHIF 3.15

Use the CLI in an installed 3.15 checkout to try unreleased changes.

    node platform/create-ohif/bin/create-ohif.mjs codemod ./extensions ./modes --dry-run
    node platform/create-ohif/bin/create-ohif.mjs migrate ./path-to-your-plugin --dry-run

Once a 3.15 beta with the codemods is published, check that
`pnpm create ohif@beta --help` lists `codemod` before running the npm package.

    pnpm create ohif@beta codemod ./extensions ./modes --dry-run
    npm create ohif@beta -- codemod ./extensions ./modes --dry-run

| Command             | Changes                                        | Use it on                                                                               |
| ------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------- |
| `codemod <path...>` | Source only                                    | Plugins, a workspace, a fork's `extensions/` and `modes/`, `app-config.js`, JSONC files |
| `migrate <path>`    | Packaging, then the same changes to the source | One extension or mode, also one that the old OHIF CLI made                              |

Commit your work before applying changes. `--dry-run` prints the report without
writing files. Run the same command without that flag to apply the rewrites.

- Each `[rewrite]` line identifies a change the CLI can make. If it includes
  `Check:`, verify the result in the viewer.
- Each `[flag]` line identifies code that needs a decision. Review the suggested
  replacement in the [migration guide](https://docs.ohif.org/migration-guide/3p14-to-3p15/).

Run your formatter on the changed files. A second pass should find no more
rewrites and will list any flags that still need attention.

### What it rewrites

| Area | Examples of changes |
| --- | --- |
| Module IDs and buttons | Rename the `stack` SOP class handler to `image`, replace the tracked viewport with the Cornerstone viewport and rename `modalityLoadBadge` to `findingsBadge`. |
| Modes | Remove dedicated SEG, RTSTRUCT and parametric map layout entries. Remove unused `SRToolGroup` setup and replace unmodified copies of `getReferenceLineColor`. |
| Protocols and JSONC customizations | Set `viewportType` to `'planar'` for stacks and volumes. Remove `hydrateseg` groups, rename `stackImage` to `imageSlice` and remove `imageLoadStrategy`. Move a numeric `opacity` to the layer or rename an array to `colormap.opacityMapping`. |
| Site configuration | Convert `useCPURendering` and `genericViewports` settings to `renderBackend`. Rename `strictZSpacingForVolumeViewport` to `strictSliceSpacing`. |
| Services | Replace `setDisplaySetMetadataInvalidated` with `notifyDisplaySetUpdated`, convert segment jumps to `jumpToSegment` options and move tool configuration calls to the tool group. |

### What to review manually

- **Ambiguous code.** Spreads, computed keys, duplicate keys and values only
  known at runtime can change the meaning of a rewrite. The CLI flags changes
  it cannot resolve safely. Review pane assignments, readiness, hydration,
  custom SOP class handlers and measurement storage.
- **Files and external IDs.** The CLI reads JavaScript, TypeScript, JSX, TSX
  (including their module variants) and JSONC. Check plain JSON, HTML, URLs,
  database records and IDs assembled at runtime separately.
- **Implicit defaults.** If a pane sets `orientation` and omits `viewportType`,
  3.15 applies the orientation that the old stack ignored. If the site omitted
  the spacing setting, review the new default of `strictSliceSpacing: true`.
- **Cornerstone imports.** For direct calls to `@cornerstonejs/*`, run
  `cornerstone-migrate` from `@cornerstonejs/codemods` as well.

### Packaging

`migrate` updates an extension or mode created with the old OHIF CLI to the
current plugin contract. It identifies the package from its `ohif-extension`
or `ohif-mode` keyword or, inside an OHIF checkout, its location under
`extensions/` or `modes/`. Without either clue it stops before writing changes.

### Adding a release

Create a folder under `codemods/`, export `version` and `migrate(files)` from
its `index.mjs` and register it in `codemods/index.mjs`. The CLI runs every
release in order so a plugin can skip releases. Use `codemods/source.mjs` to
resolve names and values and to apply edits that preserve side effects.

- Add rewrite cases and examples that must stay unchanged to `tests/codemods.test.mjs`.
- Use `test/fixtures/ohif-3.14` as an example of a before-and-after workspace.
- Extend `tests/codemod-cli.test.mjs` to exercise the CLI and the packed package.
  It also checks the repository's own modes, extensions and configurations
  for rewrites and unexpected flags.

## Extension modules

| Module key        | Emits                                                              |
| ----------------- | ------------------------------------------------------------------ |
| `viewport`        | `src/getViewportModule.tsx`, `src/viewports/ExampleViewport.tsx`   |
| `panel`           | `src/getPanelModule.tsx`, `src/panels/ExamplePanel.tsx`            |
| `commands`        | `src/commandsModule.ts`                                            |
| `sopClassHandler` | `src/getSopClassHandlerModule.ts`, `src/getCustomizationModule.ts` |
| `toolbar`         | `src/getToolbarModule.tsx`                                         |
| `hangingProtocol` | `src/getHangingProtocolModule.ts`                                  |

Unselected modules leave neither files nor references in `src/index.tsx`.

The example viewport calls its `onViewportReady` prop once it shows its
display sets, since the grid waits for every pane to do so. The example SOP
class handler declares a split-rule handler name and an `extendDisplaySet`
(the display set service no longer calls `getDisplaySetsFromSeries`); its
split rule is the customization module entry that a mode applies in its
`onModeEnter`.

## In-tree workflow

Run from anywhere inside an OHIF Viewers checkout (detected by walking up to a
directory containing both `pnpm-workspace.yaml` and
`platform/app/pluginConfig.json`), or pass `--in-tree` explicitly:

    node platform/create-ohif/bin/create-ohif.mjs my-ext --template extension --in-tree

The scaffold lands in `extensions/<name>` or `modes/<name>` with
`workspace:*` peer ranges and minimal devDependencies. Afterwards:

1. Add the printed entry to `platform/app/pluginConfig.json` (or run
   `pnpm plugin add <packageName>`).
2. Run `pnpm run install:update-lockfile` to register the new workspace
   package (a deliberate lockfile update).

Standalone scaffolds instead stamp `^<version>` peer ranges matching the
create-ohif release, and print the runtime-descriptor and directory-mode
pluginConfig snippets for loading the built package into a host viewer.

## Releasing

CI publishes this package with the rest of the monorepo: `publish-version.mjs`
stamps its version on every release and `publish-package.mjs` publishes it,
with `--tag beta` from master and the default `latest` tag from `release/*`.
Until the first stable release, `publish-package.mjs` also moves `latest` to
each new master beta, so plain `pnpm create ohif` always gets the current beta.
Once a stable version is `latest`, master betas no longer move it.
