---
title: Specific Customizations
summary: Documentation for specific built-in customization keys, including URL parameter preservation and URL-driven customization module loading.
sidebar_position: 9
---

# Specific Customizations

This page documents concrete customization keys that have app-level behavior.

## `ohif.preserveCustomizationKeys`

- **Purpose**: Controls which query-string keys should be preserved while navigating between worklist and viewer routes.
- **Default behavior**: The app always preserves:
  - `configUrl`
  - `multimonitor`
  - `screenNumber`
  - `hangingProtocolId`
  - `customization`
- **How this customization is applied**: The value from `ohif.preserveCustomizationKeys` is appended to the default list above (it does not replace the defaults).

Example:

```js
window.config = {
  customizationService: [
    {
      'ohif.preserveCustomizationKeys': {
        $set: ['customizationAlt', 'experimentFlag'],
      },
    },
  ],
};
```

With this example, navigation preserves the default keys plus `customizationAlt` and `experimentFlag`.

## `ohif.headerRightSide`

- **Purpose**: Fills the right side of the viewer header's menu bar, ahead of the
  settings menu. The key is named for the area, not its contents — the shipped
  default is the undo/redo buttons followed by the patient info, but the list is
  yours to reorder, extend or trim.
- **Value**: `{ items: ComponentType[] }` — an ordered list of components.
- **How it is applied**: `ViewerHeader` renders each entry as a component
  (`<Item />`) in array order, each in its own slot with a separator after it. An
  item takes no props and may use hooks (both defaults use `useSystem()`), and an
  item that renders `null` collapses its slot and separator — that is how patient
  info disappears under `showPatientInfo: 'disabled'`.
- **Default**: `extensions/default/src/customizations/headerRightSideCustomization.ts`.

Reordering the list reorders the header — putting patient info ahead of undo/redo
is just a different array:

```js
import HeaderPatientInfo from '@ohif/extension-default/src/ViewerLayout/HeaderPatientInfo';
import HeaderUndoRedo from '@ohif/extension-default/src/ViewerLayout/HeaderUndoRedo';

window.config = {
  customizationService: [
    { 'ohif.headerRightSide': { items: { $set: [HeaderPatientInfo, HeaderUndoRedo] } } },
  ],
};
```

Adding your own component is a `$push`, and removing one is a `$filter`.
`extension-default` ships the undo/redo removal as a named customization module,
so hiding those buttons — and only those, leaving the rest of the list alone — is
a one-line config change:

```js
window.config = {
  customizationService: ['@ohif/extension-default.customizationModule.hideHeaderUndoRedo'],
};
```

## `customizationUrlPrefixes` (app config)

- **Purpose**: Allowlist of prefixes that `?customization=` values may resolve against. The `?customization=` feature is **off until this is configured**.
- **It is an app-config property, not a customization.** Because a customization can itself be loaded from the URL, letting one define prefixes would let it widen its own allowlist — so the allowlist lives on `window.config` directly and is never read from `customizationService`.
- **Prefix model**:
  - The special `default` prefix (no slashes) is used for values **without** a leading slash; the whole value is the file name (e.g. `ctAbdomen`, or `siteA/theme`).
  - Every other prefix **must start and end with a slash** (e.g. `/remote/`) and is matched against the leading `/segment/` of the value.
- **Off by default**: with no `customizationUrlPrefixes` configured, any `?customization=` value is rejected (see below).

Example:

```js
window.config = {
  customizationUrlPrefixes: {
    default: './customizations/',
    '/remote/': 'https://cdn.example.com/ohif-customizations/',
  },
};
```

### Using `?customization=`

You can pass one or more customization entries in the URL:

- `?customization=ctAbdomen` → `default` prefix → `./customizations/ctAbdomen.jsonc`
- `?customization=/remote/siteA` → `/remote/` prefix → `https://cdn.example.com/ohif-customizations/siteA.jsonc`
- `?customization=basePack&customization=siteOverrides`

Each entry is split into a prefix and a name, resolved through `customizationUrlPrefixes`, fetched, parsed as JSONC, and then applied.

#### Security considerations (`?customization=`)

A URL-loaded customization is a **JSONC data file** (JSON with comments / trailing commas). It is fetched and parsed as data — it is **never executed** as code. Executable code (plugins, modes, extensions) loads only through `pluginConfig.json`, never from the customization URL path. This makes `?customization=` far lower risk than loading a JavaScript bundle, but the values still change application behavior, so treat the source directories as trusted configuration.

- **Off until configured, and a hard failure when misused:** With no `customizationUrlPrefixes` set, every `?customization=` value is rejected. A value whose prefix is not on the allowlist **throws and aborts app startup** rather than being silently ignored — so a stray or hostile `?customization=` link on an unconfigured deployment fails loudly instead of partially applying.
- **Allowlisted resolution only:** The loader rejects values that look like full URLs (with a scheme), rejects path traversal (`..`), rejects unknown prefixes, and rejects unsafe name segments. The final fetch URL is always built from your configured `customizationUrlPrefixes` plus a `.jsonc` file under that base—users cannot pass an arbitrary absolute URL as the customization token alone.
- **Your prefixes define the trust boundary:** If a `prefix` maps to a host or path you do not control, or to a directory where untrusted parties can publish files, `?customization=` becomes a way to inject configuration into the app. Prefer HTTPS bases, narrow directories, and static hosting of reviewed files.
- **`requires` chains:** Dependencies declared in a loaded file are resolved with the **same** policy and validation. A trusted root file can still pull in further files from the same prefix allowlist—review entire chains you ship.
- **Links and social engineering:** Anyone can share a URL that includes `?customization=...`. Recipients’ browsers will attempt to load the corresponding modules if they pass validation. Combine with normal defenses (user education, authenticated portals, enterprise policies) as you would for any deep link that changes application behavior.

#### What `requires` means

A customization file can declare dependencies via `requires` so dependent files load first.

Example file shape:

```jsonc
{
  // load these first, then apply this file's `global` payload
  "requires": ["basePack", "/remote/sharedTools"],
  "global": {
    "someCustomizationKey": {
      "$set": true
    }
  }
}
```

When this file is loaded via `?customization=...`, the loader:

1. Resolves and loads each `requires` dependency first.
2. Applies dependency customizations first.
3. Applies the requested module after dependencies.

This allows packaging layered customizations (base -> shared -> site-specific) without repeating setup in every module.

### Example modules

A URL-loaded file applies its `global` payload as **global customizations** — the same layer as
`window.config`'s `customizationService` entries, but loaded at runtime from `?customization=`. Any
customization key that is read through `customizationService.getCustomization(...)` can therefore be
set this way. The examples below are complete files; drop one under `platform/app/public/customizations/`
(the `default` prefix) and load it with `?customization=<path>`. The shipped examples are grouped into
subfolders by area (e.g. `tools/`, `worklist/`, `segmentation/`, `veterinary/`), and a nested path is
just part of the name under the `default` prefix — `?customization=tools/ctPresets` resolves to
`./customizations/tools/ctPresets.jsonc`. Because the files are JSONC, you can keep `//` comments
and trailing commas in them.

The shipped [`veterinary/veterinaryOverlay.jsonc`](https://github.com/OHIF/Viewers/blob/master/platform/app/public/customizations/veterinary/veterinaryOverlay.jsonc)
demonstrates a fourth scenario — replacing the viewport overlay layout via `viewportOverlay.topLeft` /
`viewportOverlay.topRight`.

#### 1. Site-specific window/level presets

Override the CT presets offered in the window-level menu (key: `cornerstone.windowLevelPresets`).
`$merge` replaces only the `CT` entry, so presets for other modalities (PT, etc.) are kept.

```jsonc
// platform/app/public/customizations/tools/ctPresets.jsonc  ->  ?customization=tools/ctPresets
{
  "global": {
    "cornerstone.windowLevelPresets": {
      "$merge": {
        "CT": [
          { "id": "ct-soft-tissue", "description": "Soft tissue", "window": "400", "level": "40" },
          { "id": "ct-lung", "description": "Lung", "window": "1500", "level": "-600" },
          { "id": "ct-angio", "description": "Angio", "window": "600", "level": "300" },
          { "id": "ct-bone", "description": "Bone", "window": "2500", "level": "480" }
        ]
      }
    }
  }
}
```

#### 2. Predefined measurement labels

Make the viewer prompt for a label from a fixed list whenever a measurement is created
(key: `measurementLabels`).

```jsonc
// platform/app/public/customizations/tools/measurementLabels.jsonc  ->  ?customization=tools/measurementLabels
{
  "global": {
    "measurementLabels": {
      "$set": {
        "labelOnMeasure": true,
        "exclusive": true,
        "items": [
          { "value": "Head", "label": "Head" },
          { "value": "Shoulder", "label": "Shoulder" },
          { "value": "Knee", "label": "Knee" },
          { "value": "Toe", "label": "Toe" }
        ]
      }
    }
  }
}
```

#### 3. Add a toolbar button

The basic and longitudinal viewers register their toolbar as customizations
(`cornerstone.toolbarButtons` — the button definitions, and `cornerstone.toolbarSections` — the
layout that maps each section to a list of button ids). A module can therefore add a button by
`$push`-ing a definition onto `cornerstone.toolbarButtons` and the button's id onto a section.

The shipped [`tools/smoothRotate.jsonc`](https://github.com/OHIF/Viewers/blob/master/platform/app/public/customizations/tools/smoothRotate.jsonc)
adds a **Smooth Rotate** button to the *More Tools* menu that activates the cornerstone `PlanarRotate`
tool (drag to rotate the image freely, unlike the fixed 90° *Rotate Right*):

```jsonc
// platform/app/public/customizations/tools/smoothRotate.jsonc  ->  ?customization=tools/smoothRotate
{
  "global": {
    "cornerstone.toolbarButtons": {
      "$push": [
        {
          "id": "SmoothRotate",
          "uiType": "ohif.toolButton",
          "props": {
            "type": "tool",
            "icon": "tool-rotate-right",
            "label": "Smooth Rotate",
            "tooltip": "Smooth Rotate (drag to rotate the image freely)",
            "commands": {
              "commandName": "setToolActiveToolbar",
              "commandOptions": { "toolName": "PlanarRotate" }
            },
            "evaluate": "evaluate.cornerstoneTool"
          }
        }
      ]
    },
    "cornerstone.toolbarSections": {
      "MoreTools": { "$push": ["SmoothRotate"] }
    }
  }
}
```

> Because the cornerstone extension registers the default toolbar at the *default* scope and a URL
> module applies at the *global* scope, the `$push` **extends** the built-in buttons rather than
> replacing them. The same pattern works for any tool already in the active tool group.

#### 4. Compose whole capability blocks into a mode

Ownership is split into three layers. **Extensions** export reusable *capability packs* — button
definitions, section layouts and tool lists — under their own namespace (`cornerstone.*`,
`tmtv.*`); the packs carry no mode identity. **Modes** own *composition*: each mode declares which
packs it uses as plain arrays on its instance (`toolbarButtons`, `toolbarSections`,
`toolGroupAdditions`), naming each pack with a `{ $reference: '<name>' }` marker, and the mode route
seeds those onto the **Mode** customization scope on enter — exactly like it seeds
`leftPanels` / `rightPanels` from the layout. **Config** (`?customization=`) re-composes an
existing mode through the `mode` phase.

Because composition is per-mode, a JSON module targets a mode with a `mode` phase block keyed by the
mode's id or route name and refines the plain concept keys — pushing a `{ $reference }` to a pack
instead of restating its contents:

```jsonc
{
  "mode": {
    "basic": {
      "toolbarButtons": { "$push": [{ "$reference": "cornerstone.segmentationToolbarButtons" }] },
      "toolGroupAdditions": {
        "default": { "$push": [{ "$reference": "cornerstone.segmentationTools" }] }
      }
    }
  }
}
```

There are no `basic.*` / `segmentation.*` / `tmtv.*` keys — `mode.basic` / `mode.viewer` /
`mode.segmentation` already select the mode, and the key is the concept (`toolbarButtons`), the same
way `rightPanels` works for the sidebars. Reserve the `global` phase for values that truly apply
to every mode.

**`$reference` — composing customizations by name.** A `{ "$reference": "<name>" }` object resolves,
when the value is *read*, to the value of the customization `<name>`. References may sit anywhere in a
value; inside an array a reference to another array is *flattened* in, so a list composes several
packs by name. Because resolution is at read time (not when customizations merge), a later command
composes naturally: `$push` adds another `{ $reference }`, and `$set` replaces the whole value —
with a different `{ $reference }` **or** a hard-coded list:

```jsonc
{ "mode": { "basic": {
  // swap the entire toolbar for a different pack …
  "toolbarButtons": { "$set": [{ "$reference": "myExtension.myToolbarButtons" }] }
  // … or for a hard-coded list of button definitions
  // "toolbarButtons": { "$set": [ { "id": "Length", /* … */ } ] }
} } }
```

Edits to the referenced pack itself are picked up live, and reference cycles are detected and warned.

Capability packs exported by the cornerstone extension:

- `cornerstone.toolbarButtons` / `cornerstone.toolbarSections` — the general viewer toolbar.
- `cornerstone.segmentationToolbarButtons` / `cornerstone.segmentationToolbarSections` — the
  segmentation editing buttons and the toolbox section wiring rendered by the
  `panelSegmentationWithTools*` panels.
- `cornerstone.segmentationModeToolbarSections` — a reusable segmentation-mode main toolbar layout.
- `cornerstone.segmentationTools` — the segmentation editing tools (brushes, scissors,
  contour tools) as a `{ passive: [...] }` block for `toolGroupAdditions`.
- `cornerstone.annotationTools` — the measurement/annotation tools as a
  `{ passive: [...] }` block for `toolGroupAdditions`.
- `cornerstone.orientationControllerTools` — the 3D orientation cube as an
  `{ enabled: [...] }` block for the `volume3d` tool group. The basic, longitudinal,
  segmentation, ultrasound pleura B-line and preclinical 4D modes use it by default. A mode
  can use it in the `volume3d` entry of `toolGroupAdditions`. To remove the cube from all modes,
  see [Change the 3D orientation controls](#6-change-the-3d-orientation-controls).

The tmtv extension exports its TMTV-specific `tmtv.toolbarButtons` / `tmtv.toolbarSections` packs the
same way.

Two shipped modules demonstrate the pattern:

- [`segmentation/segmentationEditing.jsonc`](https://github.com/OHIF/Viewers/blob/master/platform/app/public/customizations/segmentation/segmentationEditing.jsonc)
  (`?customization=segmentation/segmentationEditing`) adds segmentation editing to the basic and longitudinal
  modes: in `mode` phase blocks keyed by each mode's route name (`basic`, `viewer`) it `$push`es the
  segmentation button/section/tool packs onto that mode's `toolbarButtons` / `toolbarSections` /
  `toolGroupAdditions`, swaps the right panels via `rightPanels`, and enables editing via
  `panelSegmentation.disableEditing`.
- [`segmentation/segmentationAnnotationTools.jsonc`](https://github.com/OHIF/Viewers/blob/master/platform/app/public/customizations/segmentation/segmentationAnnotationTools.jsonc)
  (`?customization=segmentation/segmentationAnnotationTools`) enables the annotation tools inside the
  segmentation mode: in the `mode.segmentation` block it adds a `MeasurementTools` section to the
  primary bar, `$push`es a `{ $reference }` to `cornerstone.annotationTools` onto
  `toolGroupAdditions`, and `$push`es the measurement panel onto `rightPanels`.

Each payload value uses [immutability-helper](https://github.com/kolodny/immutability-helper)
commands (`$set`, `$push`, `$merge`, ...) exactly like `window.config` customizations, so a module can
also append to a list or merge into an existing object rather than replacing it wholesale.

> **Every mode's panels are customizable with no opt-in.** A mode's layout declares
> `leftPanels` / `rightPanels` as ordinary **arrays of panel ids** — the standard setup. On mode
> enter the mode route seeds those arrays into the `leftPanels` / `rightPanels`
> customizations at the bottom of the mode scope, then applies the `mode` phase blocks, then
> resolves the sidebars from the final values — so commands compose with the mode's own list and
> global-scope values win by scope precedence.

#### 5. Select the GPU settings preset

Select the GPU settings preset that a volume viewport fits its texture to (key:
`cornerstone.gpuSettingsPreset`). The value is the `id` of a Cornerstone3D GPU settings preset. A
preset is a named set of values: the largest texture edge and the texture memory. A viewport reduces
its texture to fit those values, which is a lossy final downsampling.

A preset applies only when final downsampling is on. The app config turns it on with
`lossyDownsampling: { final: true }`. `config/dev.js`, `config/netlify.js`, `config/e2e.js` and
`config/customization.js` do that. The other bundled configs, `config/default.js` and the Docker
recipes among them, do not. A value in this customization also turns final downsampling on, so a
deployment of `config/default.js` gets the preset that it selects. `config/default.js` has no
`customizationUrlPrefixes`, so `?customization=gpu/...` stops the app at startup there. Set the
value through `customizationService` in the config, or use a config that allows URL
customizations. When no
module sets the key, the default preset of Cornerstone3D applies, and only if the app config turns
final downsampling on.

Set the key in the `bootstrap` phase, so the value is in place before the cornerstone extension
registers. The `global` phase also works, because the extension re-reads the value when the global
phase applies, and both phases run before a mode opens a viewport.

**`auto`** is Cornerstone3D’s automatic preset: the texture memory budget is
`getGpuMemoryLimit()` (Preferences memory limit / hard, or the device-class start). Named presets
(`low-tablet`, `low`, `medium`, `high`) are fixed edge + memory overrides; they do not use the
Preferences memory limit as `textureMemoryBytes`. Developer configs (`dev.js`, `netlify.js`,
`e2e.js`) leave `cornerstone.gpuSettingsPreset` **null** so the first load uses `auto` unless a
URL module or a stored preference selects a named preset.

End users open **User Preferences → GPU** (a dedicated tab next to **General**). There they can
pick **Automatic** (persists CS3D `auto`, so the memory-limit budget applies) or a named preset
(`low-tablet`, `low`, `medium`, or `high`), plus a **memory limit** panel that matches
auto-gpu-mode-behaviour-v6 §4: current limit and source, success buckets, highest success, last
failure, fixed steps (128 MB–8 GB), hard-limit checkbox, CPU switch when needed, WebGL cooldown
countdown, and reset to default. The chosen preset lives in `localStorage` and overrides
deployer / URL values on reload.

The GPU tab also has **Interactive 3D quality** controls for Target FPS / interactive LOD
([Cornerstone3D #2922](https://github.com/cornerstonejs/cornerstone3D/pull/2922)): interactive
reduction, Use Target FPS, and Target FPS (1–60, default 20). Choices are stored in
`localStorage` (`user-preferred-interactive-fidelity`) but are **not applied** until #2922
merges.

Memory limits and the GPU failure dialog call Cornerstone3D
[#3167](https://github.com/cornerstonejs/cornerstone3D/pull/3167) APIs through
`gpuMemoryFacade` (`setGpuMemoryLimit`, `resetGpuMemoryLimit`, failure events, WebGL wait,
calibration). Preferences **Save** applies the drafted limit; **Reset** clears the user limit.
The failure modal reuses the same `GpuMemoryLimitControls` as the Preferences GPU tab.

```jsonc
// platform/app/public/customizations/gpu/low-tablet.jsonc  ->  ?customization=gpu/low-tablet
{
  "bootstrap": {
    "cornerstone.gpuSettingsPreset": "low-tablet"
  }
}
```

The shipped files, one for each preset:

| Value | Texture edge | Texture memory | Use |
| ----- | ------------ | -------------- | --- |
| `gpu/auto` | (probed) | Preferences / device memory limit | Automatic budget; same as Preferences **Automatic**. |
| `gpu/low-tablet` | 256 | 1 GB | Almost every volume reduces, so the reduction is easy to see. |
| `gpu/low` | 256 | 2 GB | A weak integrated GPU. The same edge as `low-tablet`, with more memory. |
| `gpu/medium` | 2048 | 8 GB | A device of the middle class. |
| `gpu/high` | 2048 | 32 GB | The largest memory. A device of the middle class can crash under it. |
| `gpu/high-texture-4096` | 4096 | 32 GB | Testing only: a control that fits no real device. |

Pick exactly one file. A later value in the `?customization=` list overrides an earlier one.

**`gpu/high-texture-4096` is a control.** No device is tested to render a texture edge above 2048.
Some devices report a larger `MAX_3D_TEXTURE_SIZE`, but a reported size is not a reliable limit, so
a real device can fail to allocate the texture. The preset exists to show that a reduction comes
from the limit and not from a defect: a series renders with no reduction under
`gpu/high-texture-4096` and with a reduction under `gpu/medium`. Do not select the preset in
production. Use it to test the path of a device that reports a large texture edge under
automatic (`auto`) budgeting.

#### 6. Change the 3D orientation controls

In the basic, longitudinal, segmentation, ultrasound pleura B-line and preclinical 4D modes, a 3D
(volume3d) viewport shows an orientation cube in the bottom-right corner. In all modes, a 3D viewport
does not show an orientation menu in the top-left corner. Two shipped modules change these controls:

| Module | Key | Effect |
| ------ | --- | ------ |
| [`tools/volume3dCompass.jsonc`](https://github.com/OHIF/Viewers/blob/master/platform/app/public/customizations/tools/volume3dCompass.jsonc) | `cornerstone.showVolume3DCompass` (default `false`) | Shows a compass in the top-left corner. |
| [`tools/hideOrientationCube.jsonc`](https://github.com/OHIF/Viewers/blob/master/platform/app/public/customizations/tools/hideOrientationCube.jsonc) | `cornerstone.orientationControllerTools` | Removes the cube from all modes. |

```jsonc
// platform/app/public/customizations/tools/volume3dCompass.jsonc  ->  ?customization=tools/volume3dCompass
{
  "global": {
    "cornerstone.showVolume3DCompass": { "$set": true }
  }
}
```

```jsonc
// platform/app/public/customizations/tools/hideOrientationCube.jsonc  ->  ?customization=tools/hideOrientationCube
{
  "global": {
    "cornerstone.orientationControllerTools": { "enabled": { "$set": [] } }
  }
}
```

You can use the two modules together. They do not change the orientation menu of a 2D viewport.

### URL modules, bootstrap, and client-side navigation (intended behavior)

Modules referenced from `?customization=` are loaded when the app applies URL customizations from
`window.location.search`, which happens **once at bootstrap** in the default shell (for example
from app initialization). That is intentional:

- **No automatic refresh on SPA navigation:** Client-side routing may change the visible URL, and
  keys such as `customization` are often **kept in the query string** on purpose (see
  `ohif.preserveCustomizationKeys` above) so bookmarks and deep links stay consistent. That
  preservation does **not** mean the viewer re-fetches URL customization files on every route
  change.
- **Previously loaded files stay applied:** The service remembers each normalized key for
  the lifetime of the page. A later call to the same loader path skips files that were already
  fetched, and global payloads from those files are not rolled back when only the query string
  changes.

If you need a different `?customization=` pack to take effect without a full reload, your
integration must trigger loading explicitly (for example by calling
`customizationService.applyCustomizationUrlSearchParams` or `customizationService.requires` with
the new list). New module keys not seen before can still be loaded that way; unloading or
replacing an already-loaded pack is not supported out of the box.

## `segmentation.store.*` (DICOM SEG export encoding)

These customizations control how the `@ohif/extension-cornerstone-dicom-seg` extension
encodes a DICOM SEG when it is **stored or downloaded**, and are read when a SEG is
generated.

| Key | Values | Default | Controls |
| --- | --- | --- | --- |
| `segmentation.store.defaultMode` | `'labelmap'` \| `'bitmap'` | `'labelmap'` | SEG SOP Class |
| `segmentation.store.transferSyntaxUID` | a transfer-syntax UID string | RLE Lossless (`1.2.840.10008.1.2.5`) | PixelData encoding |

- **`segmentation.store.defaultMode`**
  - `'labelmap'` → Label Map Segmentation Storage (`1.2.840.10008.5.1.4.1.1.66.7`). One
    multi-valued frame per slice. Added to DICOM in 2024, so many PACS/viewers do not
    accept it yet. **This is the OHIF default.**
  - `'bitmap'` → (binary) Segmentation Storage (`1.2.840.10008.5.1.4.1.1.66.4`). One frame
    per segment; broadly compatible with existing back ends and viewers. Opt in via
    customization when needed.
- **`segmentation.store.transferSyntaxUID`**
  - Default → RLE Lossless (`1.2.840.10008.1.2.5`, compressed). Set by
    `getSegmentationSaveOptions` in `@ohif/extension-cornerstone-dicom-seg` and registered
    as an extension customization — no app config required.
  - `1.2.840.10008.1.2.1` → Explicit VR Little Endian (**uncompressed**). Opt in via
    customization for back ends that reject compressed SEG PixelData.

> OHIF's effective default is **Label Map + RLE Lossless (compressed)**. Customizations
> (or per-data-source `configuration.segmentation.store`) are only needed to switch to
> bitmap and/or uncompressed.

### URL-loaded files (recommended)

Two ready-made public customization files ship under
`platform/app/public/customizations/segmentation/`, so a user can flip either default
straight from the URL (requires `customizationUrlPrefixes.default` to be configured — it
is in the `dev` / `netlify` configs):

| File | `?customization=` value | Effect |
| --- | --- | --- |
| `segmentation/uncompressed.jsonc` | `segmentation/uncompressed` | Explicit VR Little Endian instead of RLE |
| `segmentation/binary.jsonc` | `segmentation/binary` | Binary SEG (66.4) instead of Label Map (66.7) |

They are independent and combine, so you can apply both at once:

```
http://host/viewer?customization=segmentation/uncompressed&customization=segmentation/binary
```

Each file just `$set`s one key in the `global` phase, e.g. `segmentation/binary.jsonc`:

```jsonc
{
  "global": {
    "segmentation.store.defaultMode": { "$set": "bitmap" }
  }
}
```

The remaining forms below set the same keys directly in `window.config` instead of via the
URL.

### Store an uncompressed SEG instead of the compressed default

```js
window.config = {
  customizationService: [
    {
      'segmentation.store.transferSyntaxUID': {
        $set: '1.2.840.10008.1.2.1', // Explicit VR Little Endian (uncompressed)
      },
    },
  ],
};
```

### Store a binary SEG (66.4) instead of the default Label Map (66.7)

```js
window.config = {
  customizationService: [
    {
      'segmentation.store.defaultMode': { $set: 'bitmap' },
    },
  ],
};
```

### Per data source override

A data source may override the app-wide default for one back end only, under
`configuration.segmentation.store`. **The data source value wins over the customization
default**, so different back ends can pick the SEG encoding they support:

```js
window.config = {
  // App-wide default (optional): Label Map + RLE unless set here.
  customizationService: [
    { 'segmentation.store.defaultMode': { $set: 'labelmap' } },
  ],
  dataSources: [
    {
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'myPacs',
      configuration: {
        // ...wado/qido/stow roots...
        segmentation: {
          store: {
            defaultMode: 'bitmap', // this PACS only accepts binary SEG
            transferSyntaxUID: '1.2.840.10008.1.2.1', // and only uncompressed
          },
        },
      },
    },
  ],
};
```

When storing, the override is resolved against the data source being written to; for
download (no target data source) the active data source's override applies.
