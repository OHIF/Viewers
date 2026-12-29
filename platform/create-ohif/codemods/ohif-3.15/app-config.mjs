// The site settings of window.config. 3.15 refuses to start with the three it
// replaced: useCPURendering, strictZSpacingForVolumeViewport, genericViewports.
import { hasKey, keyName, memberName, unwrap } from '../source.mjs';

const ADVICE = new Map([
  [
    'useCPURendering',
    "stops the viewer at startup. Use renderBackend: 'cpu' for true. The default, 'auto', is what false was",
  ],
  [
    'strictZSpacingForVolumeViewport',
    'stops the viewer at startup. Use strictSliceSpacing with the same boolean',
  ],
  [
    'genericViewports',
    "stops the viewer at startup. Remove it, and set renderBackend for its viewportRendering: 'gpu' for 'webgl', or the name of a backend that you register",
  ],
]);
/** What genericViewports.viewportRendering called the backends of Cornerstone. */
const BACKENDS = new Map([
  ['webgl', 'gpu'],
  ['gpu', 'gpu'],
  ['cpu', 'cpu'],
  ['auto', 'auto'],
]);
/** Settings that only the app config has. */
const CONFIG_KEYS = [
  'dataSources',
  'defaultDataSourceName',
  'showStudyList',
  'routerBasename',
  'customizationService',
  'maxNumberOfWebWorkers',
  'showLoadingIndicator',
  'showCPUFallbackMessage',
  'showWarningMessageForCrossOrigin',
];

const flagSetting = (source, node, name) => source.flag(node, `${name} ${ADVICE.get(name)}`);
const isWindowConfig = (source, node) =>
  /^(?:window|globalThis|self)\??\.config$/.test(node ? source.textOf(node) : '');

function appConfig(source) {
  const configs = appConfigObjects(source);
  const isClear = isRendererClear(source, configs);
  for (const config of configs) {
    sliceSpacing(source, config);
    renderBackend(source, config, isClear);
  }
  for (const property of source.all('ObjectProperty')) {
    const object = source.parent(property);
    if (
      ADVICE.has(keyName(property)) &&
      object.type === 'ObjectExpression' &&
      !configs.has(object) &&
      // Cornerstone's own configuration has these keys under `rendering`.
      source.holderName(object) !== 'rendering'
    ) {
      flagSetting(source, property, keyName(property));
    }
  }
  for (const assignment of source.all('AssignmentExpression')) {
    const { left } = assignment;
    const name = memberName(left);
    if (ADVICE.has(name) && isWindowConfig(source, left.object)) {
      settingAssignment(source, assignment, isClear);
    } else if (ADVICE.has(name) && source.serviceName(left.object) !== 'rendering') {
      flagSetting(source, left.property, name);
    }
  }
}

/**
 * Whether each place that sets the renderer says it all. genericViewports won
 * over useCPURendering. When it is set in one place and something else in
 * another, or a spread may bring it in, only running the code tells what the
 * viewer got. Then every place is left alone: with one of them migrated, the
 * next run would misread the other.
 */
function isRendererClear(source, configs) {
  const names = [];
  const places = new Set();
  const add = (name, place) => {
    if (name === 'useCPURendering' || name === 'genericViewports') {
      names.push(name);
      places.add(place);
    }
  };
  for (const property of source.all('ObjectProperty', 'ObjectMethod')) {
    const object = source.parent(property);
    if (object.type === 'ObjectExpression') {
      add(keyName(property), object);
    }
  }
  for (const { left } of source.all('AssignmentExpression')) {
    add(memberName(left), left);
  }
  return (
    (places.size < 2 || !names.includes('genericViewports')) &&
    ![...configs].some(config => source.maySet(config, 'genericViewports'))
  );
}

/** The object literals that make up window.config, or that carry its settings. */
function appConfigObjects(source) {
  const found = new Set();
  const collect = (expression, depth = 0) => {
    const node = unwrap(expression);
    const next = depth < 5 ? child => collect(child, depth + 1) : () => {};
    switch (node?.type) {
      case 'ObjectExpression':
        found.add(node);
        node.properties
          .filter(({ type }) => type === 'SpreadElement')
          .forEach(({ argument }) => next(argument));
        break;
      case 'Identifier':
        next(source.constObject(source.resolve(node)));
        break;
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        returnedValues(source, node).forEach(next);
        break;
      case 'ConditionalExpression':
        [node.consequent, node.alternate].forEach(next);
        break;
      case 'LogicalExpression':
        [node.left, node.right].forEach(next);
        break;
      case 'SequenceExpression':
        next(node.expressions.at(-1));
        break;
      case 'AssignmentExpression':
        next(node.right);
        break;
      case 'CallExpression':
        if (source.textOf(node.callee) === 'Object.assign') {
          node.arguments.forEach(next);
        }
        break;
      default:
    }
  };
  for (const { left, right } of source.all('AssignmentExpression')) {
    if (isWindowConfig(source, left)) {
      collect(right);
    }
  }
  for (const call of source.all('CallExpression')) {
    if (isWindowConfig(source, call.arguments[0])) {
      collect(call);
    }
  }
  for (const { id, init } of source.all('VariableDeclarator')) {
    if (id.typeAnnotation && /\bAppTypes\.Config\b/.test(source.textOf(id.typeAnnotation))) {
      collect(init);
    }
  }
  source
    .all('ObjectExpression')
    .filter(object => hasKey(object, ...CONFIG_KEYS))
    .forEach(object => found.add(object));
  return found;
}

function returnedValues(source, node) {
  if (node.body.type !== 'BlockStatement') {
    return [node.body];
  }
  return source
    .all('ReturnStatement')
    .filter(
      statement => source.ancestor(statement, ({ type }) => /Function|Method/.test(type)) === node
    )
    .map(({ argument }) => argument);
}

function sliceSpacing(source, config) {
  const name = 'strictZSpacingForVolumeViewport';
  for (const old of config.properties.filter(property => keyName(property) === name)) {
    if (mayBeBoolean(old.value) && source.renameKey(old, 'strictSliceSpacing')) {
      source.rewrote(old, `${name} -> strictSliceSpacing`);
    } else {
      flagSetting(source, old, name);
    }
  }
}

/** Whether an expression can give a boolean, the only value the viewer takes. */
function mayBeBoolean(expression) {
  const { type } = unwrap(expression) ?? {};
  return (
    type === 'BooleanLiteral' ||
    (type && !/(?:Literal|(?:Function|Object|Array)Expression)$/.test(type))
  );
}

const RENDERER_SETTINGS = ['useCPURendering', 'genericViewports', 'useGenericViewport'];

// useCPURendering and genericViewports chose the renderer in 3.14, and a
// viewportRendering of 'cpu' or 'webgl' won. renderBackend replaces both; its
// default is 'auto'. The object has to settle it: no spread or computed key that
// may set one of them, and none of them twice.
function renderBackend(source, config, isClear) {
  const old = config.properties.filter(property => RENDERER_SETTINGS.includes(keyName(property)));
  const isSettled =
    isClear &&
    old.every(property => source.only(config, keyName(property)) === property) &&
    ['renderBackend', ...RENDERER_SETTINGS].every(name => !source.maySet(config, name)) &&
    !hasKey(config, 'renderBackend');
  const chosen = old.length > 0 && isSettled ? chosenBackend(source, config) : null;
  const gone = old.filter(property => property !== chosen?.setting);
  const isDone =
    chosen &&
    source.atOnce(
      () =>
        (!chosen.setting || source.replaceProperty(chosen.setting, 'renderBackend', chosen.text)) &&
        (gone.length === 0 || source.removeEntries(config, gone))
    );
  for (const property of old) {
    const name = keyName(property);
    if (isDone && property === chosen.setting) {
      source.rewrote(property, `${name} -> renderBackend: ${chosen.text}`);
    } else if (isDone) {
      source.rewrote(
        property,
        name === 'useCPURendering'
          ? `remove useCPURendering (the renderer is ${chosen.text ?? "'auto', the default"})`
          : `remove ${name} (planar rendering is built in; comments about it stay)`
      );
    } else if (ADVICE.has(name)) {
      flagSetting(source, property, name);
    } else {
      source.flag(property, `${name} does nothing now. Remove it`);
    }
  }
}

/**
 * The setting of 3.14 that chose the renderer, and the text of renderBackend to
 * put in its place. Neither for the default, which needs no setting. Null when a
 * person has to look.
 */
function chosenBackend(source, config) {
  const cpu = source.only(config, 'useCPURendering');
  const generic = source.only(config, 'genericViewports');
  const rendering = generic ? viewportRendering(source, generic) : 'default';
  if (rendering === 'cpu' || rendering === 'gpu') {
    return { setting: generic, text: source.quoted(rendering, generic) };
  }
  const isCpuOff = !cpu || source.textOf(cpu.value) === 'false';
  if (rendering === null || isCpuOff) {
    return rendering && {};
  }
  // 'auto' did not turn useCPURendering off, and 3.15 has no such pair.
  const text = source.choice(cpu.value, source.quoted('cpu', cpu), source.quoted('auto', cpu));
  return text && rendering === 'default' ? { setting: cpu, text } : null;
}

/** What genericViewports chose: a backend, 'default' for nothing, or null when it is not clear. */
function viewportRendering(source, generic) {
  const settings = unwrap(generic.value);
  if (
    settings.type !== 'ObjectExpression' ||
    !settings.properties.every(property =>
      ['enabled', 'viewportRendering'].includes(keyName(property))
    )
  ) {
    return null;
  }
  if (!hasKey(settings, 'viewportRendering')) {
    return 'default';
  }
  // It could also be a map with a backend for each viewport type.
  const name = source.string(source.only(settings, 'viewportRendering')?.value);
  return BACKENDS.get(name?.trim().toLowerCase()) ?? null;
}

/** `window.config.useCPURendering = true;` and the like. */
function settingAssignment(source, assignment, isClear) {
  const { left, right, operator } = assignment;
  const name = memberName(left);
  const { start, end } = left.property;
  const isPlain =
    operator === '=' && !left.computed && source.parent(assignment).type === 'ExpressionStatement';
  let result = null;
  if (isPlain && name === 'strictZSpacingForVolumeViewport' && mayBeBoolean(right)) {
    result = source.replace(start, end, 'strictSliceSpacing') && 'strictSliceSpacing';
  } else if (isPlain && name === 'useCPURendering' && isClear) {
    const backend = source.choice(right, "'cpu'", "'auto'");
    result =
      source.replaceAll([
        [start, end, 'renderBackend'],
        [right.start, right.end, backend],
      ]) && `renderBackend = ${backend}`;
  }
  if (result) {
    source.rewrote(assignment, `${name} -> ${result}`);
  } else {
    flagSetting(source, left.property, name);
  }
}

const SPLIT_OPT_INS = [
  '@ohif/extension-default.customizationModule.metadataDisplaySet',
  'split/enableNewSplit',
];

// The split rules always apply. A reference to the module that turned them on
// throws while the customization service starts.
function splitOptIn(source) {
  for (const list of source.all('ArrayExpression')) {
    const gone = list.elements.filter(element => SPLIT_OPT_INS.includes(source.string(element)));
    if (gone.length > 0 && source.removeWhole(list, gone, 'requires')) {
      gone.forEach(element =>
        source.rewrote(
          element,
          `remove ${source.textOf(element)} (the split rules always make the display sets)`
        )
      );
    }
  }
}

export default [
  {
    when: /useCPURendering|strictZSpacingForVolumeViewport|genericViewports|useGenericViewport/,
    run: appConfig,
  },
  { when: /metadataDisplaySet|enableNewSplit/, run: splitOptIn },
];
