type TargetStats = Record<string, unknown>;

type AnnotationStats = {
  annotationUID: string;
  toolName: string;
  referencedImageId?: string;
  modality?: string;
  FrameOfReferenceUID?: string;
  label?: string;
  text?: string;
  /** The annotation's handle points in world coordinates. */
  points?: number[][];
  measurements: TargetStats[];
  targetIds: string[];
  firstTargetStats: TargetStats | undefined;
};

type Options = {
  toolName?: string | string[];
  attempts?: number;
  intervalMs?: number;
  /**
   * When true (default), only resolves once at least one matching annotation has
   * a measurement result. Set to false for tools whose source of truth is
   * `data.label`/`data.text` rather than computed stats (e.g. `ArrowAnnotate`),
   * in which case any matching annotation is returned.
   */
  requireStats?: boolean;
};

const getAnnotationStats = async (page, options: Options = {}): Promise<AnnotationStats[]> => {
  const { toolName, attempts = 20, intervalMs = 500, requireStats = true } = options;

  const toolNames =
    toolName === undefined ? undefined : Array.isArray(toolName) ? toolName : [toolName];

  for (let i = 0; i < attempts; i++) {
    const results: AnnotationStats[] = await page.evaluate(
      ({ toolNames }) => {
        const cornerstoneTools = (window as any).cornerstoneTools;
        const all = cornerstoneTools.annotation.state.getAnnotations({});

        return all
          .filter(a => !toolNames || toolNames.includes(a?.metadata?.toolName))
          .map(a => {
            const measurements = cornerstoneTools.annotation.get(a.annotationUID).getMeasurements();
            const targetIds = measurements.map(result => result.targetId);
            return {
              annotationUID: a.annotationUID,
              toolName: a.metadata?.toolName,
              referencedImageId: a.metadata?.referencedImageId,
              modality: a.metadata?.referencedImageId
                ? window.cornerstone.metaData.get('instance', a.metadata.referencedImageId)
                    ?.Modality
                : undefined,
              FrameOfReferenceUID: a.metadata?.FrameOfReferenceUID,
              label: a?.data?.label,
              text: a?.data?.text,
              points: a?.data?.handles?.points,
              measurements,
              targetIds,
              firstTargetStats: measurements[0],
            };
          });
      },
      { toolNames }
    );

    const matching = requireStats ? results.filter(r => r.targetIds.length > 0) : results;
    if (matching.length > 0) {
      return matching;
    }

    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }

  throw new Error(
    `No annotations${toolNames ? ` for tool(s) ${toolNames.join(',')}` : ''}${
      requireStats ? ' with measurement results' : ''
    } found`
  );
};

export { getAnnotationStats };
export type { AnnotationStats, TargetStats };
