---
sidebar_position: 16
sidebar_label: GPU Memory Failure Testing
title: Testing the GPU Memory Failure Dialog
summary: Pasteable console chooser to fire synthetic GPU_MEMORY_FAILURE events and check the OHIF failure dialog.
---

# Testing the GPU Memory Failure Dialog

Synthetic `GPU_MEMORY_FAILURE` events for PR Testing. They open the OHIF failure
modal through `attachGpuMemoryFailureUi`. They do **not** update Cornerstone3D
history, the WebGL block, or last-failure storage.

Use **plain JavaScript** in DevTools. Do not paste TypeScript
(`(window as any)` → `Unexpected identifier 'as'`).

## Preconditions

1. Load the Viewer (a study is optional).
2. Hard-reload after changes to `UIModalService` or `attachGpuMemoryFailureUi`, so
   `hasShowImplementation` / `modalReady` apply.
3. Open DevTools → Console.
4. Confirm CS3D is on the window (set in `extensions/cornerstone/src/init.tsx`):

```js
!!window.cornerstone
```

Expected: `true`. If `false`, wait until init finishes and try again.

Optional readiness check (should be `true` after a clean load):

```js
window.services.uiModalService.hasShowImplementation?.()
```

## Chooser (paste once)

Paste the IIFE below. A prompt asks which variant to fire (`1`–`5`). Cancel aborts.

| Choice | Variant | What to check |
|--------|---------|---------------|
| `1` | outOfMemory | Default copy; suggested limit; no Reload |
| `2` | contextLost | Context-lost copy; Reload button (`mustReload`) |
| `3` | crash | Restored-tab / crash copy |
| `4` | noGpuSizeWorks | 128 MB fail; CPU offer |
| `5` | oneOff | “Keep the limit” suggestion copy |

```js
(() => {
  const cs = window.cornerstone;
  if (!cs?.eventTarget || !cs?.Enums?.Events?.GPU_MEMORY_FAILURE) {
    throw new Error('window.cornerstone is not ready (Viewer init incomplete)');
  }
  const trigger = cs.triggerEvent || cs.utilities?.triggerEvent;
  if (!trigger) {
    throw new Error('triggerEvent not found on window.cornerstone');
  }

  const choice = window.prompt(
    [
      'GPU_MEMORY_FAILURE variant:',
      '1 — outOfMemory (default)',
      '2 — contextLost (Reload)',
      '3 — crash',
      '4 — noGpuSizeWorks (CPU offer)',
      '5 — oneOff (keep limit)',
      '',
      'Enter 1–5',
    ].join('\n'),
    '1'
  );
  if (choice == null) {
    return 'cancelled';
  }

  const MB = 1024 * 1024;
  const base = {
    at: Date.now(),
    failedBytes: 2 * 1024 * MB,
    limitBytes: 2 * 1024 * MB,
    limitSource: 'user',
    successesAtOrAboveFailed: 0,
    failuresAtOrAboveFailed: 1,
    oneOff: false,
    suggestedBytes: 1024 * MB,
    canCalibrate: true,
    mustReload: false,
    noGpuSizeWorks: false,
    history: { buckets: [] },
  };

  const key = String(choice).trim();
  let label;
  let detail;

  if (key === '1') {
    label = 'outOfMemory';
    detail = { ...base, kind: 'outOfMemory' };
  } else if (key === '2') {
    label = 'contextLost';
    detail = {
      ...base,
      kind: 'contextLost',
      mustReload: true,
    };
  } else if (key === '3') {
    label = 'crash';
    detail = { ...base, kind: 'crash' };
  } else if (key === '4') {
    label = 'noGpuSizeWorks';
    detail = {
      ...base,
      kind: 'outOfMemory',
      failedBytes: 128 * MB,
      limitBytes: 128 * MB,
      suggestedBytes: 128 * MB,
      noGpuSizeWorks: true,
      canCalibrate: false,
    };
  } else if (key === '5') {
    label = 'oneOff';
    detail = {
      ...base,
      kind: 'outOfMemory',
      oneOff: true,
      successesAtOrAboveFailed: 2,
      failuresAtOrAboveFailed: 1,
    };
  } else {
    throw new Error('Enter 1–5 (got: ' + choice + ')');
  }

  trigger(cs.eventTarget, cs.Enums.Events.GPU_MEMORY_FAILURE, detail);
  return 'GPU_MEMORY_FAILURE dispatched (' + label + ')';
})();
```

Expected: modal title **GPU memory failure** with copy and buttons matching the
chosen row above.

## Notes

- This only exercises the OHIF UI path. For a real failure (history, WebGL
  cooldown, calibration), use the live CS3D `gpuMemoryTest` example or calibrate
  after a genuine failure.
- `reportGpuMemoryFailure` is not a public export; crafting the event detail is
  intentional for UI-only tests.

## Copy for PR `### Testing`

```md
### Testing

1. Load the Viewer; open DevTools → Console.
2. Confirm `!!window.cornerstone` is `true`.
3. Paste the chooser IIFE from
   `platform/docs/docs/development/gpu-memory-failure-testing.md`.
4. Pick `1` (outOfMemory) → dialog opens with suggested limit.
5. Pick `2` (contextLost) → Reload button shown.
6. Pick `3` / `4` / `5` as needed (crash copy, CPU offer, one-off keep-limit).
7. Dismiss; Preferences → GPU still works as before.
```
