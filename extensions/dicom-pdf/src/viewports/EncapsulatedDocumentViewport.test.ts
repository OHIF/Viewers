import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import ViewportGridService from '@ohif/core/src/services/ViewportGridService';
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
    source,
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
  ready.mockClear();
  rerender(b.render(ready));
  expect(screen.getByText('Loading document...')).toBeTruthy();
  expect(ready).not.toHaveBeenCalled();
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

test('a document that cannot be shown does not hold back the rest of the layout', async () => {
  const displaySets = { ct: {}, pdf: {} };
  const displaySetService = { getDisplaySetByUID: (id: string) => displaySets[id] };
  const grid = new ViewportGridService({
    servicesManager: { services: { displaySetService } } as never,
  });
  const onReady = jest.fn();
  grid.setLayout({
    numRows: 1,
    numCols: 2,
    onReady,
    findOrCreateViewport: position => ({
      viewportOptions: { viewportId: ['ct', 'pdf'][position] },
      displaySetInstanceUIDs: [['ct', 'pdf'][position]],
    }),
  });
  const document = request('pdf');
  render(document.render(() => grid.markViewportReady('pdf', grid.getAssignment('pdf'))));
  grid.markViewportReady('ct', grid.getAssignment('ct'));
  expect(onReady).not.toHaveBeenCalled();
  await act(async () => document.resolve({ ok: false, reason: 'retrieve-failed' }));
  expect(screen.getByText('Unable to retrieve this document')).toBeTruthy();
  expect(onReady).toHaveBeenCalledTimes(1);
});

test('a new revision of the open document never leaves the revoked one on screen', async () => {
  const first = request('uid');
  const next = request('uid');
  const { container, rerender } = render(first.render(jest.fn()));
  const old = pdf('first');
  await act(async () => first.resolve(old));
  // An update keeps the display set and gives it the document of the new revision.
  first.source.getDocument = next.getDocument;
  const ready = jest.fn();
  rerender(first.render(ready));
  expect(old.revoke).toHaveBeenCalledTimes(1);
  expect(container.querySelector('object')).toBeNull();
  expect(ready).not.toHaveBeenCalled();
  await act(async () => next.resolve(pdf('next')));
  expect(container.querySelector('object').getAttribute('data')).toBe('blob:next');
  expect(ready).toHaveBeenCalledTimes(1);
});
