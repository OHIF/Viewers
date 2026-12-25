import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';

const mockAnnotationUIDsMap = new Map<number, Set<string>>();
const mockSegmentation = {
  segmentationId: 'seg-1',
  representationData: { Contour: { annotationUIDsMap: mockAnnotationUIDsMap } },
};

const mockSystem = {
  servicesManager: {
    services: {
      segmentationService: { getSegmentation: () => mockSegmentation },
      displaySetService: {},
    },
  },
  commandsManager: { run: jest.fn() },
};

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: key => key }),
}));

jest.mock('@ohif/core', () => ({ useSystem: () => mockSystem }));

jest.mock('@cornerstonejs/core', () => ({}));
jest.mock('@cornerstonejs/tools', () => ({}));
jest.mock('@cornerstonejs/tools/enums', () => ({
  SegmentationRepresentations: { Labelmap: 'Labelmap', Contour: 'Contour' },
}));

jest.mock('@ohif/ui-next', () => {
  const ReactMock = require('react');
  const passThrough = ({ children }) => ReactMock.createElement(ReactMock.Fragment, null, children);
  return {
    // The real content is mounted only while the menu is open.
    DropdownMenuContent: ({ children }) => {
      const [isOpen, setIsOpen] = ReactMock.useState(false);
      return ReactMock.createElement(
        'div',
        null,
        ReactMock.createElement('button', { onClick: () => setIsOpen(!isOpen) }, 'toggle menu'),
        isOpen && children
      );
    },
    DropdownMenuItem: ({ children, onClick, disabled }) =>
      ReactMock.createElement('button', { onClick, disabled }, children),
    DropdownMenuLabel: passThrough,
    DropdownMenuSeparator: () => null,
    DropdownMenuSub: passThrough,
    DropdownMenuSubTrigger: passThrough,
    DropdownMenuPortal: passThrough,
    DropdownMenuSubContent: passThrough,
    Icons: new Proxy({}, { get: () => () => null }),
    // What the panel provides from its last render, before any contour was drawn.
    useSegmentationTableContext: () => ({
      activeSegmentation: mockSegmentation,
      activeSegmentationId: 'seg-1',
      segmentationRepresentationTypes: ['Contour'],
      exportOptions: [{ segmentationId: 'seg-1', isExportable: false }],
    }),
    useSegmentationExpanded: () => undefined,
  };
});

import { CustomDropdownMenuContent } from './CustomDropdownMenuContent';

describe('CustomDropdownMenuContent', () => {
  const toggleMenu = () => fireEvent.click(screen.getByText('toggle menu'));
  const isSaveDisabled = () => (screen.getByText('DICOM RTSS') as HTMLButtonElement).disabled;

  it('allows saving as DICOM RTSS only while the segmentation has a contour', () => {
    render(React.createElement(CustomDropdownMenuContent));

    toggleMenu();
    expect(isSaveDisabled()).toBe(true);
    toggleMenu();

    mockAnnotationUIDsMap.set(1, new Set(['contour-1']));
    toggleMenu();
    expect(isSaveDisabled()).toBe(false);
    toggleMenu();

    mockAnnotationUIDsMap.delete(1);
    toggleMenu();
    expect(isSaveDisabled()).toBe(true);
  });
});
