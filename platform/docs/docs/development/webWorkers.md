---
sidebar_position: 13
sidebar_label: Web Workers
title: Web Workers Implementation Guide
summary: Step-by-step guide for implementing web workers in OHIF to handle computationally intensive tasks in background threads, including worker creation, registration, task execution, progress tracking, and best practices for code organization.
---
# Web Worker Implementation Guide

## Overview
Web Workers enable running computationally intensive tasks in background threads without blocking the UI. This guide explains how to implement them step by step.

## Basic Setup

### 1. Create Your Worker File
First, create a worker file with your background tasks:

```javascript
// myWorker.js
import { expose } from 'comlink';

const obj = {
  // Simple task
  basicCalculation({ data }) {
    // Your computation here
    return result;
  },

  // Task with progress updates
  longRunningTask({ data }, progressCallback) {
    const total = data.length;

    for (let i = 0; i < total; i++) {
      // Your processing logic

      if (progressCallback) {
        const progress = Math.round((i / total) * 100);
        progressCallback(progress);
      }
    }

    return result;
  }
};

expose(obj);
```

### 2. Register the Worker

In the main thread, can be your service, commands module, etc.

```javascript
import { getWebWorkerManager } from '@cornerstonejs/core';

const workerManager = getWebWorkerManager();

// Define worker creation function
const workerFn = () => {
  return new Worker(
    new URL('./myWorker.js', import.meta.url),
    { name: 'my-worker' }
  );
};

// Registration options
const options = {
  maxWorkerInstances: 1, // Number of concurrent workers
  autoTerminateOnIdle: {
    enabled: true,
    idleTimeThreshold: 3000, // Terminate after 3s idle
  },
};

// Register the worker
workerManager.registerWorker('my-worker', workerFn, options);
```

:::info
It is recommended to register the worker in top of the commands module. So that it
gets registered before any commands that need to use the worker.
:::

### 3. Execute Tasks

```javascript
// Basic execution
try {
  const result = await workerManager.executeTask(
    'my-worker',
    'basicCalculation',
    { data: myData }
  );
} catch (error) {
  console.error('Task failed:', error);
}

// Execution with progress callback
try {
  const result = await workerManager.executeTask(
    'my-worker',
    'longRunningTask',
    { data: myData },
    {
      callbacks: [
        (progress) => {
          console.log(`Progress: ${progress}%`);
        }
      ]
    }
  );
} catch (error) {
  console.error('Task failed:', error);
}
```

## Progress Events (Optional)

If you want to show progress in your UI as a loading spinner, you can implement a progress event system:

### 1. Publish Progress Events

```javascript
import { EVENTS, eventTarget, triggerEvent } from '@cornerstonejs/core';

const publishProgress = (progress, id, error) => {
  triggerEvent(eventTarget, EVENTS.WEB_WORKER_PROGRESS, {
    progress,             // 0 starts the task and 100 ends it
    type: 'Finding nodules', // the title that the user reads
    id,                   // tells tasks of one type apart
    ...(error && { error }),
  });
};

async function runTaskWithProgress(data) {
  let failure;
  publishProgress(0, data.id);

  try {
    return await workerManager.executeTask(
      'my-worker',
      'longRunningTask',
      { data },
      {
        callbacks: [
          (progress) => {
            // A second 0 would start another task, and an early 100 would end this one.
            publishProgress(Math.min(Math.max(progress, 1), 99), data.id);
          }
        ]
      }
    );
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    // Always end the task, or its notification stays on the screen.
    publishProgress(100, data.id, failure);
  }
}
```

OHIF shows one notification for each `type` while a task of that type runs. It closes
when the last one ends.

- **`100` means that the task has ended.** It does not say that it worked. A cancelled task
  and a result that is refused later end with `100` too, so OHIF announces no success.
- **With `error`, the user sees a general message** that some results may be missing. The error
  itself goes to the console only, because it can name internal IDs.
- **A task that reports no error fails without a message.** The interpolation of Cornerstone
  is one. It resolves with `false`, as it does after a cancel or when nothing changed.


## Multiple Methods in One Worker

You can define multiple related methods in a single worker file:

```javascript
// complexWorker.js
import { expose } from 'comlink';

const obj = {
  processingMethod1({ data }, progressCallback) {
    // Implementation
  },

  processingMethod2({ data }, progressCallback) {
    // Implementation
  },

  processingMethod3({ data }, progressCallback) {
    // Implementation
  },

  // Shared helper methods
  _internalHelper() {
    // Helper logic
  }
};

expose(obj);
```
