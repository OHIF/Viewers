/**
 * Generates the rendered URL that can be used for direct retrieve of the pixel data binary stream.
 *
 * @param {import('./getDirectURL').DirectConfig} config
 * @param {import('./getDirectURL').DirectParams} params
 * @returns {string | undefined} URL for the requested resource.
 */
const createRenderedRetrieve = (config, params) => {
  const { wadoRoot } = config;
  const { instance, tag = 'PixelData' } = params;
  const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = instance;
  const value = instance[tag];
  const uri = value && typeof value === 'object' && 'BulkDataURI' in value && value.BulkDataURI;

  if (typeof uri === 'string' && uri.includes('?')) {
    // The value instance has parameters, so it should not revert to the rendered
    return;
  }

  if (tag === 'PixelData' || tag === 'EncapsulatedDocument') {
    return `${wadoRoot}/studies/${StudyInstanceUID}/series/${SeriesInstanceUID}/instances/${SOPInstanceUID}/rendered`;
  }
};

export default createRenderedRetrieve;
