# AGENTS.md — {{name}} (OHIF extension)

## What this package is

An OHIF v3 extension built as a UMD bundle (plugin Contract v1). The default export of
`src/index.tsx` is the extension object; its `id` MUST equal package.json `name`. The deployable
artifact is `dist/index.umd.js` (the extension's CSS is injected by that bundle at runtime).

## Commands

- `pnpm dev` — watch build (development UMD to `dist/`)
- `pnpm build` — production UMD to `dist/`
- `pnpm test` — headless contract smoke test (`src/__tests__/extension.test.ts`)
- `pnpm typecheck` — `tsc --noEmit`

## Hard rules (violating any breaks loading in the host)

1. `src/id.ts` derives `id` from package.json `name`. Never hardcode a different id.
2. Every module entry needs a `name` (the host throws otherwise). The module id becomes
   `<id>.<moduleType>.<name>`.
3. Never bundle or import copies of: `react`, `react-dom`, `react/jsx-runtime`,
   `react-router`, `react-router-dom`, `i18next`, `react-i18next`, `@ohif/*`,
   `@cornerstonejs/*`, `dcmjs`, `loglevel`, `gl-matrix`, `vtk.js`. They are externals
   (see `.rspack/pluginExternals.js`): the build leaves them for the host to provide.
   The host provides as runtime globals the stable shared set (`react`, `react-dom`,
   `react/jsx-runtime`, `@ohif/core`, `@ohif/ui-next`, `@ohif/i18n`,
   `@ohif/extension-default`, `@ohif/extension-cornerstone`, `@cornerstonejs/core`,
   `@cornerstonejs/tools`, `@cornerstonejs/utils`, `@cornerstonejs/metadata`, `dcmjs`, `loglevel`, `gl-matrix`, `react-router`, `react-router-dom`,
   `i18next`, `react-i18next`) plus every extension and mode compiled
   into the viewer once it has loaded, shared as-is with no compatibility promise.
   Most extensions load only when a mode needs them; for a runtime extension to
   import one, the deployer also lists it by name in `window.config.extensions`,
   which loads it first. Anything
   else these patterns match, such as other `@cornerstonejs/*` packages or `vtk.js`,
   has no host global: a runtime-loaded extension that imports it resolves it to
   `undefined` at load and breaks. To use code another extension registers, prefer
   `extensionManager.getModuleEntry(...)` over importing it.
4. Never import `@ohif/ui` — it is legacy and the host does not provide it to runtime plugins.
   Use `@ohif/ui-next`.
5. Do not edit `output.library` / `externals` in `.rspack/` — that is the host contract.
6. Keep `keywords: ["ohif-extension"]` and the `@ohif/core` peerDependency range accurate. The
   host does not read the peer range; it refuses to load a runtime extension whose
   `coreVersionRange` (in its runtime descriptor, see README.md) does not match the host
   version, so keep that value in step with the peer range.
7. Keep package.json `module` pointing at `src/index.tsx` — directory-mode loading
   (pluginConfig `directory`) resolves the package through that field.
8. CSS is injected at runtime by the bundle (style-loader), self-contained (Tailwind scans only
   this package; preflight stays off). Never rely on host stylesheets.
9. Publish with `pnpm publish` (publishConfig field rewrites do not work with the npm CLI).

## Module map

| File                            | Module type           | Registered id                                        |
| ------------------------------- | --------------------- | ---------------------------------------------------- |
| src/getViewportModule.tsx       | viewportModule        | `{{name}}.viewportModule.example`                    |
| src/getPanelModule.tsx          | panelModule           | `{{name}}.panelModule.examplePanel`                  |
| src/commandsModule.ts           | commandsModule        | commands in context `DEFAULT`                        |
| src/getSopClassHandlerModule.ts | sopClassHandlerModule | `{{name}}.sopClassHandlerModule.example`             |
| src/getCustomizationModule.ts   | customizationModule   | `{{name}}.customizationModule.exampleDisplaySetRule` |
| src/getToolbarModule.tsx        | toolbarModule         | `{{name}}.toolbarModule.evaluate.*`                  |
| src/getHangingProtocolModule.ts | hangingProtocolModule | `{{name}}.hangingProtocolModule.example`             |

(Only the module types selected at scaffold time exist in this checkout.)

## Adding functionality

- Command: add to `definitions` in `src/commandsModule.ts` (defaultContext `DEFAULT`).
- Panel: `{ name, iconName, iconLabel, label, component }` in `src/getPanelModule.tsx`.
- Viewport: `{ name, component }` in `src/getViewportModule.tsx`. The component calls its
  `onViewportReady` prop once it shows the pane's display sets; a layout is not ready until
  every pane calls it (see
  [Viewport module](https://docs.ohif.org/platform/extensions/modules/viewport#ready-and-committed)).
- SOP class handler: `{ name, sopClassUids, handlerNames, extendDisplaySet }` in
  `src/getSopClassHandlerModule.ts`, and a split rule that names the handler, registered in
  `src/getCustomizationModule.ts` for a mode to apply in its `onModeEnter`. The display set
  service does not call `getDisplaySetsFromSeries` (see
  [SOP Class Handler](https://docs.ohif.org/platform/extensions/modules/sop-class-handler#a-handler-for-a-private-sop-class)).
- Hanging protocol: `{ name, protocol }` in `src/getHangingProtocolModule.ts` (auto-registered
  with the HangingProtocolService when `protocol` is present).
- Another module type: create `src/get<Type>Module.ts(x)` with a default-exported getter and add
  it as a property of the object in `src/index.tsx`.

## Services

Access via `servicesManager.services` (destructure by name). Subscribe via
`service.subscribe(EVENT, cb)` and unsubscribe on cleanup; prefer pub-sub over polling effects.

The default install has no `@ohif/*` package, so these objects are untyped. To type them, follow
README.md "Typed OHIF APIs": the host's packages as exact devDependencies at the host's versions
(never `dependencies`), `src/ohif.d.ts`, and `withAppTypes` on the module getters. Import host
packages by their bare name only.

## Testing

`pnpm test` runs the headless harness (`src/__tests__/harness.ts` — mock managers mirroring the
host's registration contract, no browser, no `@ohif/core` install). Rendering cannot be tested
here — see docs 'Building OHIF extensions with an agent' → Testing for the viewer-in-docker +
Playwright flow.

## Reference

- Contract: https://docs.ohif.org/platform/extensions/building-with-agents
- Reference implementation: https://github.com/OHIF/extension-example
