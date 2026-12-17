import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, setGpuFailureErrorBoundarySuppress } from '@ohif/ui-next';
import {
  acknowledgeGpuMemoryFailure,
  canRunGpuMemoryCalibration,
  formatGpuBytes,
  getGpuMemoryStatus,
  runGpuMemoryCalibration,
  setGpuMemoryFailureModalOpen,
  subscribeWebGLAvailability,
} from '../utils/gpuMemoryFacade';
import type { GpuMemoryFailureDetail } from '../utils/gpuMemoryTypes';
import GpuMemoryLimitControls from './GpuMemoryLimitControls';

type Props = {
  detail: GpuMemoryFailureDetail;
  hide?: () => void;
};

function timesLabel(count: number, t: (key: string, opts?: object) => string): string {
  return count === 1
    ? t('Once', { defaultValue: '1 time' })
    : t('NTimes', { count, defaultValue: `${count} times` });
}

function isAbortError(error: unknown): boolean {
  if (error == null) {
    return false;
  }
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'AbortError';
  }
  if (error instanceof Error) {
    return error.name === 'AbortError' || /cancel/i.test(error.message);
  }
  return false;
}

/**
 * GPU memory failure dialog (CS3D #3167). Shares limit controls with
 * Preferences → GPU (auto-gpu-mode-behaviour-v6 §4).
 */
function GpuMemoryFailureModal({ detail: initialDetail, hide }: Props) {
  const { t } = useTranslation('GpuMemoryFailureModal');
  const tRef = useRef(t);
  tRef.current = t;
  const [detail, setDetail] = useState(initialDetail);
  const mustReloadRef = useRef(detail.mustReload);
  mustReloadRef.current = detail.mustReload;
  const [countdown, setCountdown] = useState('');
  const [webglBlocked, setWebglBlocked] = useState(
    () => getGpuMemoryStatus().webglBlocked
  );
  const [calibrating, setCalibrating] = useState(false);
  const calibrationAbortRef = useRef<AbortController | null>(null);

  const abortCalibration = (reason?: Error) => {
    const controller = calibrationAbortRef.current;
    if (!controller || controller.signal.aborted) {
      return;
    }
    controller.abort(
      reason ??
        new Error(
          t('CancelCalibration', { defaultValue: 'Cancel calibration' })
        )
    );
  };

  useEffect(() => {
    setGpuMemoryFailureModalOpen(true);
    setGpuFailureErrorBoundarySuppress(true);
    return () => {
      const controller = calibrationAbortRef.current;
      if (controller && !controller.signal.aborted) {
        controller.abort();
      }
      calibrationAbortRef.current = null;
      setGpuMemoryFailureModalOpen(false);
      setGpuFailureErrorBoundarySuppress(false);
    };
  }, []);

  // Poll WebGL block / countdown. Read t and mustReload via refs so identity
  // changes cannot re-arm the effect; bail out when values are unchanged.
  useEffect(() => {
    const update = () => {
      const translate = tRef.current;
      const mustReload = mustReloadRef.current;
      const status = getGpuMemoryStatus();
      setWebglBlocked(prev => (prev === status.webglBlocked ? prev : status.webglBlocked));
      if (!status.webglBlocked) {
        const text = mustReload
          ? translate('WebGLAvailableMustReload', {
              defaultValue:
                'WebGL is available. This page must reload to draw again.',
            })
          : '';
        setCountdown(prev => (prev === text ? prev : text));
        return;
      }

      const until = status.webglBlockedUntil;
      if (until == null) {
        const text = translate('WebGLBlockedAWhile', {
          defaultValue: 'The browser blocks WebGL for this site for a while.',
        });
        setCountdown(prev => (prev === text ? prev : text));
        return;
      }

      const seconds = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      const mm = Math.floor(seconds / 60);
      const ss = String(seconds % 60).padStart(2, '0');
      const text = translate('WebGLBlockedCountdown', {
        time: `${mm}:${ss}`,
        defaultValue: `The browser blocks WebGL for this site for ${mm}:${ss}.`,
      });
      setCountdown(prev => (prev === text ? prev : text));
    };

    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    return subscribeWebGLAvailability(({ blocked }) => {
      setWebglBlocked(prev => (prev === blocked ? prev : blocked));
      if (!blocked) {
        setDetail(prev => {
          const canCalibrate = prev.canCalibrate && canRunGpuMemoryCalibration();
          if (canCalibrate === prev.canCalibrate && prev.webglBlockedUntil === undefined) {
            return prev;
          }
          return {
            ...prev,
            // Keep failure-time canCalibrate=false (e.g. noGpuSizeWorks); only
            // refresh when the failure still allowed calibration.
            canCalibrate,
            webglBlockedUntil: undefined,
          };
        });
      }
    });
  }, []);

  const kindKey =
    detail.kind === 'contextLost'
      ? 'KindContextLost'
      : detail.kind === 'crash'
        ? 'KindCrash'
        : 'KindOutOfMemory';

  const lines = [
    t(kindKey, {
      defaultValue:
        detail.kind === 'contextLost'
          ? 'The GPU lost the WebGL context during a large allocation.'
          : detail.kind === 'crash'
            ? 'The tab stopped during a large allocation. This start found the record that it left.'
            : 'The GPU reported out of memory during a large allocation.',
    }),
    t('FailedAndLimit', {
      failed: formatGpuBytes(detail.failedBytes),
      limit: formatGpuBytes(detail.limitBytes),
      source: detail.limitSource,
      defaultValue: `GPU memory of the page at the failure: ${formatGpuBytes(detail.failedBytes)}. The limit in force: ${formatGpuBytes(detail.limitBytes)} (${detail.limitSource}).`,
    }),
    t('HistoryAtSize', {
      worked: timesLabel(detail.successesAtOrAboveFailed, t),
      failed: timesLabel(detail.failuresAtOrAboveFailed, t),
      defaultValue: `At this size or above: worked ${timesLabel(detail.successesAtOrAboveFailed, t)}, failed ${timesLabel(detail.failuresAtOrAboveFailed, t)}.`,
    }),
  ];

  if (detail.largestSuccessBytes !== undefined) {
    lines.push(
      t('LargestSuccess', {
        size: formatGpuBytes(detail.largestSuccessBytes),
        times: timesLabel(detail.largestSuccessCount ?? 0, t),
        defaultValue: `The largest size that worked: ${formatGpuBytes(detail.largestSuccessBytes)}, ${timesLabel(detail.largestSuccessCount ?? 0, t)}.`,
      })
    );
  }

  lines.push(
    detail.oneOff
      ? t('OneOffSuggestion', {
          defaultValue:
            'This size worked several times before, so the suggestion keeps the limit.',
        })
      : t('SuggestedLimit', {
          size: formatGpuBytes(detail.suggestedBytes),
          defaultValue: `Suggested limit: ${formatGpuBytes(detail.suggestedBytes)}.`,
        })
  );

  // Calibration starts a WebGL wait, so webglBlocked becomes true mid-run.
  // Keep the calibrate row visible via `calibrating`, not only showCalibrate.
  const showCalibrate = detail.canCalibrate && !webglBlocked;
  const showCalibrateRow = showCalibrate || calibrating;

  const close = () => {
    abortCalibration();
    acknowledgeGpuMemoryFailure();
    hide?.();
  };

  const onCalibrate = () => {
    if (calibrating) {
      return;
    }
    const ok = window.confirm(
      t('CalibrationConfirm', {
        defaultValue:
          'The calibration allocates GPU memory until the GPU fails. The browser then blocks WebGL for this site for about two minutes, in every tab. Run it?',
      })
    );
    if (!ok) {
      return;
    }

    const controller = new AbortController();
    calibrationAbortRef.current = controller;
    setCalibrating(true);

    runGpuMemoryCalibration({ signal: controller.signal })
      .catch(error => {
        if (!isAbortError(error)) {
          console.warn('[GpuMemoryFailureModal] calibration failed', error);
        }
      })
      .finally(() => {
        if (calibrationAbortRef.current === controller) {
          calibrationAbortRef.current = null;
        }
        setCalibrating(false);
      });
  };

  const onCancelCalibration = () => {
    abortCalibration(
      new Error(
        t('CancelCalibration', { defaultValue: 'Cancel calibration' })
      )
    );
  };

  return (
    <div className="flex max-w-lg flex-col gap-3 p-1 text-sm">
      <p className="text-foreground whitespace-pre-line">{lines.join('\n')}</p>
      {countdown ? <p className="text-foreground font-semibold">{countdown}</p> : null}
      {calibrating ? (
        <p className="text-foreground font-semibold">
          {t('Calibrating', { defaultValue: 'Calibration in progress…' })}
        </p>
      ) : null}

      <GpuMemoryLimitControls
        suggestedBytes={detail.suggestedBytes}
        forceShowCpu={detail.noGpuSizeWorks}
        reloadOnApply
        onApplied={() => acknowledgeGpuMemoryFailure()}
      />

      <div className="flex flex-wrap justify-end gap-2">
        {showCalibrateRow ? (
          calibrating ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={onCancelCalibration}
            >
              {t('CancelCalibration', { defaultValue: 'Cancel calibration' })}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="sm"
              onClick={onCalibrate}
            >
              {t('RunCalibration', { defaultValue: 'Run calibration' })}
            </Button>
          )
        ) : null}
        {detail.mustReload ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={() => window.location.reload()}
          >
            {t('Reload', { defaultValue: 'Reload' })}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          onClick={close}
        >
          {t('Dismiss', { defaultValue: 'Dismiss' })}
        </Button>
      </div>
    </div>
  );
}

export default GpuMemoryFailureModal;
