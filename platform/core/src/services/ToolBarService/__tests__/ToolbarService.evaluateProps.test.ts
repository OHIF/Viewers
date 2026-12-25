import ToolbarService from '../ToolbarService';
import type { ButtonProps, EvaluateFunction } from '../types';

// The array form of `evaluate` must keep `hideWhenDisabled` (OHIF#5587).
describe('ToolbarService.handleEvaluate — evaluateProps', () => {
  const createService = (evaluators: Record<string, EvaluateFunction>) => {
    // handleEvaluate only touches the evaluator registry, so the managers can be
    // omitted; _getButtonUITypes is reached only when `options` is a string.
    const service = new ToolbarService(undefined as never, undefined as never, undefined as never);
    for (const [name, evaluate] of Object.entries(evaluators)) {
      service.registerEvaluateFunction(name, evaluate);
    }
    return service;
  };

  it('merges evaluator options so hideWhenDisabled survives an array', () => {
    const service = createService({
      'evaluate.cornerstoneTool': () => ({ disabled: false }),
      'evaluate.modality.supported': () => ({ disabled: true }),
    });

    const props: ButtonProps = {
      evaluate: [
        'evaluate.cornerstoneTool',
        {
          name: 'evaluate.modality.supported',
          supportedModalities: ['US'],
          hideWhenDisabled: true,
        },
      ],
    };

    service.handleEvaluate(props);

    expect(props.evaluateProps.hideWhenDisabled).toBe(true);
    expect(props.evaluateProps.supportedModalities).toEqual(['US']);
  });

  it('still runs every evaluator and disables when any one disables', () => {
    const service = createService({
      a: () => ({ disabled: false, className: 'from-a' }),
      b: () => ({ disabled: true }),
    });
    const props: ButtonProps = { evaluate: ['a', { name: 'b', hideWhenDisabled: true }] };

    service.handleEvaluate(props);
    if (typeof props.evaluate !== 'function') {
      throw new Error('The toolbar did not resolve the evaluators');
    }
    const result = props.evaluate({});

    expect(result.disabled).toBe(true);
    expect(result.className).toBe('from-a');
  });

  it('keeps working for the single-object form, which was never broken', () => {
    const service = createService({ a: () => ({ disabled: true }) });
    const props: ButtonProps = { evaluate: { name: 'a', hideWhenDisabled: true } };

    service.handleEvaluate(props);

    expect(props.evaluateProps.hideWhenDisabled).toBe(true);
  });
});

// A disabled button with `hideWhenDisabled` on an array evaluator must hide.
describe('ToolbarService.refreshToolbarState — hideWhenDisabled visibility', () => {
  const US_ONLY_EVALUATORS: Record<string, EvaluateFunction> = {
    'evaluate.cornerstoneTool': () => ({ disabled: false }),
    // Stands in for evaluate.modality.supported: disabled unless the study is US.
    'evaluate.modality.supported': ({ modality, supportedModalities }) =>
      Array.isArray(supportedModalities) && supportedModalities.includes(modality)
        ? undefined
        : { disabled: true, disabledText: 'Not supported for this modality' },
  };

  const usDirectionalButton = (extra = {}) => ({
    id: 'UltrasoundDirectionalTool',
    props: {
      evaluate: [
        'evaluate.cornerstoneTool',
        {
          name: 'evaluate.modality.supported',
          supportedModalities: ['US'],
          hideWhenDisabled: true,
        },
      ],
      ...extra,
    },
  });

  const build = button => {
    const service = new ToolbarService(undefined as never, undefined as never, undefined as never);
    for (const [name, evaluate] of Object.entries(US_ONLY_EVALUATORS)) {
      service.registerEvaluateFunction(name, evaluate);
    }
    service.register([button] as never);
    return service;
  };

  it('hides the button on a non-US study', () => {
    const service = build(usDirectionalButton());

    service.refreshToolbarState({ modality: 'CT' });

    const props = service.getButtonProps('UltrasoundDirectionalTool');
    expect(props.disabled).toBe(true);
    expect(props.visible).toBe(false);
  });

  it('shows the button on a US study', () => {
    const service = build(usDirectionalButton());

    service.refreshToolbarState({ modality: 'US' });

    const props = service.getButtonProps('UltrasoundDirectionalTool');
    expect(props.disabled).toBe(false);
    expect(props.visible).toBe(true);
  });

  it('leaves a disabled button visible when the flag is absent', () => {
    const service = build({
      id: 'UltrasoundDirectionalTool',
      props: {
        evaluate: [
          'evaluate.cornerstoneTool',
          { name: 'evaluate.modality.supported', supportedModalities: ['US'] },
        ],
      },
    });

    service.refreshToolbarState({ modality: 'CT' });

    const props = service.getButtonProps('UltrasoundDirectionalTool');
    expect(props.disabled).toBe(true);
    expect(props.visible).toBe(true);
  });

  it('still honours the flag when set at the props level', () => {
    // The pre-existing escape hatch must keep working.
    const service = build(usDirectionalButton({ hideWhenDisabled: true }));

    service.refreshToolbarState({ modality: 'CT' });

    expect(service.getButtonProps('UltrasoundDirectionalTool').visible).toBe(false);
  });
});
