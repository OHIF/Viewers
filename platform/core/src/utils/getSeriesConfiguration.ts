type SeriesConfigurable = {
  /**
   * Settings for the series of one archive, keyed by the RetrieveAETitle
   * (0008,0054) of the series.
   */
  configurationByAe?: Record<string, Record<string, unknown>>;
};

/**
 * Gets the configuration for the series of one archive.
 *
 * When a key of `configurationByAe` is a RetrieveAETitle (0008,0054) of the
 * series, the settings of that entry replace the data source's own. The key
 * match ignores letter case and leading or trailing spaces, as these spaces
 * are not significant in an AE title. When no key matches, the data source
 * configuration is returned unchanged.
 *
 * @param config - The data source configuration.
 * @param retrieveAETitle - The RetrieveAETitle of the series: one value or a
 * list of values.
 * @returns The configuration for the series.
 */
export default function getSeriesConfiguration<T extends SeriesConfigurable>(
  config: T,
  retrieveAETitle?: string | string[]
): T {
  const { configurationByAe } = config;
  const aeTitles = ([] as unknown[])
    .concat(retrieveAETitle ?? [])
    .filter((aeTitle): aeTitle is string => typeof aeTitle === 'string')
    .map(normalizeAETitle);

  if (!configurationByAe || !aeTitles.length) {
    return config;
  }

  const match = Object.entries(configurationByAe).find(([aeTitle]) =>
    aeTitles.includes(normalizeAETitle(aeTitle))
  );

  return match ? { ...config, ...match[1] } : config;
}

function normalizeAETitle(aeTitle: string): string {
  return aeTitle.trim().toUpperCase();
}
