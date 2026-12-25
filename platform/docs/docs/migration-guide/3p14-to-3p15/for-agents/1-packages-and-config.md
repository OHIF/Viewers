---
id: packages-and-config
sidebar_position: 1
title: Packages and configuration
summary: Update peer ranges, imports and the build of an OHIF plugin for Cornerstone 6, rename the site settings that stop the viewer at startup, and check a host or a fork before release.
---

# Packages and configuration

Start here. The other pages assume that the project installs against the 3.15
packages and that the viewer starts.

## Update the packages

A plugin built against Cornerstone 5 can load in 3.15 and fail later, when it
calls an API that has changed. Rebuild every extension and mode.

The viewer supplies one instance each of `@cornerstonejs/core`,
`@cornerstonejs/tools`, `@cornerstonejs/metadata` and `@cornerstonejs/utils`.
Leave them external in a runtime plugin. A bundled second copy has its own
registries, tool groups and annotations, and none of them reach the viewer.

The viewer pins `6.0.0-beta.31` exactly. Develop a plugin against that release,
and give it a caret range as its peer, so that it also accepts a later 6.0 release.

```json title="package.json"
{
  "peerDependencies": {
    "@cornerstonejs/core": "^6.0.0-beta.31",
    "@cornerstonejs/tools": "^6.0.0-beta.31"
  }
}
```

A stable `^6.0.0` range excludes the beta. For a standalone plugin on an older major version,
`create-ohif migrate` writes `^6.0.0-beta.30`, which accepts beta.31. It keeps a range that is already on
version 6, even one that excludes beta.31, such as `^6.0.0`. Check each range that it keeps. Use
`^6.0.0-beta.31` if your plugin calls an API that is new in beta.31.

Three other packages need attention.

- **Unshared Cornerstone packages.** Adapters, image loaders and segmentation
  packages have no runtime global. Match the release of the viewer, and compile
  code that needs them into the viewer.
- **vtk.js.** The viewer moved from `@kitware/vtk.js` 36.4.1 to 38.2.20. Check
  code that uses vtk.js directly.
- **PolySeg.** Remove `@icr/polyseg-wasm`. Cornerstone ships
  `@cornerstonejs/polyseg-wasm` and loads it through
  `@cornerstonejs/polymorphic-segmentation`.

The [shared host packages](../../../configuration/configurationFiles.md#shared-host-packages)
table lists every package that the viewer exposes at runtime.

### Import types from the package entry

The SDK publishes TypeScript declarations for its package entry points. Deep
imports into OHIF sources are not part of the contract. This change appears in
every built-in mode.

```diff title="modes/microscopy/src/toolbarButtons.ts"
-import type { Button } from '@ohif/core/types';
+import type { Types } from '@ohif/core';
 import i18n from 'i18next';

-const toolbarButtons: Button[] = [
+const toolbarButtons: Types.Button[] = [
```

`AppTypes` and `withAppTypes` are global types that come with `@ohif/core`.

### Update the packaging of a standalone plugin

Run [`create-ohif migrate`](./index.md#ohif-codemods) on the package. For a plugin
on the CLI-era layout it replaces the webpack configuration, fixes `main` and
`files`, and moves shared packages to `peerDependencies`. The
[packaging guide](../../3p13-to-3p14/cli-era-extensions.md) explains each packaging line of the
report. A plugin that already follows the `create-ohif` template usually needs only
the version changes above.

## Site configuration

Check every configuration file, including the ones that are mounted into a
container and never reach the repository. The
[OHIF codemod](./index.md#ohif-codemods) reads `app-config.js` files and JSONC
customizations. It renames the first three settings below, and the module IDs and
protocol fields inside them.

| Before | After | What happens if you leave it |
| --- | --- | --- |
| `useCPURendering: true` | `renderBackend: 'cpu'` | The viewer stops with a configuration error |
| `useCPURendering: false` | Omit it, or use `renderBackend: 'auto'` | The viewer stops with a configuration error |
| `strictZSpacingForVolumeViewport` | `strictSliceSpacing` with the same boolean | The viewer stops with a configuration error |
| `genericViewports` | Remove it. Move `viewportRendering` to `renderBackend`, and write `'webgl'` as `'gpu'`. | The viewer stops with a configuration error |
| `useGenericViewport`, `useNorm16Texture`, `preferSizeOverAccuracy`, `useSharedArrayBuffer` | Remove them | Ignored without a message |
| `disableConfirmationPrompts` | Remove it. The hydration prompts it skipped are gone. | Ignored without a message |
| `config/default_16bit.js` | `config/default.js` | The file no longer exists |
| `?useNextViewports=true` | Remove it from bookmarks and links | Ignored without a message |
| `?viewportRendering=cpu` | `?renderBackend=cpu` | Ignored without a message |
| `?customization=split/enableNewSplit` | Remove it. The split rules are always on. | Skipped with a console warning |

Check sites that omitted the old spacing setting. In 3.14 the viewer allowed
Cornerstone to fall back to metadata when image positions gave no usable slice
spacing. In 3.15 `strictSliceSpacing` defaults to `true`. To keep the old
fallback, set it to `false` and test a series that needs it.

If a file has both `useCPURendering` and `genericViewports.viewportRendering`, carry
over the second one, because it won in 3.14. It could also name a different backend
for each viewport type. `renderBackend` is one value for all planar viewports, so ask
the owner which one matters.

`stackRetrieveOptions` and `volumeRetrieveOptions` are still valid settings of a
data source. They control how pixels are fetched and not how a viewport draws them.

```js title="app-config.js"
window.config = {
  // 'auto' uses the GPU when it can. The URL parameter overrides it for a visit.
  renderBackend: 'auto',
  showCPUFallbackMessage: true,
  strictSliceSpacing: true,
};
```

### Module IDs inside configuration

A site can replace parts of a mode or a protocol without shipping code. Search
these places for the names in the [API map](./2-api-map.md#module-ids).

- `modesConfiguration`, which can replace the `viewports` of a mode
- `customizationService`, inline or as a list of modules
- JSONC files behind `customizationUrlPrefixes`, including `hangingProtocols.<id>`
- Bookmarked URLs with `hangingProtocolId=@ohif/seg` or `hangingProtocolId=@ohif/sr`,
  because those two protocols were removed

A viewport module that no longer exists stops the layout, so one old ID in
`modesConfiguration` is enough to keep a mode from opening.

See [Rendering and editing](../../../configuration/configurationFiles.md#rendering-and-editing)
for the settings, and
[large studies](../../../faq/technical.md#how-do-i-handle-large-studies-for-mpr-and-volume-rendering)
for GPU and retrieval options.

## Build and check a host

This section is for a fork or a standalone build of the viewer. Pin all
Cornerstone packages to exactly `6.0.0-beta.31`, in every manifest. One forgotten
manifest installs a second Cornerstone, and pnpm does not warn. The two do not share
their cache, events or tools. This search has to print one line.

```sh
grep -oE '@cornerstonejs/core@6[0-9a-z.-]*' pnpm-lock.yaml | sort -u
```

In an OHIF checkout, update the lockfile, build both package groups and run the
two contract checks.

```sh
pnpm run install:update-lockfile
pnpm run build:package-all
pnpm run build:package-all-1
pnpm run verify:tarballs
pnpm run verify:umd
```

`verify:tarballs` packs the SDK, checks the manifests and type checks a consumer
of the packed packages. `verify:umd` builds one extension, loads its UMD bundle in
Chromium against stand-ins for the host globals and confirms that it registers.

The build also ships the files for the interpolation between slices. If you build the viewer
with your own configuration, read
[Files for slice interpolation](../../../deployment/build-for-production.md#files-for-slice-interpolation).

A fork that changes the shared package list has to update every place that names
it. [Sharing more libraries from a fork](../../../deployment/runtime-plugins.md#sharing-more-libraries-from-a-fork)
lists them.

Then exercise the fixes that the beta depends on.

- Step through a 4D fusion while a volume is loading.
- Switch studies during a load, and confirm that late frames of the first study
  do not appear in the second.
- Seek in a video before you read pixel values with a tool.
