import { Enums } from '@cornerstonejs/core';

import {
  appearanceFromOptions,
  initialIndexFromOptions,
  normalizeOrientation,
  resolveViewportFamily,
  resolveViewportRequest,
} from './resolveViewportRequest';

const displaySet = (id: string, extra: Record<string, unknown> = {}) =>
  ({
    displaySetInstanceUID: id,
    images: [{ imageId: `${id}:1` }, { imageId: `${id}:2` }, { imageId: `${id}:3` }],
    ...extra,
  }) as never;

describe('resolveViewportRequest', () => {
  it('defaults to planar unless a protocol selects 3D', () => {
    for (const viewportType of ['planar', undefined]) {
      expect(resolveViewportFamily(displaySet('ct'), { viewportType })).toBe('planar');
    }
    expect(resolveViewportFamily(displaySet('ct'), { viewportType: 'volume3d' })).toBe('volume3d');
  });

  it('takes video, whole slide and ECG from the data', () => {
    expect(resolveViewportFamily(displaySet('v', { viewportType: 'video' }))).toBe('video');
    expect(resolveViewportFamily(displaySet('w', { viewportType: 'wholeSlide' }))).toBe(
      'wholeSlide'
    );
    expect(
      resolveViewportFamily(displaySet('e', { viewportType: 'ecg' }), { viewportType: 'volume3d' })
    ).toBe('ecg');
  });

  it('names orientations in any case and treats a missing one as the acquired plane', () => {
    expect(normalizeOrientation('Sagittal')).toBe(Enums.OrientationAxis.SAGITTAL);
    expect(normalizeOrientation('axial_reformat')).toBe(Enums.OrientationAxis.AXIAL_REFORMAT);
    expect(normalizeOrientation(undefined)).toBe(Enums.OrientationAxis.ACQUISITION);
    const vectors = { viewPlaneNormal: [0, 0, 1], viewUp: [0, -1, 0] } as never;
    expect(normalizeOrientation(vectors)).toBe(vectors);
  });

  it('keeps the source out of its layers and changes the content key with the images', () => {
    const ct = displaySet('ct');
    const input = {
      assignment: {
        viewportId: 'vp',
        source: 'ct',
        layers: [
          { displaySetId: 'ct', appearance: { invert: true } },
          { displaySetId: 'pt', appearance: { opacity: 0.5 } },
          { displaySetId: 'pt' },
        ],
      },
      displaySets: [ct, displaySet('pt')],
    };
    const request = resolveViewportRequest('vp', input);

    expect(request.sourceAppearance).toEqual({ invert: true });
    expect(request.layers).toEqual([{ displaySetId: 'pt', appearance: { opacity: 0.5 } }]);

    const grown = resolveViewportRequest('vp', {
      ...input,
      displaySets: [displaySet('ct', { images: [{}, {}, {}, {}] }), displaySet('pt')],
    });
    expect(grown.contentKey).not.toBe(request.contentKey);
  });

  it('binds VOI synchronization to the source modality after each replacement', () => {
    const viewportOptions = {
      syncGroups: [{ type: 'voi', id: 'windows', groupBy: 'modality' as const }],
    };
    for (const modality of ['CT', 'PT']) {
      const request = resolveViewportRequest('vp', {
        assignment: { viewportId: 'vp', source: 'source' },
        displaySets: [displaySet('source', { Modality: modality })],
        viewportOptions,
      });
      expect(request.syncGroups).toMatchObject([{ id: 'windows_' + modality }]);
    }
    expect(viewportOptions.syncGroups[0].id).toBe('windows');
  });

  it('combines a grid assignment with the protocol settings of just its mounted layers', () => {
    const request = resolveViewportRequest('vp', {
      assignment: {
        viewportId: 'vp',
        source: 'ct',
        layers: [
          { displaySetId: 'map-loading' },
          { displaySetId: 'pt', appearance: { opacity: 0 } },
        ],
        view: { orientation: 'coronal' },
      },
      displaySets: [displaySet('ct'), displaySet('pt')],
      displaySetOptions: [
        { voi: { windowWidth: 401, windowCenter: 40.5 }, voiInverted: true },
        { colormap: { name: 'hsv' }, opacity: 0.45 },
      ],
      viewportOptions: { orientation: 'axial', initialImageOptions: { preset: 'middle' } },
    });
    expect(request.orientation).toBe('coronal');
    expect(request.initialImageIdIndex).toBeUndefined();
    expect(request.sourceAppearance).toMatchObject({ invert: true, voiRange: expect.any(Object) });
    expect(request.layers).toEqual([
      { displaySetId: 'pt', appearance: { colormap: { name: 'hsv' }, opacity: 0 } },
    ]);
  });

  it('honors a protocol selector and the initial camera of a 3D pane', () => {
    const request = resolveViewportRequest('vp', {
      assignment: { viewportId: 'vp', source: 'ct', view: { orientation: 'coronal' } },
      viewportOptions: { viewportType: 'volume3d' },
      displaySets: [displaySet('ct', { Modality: 'CT' })],
      displaySetOptions: [
        { id: 'activeDisplaySet', options: { displayPreset: { CT: 'CT-Bone' } } },
      ],
    });
    expect(request.orientation).toBe(Enums.OrientationAxis.CORONAL);
    expect(request.sourceAppearance).toEqual({ preset: 'CT-Bone' });
  });

  it('computes the initial slice within a dimension group', () => {
    const request = resolveViewportRequest('vp', {
      assignment: { viewportId: 'vp', source: 'pt' },
      viewportOptions: { initialImageOptions: { preset: 'middle' } },
      displaySets: [
        displaySet('pt', {
          imageIds: ['1', '2', '3', '4', '5', '6'],
          dynamicVolumeInfo: {
            isDynamicVolume: true,
            dimensionGroups: [
              ['1', '2', '3'],
              ['4', '5', '6'],
            ],
          },
        }),
      ],
    });
    expect(request.initialImageIdIndex).toBe(1);
  });

  it('resolves protocol appearance for the assigned fusion layers', () => {
    const request = resolveViewportRequest('vp', {
      assignment: { viewportId: 'vp', source: 'ct', layers: [{ displaySetId: 'pt' }] },
      displaySets: [displaySet('ct'), displaySet('pt')],
      viewportOptions: {
        viewportType: 'planar',
        orientation: 'sagittal',
        toolGroupId: 'mpr',
        initialImageOptions: { preset: 'middle' },
      },
      displaySetOptions: [{}, { colormap: { name: 'hsv' }, opacity: 0.4 }],
    });

    expect(request).toMatchObject({
      family: 'planar',
      source: 'ct',
      orientation: Enums.OrientationAxis.SAGITTAL,
      centerPlane: true,
      toolGroupId: 'mpr',
      layers: [{ displaySetId: 'pt', appearance: { colormap: { name: 'hsv' }, opacity: 0.4 } }],
    });
  });

  describe('the look of a layer that names none', () => {
    const settings = {
      PMAP: { colormap: 'rainbow_2', opacity: 0.5 },
      PT: { colormap: 'hsv', opacity: 0.5 },
    };
    const mr = displaySet('mr', { Modality: 'MR' });
    const map = displaySet('map', { Modality: 'PMAP' });
    const layersOf = (
      layer: Record<string, unknown>,
      extra: Record<string, unknown> = {},
      defaults: Parameters<typeof resolveViewportRequest>[2] = {
        layerSettingsByModality: settings,
      }
    ) =>
      resolveViewportRequest(
        'vp',
        {
          assignment: {
            viewportId: 'vp',
            source: 'mr',
            layers: [{ displaySetId: 'map', ...layer }],
          },
          displaySets: [mr, map],
          ...extra,
        },
        defaults
      ).layers;

    it('is the colormap and the opacity of its modality, in an acquired plane and in a reformat', () => {
      const look = { colormap: { name: 'rainbow_2' }, opacity: 0.5 };
      expect(layersOf({})).toEqual([{ displaySetId: 'map', appearance: look }]);
      expect(layersOf({}, { viewportOptions: { orientation: 'sagittal' } })).toEqual([
        { displaySetId: 'map', appearance: look },
      ]);
    });

    it('goes under a window that the caller names', () => {
      const voiRange = { lower: 0, upper: 3 };
      expect(layersOf({ appearance: { voiRange } })[0].appearance).toEqual({
        colormap: { name: 'rainbow_2' },
        opacity: 0.5,
        voiRange,
      });

      // Settings that also name a window give it only to a layer that names none.
      const withWindow = {
        layerSettingsByModality: {
          PMAP: { ...settings.PMAP, voi: { windowWidth: 11, windowCenter: 5.5 } },
        },
      };
      expect(layersOf({ appearance: { voiRange } }, {}, withWindow)[0].appearance).toEqual({
        colormap: { name: 'rainbow_2' },
        opacity: 0.5,
        voiRange,
      });
      expect(layersOf({}, {}, withWindow)[0].appearance).toMatchObject({
        voiRange: { lower: 0, upper: 10 },
      });
    });

    it('never replaces a colormap or an opacity that the caller or the protocol names', () => {
      const grayscale = {
        colormap: { name: 'Grayscale' },
        opacity: 1,
        voiRange: { lower: 0, upper: 5 },
      };
      expect(layersOf({ appearance: grayscale })[0].appearance).toEqual(grayscale);
      expect(layersOf({ appearance: { opacity: 0.3 } })[0].appearance).toEqual({ opacity: 0.3 });

      // A fusion protocol with an opacity ramp and no opacity, as the 4D one.
      const ramp = {
        name: '2hot',
        opacityMapping: [
          { value: 0, opacity: 0 },
          { value: 0.1, opacity: 0.8 },
        ],
      };
      expect(layersOf({}, { displaySetOptions: [{}, { colormap: ramp }] })[0].appearance).toEqual({
        colormap: ramp,
      });
    });

    it('is the look of the PT of a fusion that no protocol styles', () => {
      const request = resolveViewportRequest(
        'vp',
        {
          assignment: { viewportId: 'vp', source: 'ct', layers: [{ displaySetId: 'pt' }] },
          displaySets: [displaySet('ct', { Modality: 'CT' }), displaySet('pt', { Modality: 'PT' })],
        },
        { layerSettingsByModality: settings }
      );
      expect(request.layers).toEqual([
        { displaySetId: 'pt', appearance: { colormap: { name: 'hsv' }, opacity: 0.5 } },
      ]);
    });

    it('is never the look of a source, of a modality without settings, or of a 3D pane', () => {
      const request = resolveViewportRequest(
        'vp',
        {
          assignment: { viewportId: 'vp', source: 'pt', layers: [{ displaySetId: 'mr2' }] },
          displaySets: [
            displaySet('pt', { Modality: 'PT' }),
            displaySet('mr2', { Modality: 'MR' }),
          ],
        },
        { layerSettingsByModality: settings }
      );
      expect(request.sourceAppearance).toBeUndefined();
      expect(request.layers).toEqual([{ displaySetId: 'mr2', appearance: undefined }]);
      expect(
        layersOf({}, { viewportOptions: { viewportType: 'volume3d' } })[0].appearance
      ).toBeUndefined();
    });

    it('comes from the shipped customization when the host passes no defaults', () => {
      const input = {
        assignment: { viewportId: 'vp', source: 'mr', layers: [{ displaySetId: 'map' }] },
        displaySets: [mr, map],
      };
      expect(resolveViewportRequest('vp', input).layers[0].appearance).toEqual({
        colormap: { name: 'rainbow_2' },
        opacity: 0.5,
      });
      expect(resolveViewportRequest('vp', input, {}).layers[0].appearance).toBeUndefined();
    });

    it('is in the mount key and not in the content key: the same look mounts nothing, another one applies in place', () => {
      const input = {
        assignment: { viewportId: 'vp', source: 'mr', layers: [{ displaySetId: 'map' }] },
        displaySets: [mr, map],
      };
      const rainbow = resolveViewportRequest('vp', input, { layerSettingsByModality: settings });
      const again = resolveViewportRequest('vp', input, { layerSettingsByModality: settings });
      const jet = resolveViewportRequest('vp', input, {
        layerSettingsByModality: { PMAP: { colormap: 'jet', opacity: 0.5 } },
      });
      expect(again.mountKey).toBe(rainbow.mountKey);
      expect(jet.contentKey).toBe(rainbow.contentKey);
      expect(jet.mountKey).not.toBe(rainbow.mountKey);
    });
  });

  it('picks the first, middle and last image of a preset', () => {
    expect(initialIndexFromOptions({ preset: 'first' }, 9)).toBe(0);
    expect(initialIndexFromOptions({ preset: 'middle' }, 9)).toBe(4);
    expect(initialIndexFromOptions({ preset: 'middle' }, 10)).toBe(5);
    expect(initialIndexFromOptions({ preset: 'last' }, 9)).toBe(8);
    expect(initialIndexFromOptions({ index: 40 }, 9)).toBe(8);
    expect(initialIndexFromOptions(undefined, 9)).toBeUndefined();
  });

  it('turns protocol options into an appearance', () => {
    expect(
      appearanceFromOptions(
        { voi: { windowWidth: 400, windowCenter: 40 }, voiInverted: true },
        displaySet('ct'),
        'planar'
      )
      // The DICOM linear window: center - 0.5 -/+ (width - 1) / 2.
    ).toEqual({ voiRange: { lower: -160, upper: 239 }, invert: true });

    expect(
      appearanceFromOptions({ blendMode: 'MIP', slabThickness: 30 }, displaySet('pt'), 'planar')
    ).toEqual({ blendMode: Enums.BlendModes.MAXIMUM_INTENSITY_BLEND, slabThickness: 30 });

    expect(
      appearanceFromOptions(
        { displayPreset: { CT: 'CT-Bone', default: 'CT-Soft-Tissue' } },
        displaySet('ct', { Modality: 'CT' }),
        'volume3d'
      )
    ).toEqual({ preset: 'CT-Bone' });

    expect(appearanceFromOptions({}, displaySet('ct'), 'planar')).toBeUndefined();
  });
});
