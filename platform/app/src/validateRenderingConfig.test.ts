import { RenderingConfigError, validateRenderingConfig } from './validateRenderingConfig';

describe('Cornerstone 6 deployment settings', () => {
  it('reports all old names before a mode can render with unintended settings', () => {
    const check = () =>
      validateRenderingConfig({
        useCPURendering: true,
        strictZSpacingForVolumeViewport: false,
        genericViewports: { enabled: false },
      });
    expect(check).toThrow(RenderingConfigError);
    expect(check).toThrow(/strictZSpacingForVolumeViewport.*strictSliceSpacing/);
    expect(check).toThrow(/useCPURendering.*renderBackend/);
    expect(check).toThrow(/genericViewports.*renderBackend/);
  });

  it('rejects stale names even if both spellings occur', () => {
    expect(() =>
      validateRenderingConfig({
        strictZSpacingForVolumeViewport: true,
        strictSliceSpacing: false,
      })
    ).toThrow(/strictZSpacingForVolumeViewport/);
  });

  it.each([{}, { strictSliceSpacing: false, renderBackend: 'cpu' }, { renderBackend: 'custom' }])(
    'accepts current settings %j',
    config => expect(() => validateRenderingConfig(config)).not.toThrow()
  );

  it.each([{ strictSliceSpacing: 'false' }, { renderBackend: false }, { renderBackend: '  ' }])(
    'rejects mistyped settings %j',
    config => expect(() => validateRenderingConfig(config)).toThrow(RenderingConfigError)
  );
});
