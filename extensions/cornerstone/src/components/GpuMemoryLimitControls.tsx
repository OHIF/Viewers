import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button,
  Checkbox,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@ohif/ui-next';
import {
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  applySuggestedGpuMemoryLimit,
  formatGpuBytes,
  getGpuMemoryHistory,
  getGpuMemoryStatus,
  requestCpuRendering,
  resetGpuMemoryLimit,
} from '../utils/gpuMemoryFacade';
import type { GpuMemoryHistory, GpuMemoryStatus } from '../utils/gpuMemoryTypes';

export type GpuMemoryLimitControlsProps = {
  /** Pre-select this limit (e.g. failure suggestion). */
  suggestedBytes?: number;
  /**
   * When set (Preferences), shown left of the step Select.
   * When omitted (failure dialog), only Select + actions are shown.
   */
  heading?: React.ReactNode;
  /** Show Apply / Reset / CPU actions (failure dialog). Preferences uses the modal footer. */
  showActions?: boolean;
  /** Controlled step bytes (Preferences draft). */
  value?: number;
  /** Called when the step Select changes (Preferences draft). */
  onValueChange?: (bytes: number) => void;
  /** Controlled hard-limit flag (Preferences draft). */
  hard?: boolean;
  /** Called when the hard-limit checkbox changes (Preferences draft). */
  onHardChange?: (hard: boolean) => void;
  /** Show CPU switch when status recommends it, or force when true. */
  forceShowCpu?: boolean;
  /** Apply then reload (failure dialog). Preferences leaves reload to Save. */
  reloadOnApply?: boolean;
  /** Called after a successful apply (before optional reload). */
  onApplied?: (bytes: number, hard: boolean) => void;
  /** Called after reset-to-default. */
  onReset?: () => void;
  className?: string;
};

export function nearestGpuMemoryLimitStep(bytes: number): number {
  let best = GPU_MEMORY_LIMIT_STEPS_BYTES[0];
  let bestDist = Math.abs(bytes - best);
  for (const step of GPU_MEMORY_LIMIT_STEPS_BYTES) {
    const dist = Math.abs(bytes - step);
    if (dist < bestDist) {
      best = step;
      bestDist = dist;
    }
  }
  return best;
}

function sourceLabel(
  source: string | undefined,
  t: (key: string, opts?: object) => string
): string {
  switch (source) {
    case 'user':
      return t('LimitSourceUser', { defaultValue: "user's choice" });
    case 'hardUser':
      return t('LimitSourceHardUser', { defaultValue: "user's hard limit" });
    case 'config':
      return t('LimitSourceConfig', { defaultValue: 'deployer config' });
    case 'hardConfig':
      return t('LimitSourceHardConfig', { defaultValue: 'deployer hard limit' });
    case 'start':
      return t('LimitSourceStart', { defaultValue: 'device start value' });
    default:
      return source ?? t('LimitSourceUnknown', { defaultValue: 'unknown' });
  }
}

function bucketSummary(history: GpuMemoryHistory): string {
  return history.buckets
    .filter(b => Number.isFinite(b.gb) && (b.successes > 0 || b.failures > 0))
    .map(b => `${b.gb} GB: ${b.successes}✓/${b.failures}✗`)
    .join(', ');
}

/**
 * Shared memory-limit controls for Preferences → GPU and the failure dialog
 * (auto-gpu-mode-behaviour-v6 §4 / CS3D #3167).
 */
function initialLimitBytes(suggestedBytes?: number): number {
  return suggestedBytes ?? getGpuMemoryStatus().limitBytes ?? 2 * 1024 ** 3;
}

function GpuMemoryLimitControls({
  suggestedBytes,
  heading,
  showActions = true,
  value,
  onValueChange,
  hard: hardProp,
  onHardChange,
  forceShowCpu = false,
  reloadOnApply = false,
  onApplied,
  onReset,
  className,
}: GpuMemoryLimitControlsProps) {
  const { t } = useTranslation('UserPreferencesModal');
  const controlled = value != null && typeof onValueChange === 'function';
  const hardControlled = typeof onHardChange === 'function';
  const [status, setStatus] = useState<GpuMemoryStatus>(() => getGpuMemoryStatus());
  const [history, setHistory] = useState<GpuMemoryHistory>(() => getGpuMemoryHistory());
  const [stepBytes, setStepBytes] = useState(() =>
    nearestGpuMemoryLimitStep(initialLimitBytes(suggestedBytes))
  );
  const [hardLocal, setHardLocal] = useState(() => Boolean(getGpuMemoryStatus().hard));
  const [countdown, setCountdown] = useState('');

  const currentStepBytes = controlled
    ? nearestGpuMemoryLimitStep(value)
    : stepBytes;
  const hard = hardControlled ? Boolean(hardProp) : hardLocal;

  const setCurrentStepBytes = (bytes: number) => {
    if (controlled) {
      onValueChange(bytes);
      return;
    }
    setStepBytes(bytes);
  };

  const setHard = (next: boolean) => {
    if (hardControlled) {
      onHardChange(next);
      return;
    }
    setHardLocal(next);
  };

  const refresh = () => {
    const next = getGpuMemoryStatus();
    setStatus(next);
    setHistory(getGpuMemoryHistory());
    if (!controlled && next.limitBytes != null) {
      setStepBytes(nearestGpuMemoryLimitStep(next.limitBytes));
    }
    if (!hardControlled) {
      setHardLocal(Boolean(next.hard));
    }
  };

  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      const next = getGpuMemoryStatus();
      setStatus(next);
      setHistory(getGpuMemoryHistory());
      if (!next.webglBlocked) {
        setCountdown('');
        return;
      }
      const until = next.webglBlockedUntil;
      if (until == null) {
        setCountdown(
          t('WebGLBlockedAWhile', {
            defaultValue: 'The browser blocks WebGL for this site for a while.',
          })
        );
        return;
      }
      const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      const mm = Math.floor(seconds / 60);
      const ss = String(seconds % 60).padStart(2, '0');
      setCountdown(
        t('WebGLBlockedCountdown', {
          time: `${mm}:${ss}`,
          defaultValue: `The browser blocks WebGL for this site for ${mm}:${ss}. After a GPU failure, rendering waits about two minutes.`,
        })
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [t]);

  useEffect(() => {
    if (!controlled && suggestedBytes != null) {
      setStepBytes(nearestGpuMemoryLimitStep(suggestedBytes));
    }
  }, [suggestedBytes, controlled]);

  const showCpu = forceShowCpu || status.cpuRecommended || status.noGpuSizeWorks;
  const buckets = bucketSummary(history);

  const apply = () => {
    applySuggestedGpuMemoryLimit(currentStepBytes, hard);
    onApplied?.(currentStepBytes, hard);
    refresh();
    if (reloadOnApply) {
      window.location.reload();
    }
  };

  const resetDefault = () => {
    resetGpuMemoryLimit();
    onReset?.();
    refresh();
  };

  const limitSelect = (
    <Select
      value={String(currentStepBytes)}
      onValueChange={next => setCurrentStepBytes(Number(next))}
    >
      <SelectTrigger
        className="w-48"
        aria-label={t('GpuMemoryLimit', { defaultValue: 'Memory limit' })}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {GPU_MEMORY_LIMIT_STEPS_BYTES.map(bytes => (
          <SelectItem
            key={bytes}
            value={String(bytes)}
          >
            {formatGpuBytes(bytes)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  const hardLimitCheckbox = (
    <label className="text-foreground flex items-center gap-2 text-sm">
      <Checkbox
        checked={hard}
        onCheckedChange={value => setHard(value === true)}
      />
      <span>{t('HardLimit', { defaultValue: 'Hard limit: never try above this' })}</span>
    </label>
  );

  const limitActions = (
    <div className="flex flex-wrap gap-2">
      <Button
        size="sm"
        onClick={apply}
      >
        {reloadOnApply
          ? t('ApplyAndReload', { defaultValue: 'Apply and reload' })
          : t('ApplyLimit', { defaultValue: 'Apply limit' })}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        onClick={resetDefault}
      >
        {t('ResetGpuDefault', { defaultValue: 'Reset to default' })}
      </Button>
      {showCpu ? (
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            requestCpuRendering();
            if (reloadOnApply) {
              window.location.reload();
            }
          }}
        >
          {t('SwitchToCpu', { defaultValue: 'Switch to CPU rendering' })}
        </Button>
      ) : null}
    </div>
  );

  return (
    <div className={className ?? 'flex flex-col gap-3 text-sm'}>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        {heading}
        {limitSelect}
        {hardLimitCheckbox}
        {showActions ? limitActions : null}
      </div>

      <div className="border-border bg-muted/40 rounded border p-3">
        <p className="text-foreground mb-1 font-medium">
          {t('GpuStatusHeading', { defaultValue: 'GPU memory status' })}
        </p>
        <div className="text-muted-foreground space-y-1">
          <p>
            {t('GpuStatusLimitSource', {
              source: sourceLabel(status.source, t),
              defaultValue: `This limit comes from ${sourceLabel(status.source, t)}.`,
            })}
          </p>
          <p>
            {history.largestLoad
              ? t('GpuHistoryLargestLoad', {
                  size: formatGpuBytes(history.largestLoad.bytes),
                  count: history.largestLoad.successes,
                  defaultValue: `The highest load that worked is ${formatGpuBytes(history.largestLoad.bytes)} (${history.largestLoad.successes} successes).`,
                })
              : t('GpuHistoryNoLargestLoad', {
                  defaultValue: 'No successful load recorded yet.',
                })}
          </p>
          {history.lastFailure ? (
            <p>
              {t('GpuHistoryLastFailure', {
                kind: history.lastFailure.kind,
                size: formatGpuBytes(history.lastFailure.failedBytes),
                defaultValue: `The last failure was ${history.lastFailure.kind} at ${formatGpuBytes(history.lastFailure.failedBytes)}.`,
              })}
            </p>
          ) : null}
          {buckets ? (
            <p>
              {t('GpuBucketSummary', {
                summary: buckets,
                defaultValue: `Common success amounts: ${buckets}.`,
              })}
            </p>
          ) : null}
        </div>
        {countdown ? (
          <p className="text-foreground mt-2 font-semibold">{countdown}</p>
        ) : null}
      </div>
    </div>
  );
}

export default GpuMemoryLimitControls;
