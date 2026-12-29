import { VOI_SYNC_GROUP } from './syncGroups';

const fusion = {
  id: '@acme/fusion',
  protocolMatchingRules: [],
  displaySetSelectors: {
    ct: {
      seriesMatchingRules: [
        { attribute: 'Modality', constraint: { equals: { value: 'CT' } }, required: true },
      ],
    },
    pt: {
      seriesMatchingRules: [
        { attribute: 'Modality', constraint: { equals: { value: 'PT' } }, required: true },
      ],
    },
  },
  defaultViewport: {
    viewportOptions: {
      viewportType: 'planar',
      toolGroupId: 'default',
      allowUnmatchedView: true,
    },
    displaySets: [{ id: 'ct' }],
  },
  stages: [
    {
      name: 'fusion',
      viewportStructure: { layoutType: 'grid', properties: { rows: 1, columns: 2 } },
      viewports: [
        {
          viewportOptions: {
            viewportId: 'fusionAxial',
            viewportType: 'planar',
            orientation: 'axial',
            toolGroupId: 'fusionToolGroup',
            syncGroups: [
              VOI_SYNC_GROUP,
              { type: 'imageSlice', id: 'scroll', source: true, target: true },
            ],
          },
          displaySets: [
            { id: 'ct' },
            {
              id: 'pt',
              options: {
                colormap: {
                  name: 'hsv',
                  // Low uptake stays transparent.
                  opacityMapping: [
                    { value: 0, opacity: 0 },
                    { value: 1, opacity: 0.9 },
                  ],
                },
                voi: { custom: 'getPTVOIRange' },
              },
            },
          ],
        },
        {
          // Drawn as a stack in 3.14, whatever the orientation said.
          viewportOptions: { viewportType: 'stack', orientation: 'sagittal' },
          displaySets: [{ id: 'ct' }],
        },
      ],
    },
  ],
};

export default fusion;
