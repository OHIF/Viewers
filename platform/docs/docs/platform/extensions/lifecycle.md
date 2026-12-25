---
sidebar_position: 3
sidebar_label: Lifecycle Hooks
title: Extension Lifecycle Hooks
summary: Documentation for OHIF extension lifecycle hooks including preRegistration, onModeEnter, and onModeExit, which allow extensions to initialize resources, handle mode transitions, and clean up data when needed.
---

# Extensions: Lifecycle Hooks

## Overview

Extensions can implement specific lifecycle methods.

- preRegistration
- onModeEnter
- onModeExit

## preRegistration

If an extension defines the `preRegistration` lifecycle hook, it is called
before any modules are registered in the `ExtensionManager`. This hook is an
`async` function that can be used to perform:

- initialize 3rd party libraries
- register event listeners
- add or call services
- add or call commands

The `preRegistration` hook receives an object containing the
`ExtensionManager`'s associated `ServicesManager`, `CommandsManager`, and any
`configuration` that was provided with the extension at time of registration.

Example `preRegistration` implementation that register a new service and make it
available in the app. We will talk more in details for creating a new service
for `OHIF-v3`.

```js
// new service inside new extension
import MyNewService from './MyNewService';

export default function MyNewServiceWithServices(servicesManager) {
  return {
    name: 'MyNewService',
    create: ({ configuration = {} }) => {
      return new MyNewService(servicesManager);
    },
  };
}
```

and

```js
import MyNewService from './MyNewService'

export default {
  id,

  /**
   * @param {object} params
   * @param {object} params.configuration
   * @param {ServicesManager} params.servicesManager
   * @param {CommandsManager} params.commandsManager
   * @returns void
   */
  async preRegistration({ servicesManager, commandsManager, configuration }) {
    console.log('Wiring up important stuff.');

    window.importantStuff = () => {
      console.log(configuration);
    };

    console.log('Important stuff has been wired.');
    window.importantStuff();

    // Registering new services
    servicesManager.registerService(MyNewService(servicesManager));
  },
  },
};
```

## onModeEnter

If an extension defines the `onModeEnter` lifecycle hook, it is called when a
new mode is enters, or a mode's data or datasource is switched.

The display sets, the measurements and the segmentations of the previous mode
are gone by then: each mode starts a new viewer session. For instance, in DICOM
structured report extension (`dicom-sr`), we are using `onModeEnter` to start
the session in which the reports load their measurements, and to add the report
display tools to each planar tool group, also to the tool groups that a
hanging protocol makes later.

_Example `onModeEnter` hook implementation_

```js title="extensions/cornerstone-dicom-sr/src/onModeEnter.tsx (simplified)"
export default function onModeEnter({ servicesManager, extensionManager }) {
  getStructuredReportSession(servicesManager, extensionManager).start();
  const { toolGroupService, cornerstoneViewportService } = servicesManager.services;
  for (const viewportId of cornerstoneViewportService.getViewportIds()) {
    installReportTools(servicesManager.services, viewportId);
  }
  const { unsubscribe } = toolGroupService.subscribe(
    toolGroupService.EVENTS.VIEWPORT_ADDED,
    ({ viewportId }) => installReportTools(servicesManager.services, viewportId)
  );
  subscriptions.set(servicesManager, unsubscribe);
}
```

## onModeExit

If an extension defines the `onModeExit` lifecycle hook, it is called when
navigating away from a mode. This hook can be used to clean up data tasks such
as unregistering services, removing annotations that do not need to be
persisted.

OHIF calls each service's `onModeEnter` in registration order, then runs
the extension hooks. On exit the extensions release their resources first.
OHIF then runs the service hooks in reverse registration order, once per
service instance even if it has aliases. Register dependencies before their
consumers so that they stay available during cleanup. For example, tool
groups disable their widgets before the rendering engine is destroyed.

The `dicom-sr` extension ends its session there. The measurements of the reports
that the route loaded leave the annotation store. The Cornerstone extension
unloads every collection of annotations and segmentations, the protected ones
included, and clears the undo history.

_Example `onModeExit` hook implementation_

```js
export default {
  id: 'myExampleExtension',

  onModeExit({ servicesManager, commandsManager }) {
    myCacheService.purge();
  },
};
```
