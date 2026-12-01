import React from 'react';
import { useTranslation } from 'react-i18next';

type Props = {
  until?: number;
  onDismiss?: () => void;
};

/**
 * Corner note when another tab blocks WebGL and this page has no failure modal.
 */
function WebGLBlockedBanner({ until, onDismiss }: Props) {
  const { t } = useTranslation('GpuMemoryFailureModal');
  const untilText = until
    ? new Date(until).toLocaleTimeString()
    : t('WebGLAvailableSoon', { defaultValue: 'WebGL is available' });

  return (
    <div
      className="border-border bg-muted text-foreground fixed bottom-2 right-2 z-[999] max-w-xs rounded border px-3 py-2 text-sm shadow"
      role="status"
    >
      <p>
        {t('OtherTabBlocked', {
          until: untilText,
          defaultValue: `Another tab of this site had a GPU failure. Large loads wait until ${untilText}.`,
        })}
      </p>
      {onDismiss ? (
        <button
          type="button"
          className="text-primary mt-1 text-xs underline"
          onClick={onDismiss}
        >
          {t('Dismiss', { defaultValue: 'Dismiss' })}
        </button>
      ) : null}
    </div>
  );
}

export default WebGLBlockedBanner;
