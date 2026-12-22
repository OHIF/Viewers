// What a mode names: module ids, layout entries, toolbar buttons, tool groups.
import { isCall, isMember, keyName, memberName, unwrap } from '../source.mjs';

const SEG = '@ohif/extension-cornerstone-dicom-seg';
const RT = '@ohif/extension-cornerstone-dicom-rt';
const PMAP = '@ohif/extension-cornerstone-dicom-pmap';
const TRACKED_VIEWPORT = '@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked';
const IMAGE_VIEWPORT = '@ohif/extension-cornerstone.viewportModule.cornerstone';

/** The viewports of SEG, RTSTRUCT and parametric maps, which 3.15 shows on their images. */
export const DERIVED_VIEWPORT =
  /^@ohif\/extension-cornerstone-dicom-(?:seg|rt|pmap)\.viewportModule\./;
const DERIVED_HANDLER =
  /^@ohif\/extension-cornerstone-dicom-(?:seg|rt|pmap)\.sopClassHandlerModule\./;

const ids = (extension, entry) =>
  `{ viewport: '${extension}.viewportModule.${entry}', sopClassHandler: '${extension}.sopClassHandlerModule.${entry}' }`;

/** What the modes of 3.14 exported and a mode in a fork may import, as source text. */
export const MODE_EXPORTS = {
  '@ohif/mode-basic': `
    export const dicomSeg = ${ids(SEG, 'dicom-seg')};
    export const segmentation = ${ids(SEG, 'dicom-seg')};
    export const dicomRT = ${ids(RT, 'dicom-rt')};
    export const dicomPmap = ${ids(PMAP, 'dicom-pmap')};`,
  '@ohif/mode-longitudinal': `export const tracked = { viewport: '${TRACKED_VIEWPORT}' };`,
};

const RENAMED_IDS = new Map([
  [
    '@ohif/extension-default.sopClassHandlerModule.stack',
    '@ohif/extension-default.sopClassHandlerModule.image',
  ],
  [TRACKED_VIEWPORT, IMAGE_VIEWPORT],
  ['modalityLoadBadge', 'openedBadge'],
  ['ohif.modalityLoadBadge', 'ohif.openedBadge'],
  ['evaluate.modalityLoadBadge', 'evaluate.openedBadge'],
  // The name of the command had a typo.
  ['setVolumeRenderingQulaity', 'setVolumeRenderingQuality'],
]);
const TRACKED_NOTE = ' (tracking needs no viewport of its own; keep the tracking panels)';

function renamedIds(source) {
  for (const [node, value] of source.literals()) {
    const id = RENAMED_IDS.get(value);
    if (id && source.replaceString(node, id)) {
      const note = value === TRACKED_VIEWPORT ? TRACKED_NOTE : '';
      source.rewrote(node, `'${value}' -> '${id}'${note}`);
    }
  }
}

// 3.15 throws for a layout entry whose viewport module is missing. A SEG, RT or
// PMAP entry can go: the pane shows the images the object references, which the
// Cornerstone viewport hosts. An entry that also shows other display sets, or
// that does something while the layout is made, needs a home for that first.
function layoutViewports(source) {
  for (const list of source.all('ArrayExpression')) {
    const gone = [];
    for (const element of list.elements) {
      const entry = unwrap(element);
      const namespace =
        entry?.type === 'ObjectExpression'
          ? unwrap(source.property(entry, 'namespace')?.value)
          : null;
      const id = source.string(namespace);
      if (id === TRACKED_VIEWPORT && isImportedMember(source, namespace)) {
        if (source.replace(namespace.start, namespace.end, `'${IMAGE_VIEWPORT}'`)) {
          source.rewrote(
            namespace,
            `${source.textOf(namespace)} -> '${IMAGE_VIEWPORT}'${TRACKED_NOTE}`
          );
        }
      } else if (DERIVED_VIEWPORT.test(id ?? '')) {
        const isEmptied = showsOnlyDerived(source, entry) && source.effectsOf(element).length === 0;
        if (isEmptied) {
          gone.push({ element, namespace, id });
        } else {
          flagLayoutEntry(source, namespace, id);
        }
      }
    }
    const elements = gone.map(({ element }) => element);
    const isRemoved = gone.length > 0 && source.removeEntries(list, elements);
    for (const { element, namespace, id } of gone) {
      if (isRemoved) {
        source.rewrote(
          element,
          `remove the layout entry of '${id}' (it opens on the images it references; keep its SOP class handler)`
        );
      } else {
        flagLayoutEntry(source, namespace, id);
      }
    }
  }
  unusedViewportIds(source);
}

function flagLayoutEntry(source, namespace, id) {
  source.flag(
    namespace,
    `'${id}' no longer exists, and this entry does more than show its objects (or the code does not settle it). Move its other display sets to another viewport entry, then delete this one; a missing viewport module stops the layout`
  );
}

function showsOnlyDerived(source, entry) {
  const shown = unwrap(source.property(entry, 'displaySetsToDisplay')?.value);
  return (
    shown?.type === 'ArrayExpression' &&
    shown.elements.every(handler => DERIVED_HANDLER.test(source.string(handler) ?? ''))
  );
}

function isImportedMember(source, node) {
  const object = isMember(node) ? unwrap(node.object) : null;
  return object?.type === 'Identifier' && source.resolve(object)?.kind === 'import';
}

/** Drops a `viewport: '…dicom-seg'` member that nothing in the file reads any more. */
function unusedViewportIds(source) {
  for (const { id } of source.all('VariableDeclarator')) {
    const declaration = source.declarations.get(id);
    const object = source.constObject(declaration);
    const unused = (object?.properties ?? []).filter(
      property =>
        property.type === 'ObjectProperty' &&
        DERIVED_VIEWPORT.test(source.string(property.value) ?? '') &&
        isUnread(source, declaration, keyName(property))
    );
    if (unused.length > 0 && source.removeEntries(object, unused)) {
      unused.forEach(property =>
        source.rewrote(property, `remove the unused id ${id.name}.${keyName(property)}`)
      );
    }
  }
}

function isUnread(source, declaration, key) {
  const statement = source.parent(declaration.declarator);
  return (
    source.parent(statement).type !== 'ExportNamedDeclaration' &&
    source.references(declaration).every(reference => {
      const member = source.parent(reference);
      const read = isMember(member) && member.object === reference ? memberName(member) : null;
      return read !== null && (read !== key || source.isEdited(member));
    })
  );
}

const SR_TOOLS = '@ohif/extension-cornerstone-dicom-sr.utilityModule.tools';
/** The tool group of 3.14's viewport for structured reports. */
export const SR_TOOL_GROUP = 'SRToolGroup';

// The modes of 3.14 made an SRToolGroup for the SR viewport. A reported finding
// is drawn with the tools of its pane now, so no pane has that group, and most of
// the SR tools it adds are gone. A function that does nothing else goes with its
// calls, unless the package needs the group: adding tools to a group that nobody
// made is an error.
function srToolGroup(source) {
  for (const [node, value] of source.literals()) {
    const setup =
      value === SR_TOOLS && source.ancestor(node, ({ type }) => type === 'FunctionDeclaration');
    const calls = setup?.id
      ? source.references(source.declarations.get(setup.id)).map(id => callStatement(source, id))
      : [];
    if (
      calls.length > 0 &&
      calls.every(Boolean) &&
      onlyMakesSrToolGroup(source, setup) &&
      !needsSrToolGroup(source, setup) &&
      source.atOnce(() =>
        [setup, ...calls].every(statement =>
          source.removeStatement(statement, { dropsEffects: true })
        )
      )
    ) {
      source.rewrote(
        setup,
        `remove ${setup.id.name}() and its call (no viewport has the '${SR_TOOL_GROUP}' of the old SR viewport: a reported finding is drawn with the tools of its viewport)`
      );
    }
  }
}

/** Whether the package names the SR tool group outside this function, other than in a list. */
function needsSrToolGroup(source, setup) {
  return source.files.some(file =>
    namesSrToolGroup(file).some(
      node => file !== source || node.start < setup.start || node.end > setup.end
    )
  );
}

/**
 * Where a file names the SR tool group as one that exists. A list, such as the
 * toolGroupIds of a button, may name it: a group that does not exist is skipped.
 */
export const namesSrToolGroup = source =>
  source
    .literals()
    .filter(([, text]) => text === SR_TOOL_GROUP)
    .map(([node]) => node)
    .filter(node => {
      const { parent } = source.outside(node);
      return parent.type !== 'ArrayExpression' && parent.key !== node;
    });

/** The statement that is a call of this function and does nothing else, or null. */
function callStatement(source, id) {
  const call = source.parent(id);
  const statement = source.parent(call);
  return isCall(call) &&
    call.callee === id &&
    source.effectsOf(call).length === 1 &&
    statement.type === 'ExpressionStatement'
    ? statement
    : null;
}

function onlyMakesSrToolGroup(source, setup) {
  const statements = setup.body.body.every(
    ({ type }) =>
      type === 'VariableDeclaration' || type === 'IfStatement' || type === 'ExpressionStatement'
  );
  return (
    statements &&
    source.effectsOf(setup).every(effect => {
      const method = isCall(effect) ? memberName(unwrap(effect.callee)) : null;
      return (
        method === 'getModuleEntry' ||
        (method === 'createToolGroupAndAddTools' &&
          source.string(effect.arguments[0]) === SR_TOOL_GROUP)
      );
    })
  );
}

const TOOLS_MODULE = '@ohif/extension-cornerstone.utilityModule.tools';
const squeeze = text => text.replace(/\s+/g, '').replace(/,([}\])])/g, '$1');
// The function that every mode of 3.14 had, and the two constants it reads.
const LINE_COLOR = squeeze(`viewportId => {
  const viewportInfo = cornerstoneViewportService.getViewportInfo(viewportId);
  const viewportOptions = viewportInfo?.viewportOptions;
  if (viewportOptions) {
    return (colours[viewportOptions.id] || colorsByOrientation[viewportOptions.orientation] || '#0c0');
  } else {
    console.warn('missing viewport?', viewportId);
    return '#0c0';
  }
}`);
const LINE_COLORS = {
  colours: squeeze(
    `{ 'viewport-0': 'rgb(200, 0, 0)', 'viewport-1': 'rgb(200, 200, 0)', 'viewport-2': 'rgb(0, 200, 0)' }`
  ),
  colorsByOrientation: squeeze(
    `{ axial: 'rgb(200, 0, 0)', sagittal: 'rgb(200, 200, 0)', coronal: 'rgb(0, 200, 0)' }`
  ),
};

// getReferenceLineColor called getViewportInfo, which is gone. The tools module
// has that function now, with the same colors, so an unchanged copy can use it.
function referenceLineColors(source) {
  for (const property of source.all('ObjectProperty')) {
    if (
      keyName(property) !== 'getReferenceLineColor' ||
      squeeze(source.textOf(property.value)) !== LINE_COLOR
    ) {
      continue;
    }
    const within = node => node.start > property.value.start && node.end <= property.value.end;
    const names = [...Object.keys(LINE_COLORS), 'cornerstoneViewportService'];
    const used = names.map(name => source.resolve(source.uses(name).find(within)));
    const isUnchanged = Object.values(LINE_COLORS).every((colors, index) => {
      const object = source.constObject(used[index]);
      return object && squeeze(source.textOf(object)) === colors;
    });
    const tools = toolsModuleName(source, property);
    if (!isUnchanged || !tools) {
      continue;
    }
    const { start, end } = property.value;
    const replacement = `${tools}.exports.getReferenceLineColor`;
    if (source.replace(start, end, replacement, { dropsEffects: true })) {
      used.forEach(declaration => source.removeUnused(declaration));
      source.rewrote(
        property,
        'getReferenceLineColor -> the function of the tools module, with the same colors (the copy here called getViewportInfo, which is gone)'
      );
    }
  }
}

/** The variable that holds the tools module where this node stands, or null. */
function toolsModuleName(source, node) {
  for (const { id, init } of source.all('VariableDeclarator')) {
    const call = unwrap(init);
    const isModule =
      id.type === 'Identifier' &&
      isCall(call) &&
      memberName(unwrap(call.callee)) === 'getModuleEntry' &&
      source.string(call.arguments[0]) === TOOLS_MODULE;
    // The nearest scope that declares the name decides what the node would read.
    const declaration = isModule ? source.declarations.get(id) : null;
    const scope =
      declaration && source.ancestor(node, parent => source.scopes.get(parent)?.has(id.name));
    if (scope && source.scopes.get(scope).get(id.name).includes(declaration)) {
      return id.name;
    }
  }
  return null;
}

// 3.14's own Image Slice Sync button listened with a command that never existed.
function sliceSyncListener(source) {
  const isGone = ({ value }) => {
    const listener = unwrap(value);
    return (
      listener?.type === 'ObjectExpression' &&
      source.string(source.property(listener, 'commandName')?.value) === 'toggleImageSliceSync'
    );
  };
  for (const listeners of source.all('ObjectExpression')) {
    if (source.holderName(listeners) !== 'listeners') {
      continue;
    }
    const gone = listeners.properties.filter(isGone);
    // A spread may bring in another listener for the same event.
    const isSettled = listeners.properties.every(({ type }) => type !== 'SpreadElement');
    if (gone.length > 0 && isSettled && source.removeWhole(listeners, gone, 'listeners')) {
      gone.forEach(property =>
        source.rewrote(
          property,
          "remove the 'toggleImageSliceSync' listener (no such command; a viewport keeps its sync groups when its series changes)"
        )
      );
    }
  }
}

/** An entry that goes takes the ids inside it along, so the renames come last. */
export default [
  { when: /displaySetsToDisplay|viewportModule\.dicom-/, run: layoutViewports },
  { when: /extension-cornerstone-dicom-sr\.utilityModule\.tools/, run: srToolGroup },
  { when: /getReferenceLineColor/, run: referenceLineColors },
  { when: /toggleImageSliceSync/, run: sliceSyncListener },
  {
    when: new RegExp([...RENAMED_IDS.keys()].map(id => RegExp.escape(id)).join('|')),
    run: renamedIds,
  },
];
