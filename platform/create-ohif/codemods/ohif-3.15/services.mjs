// Service calls whose arguments map one to one.
import { isCall, isMember, keyName, memberName, unwrap } from '../source.mjs';

/** The calls of these methods on a service, by any name the file gives the service. */
function serviceCalls(source, service, ...methods) {
  return source.all('CallExpression', 'OptionalCallExpression').flatMap(call => {
    const callee = unwrap(call.callee);
    const method = memberName(callee);
    return methods.includes(method) && !callee.computed && source.isService(callee.object, service)
      ? [{ call, name: callee.property, method, args: call.arguments }]
      : [];
  });
}

const isSpread = ({ type }) => type === 'SpreadElement';
const isUndefined = node => !node || (node.type === 'Identifier' && node.name === 'undefined');
const isBoolean = (node, value) => node?.type === 'BooleanLiteral' && node.value === value;
/** Whether text that a rewrite would drop holds a comment. */
const hasComment = text => /\/[/*]/.test(text);

/** The comma and the space between two arguments, for one more that is laid out like them. */
function separator(source, before, after) {
  const text = source.text.slice(before.end, after.start);
  return /^,\s+$/.test(text) ? text : ', ';
}

function displaySetUpdates(source) {
  for (const { name, args } of serviceCalls(
    source,
    'displaySetService',
    'setDisplaySetMetadataInvalidated'
  )) {
    const [id, reload] = args;
    // The second argument was optional and true, so a variable needs a look: when
    // it is undefined, it meant true as well.
    const isMetadata = isBoolean(unwrap(reload), false);
    const isReload = isUndefined(unwrap(reload)) || isBoolean(unwrap(reload), true);
    if (!id || args.length > 2 || args.some(isSpread) || !(isMetadata || isReload)) {
      continue;
    }
    const change = isMetadata ? "'metadata'" : "'reload'";
    const done = source.replaceAll([
      [name.start, name.end, 'notifyDisplaySetUpdated'],
      reload ? [reload.start, reload.end, change] : [id.end, id.end, `, ${change}`],
    ]);
    if (done) {
      const check = isMetadata
        ? ''
        : ". Check: 'reload' reads the source again; pixels that your code computed need 'pixels' (same buffer) or 'remount' (a new one)";
      source.rewrote(
        name,
        `setDisplaySetMetadataInvalidated -> notifyDisplaySetUpdated(…, ${change})${check}`
      );
    }
  }

  // The event goes with the call. Its listener can stay when it reads only the id.
  for (const event of source.all('MemberExpression', 'OptionalMemberExpression')) {
    const call = source.parent(event);
    if (
      memberName(event) === 'DISPLAY_SET_SERIES_METADATA_INVALIDATED' &&
      !event.computed &&
      isCall(call) &&
      memberName(unwrap(call.callee)) === 'subscribe' &&
      call.arguments[0] === event &&
      readsOnly(source, unwrap(call.arguments[1]), 'displaySetInstanceUID') &&
      source.replace(event.property.start, event.property.end, 'DISPLAY_SET_UPDATED')
    ) {
      source.rewrote(
        event.property,
        'DISPLAY_SET_SERIES_METADATA_INVALIDATED -> DISPLAY_SET_UPDATED'
      );
    }
  }
}

/** Whether an inline listener reads nothing of its event but this member. */
function readsOnly(source, listener, key) {
  if (!/^(?:Arrow)?FunctionExpression$/.test(listener?.type ?? '') || listener.params.length > 1) {
    return false;
  }
  const [event] = listener.params;
  if (event?.type === 'ObjectPattern') {
    return event.properties.every(property => keyName(property) === key);
  }
  return (
    !event ||
    (event.type === 'Identifier' &&
      source.references(source.declarations.get(event)).every(reference => {
        const member = source.parent(reference);
        return isMember(member) && member.object === reference && memberName(member) === key;
      }))
  );
}

// jumpToSegmentCenter(id, index, viewportId, alpha, highlight, length, hideOthers, easing, center)
// jumpToSegmentNext(id, index, viewportId, direction, alpha, highlight, length, hideOthers, easing)
//   -> jumpToSegment(id, index, { viewportId, direction, highlight })
// The options keep the order of the arguments, and so the order they are evaluated in.
const HIGHLIGHT = ['opacity', 'enabled', 'durationMs', 'hideOthers', 'easing'];
const SEGMENT_ARGUMENTS = {
  jumpToSegmentCenter: ['viewportId', ...HIGHLIGHT, 'center'],
  jumpToSegmentNext: ['viewportId', 'direction', ...HIGHLIGHT],
};

function segmentNavigation(source) {
  for (const { name, method, args } of serviceCalls(
    source,
    'segmentationService',
    ...Object.keys(SEGMENT_ARGUMENTS)
  )) {
    const [id, index, ...rest] = args;
    const names = SEGMENT_ARGUMENTS[method];
    if (
      !index ||
      rest.length > names.length ||
      args.some(isSpread) ||
      hasComment(source.text.slice(index.end, args.at(-1).end))
    ) {
      continue;
    }
    const given = new Map(
      rest
        .map((argument, position) => [names[position], argument])
        .filter(([, argument]) => !isUndefined(unwrap(argument)))
    );
    if (isBoolean(unwrap(given.get('hideOthers')), false)) {
      given.delete('hideOthers');
    }
    if (given.has('hideOthers') || given.has('center')) {
      source.flag(
        name,
        `${method} is segmentationService.jumpToSegment(id, index, { viewportId, direction, highlight }) now, which neither hides the other segments nor takes a center`
      );
      continue;
    }
    const entries = keys =>
      keys
        .filter(key => given.has(key))
        .map(key => {
          const text = source.textOf(given.get(key));
          return text === key ? key : `${key}: ${text}`;
        });
    const highlight = entries(HIGHLIGHT);
    const options = [
      ...entries(['viewportId', 'direction']),
      ...(highlight.length > 0 ? [`highlight: { ${highlight.join(', ')} }`] : []),
    ];
    const object = options.length > 0 ? `{ ${options.join(', ')} }` : '';
    const done = source.replaceAll([
      [name.start, name.end, 'jumpToSegment'],
      [index.end, args.at(-1).end, object && separator(source, id, index) + object],
    ]);
    if (done) {
      source.rewrote(name, `${method}(…) -> jumpToSegment(…${object && `, ${object}`})`);
    }
  }
}

// In 3.14 the one method only called the other, with its first argument.
function clearedRepresentations(source) {
  for (const { name, args } of serviceCalls(
    source,
    'segmentationService',
    'clearSegmentationRepresentations'
  )) {
    if (
      args.length === 1 &&
      !args.some(isSpread) &&
      source.replace(name.start, name.end, 'removeRepresentationsFromViewport')
    ) {
      source.rewrote(
        name,
        'clearSegmentationRepresentations -> removeRepresentationsFromViewport. Check: the segmentations stay out of that viewport until addSegmentationRepresentation brings them back'
      );
    }
  }
}

// The tool configuration moved to the native group. The service returned the
// live object; the group returns a copy, so code that writes to it has to call
// setToolConfiguration.
function toolConfiguration(source) {
  for (const { call, name, method, args } of serviceCalls(
    source,
    'toolGroupService',
    'getToolConfiguration',
    'setToolConfiguration'
  )) {
    const isGet = method === 'getToolConfiguration';
    const [group, tool, config] = args;
    const isPlain =
      args.length === (isGet ? 2 : 3) &&
      !args.some(isSpread) &&
      !hasComment(source.text.slice(name.end, group.start)) &&
      !hasComment(source.text.slice(group.end, tool.start));
    if (isGet && isModified(source, call)) {
      source.flag(
        name,
        'getToolConfiguration moved to toolGroupService.getToolGroup(id), which returns a copy: pass the changed values to its setToolConfiguration(toolName, changes) instead of writing to the result'
      );
      continue;
    }
    if (!isPlain) {
      source.flag(name, `${method} moved to toolGroupService.getToolGroup(id).${method}`);
      continue;
    }
    const chain = isGet ? '?.' : '.';
    const [indent] = source.text.slice(name.end, group.start).match(/\s*$/);
    const done = source.replaceAll([
      [name.start, group.start, 'getToolGroup('],
      [group.end, tool.start, `)${chain}${method}(${indent}`],
      // The service replaced the whole configuration; the group merges unless told.
      ...(isGet ? [] : [[config.end, config.end, `${separator(source, tool, config)}true`]]),
    ]);
    if (done) {
      source.rewrote(
        name,
        `toolGroupService.${method}(group, tool${isGet ? '' : ', config'}) -> toolGroupService.getToolGroup(group)${chain}${method}(tool${isGet ? '), a copy now' : ', config, true)'}`
      );
    }
  }
}

/** Whether code writes to what a call returns: at once, or through the variable that holds it. */
function isModified(source, call) {
  const { parent } = source.outside(call);
  const variable =
    parent?.type === 'VariableDeclarator' ? source.declarations.get(parent.id) : null;
  return (
    source.isWritten(call) ||
    (variable ? source.references(variable) : []).some(reference => source.isWritten(reference))
  );
}

const LABELMAP_CALLS =
  /^(?:createLabelmapForDisplaySet|createLabelmapForViewport|run|runCommand|runAsync)$/;

function dimensionGroupScope(source) {
  for (const property of source.all('ObjectProperty')) {
    if (keyName(property) !== 'timePointScope') {
      continue;
    }
    const call = source.ancestor(property, isCall);
    const isOption =
      source.parent(property).type === 'ObjectExpression' &&
      (LABELMAP_CALLS.test(memberName(unwrap(call?.callee)) ?? '') ||
        source.ancestor(property, node => keyName(node) === 'commandOptions'));
    if (isOption && source.renameKey(property, 'dimensionGroupScope')) {
      source.rewrote(property, 'timePointScope -> dimensionGroupScope');
    } else {
      source.flag(property, 'timePointScope is dimensionGroupScope now, with the same values');
    }
  }
}

export default [
  {
    when: /setDisplaySetMetadataInvalidated|SERIES_METADATA_INVALIDATED/,
    run: displaySetUpdates,
  },
  { when: /jumpToSegment(?:Center|Next)/, run: segmentNavigation },
  { when: /clearSegmentationRepresentations/, run: clearedRepresentations },
  { when: /[gs]etToolConfiguration/, run: toolConfiguration },
  { when: /timePointScope/, run: dimensionGroupScope },
];
