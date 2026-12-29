import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useViewportElementRegistration } from '@ohif/core';
import { DisplayableDocumentType } from '../utils/displayableDocumentTypes';
import type { DocumentLoadFailureReason, LoadedDocument } from '../utils/loadDisplayableDocument';

/** Translation keys in the EncapsulatedDocument namespace, by failure reason. */
const FAILURE_MESSAGE_KEYS: Record<DocumentLoadFailureReason, string> = {
  'unsupported-type': 'This document type cannot be displayed',
  'signature-mismatch': 'Document content does not match its declared type',
  'retrieve-failed': 'Unable to retrieve this document',
  aborted: 'Loading document...',
};

type DocumentDisplaySet = AppTypes.DisplaySet & {
  getDocument: (options: { signal: AbortSignal }) => Promise<LoadedDocument>;
};

type Props = {
  displaySets: DocumentDisplaySet[];
  viewportId: string;
  onViewportReady?: () => void;
};

export default function EncapsulatedDocumentViewport({
  displaySets,
  viewportId,
  onViewportReady,
}: Props) {
  const { register, unregister } = useViewportElementRegistration(viewportId);
  const [dragging, setDragging] = useState(false);

  // A PDF plugin or iframe captures pointer events. Leave the pane available
  // to the drag target only for the duration of a drag.
  useEffect(() => {
    const start = () => setDragging(true);
    const end = () => setDragging(false);
    document.addEventListener('dragstart', start, true);
    document.addEventListener('dragend', end, true);
    document.addEventListener('drop', end, true);
    return () => {
      document.removeEventListener('dragstart', start, true);
      document.removeEventListener('dragend', end, true);
      document.removeEventListener('drop', end, true);
    };
  }, []);

  if (displaySets.length !== 1) {
    throw new Error('A document pane requires one encapsulated document');
  }
  const [source] = displaySets;
  return (
    <div
      className="bg-primary-black text-foreground h-full w-full"
      ref={element => {
        if (element) {
          register(element);
          return unregister;
        }
      }}
      data-viewport-id={viewportId}
    >
      <DocumentContent
        key={source.displaySetInstanceUID}
        source={source}
        dragging={dragging}
        onViewportReady={onViewportReady}
      />
    </div>
  );
}

function DocumentContent({
  source,
  dragging,
  onViewportReady,
}: {
  source: DocumentDisplaySet;
  dragging: boolean;
  onViewportReady?: () => void;
}) {
  const { t } = useTranslation('EncapsulatedDocument');
  const { getDocument } = source;
  // A new revision gives the same display set another document, so the loaded
  // one is known by its loader. Its object URL is revoked with that loader.
  const [loadedFor, setLoadedFor] = useState<{
    getDocument: DocumentDisplaySet['getDocument'];
    result: LoadedDocument;
  }>();
  const result = loadedFor?.getDocument === getDocument ? loadedFor.result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    let revoke: (() => void) | undefined;
    getDocument({ signal: controller.signal })
      .then(loaded => {
        if (controller.signal.aborted) {
          if (loaded.ok) {
            loaded.revoke();
          }
          return;
        }
        if (loaded.ok) {
          revoke = loaded.revoke;
        }
        setLoadedFor({ getDocument, result: loaded });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoadedFor({ getDocument, result: { ok: false, reason: 'retrieve-failed' } });
        }
      });
    return () => {
      controller.abort();
      revoke?.();
    };
  }, [getDocument]);

  // A document that cannot be shown is final too: the pane says why, and has no
  // retry. It must not keep the rest of the layout from being ready.
  useEffect(() => {
    if (result) {
      onViewportReady?.();
    }
  }, [result, onViewportReady]);

  if (!result || !result.ok) {
    return (
      <div className="flex h-full w-full items-center justify-center">
        {t(result?.ok === false ? FAILURE_MESSAGE_KEYS[result.reason] : 'Loading document...')}
      </div>
    );
  }
  const style = dragging ? 'h-full w-full pointer-events-none' : 'h-full w-full';
  return renderDocument(result, style, t, source.label);
}

function renderDocument(
  { url, documentType }: { url: string; documentType: DisplayableDocumentType },
  style: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  label?: string
) {
  // <object> is used only for the types the allowlist marks as un-sandboxable -
  // in practice PDF, whose built-in browser viewer will not run in a sandboxed
  // browsing context. The type attribute now matches the Blob type exactly,
  // because loadDisplayableDocument set both from the same allowlist entry.
  if (documentType.strategy === 'object') {
    return (
      <object
        data={url}
        type={documentType.mimeType}
        className={style}
      >
        <div>{t('No viewer installed for {{mimeType}}', { mimeType: documentType.mimeType })}</div>
      </object>
    );
  }

  return (
    <iframe
      src={url}
      title={label || t('Encapsulated document')}
      className={`${style} border-0`}
      sandbox={documentType.sandbox ?? ''}
      referrerPolicy="no-referrer"
      allow=""
    />
  );
}
