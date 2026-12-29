/** A deployment error that is safe to display before the viewer has providers. */
export class RenderingConfigError extends Error {}

/**
 * These are site settings in window.config. Check them before registering
 * extensions, where a failure would otherwise look like a missing viewport.
 */
export function validateRenderingConfig(config: Record<string, unknown>): void {
  const changes: string[] = [];
  if ('strictZSpacingForVolumeViewport' in config) {
    changes.push(
      'Rename strictZSpacingForVolumeViewport to strictSliceSpacing and keep its boolean value.'
    );
  }
  if ('useCPURendering' in config) {
    changes.push(
      'Replace useCPURendering with renderBackend. Use "cpu" to force CPU rendering or "auto" for automatic selection.'
    );
  }
  if ('genericViewports' in config) {
    changes.push(
      'Remove genericViewports. Planar rendering is built in. Set renderBackend at the top level.'
    );
  }
  if (config.strictSliceSpacing !== undefined && typeof config.strictSliceSpacing !== 'boolean') {
    changes.push('Set strictSliceSpacing to true or false.');
  }
  if (
    config.renderBackend !== undefined &&
    (typeof config.renderBackend !== 'string' || !config.renderBackend.trim())
  ) {
    changes.push('Set renderBackend to "auto", "cpu", "gpu" or a registered backend name.');
  }
  if (changes.length) {
    throw new RenderingConfigError(changes.join(' '));
  }
}
