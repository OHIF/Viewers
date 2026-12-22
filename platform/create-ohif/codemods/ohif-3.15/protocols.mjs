// Hanging protocols and the viewport and layer options that share their shape.
import { hasKey, isCall, isHolder, keyName, memberName, unwrap } from '../source.mjs';

/** The 3.14 viewport types that are 'planar' now. */
export const PLANE_TYPES = /^(?:stack|volume|orthographic)$/i;

const VIEWPORT_OPTIONS = [
  'toolGroupId',
  'allowUnmatchedView',
  'initialImageOptions',
  'syncGroups',
  'customViewportProps',
];

function isViewportOptions(source, object) {
  return (
    /viewportOptions$/i.test(source.holderName(object) ?? '') || hasKey(object, ...VIEWPORT_OPTIONS)
  );
}

// 'stack' and 'volume' are one planar viewport, and 3.15 reads both names as
// 'planar'. A pane without an orientation shows the acquired images in both
// versions, and a volume pane keeps the one it names. A stack pane is different:
// 3.14 ignored its orientation.
function viewportTypes(source) {
  for (const property of source.all('ObjectProperty')) {
    const options = source.parent(property);
    if (
      keyName(property) !== 'viewportType' ||
      options.type !== 'ObjectExpression' ||
      !isViewportOptions(source, options)
    ) {
      continue;
    }
    const value = unwrap(property.value);
    const isEnum = isTypeMember(value);
    const types = typesOf(source, value).filter(type => PLANE_TYPES.test(type));
    if (types.length === 0) {
      continue;
    }
    const mayBeStack = types.some(type => /^stack$/i.test(type));
    if (mayBeStack && value.type === 'ConditionalExpression') {
      source.flag(
        value,
        "chooses between viewport types that are one type now. Use 'planar', and set orientation only where the viewport reformats the volume"
      );
      continue;
    }
    if (mayBeStack && mayReformat(source, options)) {
      source.flag(
        property,
        "3.14 ignored the orientation of a 'stack' viewport and showed the acquired images; 3.15 applies it. Use viewportType: 'planar', and delete the orientation to keep the acquired images"
      );
      continue;
    }
    if (!isEnum && value.type !== 'StringLiteral') {
      // A constant that other code may read, or a computed type. It works as it is.
      continue;
    }
    const { start, end } = isEnum ? value.property : value;
    const done =
      isEnum && !value.computed
        ? source.replace(start, end, 'PLANAR')
        : source.replaceString(isEnum ? value.property : value, isEnum ? 'PLANAR' : 'planar');
    if (done) {
      source.rewrote(
        property,
        `viewportType: ${source.textOf(value)} -> ${isEnum ? 'ViewportType.PLANAR' : "'planar'"}`
      );
    }
  }
}

/** Enums.ViewportType.STACK of Cornerstone, which holds 'stack'. */
const isTypeMember = node =>
  memberName(node) !== null &&
  (memberName(node.object) ?? unwrap(node.object).name) === 'ViewportType';

/** The viewport type that an expression gives, or each one that it, or its constant, names. */
function typesOf(source, value) {
  const known = isTypeMember(value) ? memberName(value) : source.string(value);
  if (known) {
    return [known];
  }
  const constant = value.type === 'Identifier' ? source.constant(value) : null;
  const init = constant?.declaration.init;
  const file = init ? constant.source : source;
  const { start, end } = init ?? value;
  const isInside = node => node.start >= start && node.end <= end;
  return [
    ...file
      .literals()
      .filter(([node]) => isInside(node))
      .map(([, text]) => text),
    ...file
      .all('Identifier')
      .filter(isInside)
      .map(identifier => file.string(identifier)),
  ].filter(Boolean);
}

/**
 * Whether viewport options, or options of the file that take them over with a
 * spread, set or may set an orientation other than the acquired one.
 */
function mayReformat(source, options) {
  if (source.usesOf(options).some(use => source.isWritten(use, 'orientation'))) {
    return true;
  }
  const takers = source.takersOf(options).filter(taker => !hasKey(taker, 'viewportType'));
  return [options, ...takers].some(
    object =>
      source.maySet(object, 'orientation') ||
      object.properties.some(
        property =>
          keyName(property) === 'orientation' &&
          unwrap(property.value)?.name !== 'undefined' &&
          source.string(property.value)?.toLowerCase() !== 'acquisition'
      )
  );
}

/** The type of a sync group: a name, or the `type` of an object. */
function syncType(source, element) {
  const object = source.object(element);
  const type = object
    ? object.source.string(object.source.property(object.node, 'type')?.value)
    : source.string(element);
  return type?.toLowerCase();
}

// 3.15 has no 'hydrateseg' synchronizer: a SEG, RTSTRUCT or SR opens in one
// viewport, and the grid shows it in every matching one once it is loaded.
// 'stackImage' was a second name of 'imageSlice'.
function syncGroups(source) {
  for (const list of source.all('ArrayExpression')) {
    if (source.holderName(list) !== 'syncGroups') {
      continue;
    }
    const gone = list.elements.filter(element => syncType(source, element) === 'hydrateseg');
    if (gone.length > 0 && source.removeWhole(list, gone, 'syncGroups')) {
      gone.forEach(element => {
        source.rewrote(
          element,
          "remove the 'hydrateseg' sync group (the type is gone). Check: a loaded SEG, RTSTRUCT or SR shows in every matching viewport, and one that is only open does with share: 'compatible'"
        );
        const constant = unwrap(element);
        if (constant.type === 'Identifier') {
          source.removeUnused(source.resolve(constant));
        }
      });
    }
  }
  for (const property of source.all('ObjectProperty')) {
    const value = unwrap(property.value);
    if (
      keyName(property) === 'type' &&
      value.type === 'StringLiteral' &&
      /^stackimage$/i.test(value.value) &&
      source.replaceString(value, 'imageSlice')
    ) {
      source.rewrote(value, `sync group type '${value.value}' -> 'imageSlice'`);
    }
  }
}

function imageLoadStrategy(source) {
  for (const property of source.all('ObjectProperty')) {
    const protocol = source.parent(property);
    if (
      keyName(property) === 'imageLoadStrategy' &&
      protocol.type === 'ObjectExpression' &&
      hasKey(protocol, 'stages', 'displaySetSelectors', 'protocolMatchingRules') &&
      source.removeEntries(protocol, [property])
    ) {
      source.rewrote(
        property,
        'remove imageLoadStrategy (Cornerstone orders the requests). Check: tune the first image with volumeRetrieveOptions of the data source'
      );
    }
  }
}

const isRun = node =>
  isCall(node) && /^run(?:Command|Async)?$/.test(memberName(unwrap(node.callee)) ?? '');

/** What makes an object OHIF's options of a layer: a property of that name, or a command. Or null. */
function layerOwner(source, object) {
  const owner = source.ancestor(object, node => isRun(node) || isHolder(node));
  const isLayer =
    isRun(owner) ||
    /^(?:options|commandOptions|displaySetOptions)$/.test(source.holderName(object) ?? '') ||
    hasKey(object, 'voi', 'voiInverted', 'displayPreset');
  return isLayer ? owner : null;
}

// OHIF passes the colormap of its layer options to Cornerstone as it is.
// Cornerstone 6 has one opacity per layer beside the colormap and reads the
// points of a ramp from opacityMapping. It ignores an old `opacity` inside the
// colormap, so a fused PET would hide the CT. (The appearance that code gives a
// viewport itself belongs to Cornerstone's own codemods.)
function colormaps(source) {
  for (const property of source.all('ObjectProperty')) {
    const options = source.parent(property);
    const owner =
      keyName(property) === 'colormap' && options.type === 'ObjectExpression'
        ? layerOwner(source, options)
        : null;
    if (!owner) {
      continue;
    }
    const value = unwrap(property.value);
    const constant = value.type === 'Identifier' ? source.constant(value) : null;
    if (constant && withOpacity(constant.source, constant.declaration.declarator).length > 0) {
      flagOpacity(source, property);
    }
    for (const colormap of withOpacity(source, property)) {
      const isPlain = source.reaches(colormap, property) && source.reaches(options, owner);
      if (!isPlain || !moveOpacity(source, options, property, colormap)) {
        flagOpacity(
          source,
          colormap.properties.find(entry => keyName(entry) === 'opacity')
        );
      }
    }
  }
}

/** The object literals with an opacity in the value of a property or a variable. */
const withOpacity = (source, holder) =>
  source
    .all('ObjectExpression')
    .filter(object => hasKey(object, 'opacity') && source.holder(object) === holder);

const flagOpacity = (source, node) =>
  source.flag(
    node,
    'colormap.opacity is ignored now: a number is opacity beside the colormap, a list of { value, opacity } points is colormap.opacityMapping'
  );

/** Moves an opacity whose kind is clear to its new place, or returns false. */
function moveOpacity(source, options, property, colormap) {
  const opacity = source.only(colormap, 'opacity');
  const kind = opacity && opacityKind(source, opacity.value);
  // The opacity gets a key of its own. Where options are put together from
  // several objects, it could then come from another one than the colormap.
  const isWhole =
    source.only(options, 'colormap') === property && !source.maySet(options, 'opacity');
  if (kind === 'ramp' && isWhole && source.renameKey(opacity, 'opacityMapping')) {
    source.rewrote(
      opacity,
      'colormap.opacity -> colormap.opacityMapping. Check: compare the fusion with 3.14'
    );
    return true;
  }
  const isMoved =
    kind === 'number' &&
    isWhole &&
    unwrap(property.value) === colormap &&
    !hasKey(options, 'opacity') &&
    source.takersOf(options).length === 0 &&
    !source.usesOf(options).some(use => source.isWritten(use, 'colormap', 'opacity')) &&
    moveBeside(source, property, colormap, opacity);
  if (isMoved) {
    source.rewrote(
      opacity,
      'colormap.opacity -> opacity beside the colormap. Check: compare the layer with 3.14'
    );
  }
  return isMoved;
}

function moveBeside(source, { start, end }, colormap, opacity) {
  const text = source.textOf(opacity);
  return colormap.properties.length === 1
    ? source.replace(start, end, text)
    : source.atOnce(
        () => source.removeEntries(colormap, [opacity]) && source.replace(end, end, `, ${text}`)
      );
}

function opacityKind(source, expression) {
  const node = unwrap(expression);
  const constant = node.type === 'Identifier' ? source.constant(node) : null;
  const value = constant ? unwrap(constant.declaration.init) : node;
  if (value?.type === 'NumericLiteral') {
    return 'number';
  }
  return value?.type === 'ArrayExpression' ? 'ramp' : null;
}

export default [
  { when: /syncGroups|stackimage/i, run: syncGroups },
  { when: /viewportType/, run: viewportTypes },
  { when: /imageLoadStrategy/, run: imageLoadStrategy },
  { when: /colormap[\s\S]*opacity/, run: colormaps },
];
