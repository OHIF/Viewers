# {{name}}

{{description}}

An OHIF Viewer extension (UMD plugin Contract v1). The deployable artifact is
`dist/index.umd.js` (styles are injected by the bundle at runtime, so there is no
separate stylesheet to serve).

## Quickstart

```bash
pnpm install
pnpm dev        # watch build
pnpm build      # production build to dist/
pnpm test       # headless registration smoke test
pnpm typecheck
```

## Load into OHIF

### 1. Runtime descriptor (no viewer rebuild)

Host the built `dist/` at `/plugins/{{dirName}}/` next to the viewer and add a descriptor to
`app-config.js` under `extensions`:

```js
{
  packageName: '{{name}}',
  importPath: '/plugins/{{dirName}}/index.umd.js',
  globalName: '{{name}}', // UMD contract: the global equals the package name
  coreVersionRange: '{{coreRange}}',
}
```

### 2. Local checkout, directory mode

In an OHIF Viewers checkout, add to `platform/app/pluginConfig.json` under `extensions`:

```json
{ "packageName": "{{name}}", "directory": "~/path/to/{{dirName}}" }
```

The host compiles this package from source (`module: src/index.tsx`) — no build needed here.

### 3. From npm

Publish this package, then in an OHIF Viewers checkout run:

```bash
pnpm plugin add {{name}}
```

## Typed OHIF APIs (optional)

This package type-checks without any `@ohif/*` install, so `servicesManager` and the services are
untyped. To type them, add the host's packages as exact devDependencies. They are types only: the
build leaves them to the host, and `dist/index.umd.js` does not change.

```bash
OHIF=x.y.z  # the @ohif/core version of the viewer you deploy to
pnpm add -D -E @ohif/core@$OHIF @ohif/ui-next@$OHIF @ohif/extension-default@$OHIF @ohif/extension-cornerstone@$OHIF
# Cornerstone3D at the version that @ohif/core pins
CS=$(node -p "require('@ohif/core/package.json').peerDependencies['@cornerstonejs/core']")
pnpm add -D -E @cornerstonejs/core@$CS @cornerstonejs/tools@$CS @cornerstonejs/metadata@$CS @cornerstonejs/utils@$CS
```

Then add `src/ohif.d.ts`, which puts the services of `@ohif/extension-cornerstone` on
`servicesManager.services` in every file, and type the host objects with the global `withAppTypes`:

```ts
// src/ohif.d.ts
import type {} from '@ohif/extension-cornerstone/types';
```

```ts
// src/getPanelModule.tsx
export default function getPanelModule({ servicesManager, commandsManager }: withAppTypes) {
  const { displaySetService, cornerstoneViewportService } = servicesManager.services;
  // ...
}
```

- Use the host's exact versions. Another Cornerstone3D version is a second copy whose types do not
  match the ones the services return.
- `autoInstallPeers: false` stays: these eight packages are what the types need. `@ohif/i18n` is
  not one of them. If you add it, add `i18next` at the version it pins too, or its default export
  is `any`.
- Import host packages by their bare name. A subpath such as `@cornerstonejs/core/utilities` has
  no host global, and in directory mode it resolves to these local copies (see
  [Develop Out-of-Tree](https://docs.ohif.org/development/out-of-tree#typed-ohif-apis-optional)).

## Publishing

```bash
pnpm publish
```

Use pnpm, not npm: `publishConfig` rewrites `main`/`module` to `dist/index.umd.js` at pack time,
which the npm CLI does not support. `dist/index.umd.js` is the single artifact a deployment serves;
the extension's CSS is injected by that bundle at runtime.
