import { utils } from '@ohif/core';

const { roundNumber } = utils;

export type SegmentDisplayText = { primary: string[]; secondary: string[] };

/** The lines of cached statistics that `readableText` names, nested objects indented. */
function statsToLines(
  stats: Record<string, unknown>,
  readableText: Record<string, string>,
  indent = 0
): string[] {
  const lines: string[] = [];
  const indentation = '  '.repeat(indent);
  for (const [key, value] of Object.entries(stats)) {
    const text = readableText[key];
    if (!text) {
      continue;
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (lines.length) {
        lines.push('');
      }
      lines.push(`${indentation}${text}`);
      lines.push(...statsToLines(value as Record<string, unknown>, readableText, indent + 1));
    } else {
      lines.push(`${indentation}${text}: ${roundNumber(value as number, 2)}`);
    }
  }
  return lines;
}

/** The description of a segment row: its cached statistics, as `readableText` names them. */
export function segmentDisplayText(
  cachedStats: Record<string, unknown> | undefined,
  readableText: Record<string, string> | undefined
): SegmentDisplayText {
  return {
    primary: cachedStats && readableText ? statsToLines(cachedStats, readableText) : [],
    secondary: [],
  };
}
