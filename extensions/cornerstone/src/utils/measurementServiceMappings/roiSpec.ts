import {
  isNumber,
  resultsByModality,
  round,
  statistic,
  type MeasurementContext,
  type MeasurementMappingSpec,
  type MeasurementResultValues,
} from './createMeasurementMapping';
import getDisplayUnit from './utils/getDisplayUnit';

/** The area of the first result that has one: the shape is the same on every target. */
export function areaLine(results: readonly MeasurementResultValues[]): string[] {
  const withArea = results.find(result => isNumber(result.area));
  return withArea ? [`${round(withArea.area)} ${getDisplayUnit(withArea.areaUnit)}`] : [];
}

/** `Max` of each modality the ROI measures; `Perimeter` where an ROI has no intensity. */
export function maxLines({ results }: MeasurementContext, withPerimeter = false): string[] {
  const lines = [];
  for (const result of resultsByModality(results)) {
    if (isNumber(result.max)) {
      lines.push(statistic('Max', result.max, result.modalityUnit));
    } else if (withPerimeter && isNumber(result.perimeter)) {
      lines.push(statistic('Perimeter', result.perimeter, result.radiusUnit));
    }
  }
  return lines;
}

/**
 * An ROI with intensity statistics: its area, then the maximum of each
 * modality it measures. The report has the statistics of each modality.
 */
export function roiSpec(
  reportType: string,
  columnsOf: (unit: string) => string[],
  options: { withPerimeter?: boolean } = {}
): MeasurementMappingSpec {
  return {
    reportType,
    primary: context => [...areaLine(context.results), ...maxLines(context, options.withPerimeter)],
    report: ({ results }) => {
      const columns = [];
      const values = [];
      for (const result of resultsByModality(results)) {
        const { mean, stdDev, max, area, modalityUnit, areaUnit } = result;
        if (!isNumber(mean) || !isNumber(max) || !isNumber(area) || !modalityUnit) {
          continue;
        }
        columns.push(...columnsOf(getDisplayUnit(modalityUnit)));
        values.push(max, mean, stdDev, area, areaUnit);
      }
      return { columns, values };
    },
  };
}

/** Old cached-stat names in the report customization, by their result names. */
const RESULT_NAMES = {
  areaUnits: 'areaUnit',
  pixelValueUnits: 'modalityUnit',
  unit: 'modalityUnit',
};

/**
 * A contour ROI whose report columns come from the
 * `cornerstone.measurements` customization of its tool.
 */
export function customizedReport(toolName: string) {
  return ({ results, customizationService }: MeasurementContext) => {
    const settings = customizationService?.getCustomization('cornerstone.measurements') as
      | Record<string, { report?: Array<{ displayName: string; value: string }> }>
      | undefined;
    const report = settings?.[toolName]?.report ?? [];
    const [result] = results;
    return {
      columns: report.map(({ displayName }) => displayName),
      values: report.map(({ value }) => {
        const found = result?.[value] ?? result?.[RESULT_NAMES[value]];
        return found ?? 'not available';
      }),
    };
  };
}
