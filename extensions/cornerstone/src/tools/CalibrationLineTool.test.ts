import { utilities } from '@cornerstonejs/tools';
import { callInputDialog } from '@ohif/extension-default';
import getActiveViewportEnabledElement from '../utils/getActiveViewportEnabledElement';
import { getCalibratedImageId, onCompletedCalibrationLine } from './CalibrationLineTool';

jest.mock('@cornerstonejs/tools', () => ({
  LengthTool: class {
    renderAnnotation = () => true;
  },
  utilities: { calibrateImageSpacing: jest.fn() },
}));
jest.mock('@ohif/extension-default', () => ({ callInputDialog: jest.fn() }));
jest.mock('@ohif/i18n', () => ({ t: (key: string) => key.slice(key.indexOf(':') + 1) }));
jest.mock('../utils/getActiveViewportEnabledElement', () => jest.fn());

const renderingEngine = { id: 'engine' };
const imageId = 'wadors:radiograph/1';

function setup() {
  const services = {
    uiDialogService: { show: jest.fn() },
    uiNotificationService: { show: jest.fn() },
    viewportGridService: { getState: () => ({ activeViewportId: 'default' }) },
  };
  (getActiveViewportEnabledElement as jest.Mock).mockReturnValue({
    viewport: { getRenderingEngine: () => renderingEngine },
  });
  return { services, servicesManager: { services } as never };
}

/** The completion of a calibration line from (0, 0, 0) to (30, 40.01, 0): 50.008 mm. */
const completed = (metadata: Record<string, unknown>) =>
  new CustomEvent('completed', {
    detail: {
      annotation: {
        metadata: { toolName: 'CalibrationLine', ...metadata },
        data: {
          handles: {
            points: [
              [0, 0, 0],
              [30, 40.01, 0],
            ],
          },
        },
      },
    },
  });
const length = Math.hypot(30, 40.01);

describe('getCalibratedImageId', () => {
  it('is the image a pane draws as it is, and none of a view drawn from a volume', () => {
    expect(getCalibratedImageId({ referencedImageId: imageId } as never)).toBe(imageId);
    // The acquisition plane of a volume, and a reformatted plane.
    expect(
      getCalibratedImageId({ referencedImageId: imageId, volumeId: 'mr' } as never)
    ).toBeUndefined();
    expect(getCalibratedImageId({ volumeId: 'mr' } as never)).toBeUndefined();
    expect(getCalibratedImageId(undefined)).toBeUndefined();
  });
});

describe('onCompletedCalibrationLine', () => {
  beforeEach(() => jest.clearAllMocks());

  it('calibrates the image so that the line measures the distance given', async () => {
    const { servicesManager } = setup();
    (callInputDialog as jest.Mock).mockResolvedValue('100');

    await expect(
      onCompletedCalibrationLine(servicesManager, completed({ referencedImageId: imageId }))
    ).resolves.toBe(true);

    // The dialog shows the length to two decimals; the scale uses the length itself.
    expect(callInputDialog).toHaveBeenCalledWith(
      expect.objectContaining({ defaultValue: '50.01' })
    );
    expect(utilities.calibrateImageSpacing).toHaveBeenCalledWith(imageId, renderingEngine, {
      type: 'User',
      scale: length / 100,
    });
  });

  it.each([
    ['the acquired plane of a volume', { referencedImageId: imageId, volumeId: 'mr' }],
    ['a plane cut across a volume', { volumeId: 'mr' }],
  ])('calibrates nothing on %s, and says so', async (_view, metadata) => {
    const { servicesManager, services } = setup();

    await expect(onCompletedCalibrationLine(servicesManager, completed(metadata))).resolves.toBe(
      false
    );

    expect(callInputDialog).not.toHaveBeenCalled();
    expect(utilities.calibrateImageSpacing).not.toHaveBeenCalled();
    expect(services.uiNotificationService.show).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'warning',
        message: expect.stringContaining('drawn from a volume, so nothing was calibrated'),
      })
    );
  });

  it.each([
    ['a cancelled dialog', undefined],
    ['no distance', ''],
    ['a distance of zero', '0'],
    ['a negative distance', '-3'],
    ['a distance that is no number', 'ten'],
  ])('calibrates nothing after %s', async (_case, value) => {
    const { servicesManager } = setup();
    (callInputDialog as jest.Mock).mockResolvedValue(value);

    await expect(
      onCompletedCalibrationLine(servicesManager, completed({ referencedImageId: imageId }))
    ).resolves.toBe(false);

    expect(utilities.calibrateImageSpacing).not.toHaveBeenCalled();
  });
});
