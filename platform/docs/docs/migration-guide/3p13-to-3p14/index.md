---
id: index
sidebar_position: 1
sidebar_label: 3.13 -> 3.14
title: 3.13 to 3.14 Migration Guide
---

import DocCardList from '@theme/DocCardList';

# 3.13 to 3.14 Migration Guide

This guide covers changes when upgrading from OHIF version 3.13 to version 3.14.

- **[Display set storage](./display-set-store.md)** — display sets now live in
  the `@cornerstonejs/metadata` typed metadata cache.
  `DisplaySetService.getDisplaySetCache()` is deprecated and returns a
  read-only snapshot.
- **[React 19](./react-19.md)** — the monorepo moves to **React 19.2.7**.
  `@ohif/ui-next` now declares react/react-dom as `peerDependencies`, so
  consuming applications must supply React 19, and extensions and modes require
  it too.
- **[SmartScrollbar](./smart-scrollbar.md)** — `SmartScrollbarFill` and
  `SmartScrollbarEndpoints` now require the `marked` array to change identity when
  its contents change. The `version` prop is deprecated and no longer invalidates.
- **[WorkList](./work-list.md)** — `LegacyWorkList` and the `workList.variant`
  customization still work in 3.14 and are deprecated. A future release removes
  both; migrate to the `workList.*` customizations on the ui-next `WorkList`.
- **[DataTable / TanStack Table v9](./data-table.md)** — `@ohif/ui-next` upgrades
  `@tanstack/react-table` to v9. Column definitions need the `DataTableFeatures`
  generic and the `sortFn` rename; programmatic visibility toggles should go
  through `useToggleColumnVisibility`.

- **[useSegmentationExpanded](./segmentation-expanded-context.md)** — the hook
  returns `undefined` outside a `SegmentationExpandedProvider` instead of
  throwing, and no longer takes a component-name argument. Callers that wrapped
  it in `try/catch` should check for `undefined`; callers that require the
  provider should assert for themselves.

- **[4D segmentation](./segmentation-4d.md)** — a labelmap of a 4D series can
  apply to all time points or to each time point. `SEGMENTATION_DATA_MODIFIED`
  has the time point in `dimensionGroupNumber`, and fires on each change of
  time point.

- **[Viewport element hooks](./use-viewport-refs.md)** — `useViewportRef` and
  `useViewportRefs` are replaced by `useViewportElement` for readers and
  `useViewportElementRegistration` for the viewport that owns the element, and
  `ViewportRefsProvider` is renamed `ViewportElementsProvider`. The element is now
  a subscribed value rather than a snapshot read during render.

- **[Save/report dialog](./report-dialog.md)** — the dialog for storing
  measurements, segmentations and contours replaces its series drop down with an
  explicit choice of three destinations: **Save to current**, **Save as new** and
  **Replace existing**.  The series number of a new series is editable, and the
  series descriptions used before are remembered per type of item and offered as
  completions.  `createReportDialogPrompt` takes `defaultSeriesDescription`,
  `itemType` and `rememberedDescriptionCount`, and returns a `seriesNumber`.  A
  stored instance is now identified like a loaded one, so the object just saved
  becomes the predecessor of the next save of the same data.
- **[Display set date/time ordering](./display-set-ordering.md)** — derived
  display sets are ordered by the creation date/time of the instance they show
  rather than by their series date/time, comparators registered with
  `addSameSeriesCompare` now actually run, instances tie-break by creation
  date/time before the SOP instance UID, and saved reports and segmentations are
  stamped with a creation date/time and an instance number.

- **[useCustomization](./use-customization.md)** — `@ohif/core` adds a
  `useCustomization` hook. A component that calls
  `customizationService.getCustomization` during render can now freeze at a stale
  value, because the React Compiler caches the call on the service reference,
  which never changes. Move such reads to the hook. Event handlers and non-React
  code keep calling the service directly.

- **[InputNumber](./input-number.md)** — `InputNumber.HorizontalControls` and
  `InputNumber.VerticalControls` now share `min`, `max`, `step` and `disabled`
  through a nested provider rather than by writing onto the root context object.
  That fixes constraints being discarded on every keystroke, but it means only
  **descendants** of the controls receive them; an `InputNumber.Input` rendered as
  a sibling silently falls back to `min=0, max=100, step=1`.

- **[createContext helper](./create-context.md)** — the internal
  `ui-next/lib/createContext` helper is removed. It was never exported from
  `@ohif/ui-next`; if you imported it from source, use React's own
  `createContext` and `useContext` — the compiler now provides the memoization it
  was hand-rolling.

- **[Hanging protocol comparisons](./hanging-protocol-comparisons.md)** — the
  `greaterThan` and `lessThan` constraints are now strict. Before, they tested `>=`
  and `<=`. The new `greaterThanOrEqual` and `lessThanOrEqual` constraints keep the old
  meaning. `equals` and `doesNotEqual` compare the whole value of a multi-valued
  attribute, and `includes` and `doesNotInclude` accept a single test value. A numeric
  string and a boolean can now equal a number. The number constraints read a numeric
  string or the first element of an array, and so does `range`. The text constraints read
  a number value as text, and hold or fail on a missing value instead of an error.
  `notNull` reads `''` and `[]` as no value. An operand `0`, `false` or `''` now runs its
  constraint; before, the constraint always passed. Some matches of the OHIF protocols
  change (`@ohif/hpMammo` with no `PatientOrientation`, a text `numImageFrames`, and the
  `OneOrMoreSeries` weight of `@ohif/mnGrid`, `@ohif/mnGrid8` and `@ohif/hpScale`); the page
  lists them.

- **[Multi-resolution volumes and Cornerstone3D 5.17](./multi-resolution-volumes.md)** —
  every volume of a protocol without an `imageLoadStrategy` loads with
  `coarseInterleavedRetrieveStages`, and the `mpr` protocol and the other volume protocols of
  the cornerstone extension no longer set an `imageLoadStrategy`. The data source
  `volumeRetrieveOptions` and a copy of a protocol with its 3.13 strategy restore the 3.13
  load. OHIF turns off the Cornerstone3D "Transient Low Fidelity" label, and an OHIF indicator
  in the top-right action corner shows the fidelity. Cornerstone3D 5.17 makes
  `volume.vtkOpenGLTexture` a getter that can return `undefined`, and removes
  `RenderingCapabilities.webgl2`; use `volume.modified()` in place of the per-frame
  texture updates. The developer configs select the `medium` GPU settings preset.

- **[Display set split rules](./display-set-split-rules.md)** — the split rules of
  `@cornerstonejs/metadata` are an opt-in customization, off by default. With the rules on, a
  SOP class handler of another extension runs only when it declares `handlerNames` and
  `extendDisplaySet`, and a rule names it. Otherwise its series shows as an unsupported display
  set. Also with the rules off, the viewport overlay now shows the series description of the
  display set, as the thumbnail does, and not only the description of the instance.

- **[Build tooling](./build-tooling.md)** — the `.webpack/` config directories
  are renamed `.rspack/`, and the app's production build and every dev server run
  through one root `rsbuild.config.ts`. `webpack.pwa.js`, `rspack serve` and
  `build:legacy` are gone; `dev:fast` is now an alias of `dev`.

- **[OHIF CLI removal](./cli-removal.md)** — `platform/cli` and the root `cli`
  script are gone. Each CLI command maps to a replacement: `pnpm create ohif` to
  scaffold, `pnpm run plugin` or `platform/app/pluginConfig.json` to add, link or
  remove plugins, and `create-ohif migrate` to port a CLI-era package.

- **[Published packages](./published-packages.md)** — npm releases narrow to
  `@ohif/core`, `@ohif/ui-next`, `@ohif/i18n`, `@ohif/extension-default`,
  `@ohif/extension-cornerstone`, `create-ohif` and `@ohif/app`. The
  other extensions and modes, and `@ohif/ui`, are no longer published; their
  3.13.x releases stay on npm.

- **[Dynamic config URLs](./dynamic-config.md)** — `dangerouslyUseDynamicConfig`
  now requires an `origins` list or a `regex` that starts with `^`, and checks
  the absolute URL the browser will fetch. A deployment with `regex: /.*/` or
  `regex: /hospital\.com/` has its `configUrl` refused after the upgrade, and the
  viewer starts with its built-in configuration.

- **[dcmjs 1.0](./dcmjs-1.md)** — OHIF moves from `dcmjs` 0.52 to `dcmjs`
  1.1.0, and keeps `import 'dcmjs'`. The
  host still shares `dcmjs` with runtime plugins, but its major version changes
  from 0 to 1. Instance metadata has the dcmjs 1.0 shapes.

- **[3D viewport orientation controls](./volume3d-orientation.md)** — a volume3d viewport
  does not show the orientation menu with the Axial, Sagittal, and Coronal items in the
  top-left corner. In the basic, longitudinal, segmentation, ultrasound pleura B-line, and
  preclinical 4D modes, it shows an orientation cube in the bottom-right corner. A URL
  parameter adds a compass to the top-left corner, and a different URL parameter removes the
  cube.

- **[React Router 7](./react-router-7.md)** — `react-router` and `react-router-dom`
  move from 6.30.3 to 7.18.7, because React Router 6 no longer gets security fixes.
  Both are shared host packages, so a runtime plugin's peer ranges become `^7.0.0`.
  A plugin that uses only the hooks and components keeps working; one that uses
  `json` or `defer` must change.

- **[LUT presentation](./lut-presentation.md)** — `LutPresentation.properties` is now
  one record keyed by `displaySetInstanceUID` for stack, volume and native viewports,
  instead of a properties object for a stack and a `Map` keyed by volume id for a
  volume. Code that reads `useLutPresentationStore` should read
  `properties[displaySetInstanceUID]`. Computed windows and the gray ramp colormap of a
  volume are no longer saved.

- **[VOI LUT Function](./voi-lut-function.md)** — the window level overlay shows
  `Exact`, `Sigmoid` or `VOI LUT` before `W:` for a non-linear function or a VOI
  LUT Sequence. A LINEAR_EXACT window of W 400 / L 40 now reads W 400 / L 40, not
  W 401 / L 41. Code that converts between a range and a window must pass the VOI
  LUT Function as the third parameter of `toWindowLevel` and `toLowHighRange`.
  `useViewportRendering` returns `VOILUTFunction`, `voiLUTSequenceApplied` and
  `activeDisplaySetInstanceUID`.

- **[Authorization header hosts](./authorization-header.md)** — the authorization header
  goes only to the origins of the data source roots and to the hosts that the configuration
  allows. A `BulkDataURI` or an image on another host gets no header, and the configuration
  of a DICOMweb Proxy `?url=` cannot allow it. `getAuthorizationHeader` takes the request
  and returns `undefined` for a request that the settings do not allow.

<DocCardList />
