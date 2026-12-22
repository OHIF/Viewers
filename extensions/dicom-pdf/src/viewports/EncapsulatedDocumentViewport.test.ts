import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import EncapsulatedDocumentViewport from './EncapsulatedDocumentViewport';
import type { LoadedDocument } from '../utils/loadDisplayableDocument';

const mockRegister = jest.fn();
const mockUnregister = jest.fn();
jest.mock('@ohif/core', () => ({
  useViewportElementRegistration: () => ({ register: mockRegister, unregister: mockUnregister }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: key => key }) }));

function request(uid: string) {
  let resolve: (value: LoadedDocument) => void;
  const pending = new Promise<LoadedDocument>(done => {
    resolve = done;
  });
  const getDocument = jest.fn((_options: { signal: AbortSignal }) => pending);
  const source = { displaySetInstanceUID: uid, label: uid, getDocument };
  return {
    resolve,
    getDocument,
    render: (onViewportReady: () => void) =>
      React.createElement(EncapsulatedDocumentViewport, {
        displaySets: [source as never],
        viewportId: 'pane',
        onViewportReady,
      }),
  };
}

function pdf(id: string) {
  return {
    ok: true as const,
    documentType: { strategy: 'object' as const, mimeType: 'application/pdf' },
    url: 'blob:' + id,
    revoke: jest.fn(),
  };
}

test('a late request cannot occupy a reused pane or mark the new assignment ready', async () => {
  const old = request('a');
  const next = request('b');
  const ready = jest.fn();
  const { container, rerender, unmount } = render(old.render(ready));
  expect(mockRegister).toHaveBeenCalledWith(container.firstChild);
  rerender(next.render(ready));
  expect(old.getDocument.mock.calls[0][0].signal.aborted).toBe(true);
  const obsolete = pdf('a');
  await act(async () => old.resolve(obsolete));
  expect(obsolete.revoke).toHaveBeenCalledTimes(1);
  expect(container.querySelector('object')).toBeNull();
  expect(ready).not.toHaveBeenCalled();
  const current = pdf('b');
  await act(async () => next.resolve(current));
  const embedded = container.querySelector('object');
  expect(embedded.getAttribute('data')).toBe('blob:b');
  expect(ready).toHaveBeenCalledTimes(1);
  fireEvent.dragStart(document.body);
  expect(embedded.classList.contains('pointer-events-none')).toBe(true);
  fireEvent.dragEnd(document.body);
  expect(embedded.classList.contains('pointer-events-none')).toBe(false);
  expect(current.revoke).not.toHaveBeenCalled();
  unmount();
  expect(current.revoke).toHaveBeenCalledTimes(1);
  expect(mockUnregister).toHaveBeenCalled();
});

test('a replacement row with the same UID never shows the prior document or its error', async () => {
  const a = request('uid');
  const b = request('uid');
  const ready = jest.fn();
  const { container, rerender } = render(a.render(ready));
  await act(async () => a.resolve({ ok: false, reason: 'signature-mismatch' }));
  expect(screen.getByText('Document content does not match its declared type')).toBeTruthy();
  rerender(b.render(ready));
  expect(screen.getByText('Loading document...')).toBeTruthy();
  await act(async () =>
    b.resolve({
      ok: true,
      documentType: { strategy: 'iframe', mimeType: 'text/html' },
      url: 'blob:current',
      revoke: jest.fn(),
    })
  );
  const frame = container.querySelector('iframe');
  expect(frame.getAttribute('sandbox')).toBe('');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(ready).toHaveBeenCalledTimes(1);
});
