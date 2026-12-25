---
sidebar_position: 1
sidebar_label: Introduction
title: OHIF Services
summary: Overview of OHIF's services architecture, which provides modular, concern-specific code components that manage state and operations throughout the application, including both data services and UI services that follow a pub/sub pattern to reduce coupling.
---

# Services

Upgrading from OHIF 3.14? [Compare the old and new service APIs](../../migration-guide/3p14-to-3p15/for-humans/5-services.md)
to see how to update your extension. OHIF 3.15 removed one service, the
[`cornerstoneCacheService`](#cornerstonecacheservice).

## Overview

Services are "concern-specific" code modules that can be consumed across layers.
Services provide a set of operations, often tied to some shared state, and are
made available to through out the app via the `ServicesManager`. Services are
particularly well suited to address [cross-cutting
concerns][cross-cutting-concerns].

Each service should be:

- self-contained
- able to fail and/or be removed without breaking the application
- completely interchangeable with another module implementing the same interface

> In `OHIF-v3` we have added multiple non-UI services and have introduced
> **pub/sub** pattern to reduce coupling between layers.
>
> [Read more about Pub/Sub](./pubsub.md)

## Services

The following services is available in the `OHIF-v3`.

<table>
    <thead>
        <tr>
            <th>Service</th>
            <th>Type</th>
            <th>Description</th>
        </tr>
    </thead>
    <tbody>
        <tr>
            <td>
                <a href="./data/DicomMetadataStore">
                    DicomMetadataStore
                </a>
            </td>
            <td>Data Service</td>
            <td>
                DicomMetadataStore
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/DisplaySetService">
                    DisplaySetService
                </a>
            </td>
            <td>Data Service</td>
            <td>
                DisplaySetService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/SegmentationService">
                    segmentationService
                </a>
            </td>
            <td>Segmentation Service</td>
            <td>
                segmentationService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/CornerstoneViewportService">
                    cornerstoneViewportService
                </a>
            </td>
            <td>Data Service</td>
            <td>
                Draws the content of each viewport with Cornerstone
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/HangingProtocolService">
                    HangingProtocolService
                </a>
            </td>
            <td>Data Service</td>
            <td>
                HangingProtocolService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/MeasurementService">
                    MeasurementService (MODIFIED)
                </a>
            </td>
            <td>Data Service</td>
            <td>
                MeasurementService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/ToolBarService">
                    ToolBarService
                </a>
            </td>
            <td>Data Service</td>
            <td>
                ToolBarService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./data/ViewedDataService">
                    ViewedDataService
                </a>
            </td>
            <td>Data Service</td>
            <td>
                viewedDataService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./ui/viewport-grid-service">
                    ViewportGridService
                </a>
            </td>
            <td>UI Service</td>
            <td>
                Decides the layout and what each viewport shows
            </td>
        </tr>
        <tr>
            <td>
                <a href="./ui/cine-service">
                    Cine Service
                </a>
            </td>
            <td>UI Service</td>
            <td>
                cine
            </td>
        </tr>
        <tr>
            <td>
                <a href="./customization-service/customizationService">
                    CustomizationService
                </a>
            </td>
            <td>UI Service</td>
            <td>
                customizationService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./ui/ui-dialog-service">
                    UIDialogService
                </a>
            </td>
            <td>UI Service</td>
            <td>
                UIDialogService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./ui/ui-modal-service">
                    UIModalService
                </a>
            </td>
            <td>UI Service</td>
            <td>
                UIModalService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./ui/ui-notification-service">
                    UINotificationService
                </a>
            </td>
            <td>UI Service</td>
            <td>
                UINotificationService
            </td>
        </tr>
        <tr>
            <td>
                <a href="./ui/ui-viewport-dialog-service">
                    UIViewportDialogService
                </a>
            </td>
            <td>UI Service</td>
            <td>
                UIViewportDialogService
            </td>
        </tr>
    </tbody>
</table>

## cornerstoneCacheService

`cornerstoneCacheService` never cached images. It prepared stack or volume data
for a viewport. Cornerstone's `cache` holds the images and volumes, before and
after. OHIF 3.15 removed the service because one planar viewport now handles both
stacks and volumes, so there is nothing left to prepare.

| Before | After |
| --- | --- |
| `cornerstoneCacheService.createViewportData` | [`viewportGridService.open(viewportId, displaySetInstanceUID)`](./ui/viewport-grid-service.md#open-a-display-set) |
| `cornerstoneCacheService.invalidateViewportData` | [`displaySetService.notifyDisplaySetUpdated(displaySetInstanceUID, 'reload')`](./data/DisplaySetService.md#api) |
| `cornerstoneCacheService.getCacheSize` | `cache.getCacheSize()` |
| `cornerstoneCacheService.getCacheFreeSpace` | `cache.getBytesAvailable()` |

Import `cache` from `@cornerstonejs/core`.

<!--
  LINKS
  -->

<!-- prettier-ignore-start -->

[core-services]: https://github.com/OHIF/Viewers/tree/master/platform/core/src/services
[services-manager]: https://github.com/OHIF/Viewers/blob/master/platform/core/src/services/ServicesManager.js
[cross-cutting-concerns]: https://en.wikipedia.org/wiki/Cross-cutting_concern
<!-- prettier-ignore-end -->
