import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@ohif/ui-next';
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

/**
 * GPU memory failure dialog (CS3D #3167). Shares limit controls with
 * Preferences → GPU (auto-gpu-mode-behaviour-v6 §4).
 */
function GpuMemoryFailureModal({ detail: initialDetail, hide }: Props) {
  const { t } = useTranslation('GpuMemoryFailureModal');
  const [detail, setDetail] = useState(initialDetail);
  const [countdown, setCountdown] = useState('');
  const [webglBlocked, setWebglBlocked] = useState(
    () => getGpuMemoryStatus().webglBlocked
  );

  useEffect(() => {
    setGpuMemoryFailureModalOpen(true);
    return () => setGpuMemoryFailureModalOpen(false);
  }, []);

  useEffect(() => {
    const update = () => {
      const status = getGpuMemoryStatus();
      setWebglBlocked(status.webglBlocked);
      if (!status.webglBlocked) {
        setCountdown(
          detail.mustReload
            ? t('WebGLAvailableMustReload', {
                defaultValue:
                  'WebGL is available. This page must reload to draw again.',
              })
            : ''
        );
        return;
      }

      const until = status.webglBlockedUntil;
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
          defaultValue: `The browser blocks WebGL for this site for ${mm}:${ss}.`,
        })
      );
    };

    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [detail.mustReload, t]);

  useEffect(() => {
    return subscribeWebGLAvailability(({ blocked }) => {
      setWebglBlocked(blocked);
      if (!blocked) {
        setDetail(prev => ({
          ...prev,
          // Keep failure-time canCalibrate=false (e.g. noGpuSizeWorks); only
          // refresh when the failure still allowed calibration.
          canCalibrate: prev.canCalibrate && canRunGpuMemoryCalibration(),
          webglBlockedUntil: undefined,
        }));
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

  const showCalibrate = detail.canCalibrate && !webglBlocked;

  const close = () => {
    acknowledgeGpuMemoryFailure();
    hide?.();
  };

  const onCalibrate = () => {
    const ok = window.confirm(
      t('CalibrationConfirm', {
        defaultValue:
          'The calibration allocates GPU memory until the GPU fails. The browser then blocks WebGL for this site for about two minutes, in every tab. Run it?',
      })
    );
    if (!ok) {
      return;
    }
    hide?.();
    runGpuMemoryCalibration().catch(error => {
      console.warn('[GpuMemoryFailureModal] calibration failed', error);
    });
  };

  return (
    <div className="flex max-w-lg flex-col gap-3 p-1 text-sm">
      <p className="text-foreground whitespace-pre-line">{lines.join('\n')}</p>
      {countdown ? <p className="text-foreground font-semibold">{countdown}</p> : null}

      <GpuMemoryLimitControls
        suggestedBytes={detail.suggestedBytes}
        forceShowCpu={detail.noGpuSizeWorks}
        reloadOnApply
        onApplied={() => acknowledgeGpuMemoryFailure()}
      />

      <div className="flex flex-wrap justify-end gap-2">
        {showCalibrate ? (
          <Button
            variant="secondary"
            size="sm"
            onClick={onCalibrate}
          >
            {t('RunCalibration', { defaultValue: 'Run calibration' })}
          </Button>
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
