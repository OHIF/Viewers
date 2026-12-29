---
sidebar_position: 9
sidebar_label: Utility
title: Utility Module
summary: Documentation for OHIF Utility Module, which exposes reusable functionality from one extension to others, allowing for sharing of internal methods, services, and enumerations across the application architecture.
---

# Module: Utility

## Overview

Often, an extension will need to expose some useful functionality to the other
extensions, or modes that consume the extension. For example, the `cornerstone`
extension, uses its `utility` module to expose methods via

```js
getUtilityModule({ servicesManager }) {
    return [
      {
        name: 'common',
        exports: {
          getCornerstoneLibraries: () => {
            return { cornerstone, cornerstoneTools };
          },
        },
      },
      {
        name: 'core',
        exports: {
          Enums: cs3DEnums,
        },
      },
      {
        name: 'tools',
        exports: {
          toolNames,
          getReferenceLineColor: viewportId =>
            referenceLineColor(servicesManager.services.viewportGridService, viewportId),
          Enums: cs3DToolsEnums,
        },
      },
    ];
  },
};
```

Then a consuming extension can use `getModuleEntry` to access the methods.
Below, the basic mode uses the `tools` utility module of the `cornerstone`
extension to get the tool names and the enums when it creates its tool groups.

```js title="modes/basic/src/initToolGroups.ts"
const utilityModule = extensionManager.getModuleEntry(
  '@ohif/extension-cornerstone.utilityModule.tools'
);

const { toolNames, Enums } = utilityModule.exports;
```

The Cornerstone viewport service is a service, not a utility export: read it
with `servicesManager.services.cornerstoneViewportService`.
