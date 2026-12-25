import { eventTarget, triggerEvent } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/tools';

import { initEditRefusals } from './editRefusals';
import enUS from '../../../../platform/i18n/src/locales/en-US/Messages.json';
import testLNG from '../../../../platform/i18n/src/locales/test-LNG/Messages.json';

jest.mock('@ohif/i18n', () => ({ t: (key: string) => key.replace(/^Messages:/, '') }));

const { CHANGE_REFUSED } = Enums.Events;
const refuse = (detail: Record<string, unknown>) =>
  triggerEvent(eventTarget, CHANGE_REFUSED, detail);

/** The active pane `a` reviews the collection `seg`, unless `opened` names another. */
function setup({ opened = 'seg', locked = false, disableEditing = false } = {}) {
  const uiNotificationService = { show: jest.fn() };
  const stop = initEditRefusals({
    uiNotificationService,
    viewportGridService: {
      getActiveViewportId: () => 'a',
      get: () => ({ opened }),
      isLocked: () => locked,
    },
    customizationService: { getCustomization: () => disableEditing },
    displaySetService: { getDisplaySetByUID: () => ({ Modality: 'SEG' }) },
  } as unknown as AppTypes.Services);
  stops.push(stop);
  return { show: uiNotificationService.show, stop };
}
const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach(stop => stop()));

describe('refused edits', () => {
  it.each([
    ['locked', /Unlock/],
    ['hidden', /Show this item/],
    ['maskPending', /still pending/],
    ['changedWhileRunning', /or its view changed in the meantime/],
    ['representation', /cannot take this change/],
  ])('says once why an edit was refused as %s', (reason, message) => {
    const { show } = setup();
    refuse({ reason, viewportId: 'a' });
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Change unavailable',
        message: expect.stringMatching(message),
        // The same id again replaces the message on display.
        id: `cornerstone-refused-${reason}`,
        type: 'warning',
      })
    );
  });

  it('has every text in the locale files', () => {
    const { show } = setup();
    for (const reason of [
      'readOnly',
      'locked',
      'hidden',
      'maskPending',
      'changedWhileRunning',
      'representation',
    ]) {
      refuse({ reason });
      refuse({ reason, collectionId: 'seg' });
    }
    const texts = show.mock.calls.flatMap(([{ title, message }]) => [title, message]);
    expect(new Set(texts).size).toBe(8);
    for (const text of texts) {
      expect(enUS).toHaveProperty([text], text);
      expect(testLNG).toHaveProperty([text], `Test ${text}`);
    }
  });

  it('offers Load only for the findings under review, where the mode can edit them', () => {
    const loadable = { reason: 'readOnly', collectionId: 'seg' };
    const last = ({ show }: ReturnType<typeof setup>) => show.mock.lastCall[0].message;

    const review = setup();
    refuse(loadable);
    expect(last(review)).toMatch(/Load it/);
    refuse({ reason: 'readOnly', collectionId: 'another' });
    expect(last(review)).not.toMatch(/Load it/);
    review.stop();

    for (const options of [{ locked: true }, { disableEditing: true }]) {
      const other = setup(options);
      refuse(loadable);
      expect(last(other)).not.toMatch(/Load it/);
      other.stop();
    }
  });

  it('stays silent where a viewport edits nothing, and after it stops', () => {
    const { show, stop } = setup();
    for (const reason of ['view', 'editingDisabled', 'noTarget', 'noDestination', 'inactive']) {
      refuse({ reason });
    }
    stop();
    refuse({ reason: 'locked' });
    expect(show).not.toHaveBeenCalled();
  });
});
