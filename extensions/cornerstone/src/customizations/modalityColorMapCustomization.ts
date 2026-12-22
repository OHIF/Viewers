/**
 * The look of a scalar layer drawn over the source of a pane, by the modality
 * of its display set: a colormap name and an opacity. A pane takes it for a
 * layer whose caller and protocol name no colormap and no opacity (a thumbnail,
 * a drop or the data overlay menu), so that the image under the layer stays
 * visible.
 */
export default {
  'cornerstone.modalityOverlayDefaultColorMaps': {
    defaultSettings: {
      PT: {
        colormap: 'hsv',
        opacity: 0.5,
      },
      RTDOSE: {
        colormap: 'Isodose',

        opacity: 0.5,
      },
      // A parametric map, such as an ADC map, in color over the MR it was made from.
      PMAP: {
        colormap: 'rainbow_2',
        opacity: 0.5,
      },
    },
  },
};
