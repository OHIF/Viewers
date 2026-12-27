import i18n from '@ohif/i18n';

jest.mock('@ohif/ui-next', () => ({ ViewportDialog: () => null }));

describe('notificationCustomization', () => {
  it('translates every prompt message', async () => {
    await i18n.changeLanguage('test-LNG');
    // The messages are translated when the module loads.
    const { default: customization } = await import('./notificationCustomization');

    const messages = Object.entries(customization).filter(([key]) =>
      key.startsWith('viewportNotification.')
    );

    expect(messages).toHaveLength(9);
    messages.forEach(([key, message]) => {
      expect([key, message]).toEqual([key, expect.stringMatching(/^Test /)]);
    });
  });
});
