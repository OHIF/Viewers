import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Checkbox, Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@ohif/ui-next';
import {
  GPU_MEMORY_LIMIT_STEPS_BYTES,
  applySuggestedGpuMemoryLimit,
  clearMockGpuMemoryState,
  formatGpuBytes,
  getGpuMemoryHistory,
  getGpuMemoryStatus,
  parseGpuMemoryFreeValue,
  requestCpuRendering,
} from '../utils/gpuMemoryFacade';
import type { GpuMemoryHistory, GpuMemoryStatus } from '../utils/gpuMemoryTypes';

export type GpuMemoryLimitControlsProps = {
  /** Pre-select this limit (e.g. failure suggestion). */
  suggestedBytes?: number;
  /**
   * When set (Preferences), shown left of the editable limit input.
   * When omitted (failure dialog), the input keeps its own label.
   */
  heading?: React.ReactNode;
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

function nearestStep(bytes: number): number {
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
    case 'auto':
      return t('LimitSourceAuto', { defaultValue: 'automatic ramp' });
    case 'config':
      return t('LimitSourceConfig', { defaultValue: 'deployer config' });
    case 'preset':
      return t('LimitSourcePreset', { defaultValue: 'named preset' });
    case 'mock':
      return t('LimitSourceDefault', { defaultValue: 'default / device start' });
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
 * Shared memory-limit controls for Preferences → GPU and the failure dialog.
 * Mock until CS3D #3167; matches auto-gpu-mode-behaviour-v6 §4.
 */
function initialLimitBytes(suggestedBytes?: number): number {
  return suggestedBytes ?? getGpuMemoryStatus().limitBytes ?? 2 * 1024 ** 3;
}

function GpuMemoryLimitControls({
  suggestedBytes,
  heading,
  forceShowCpu = false,
  reloadOnApply = false,
  onApplied,
  onReset,
  className,
}: GpuMemoryLimitControlsProps) {
  const { t } = useTranslation('UserPreferencesModal');
  const [status, setStatus] = useState<GpuMemoryStatus>(() => getGpuMemoryStatus());
  const [history, setHistory] = useState<GpuMemoryHistory>(() => getGpuMemoryHistory());
  const [stepBytes, setStepBytes] = useState(() => nearestStep(initialLimitBytes(suggestedBytes)));
  const [freeValue, setFreeValue] = useState(() =>
    formatGpuBytes(initialLimitBytes(suggestedBytes))
  );
  const [hard, setHard] = useState(() => getGpuMemoryStatus().hard);
  const [countdown, setCountdown] = useState('');
  const [error, setError] = useState('');

  const refresh = () => {
    const next = getGpuMemoryStatus();
    setStatus(next);
    setHistory(getGpuMemoryHistory());
    if (next.limitBytes != null) {
      setFreeValue(formatGpuBytes(next.limitBytes));
      setStepBytes(nearestStep(next.limitBytes));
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
    if (suggestedBytes != null) {
      setStepBytes(nearestStep(suggestedBytes));
      setFreeValue(formatGpuBytes(suggestedBytes));
    }
  }, [suggestedBytes]);

  const showCpu = forceShowCpu || status.cpuRecommended || status.noGpuSizeWorks;
  const buckets = useMemo(() => bucketSummary(history), [history]);

  const resolveBytes = (): number | undefined => {
    const parsed = parseGpuMemoryFreeValue(freeValue);
    if (parsed == null) {
      setError(
        t('FreeValueInvalid', {
          defaultValue: 'Enter a size such as 512 MB or 1.5 GB (minimum 128 MB).',
        })
      );
      return undefined;
    }
    setError('');
    return parsed;
  };

  const apply = () => {
    const bytes = resolveBytes();
    if (bytes == null) {
      return;
    }
    applySuggestedGpuMemoryLimit(bytes, hard);
    onApplied?.(bytes, hard);
    refresh();
    if (reloadOnApply) {
      window.location.reload();
    }
  };

  const resetDefault = () => {
    clearMockGpuMemoryState();
    setHard(false);
    onReset?.();
    refresh();
  };

  const hardLimitControl = (
    <label className="text-foreground flex items-center gap-2 text-sm">
      <Checkbox
        checked={hard}
        onCheckedChange={value => setHard(value === true)}
      />
      <span>
        {t('HardLimit', {
          defaultValue: 'Hard limit: never try above this',
        })}
      </span>
    </label>
  );

  const limitInput = (
    <div className="flex flex-col gap-1">
      <Input
        className="w-48"
        value={freeValue}
        aria-label={t('GpuMemoryLimit', { defaultValue: 'Memory limit' })}
        placeholder={t('FreeValuePlaceholder', { defaultValue: 'e.g. 3 GB or 1536 MB' })}
        onChange={event => setFreeValue(event.target.value)}
      />
      {error ? <p className="text-destructive text-xs">{error}</p> : null}
    </div>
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
      {heading ? (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {heading}
          {hardLimitControl}
          {limitInput}
          {limitActions}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <Label className="text-foreground">
            {t('FreeValue', { defaultValue: 'Free value (optional)' })}
          </Label>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
            {hardLimitControl}
            {limitInput}
            {limitActions}
          </div>
          <p className="text-muted-foreground text-xs">
            {t('FreeValueHelp', {
              defaultValue: 'Minimum 128 MB. No upper bound. Overrides the fixed step when set.',
            })}
          </p>
        </div>
      )}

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

      <div className="flex flex-col gap-2">
        <Label className="text-foreground">
          {t('FixedStep', { defaultValue: 'Fixed step' })}
        </Label>
        <Select
          value={String(stepBytes)}
          onValueChange={value => {
            const next = Number(value);
            setStepBytes(next);
            setFreeValue(formatGpuBytes(next));
            setError('');
          }}
        >
          <SelectTrigger className="w-48">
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
        <p className="text-muted-foreground text-xs">
          {t('FixedStepHelp', {
            defaultValue:
              'Choose a preset size from 128 MB to 8 GB. The value field updates to match.',
          })}
        </p>
      </div>
    </div>
  );
}

export default GpuMemoryLimitControls;
