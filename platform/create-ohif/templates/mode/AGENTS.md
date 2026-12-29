# AGENTS.md — {{name}} (OHIF mode)

## What this package is

An OHIF v3 mode (a viewer workflow) built as a UMD bundle (plugin Contract v1). The default
export of `src/index.ts` is the mode object `{ id, modeFactory, extensionDependencies }`; its
`id` MUST equal package.json `name`. The deployable artifact is `dist/index.umd.js` (modes ship
no CSS — components come from extensions).

## Commands

- `pnpm dev` — watch build (development UMD to `dist/`)
- `pnpm build` — production UMD to `dist/`
- `pnpm test` — headless contract smoke test (`src/__tests__/mode.test.ts`)
- `pnpm typecheck` — `tsc --noEmit`

## Hard rules (violating any breaks loading in the host)

1. `src/id.ts` derives `id` from package.json `name`. Never hardcode a different id.
2. Never bundle or import copies of: `react`, `react-dom`, `react/jsx-runtime`,
   `react-router`, `react-router-dom`, `i18next`, `react-i18next`, `@ohif/*`,
   `@cornerstonejs/*`, `dcmjs`, `loglevel`, `gl-matrix`, `vtk.js`. They are externals
   (see `.rspack/pluginExternals.js`): the build leaves them for the host to provide.
   The host provides as runtime globals the stable shared set (`react`, `react-dom`,
   `react/jsx-runtime`, `@ohif/core`, `@ohif/ui-next`, `@ohif/i18n`,
   `@ohif/extension-default`, `@ohif/extension-cornerstone`, `@cornerstonejs/core`,
   `@cornerstonejs/tools`, `@cornerstonejs/utils`, `@cornerstonejs/metadata`, `dcmjs`, `loglevel`, `gl-matrix`, `react-router`, `react-router-dom`,
   `i18next`, `react-i18next`) plus every extension and mode compiled
   into the viewer once it has loaded, shared as-is with no compatibility promise.
   Most extensions load only when a mode needs them; for a runtime mode to import
   one, the deployer lists it in `window.config.extensions` so it loads at startup.
   Anything
   else these patterns match, such as other `@cornerstonejs/*` packages or `vtk.js`,
   has no host global: a runtime-loaded plugin that imports it resolves it to
   `undefined` at load and breaks. To use code an extension registers, prefer
   `extensionManager.getModuleEntry(...)` over importing it.
3. Never import `@ohif/ui` — it is legacy and the host does not provide it to runtime plugins.
   Use `@ohif/ui-next`.
4. Do not edit `output.library` / `externals` in `.rspack/` — that is the host contract.
5. Keep `keywords: ["ohif-mode"]` and the `@ohif/core` peerDependency range accurate. The host
   does not read the peer range; it refuses to load a runtime mode whose `coreVersionRange`
   (in its runtime descriptor, see README.md) does not match the host version, so keep that
   value in step with the peer range.
6. Keep package.json `module` pointing at `src/index.ts` — directory-mode loading
   (pluginConfig `directory`) resolves the package through that field.
7. Every extension listed in `extensionDependencies` must be present in the host (bundled into
   the viewer or itself loaded as a runtime extension); the host validates them before the mode
   becomes routable. Every namespaced id the mode references
   (`<extensionId>.<moduleType>.<name>`) must come from one of those extensions.
8. Publish with `pnpm publish` (publishConfig field rewrites do not work with the npm CLI).

## Anatomy

| File                          | Role                                                            |
| ----------------------------- | --------------------------------------------------------------- |
| src/index.ts                  | mode object + `modeFactory` (routes, lifecycle, tool bindings)  |
| src/id.ts                     | id derived from package.json name (contract by construction)    |
| src/toolbarButtons.ts         | toolbar button definitions registered in `onModeEnter`          |
| src/__tests__/mode.test.ts    | headless contract smoke test                                     |

`modeFactory` returns: `routeName` (URL segment), `displayName`, `onModeEnter` (tool groups +
toolbar), optional `onModeExit` (release mode subscriptions here, services close their own dialogs), `isValidMode` (offered per study), `routes[].layoutTemplate` (layout
module id + panel/viewport namespaces), `extensions`, `hangingProtocol`, `sopClassHandlers` (the
handlers of the split-rule handler names the mode shows; the first that declares a name serves it).

## Adding functionality

- Another panel/viewport: reference its namespaced id in `layoutTemplate` props and make sure
  the owning extension is in `extensionDependencies`. A viewport shows the display sets whose
  `SOPClassHandlerId` its `displaySetsToDisplay` lists.
- Another kind of object: list the extension's SOP class handler in `sopClassHandlers`, map it to
  a viewport, and apply the split rule that names its handler (often a customization module
  entry of the extension) in `onModeEnter`, before the study loads:
  `customizationService.setCustomizations(['<extensionId>.customizationModule.<name>'])`.
- Another tool: add its binding in `onModeEnter`, a button in `src/toolbarButtons.ts`, and list
  the button id in `toolbarService.updateSection`.
- Strings are plain string literals on purpose — do not add an `i18next` import; a standalone
  mode must not depend on host-internal i18n wiring.

## Types

The default install has no `@ohif/*` package, so `servicesManager` and the services are untyped.
To type them, follow README.md "Typed OHIF APIs": the host's packages at the host's exact
versions, and `@types/react`, as devDependencies (never `dependencies`), `src/ohif.d.ts`, and
`withAppTypes` on `onModeEnter` and `onModeExit`. Import host packages by their bare name only.

## Testing

`pnpm test` runs a headless vitest smoke test against the mode object (no browser, no
`@ohif/core` install). Rendering cannot be tested here — see docs 'Building OHIF extensions
with an agent' → Testing for the viewer-in-docker + Playwright flow.

## Reference

- Contract: https://docs.ohif.org/platform/extensions/building-with-agents
- Reference implementation: https://github.com/OHIF/extension-example
