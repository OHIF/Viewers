import { createElement } from 'react';
import { act, render } from '@testing-library/react';
import { PubSubService } from '@ohif/core/src/services/_shared/pubSubServiceInterface';
import { OHIFCornerstoneSRContentItem } from './OHIFCornerstoneSRContentItem';

const mockDisplaySetService = Object.assign(
  new PubSubService({ DISPLAY_SETS_ADDED: 'added', DISPLAY_SETS_CHANGED: 'changed' }),
  { getActiveDisplaySets: jest.fn().mockReturnValue([]) }
);

jest.mock('@ohif/core/src/contextProviders/SystemProvider', () => ({
  useSystem: () => ({
    servicesManager: { services: { displaySetService: mockDisplaySetService } },
  }),
}));

it('renders a content item without a Concept Name', () => {
  const { container } = render(
    createElement(OHIFCornerstoneSRContentItem, {
      contentItem: { ValueType: 'IMAGE' },
      nodeIndexesTree: [0, 1],
      continuityOfContent: 'SEPARATE',
    })
  );

  expect(container.textContent).toContain('[referenced image not loaded]');
  expect(container.querySelector('.font-bold')).toBeNull();
});

it('updates the image label as display sets load and change, then unsubscribes', () => {
  const { container, unmount } = render(
    createElement(OHIFCornerstoneSRContentItem, {
      contentItem: {
        ValueType: 'IMAGE',
        ReferencedSOPSequence: [{ ReferencedSOPInstanceUID: '1.2.3' }],
      },
      nodeIndexesTree: [0, 1],
      continuityOfContent: 'SEPARATE',
    })
  );
  expect(container.textContent).toContain('[referenced image not loaded]');

  const { EVENTS, getActiveDisplaySets } = mockDisplaySetService;
  getActiveDisplaySets.mockReturnValue([
    { instances: [{ SOPInstanceUID: '1.2.3', SeriesNumber: 1, InstanceNumber: 12 }] },
  ]);
  act(() => mockDisplaySetService._broadcastEvent(EVENTS.DISPLAY_SETS_ADDED, {}));
  expect(container.textContent).toContain('Series 1, image 12');

  getActiveDisplaySets.mockReturnValue([]);
  act(() => mockDisplaySetService._broadcastEvent(EVENTS.DISPLAY_SETS_CHANGED, []));
  expect(container.textContent).toContain('[referenced image not loaded]');

  unmount();
  expect(mockDisplaySetService.listeners[EVENTS.DISPLAY_SETS_ADDED]).toHaveLength(0);
  expect(mockDisplaySetService.listeners[EVENTS.DISPLAY_SETS_CHANGED]).toHaveLength(0);
});
