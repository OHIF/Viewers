---
sidebar_position: 7
sidebar_label: Cine Service
title: Cine Service
summary: Control playback of image sequences and dynamic dimension groups in the OHIF viewer.
---

# Cine Service

Use `cineService` to control playback for a **viewport ID**. The Cornerstone
extension connects the service to the live viewport. A mode can update
speed or playback without resolving an element.

```ts
const { cineService, viewportGridService } = servicesManager.services;
const id = viewportGridService.getActiveViewportId();

cineService.setCine({ id, frameRate: 12, isPlaying: true });
cineService.setCine({ id, frameRate: 8 });
cineService.setCine({ id, isPlaying: false });
```

`frameRate` is in frames per second. For image sequences, the default player
converts a positive DICOM `FrameTime` in milliseconds to a rounded rate.
Otherwise it starts at 24 fps.

For video, the player starts at the video's own frame rate, rounded to a
whole number. The browser plays the stream. Stepping to another frame pauses
playback. Reset restores the view and keeps the selected speed.

## Playback state

- `setIsCineEnabled(true)` shows the controls. Starting playback also enables
  them. `setIsCineEnabled(false)` stops clips and clears playback entries.
- `getState()` returns `{ isCineEnabled, cines }`. Each `cines[id]` has `id`,
  `frameRate`, `isPlaying` and `owner`. Entries are absent until configured.
- `subscribeToState(notify)` returns an unsubscribe function. For an
  aggregate signal, `CINE_STATE_CHANGED` carries `isCineEnabled` and
  `isPlaying`. The latter is true if any viewport is playing.

Inside a viewer component, `useCine` from `@ohif/ui-next` subscribes to the
same snapshot.

```tsx
const [{ cines }, cine] = useCine();
const playing = cines[viewportId]?.isPlaying ?? false;
return (
  <button onClick={() => cine.setCine({ id: viewportId, isPlaying: !playing })}>
    {playing ? 'Pause' : 'Play'}
  </button>
);
```

## Dynamic volumes and synchronization

Viewports following the same dynamic volume share a timer. Its owner advances
the dimension group and the other viewports reflect that change. A viewport with
an independent dimension group can play separately. Changing the dynamic
slider changes `dimensionGroupNumber`, starting at 1, while retaining the
slice. The 4D workflow waits for all groups to load before starting automatic
playback.

A jump to a measurement in the group on the screen changes nothing here. The viewport goes on
following the others, or stays in the group of its own. A jump to a measurement in another group
moves only that viewport, which then has its own group, and the slider moves it alone. A jump that
opens another series in the viewport can do the same. A viewport has one dimension group for all of
its layers, so two dynamic layers move together.

A video that stops at a frame that the browser cannot show also stops playing.

The viewport host releases playback when the viewport unmounts. Removing an
owner stops its followers. Leaving the mode stops all clips.

## Customization

The `autoCineModalities` customization defaults to `['OT', 'US']`. It selects
the modalities for which the active viewport opens the controls automatically.
Dynamic sources also open them. The site setting `autoPlayCine` controls
automatic playback for an image source with a positive `FrameTime` when
controls are enabled. A custom `cinePlayer` component receives the current
rate, playback state, callbacks and optional `dynamicInfo`.
