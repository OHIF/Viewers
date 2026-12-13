import { eventTarget } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';
import { notifyChangeRefused } from './notifyChangeRefused';

jest.mock('@cornerstonejs/core', () => ({ eventTarget: new EventTarget() }));
jest.mock('@cornerstonejs/tools', () => ({
  Enums: { Events: { CHANGE_REFUSED: 'edit-refused' } },
}));
jest.mock('@ohif/i18n', () => ({ t: (s: string) => s.replace('Tools:', '') }));

it('uses a stable warning per actionable refusal and unsubscribes on mode exit', () => {
  const show = jest.fn();
  const stop = notifyChangeRefused({ show });
  const refuse = (reason: string) =>
    eventTarget.dispatchEvent(new CustomEvent(Enums.Events.CHANGE_REFUSED, { detail: { reason } }));
  ['locked', 'hidden', 'readOnly', 'view', 'inactive'].forEach(refuse);
  expect(show).not.toHaveBeenCalled();
  ['noTarget', 'maskPending', 'previewShown', 'changedWhileRunning', 'noTarget'].forEach(refuse);
  expect(show).toHaveBeenCalledTimes(5);
  expect(show.mock.calls[0][0]).toMatchObject({
    type: 'warning',
    message: expect.stringContaining('No active segmentation'),
  });
  const ids = show.mock.calls.map(([toast]) => toast.id);
  expect(new Set(ids).size).toBe(4);
  expect(ids[4]).toBe(ids[0]);
  stop();
  refuse('noTarget');
  expect(show).toHaveBeenCalledTimes(5);
});
