import { getInterpolationConfiguration } from './interpolationPipelines';

const PATH = 'itk/morphological-contour-interpolation-1.1.0';
const win = window as unknown as { PUBLIC_URL?: string };

describe('getInterpolationConfiguration', () => {
  const shipped = process.env.INTERPOLATION_PIPELINES_PATH;
  afterEach(() => {
    delete win.PUBLIC_URL;
    delete process.env.INTERPOLATION_PIPELINES_PATH;
    if (shipped !== undefined) {
      process.env.INTERPOLATION_PIPELINES_PATH = shipped;
    }
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['/', `http://localhost/${PATH}`],
    ['/ohif/', `http://localhost/ohif/${PATH}`],
    ['/ohif', `http://localhost/ohif/${PATH}`],
    ['https://assets.example.com/viewer/', `https://assets.example.com/viewer/${PATH}`],
  ])('names the pipeline below the asset base %s, whatever the route', (publicUrl, expected) => {
    process.env.INTERPOLATION_PIPELINES_PATH = PATH;
    win.PUBLIC_URL = publicUrl;
    window.history.replaceState(null, '', '/reading/room/segmentation/e2e?StudyInstanceUIDs=1.2');
    expect(getInterpolationConfiguration()).toEqual({ pipelinesBaseUrl: expected });
  });

  it('leaves the default of the library to a build that ships no pipeline', () => {
    delete process.env.INTERPOLATION_PIPELINES_PATH;
    win.PUBLIC_URL = '/ohif/';
    expect(getInterpolationConfiguration()).toBeUndefined();
  });
});
