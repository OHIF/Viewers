/**
 * Generates a URL that can be used for direct retrieve of the bulkdata.
 *
 * @param {import('./getDirectURL').DirectConfig} config
 * @param {import('./getDirectURL').DirectParams} params
 * @returns {string} URL for the requested resource.
 */
const getBulkdataValue = (config, params) => {
  const {
    instance,
    tag = 'PixelData',
    defaultPath = '/pixeldata',
    defaultType = 'video/mp4',
  } = params;

  const value = instance[tag];
  const uri = value && typeof value === 'object' && 'BulkDataURI' in value && value.BulkDataURI;

  const { StudyInstanceUID, SeriesInstanceUID, SOPInstanceUID } = instance;

  const BulkDataURI =
    (typeof uri === 'string' && uri) ||
    `series/${SeriesInstanceUID}/instances/${SOPInstanceUID}${defaultPath}`;
  const hasQuery = BulkDataURI.indexOf('?') !== -1;
  const hasAccept = BulkDataURI.indexOf('accept=') !== -1;
  const acceptUri =
    BulkDataURI + (hasAccept ? '' : (hasQuery ? '&' : '?') + `accept=${defaultType}`);

  if (acceptUri.startsWith('series/')) {
    const { wadoRoot } = config;
    return `${wadoRoot}/studies/${StudyInstanceUID}/${acceptUri}`;
  }

  // The DICOMweb standard states that the default is multipart related, and then
  // separately states that the accept parameter is the URL parameter equivalent of the accept header.
  return acceptUri;
};

export default getBulkdataValue;
