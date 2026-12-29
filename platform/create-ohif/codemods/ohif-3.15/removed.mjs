// The OHIF 3.14 names that 3.15 no longer has and whose replacement depends on
// what the code is for: which viewport, which series, what to do when it fails.
// They are reported with the replacement and never rewritten.
//
// Each group gives its `advice` to a name in the places where it can only be
// OHIF's:
//   names    a member of any object, a destructured member, a JSX prop, an
//            import from @ohif/*, or a name that the file does not declare
//   keys     as `names`, and the key of an object literal too
//   on       a member of the service, by any name the file gives the service
//            (*displaySet: of anything whose name ends that way)
//   from     an import from that package
//   strings  a whole string literal (a module id, a command, a customization)
import { isMember, keyName, memberName, unwrap } from '../source.mjs';
import { DERIVED_VIEWPORT, namesSrToolGroup, SR_TOOL_GROUP } from './modes.mjs';
import { PLANE_TYPES } from './protocols.mjs';

const SR_TOOLS = [
  'SRLength',
  'SRBidirectional',
  'SREllipticalROI',
  'SRCircleROI',
  'SRArrowAnnotate',
  'SRAngle',
  'SRCobbAngle',
  'SRPlanarFreehandROI',
];

const REMOVED = [
  // Display sets
  {
    keys: ['getDisplaySetsFromSeries'],
    advice:
      'is never called (split rules make every display set), and a mode stops on a handler without handlerNames. Give the SOP class handler handlerNames and an extendDisplaySet, and add a split rule that names the handler',
  },
  {
    names: ['getDisplaySetCache', '_addDisplaySetsToCache'],
    advice:
      'is gone. Read getActiveDisplaySets(), getDisplaySetsBy(predicate) or getDisplaySetByUID(id), and register generated rows with addDisplaySets',
  },
  {
    names: ['DISPLAY_SET_SERIES_METADATA_INVALIDATED'],
    advice: 'is DISPLAY_SET_UPDATED now, with { displaySetInstanceUID, change }',
  },
  {
    names: ['setDisplaySetMetadataInvalidated'],
    advice:
      "is notifyDisplaySetUpdated(id, change) now, with the change 'metadata' (what false was), 'reload' (what true or no value was), 'pixels' or 'remount'",
  },
  {
    names: ['DisplaySetSeriesMetadataInvalidatedEvent'],
    advice: 'is AppTypes.DisplaySetUpdate now, { displaySetInstanceUID, change }',
  },
  {
    on: { classes: ['ImageSet'] },
    advice:
      'is gone: a display set is a plain object. Use displaySetInstanceUID for uid, assign fields directly, and sort with utils.sortImageInstances([...displaySet.instances], options)',
  },
  {
    on: { '*displaySet': ['isHydrated', 'isRehydratable'] },
    advice:
      'is gone. Each viewport has its own answer: viewportGridService.get(viewportId)?.opened is the SEG, RTSTRUCT or SR that is open in it and not loaded yet',
  },
  {
    names: ['dicomLoaderService', 'findDicomDataPromise'],
    advice:
      'is gone. Use derivedDisplaySets.retrievePart10(source, instance, signal) of @ohif/core, with retrieve.part10 on a custom data source',
  },

  // Viewports and layouts
  {
    names: ['setDisplaySetsForViewport', 'setDisplaySetsForViewports'],
    strings: ['setDisplaySetsForViewports'],
    advice:
      'is gone. Use viewportGridService.open(viewportId, displaySetInstanceUID, { layers, view }) to choose what a viewport shows; it updates the other viewports of a hanging protocol too. Use viewportGridService.update(viewportId, { view, layers, display }) to change how a viewport shows it',
  },
  {
    names: ['getNumViewportPanes'],
    advice: 'is gone. Use viewportGridService.getState().viewports.size',
  },
  {
    names: ['getLayoutOptionsFromState'],
    advice: 'is gone. Use viewportGridService.getLayoutState()',
  },
  {
    on: { viewportGridService: ['set'] },
    advice:
      'is gone from the viewport grid. Use setLayout(options) for a new layout, restoreLayout(state) for a saved one, or update(viewportId, changes) for one viewport',
  },
  {
    names: ['getActiveViewportOptionByKey'],
    advice:
      'is gone. Use viewportGridService.getViewportState(viewportId)?.viewportOptions, with the id from viewportGridService.getActiveViewportId()',
  },
  {
    keys: ['onElementEnabled', 'needsRerendering'],
    names: ['setViewportIsReady', 'publishViewportsReady'],
    advice:
      'belongs to the old readiness calls. A viewport component calls its onViewportReady prop once it shows its display sets',
  },
  {
    names: ['useToggleOneUpViewportGridStore'],
    advice: 'is gone. Use viewportGridService.toggleOneUp()',
  },
  {
    names: ['useViewportsByPositionStore', 'useViewportGridStore'],
    advice: 'is gone. Use viewportGridService.resizeLayout, captureLayout and restoreLayout',
  },
  {
    names: [
      'useDisplaySetSelectorStore',
      'useHangingProtocolStageIndexStore',
      'useToggleHangingProtocolStore',
    ],
    advice:
      'is gone. hangingProtocolService.setProtocol, toggleProtocol and changeStage remember the stage and the choices of the user',
  },
  {
    names: ['useSegmentationPresentationStore', 'useSelectedSegmentationsForViewportStore'],
    advice:
      'is gone. The grid remembers this for each viewport: read viewportGridService.get(viewportId)?.display, and choose the segmentation to edit with segmentationService.setActiveSegmentation(viewportId, segmentationId)',
  },
  {
    names: ['useSynchronizersStore'],
    advice:
      'is gone. The grid remembers the sync groups of each viewport, from syncGroups in its options and from syncGroupService.addViewportToSyncGroup',
  },

  // Cornerstone viewports
  {
    names: ['getViewportInfo'],
    on: { cornerstoneViewportService: ['getViewportOptions', 'getOrientation'] },
    advice:
      'reads the old viewport record. Use viewportGridService.get(viewportId) for what the viewport shows, viewportGridService.getViewportState(viewportId) for its options, and cornerstoneViewportService.getViewportDisplaySets(viewportId) for what is mounted',
  },
  {
    on: {
      cornerstoneViewportService: [
        'findViewportShowingVolume',
        'findViewportConvertibleToVolume',
        'findViewportWithMatchingOrientation',
        'findUpdateableViewportConfiguration',
        'determineTargetViewportType',
      ],
    },
    advice:
      'is gone. Use findNavigationCompatibleViewportId(activeViewportId, viewReference), which takes a Cornerstone view reference',
  },
  {
    names: ['setViewportData', 'setVolumesForViewport'],
    on: { cornerstoneViewportService: ['updateViewport', 'enableViewport', 'disableElement'] },
    advice:
      'mounts a viewport by hand. Use viewportGridService.open(viewportId, displaySetInstanceUID); the viewport component of OHIF mounts, updates and releases the element. A component of your own calls cornerstoneViewportService.attachElement(viewportId, element), mount(viewportId, input) and detachElement(viewportId)',
  },
  {
    names: ['cornerstoneCacheService', 'CornerstoneCacheService'],
    advice:
      'is gone. It prepared stack or volume data for a viewport: use viewportGridService.open(viewportId, displaySetInstanceUID). Use displaySetService.load(displaySetInstanceUID) for derived data, and cache of @cornerstonejs/core for the size of the cache',
  },
  {
    names: [
      'getViewportAdapter',
      'isNextViewport',
      'isNextViewportsEnabled',
      'PublicViewportOptions',
    ],
    advice:
      'belongs to the removed viewport adapters. Use cornerstoneViewportService.getCornerstoneViewport(id) for the live viewport, and AppTypes.ViewportGrid.GridViewportOptions for the options',
  },
  {
    on: { exports: ['getEnabledElement'] },
    from: {
      '@ohif/extension-cornerstone': [
        'getEnabledElement',
        'setEnabledElement',
        'getViewportFocalPoint',
        'isVolumeRenderingViewport',
      ],
    },
    advice:
      'is gone from the Cornerstone extension. Use cornerstoneViewportService.getCornerstoneViewport(id), and test viewport.type',
  },
  {
    names: ['VIEWPORT_VOLUMES_CHANGED'],
    advice:
      'is gone. Use VIEWPORT_DATA_CHANGED, with { viewportId, displaySetIds, displaySets, viewport }',
  },
  {
    strings: ['@ohif/extension-cornerstone.utilityModule.volumeLoader'],
    advice: 'is gone. Use utilities.getDynamicVolumeInfo of @cornerstonejs/core',
  },

  // Segmentations, structure sets, reports and measurements
  {
    keys: ['disableConfirmationPrompts'],
    advice:
      'has no effect. Remove this setting. A SEG, RTSTRUCT or SR opens read-only without a prompt',
  },
  {
    names: ['hydrateSecondaryDisplaySet', 'hydrateStructuredReport'],
    keys: ['onBeforeSRHydration'],
    strings: [
      'hydrateSecondaryDisplaySet',
      'hydrateStructuredReport',
      'hydrateRTSDisplaySet',
      'loadSegmentationDisplaySetsForViewport',
      'onBeforeSRHydration',
      'measurement.promptHydrateStructuredReport',
      'cornerstone.segmentation.autoHydrateViewportTypes',
      'viewportNotification.hydrateSEGMessage',
      'viewportNotification.hydrateRTMessage',
      'viewportNotification.hydrateSRMessage',
    ],
    advice:
      'belongs to the removed hydration step. viewportGridService.open(viewportId, displaySetInstanceUID) shows a SEG, RTSTRUCT or SR read-only. The loadOpened command then loads it, for editing where the mode allows that',
  },
  {
    strings: ['measurement.promptHasDirtyAnnotations', 'viewportNotification.discardDirtyMessage'],
    advice: 'is never read. The viewer itself asks before it discards unsaved changes',
  },
  {
    strings: ['@ohif/seg', '@ohif/sr'],
    advice:
      'is a removed hanging protocol. Use an image protocol, and open the derived display set with viewportGridService.open',
  },
  {
    names: ['addRawMeasurement', 'annotationToMeasurement', 'addMeasurementSchemaKeys'],
    advice:
      'belongs to the old measurement store. Add the native annotation to Cornerstone Tools; MeasurementService reads it through the mapping of its source',
  },
  {
    on: { measurementService: ['getAnnotation'] },
    advice: 'is gone. Use annotation.get(uid) of @cornerstonejs/tools',
  },
  {
    names: ['updateColorMeasurement'],
    advice:
      'is gone. Run the changeMeasurementColor command, or use annotation.get(uid).display of @cornerstonejs/tools',
  },
  {
    names: ['INTERNAL_MEASUREMENT_UPDATED'],
    advice: 'is gone. Use MEASUREMENT_UPDATED',
  },
  {
    names: ['getIsMeasurementDeletedIndividually', 'setIsMeasurementDeletedIndividually'],
    advice:
      'is gone. servicesManager.hasUnsavedChanges() says whether anything is unsaved, a measurement deleted from a loaded report included. isDirty says it for one measurement',
  },
  {
    names: ['jumpToSegmentCenter', 'jumpToSegmentNext'],
    advice:
      'is segmentationService.jumpToSegment(id, index, { viewportId, direction, highlight }) now',
  },
  {
    on: { segmentationService: ['highlightSegment'] },
    advice:
      'is gone. jumpToSegment(id, index, { viewportId, highlight }) moves to the segment and highlights it',
  },
  {
    names: ['addOrUpdateSegmentation'],
    advice:
      'is gone. Use createLabelmapForDisplaySet or createContourForDisplaySet for new data, and the editing methods of the segmentation service for changes',
  },
  {
    on: { segmentationService: ['getPresentation'] },
    advice: 'is gone. Use viewportGridService.get(viewportId)?.display',
  },
  {
    names: ['clearSegmentationRepresentations'],
    advice: 'is gone. Use removeRepresentationsFromViewport(viewportId)',
  },
  {
    names: ['getRepresentationsForSegmentation'],
    advice:
      'is gone. Use getViewportIdsWithSegmentation(id) and getSegmentationRepresentations(viewportId)',
  },
  {
    names: ['getSegmentationGroupStats', 'setSegmentationGroupStats'],
    advice: 'is gone. Use segmentationService.computeSegmentStatistics(id, index, viewportId)',
  },
  {
    names: ['convertStackToVolumeViewport', 'attemptStackToVolumeConversion'],
    on: { segmentationService: ['handleVolumeViewport'] },
    advice: 'is not needed: one planar viewport draws acquired images and volumes',
  },
  {
    names: ['SEGMENTATION_LOADING_COMPLETE', 'SEGMENT_LOADING_COMPLETE'],
    advice:
      'is gone. Use the onProgress of displaySetService.load, or viewportGridService.getLoadState(viewportId)',
  },
  {
    strings: ['panelSegmentation.jumpToSegmentHighlightAnimationConfig'],
    advice:
      "is 'panelSegmentation.segmentHighlight' now, with { enabled, opacity, durationMs, easing }",
  },

  // Hanging protocols, tools and playback
  {
    names: ['registerImageLoadStrategy', 'runImageLoadStrategy', 'CUSTOM_IMAGE_LOAD_PERFORMED'],
    keys: ['imageLoadStrategy'],
    advice:
      'is gone. Cornerstone orders the requests; tune them with the retrieve options of the data source',
  },
  {
    on: { 'hangingProtocolService.EVENTS': ['NEW_LAYOUT'] },
    advice:
      'is gone. Use LAYOUT_CHANGED of the viewport grid service, or PROTOCOL_CHANGED for a stage',
  },
  {
    on: { hangingProtocolService: ['getMissingViewport'] },
    advice:
      'is gone. viewportGridService.resizeLayout({ numRows, numCols }) fills the new viewports by itself',
  },
  {
    strings: ['getPTVOIRange'],
    advice:
      'is not registered by the TMTV mode any more, and a protocol that names a missing attribute throws. Leave voi out so that Cornerstone picks the PET window from the units, or register the attribute yourself',
  },
  {
    strings: ['hydrateseg'],
    advice:
      "is not a synchronizer type any more. Remove the sync group. A loaded SEG, RTSTRUCT or SR shows in every matching viewport, and one that is only open does with share: 'compatible'",
  },
  {
    names: ['unRegisterSpatialRegistration', 'isImageSliceSyncronizer'],
    advice:
      'is gone. Cornerstone releases the registration; getSynchronizerType(synchronizer) gives the type',
  },
  {
    names: SR_TOOLS,
    strings: SR_TOOLS,
    advice:
      'is gone. A reported finding is drawn with the normal tools of its viewport; of the SR tools, only DICOMSRDisplay, SRRectangleROI and SRPoint are left',
  },
  {
    keys: [SR_TOOL_GROUP],
    advice:
      'is a tool group that the modes no longer make, so these tools are not added. Remove it',
  },

  // Commands without a direct successor
  {
    strings: ['toggleImageSliceSync'],
    advice:
      'is not a command. Delete the listener: a viewport keeps its sync groups when its series changes',
  },
  {
    strings: ['updateSegmentationsChartDisplaySet'],
    advice: 'is showSegmentationsChart now. Run it once the stage shows its chart viewport',
  },
  {
    strings: ['loadSegmentationsForViewport'],
    advice: 'is gone. Run the createLabelmapForViewport or createContourForViewport command',
  },
  {
    strings: ['loadDisplaySetData'],
    advice: 'is gone. Use displaySetService.load(displaySetInstanceUID)',
  },
  {
    strings: ['getVolumeIdForDisplaySet'],
    advice: 'is gone. Read volumeId of the display set',
  },
  {
    strings: [
      'updateStoredPositionPresentation',
      'updateStoredSegmentationPresentation',
      'attachProtocolViewportDataListener',
    ],
    advice:
      'is gone. The grid remembers the view and the display of each viewport: read them with viewportGridService.get(viewportId), and change them with update(viewportId, { view, display }). onViewportDataInitialized of a protocol runs when every viewport is ready',
  },
  {
    strings: ['triggerCreateAnnotationMemo'],
    advice:
      'is gone. Pass recordHistory: true to an annotation call for a user action, such as annotation.state.removeAnnotation. A segment or contour edit is always an undo step and takes no such option',
  },
  {
    strings: [
      'calculateTMTV',
      'exportTMTVReportCSV',
      'getMatchingPTDisplaySet',
      'getSegmentationCSVReport',
    ],
    advice:
      'is gone: the TMTV panel calculates and exports. In your own code use segmentationService.computeSegmentStatistics',
  },

  // Settings, exports
  {
    strings: ['@ohif/extension-default.customizationModule.metadataDisplaySet'],
    advice:
      'is gone, and the viewer stops at startup on a module that is missing. Remove it: the split rules always make the display sets',
  },
  {
    strings: ['split/enableNewSplit'],
    advice: 'is gone. Remove it: the split rules always make the display sets',
  },
  {
    on: { appConfig: ['useCPURendering', 'genericViewports', 'useGenericViewport'] },
    advice: 'is no longer a setting. Read renderBackend',
  },
  {
    on: { appConfig: ['strictZSpacingForVolumeViewport'] },
    advice: 'is strictSliceSpacing now',
  },
  {
    from: {
      '@ohif/extension-cornerstone': [
        'getHydrationViewportTypeForModality',
        'NEXT_FUSION_PT_OPACITY',
        'NEXT_OVERLAY_OPACITY',
        'VolumeLighting',
        'VolumeRenderingQuality',
        'VolumeShade',
        'VolumeShift',
      ],
      '@ohif/extension-cornerstone-dicom-sr': ['createReferencedImageDisplaySet', 'srProtocol'],
    },
    advice: 'is no longer exported, and nothing replaces it',
  },
  {
    from: { '@ohif/mode-basic': ['segmentation'] },
    advice: 'is no longer exported. Use dicomSeg',
  },
];

// The groups above, by the name that each place looks up.
const NAMES = new Map();
const KEYS = new Set();
const ON = new Map();
const FROM = new Map();
const STRINGS = new Map();
for (const { names = [], keys = [], on = {}, from = {}, strings = [], advice } of REMOVED) {
  [...names, ...keys].forEach(name => NAMES.set(name, advice));
  keys.forEach(name => KEYS.add(name));
  for (const [service, members] of Object.entries(on)) {
    members.forEach(name => ON.set(name, [...(ON.get(name) ?? []), { service, advice }]));
  }
  for (const [source, exports] of Object.entries(from)) {
    exports.forEach(name => FROM.set(`${source} ${name}`, advice));
  }
  strings.forEach(value => STRINGS.set(value, advice));
}

const isLineColor = node => keyName(node) === 'getReferenceLineColor';
const LINE_COLOR_ADVICE =
  "is gone. For the colors of OHIF, use getReferenceLineColor from the exports of '@ohif/extension-cornerstone.utilityModule.tools'; for your own, read the orientation of viewportGridService.getViewportState(id)?.viewportOptions";
const DERIVED_VIEWPORT_ADVICE =
  'names a viewport that no longer exists: SEG, RTSTRUCT and parametric maps open on the images they reference. Remove it; a missing viewport module stops the layout';

/** The text that a file must have for `flagRemoved` to read it. */
export const REMOVED_NAMES = new RegExp(
  [
    ...[...NAMES.keys(), ...ON.keys(), ...FROM.keys().map(key => key.split(' ')[1])]
      // `set` alone is in most files.
      .map(name => (name === 'set' ? String.raw`GridService\W+set\b` : `\\b${name}\\b`)),
    ...[...STRINGS.keys()].map(value => RegExp.escape(value)),
    String.raw`sopClassHandlerModule\.stack`,
    String.raw`\.viewportModule\.`,
    'viewportType',
    'addToolsToToolGroup',
    'addMapping',
    String.raw`\bwindow\b["']?\s*:\s*["']?0`,
  ].join('|')
);

/** The command names that a file defines: they are the plugin's own. */
export function definedCommands(source) {
  return [
    ...source.all('ObjectProperty').filter(property => keyName(property) === 'definitions'),
    ...source.all('VariableDeclarator').filter(({ id }) => id.name === 'definitions'),
  ]
    .map(owner => unwrap(owner.value ?? owner.init))
    .filter(node => node?.type === 'ObjectExpression')
    .flatMap(({ properties }) => properties.map(keyName))
    .filter(Boolean);
}

/** Reports each use of a removed name. `ownCommands` are the commands the plugin defines. */
export function flagRemoved(source, ownCommands) {
  const flag = (node, name, advice) => advice && source.flag(node, `${name} ${advice}`);
  const onService = (name, receiver) =>
    (ON.get(name) ?? []).find(({ service }) => isServiceMember(source, receiver, service))?.advice;

  for (const node of source.all('MemberExpression', 'OptionalMemberExpression')) {
    const name = memberName(node);
    const advice = NAMES.get(name);
    if (name === 'getViewportInfo' && source.ancestor(node, isLineColor)) {
      flag(node.property, name, LINE_COLOR_ADVICE);
    } else if (advice ? !isOwn(source, node.object, name) : ON.has(name)) {
      flag(node.property, name, advice ?? onService(name, node.object));
    }
  }
  for (const pattern of source.all('ObjectPattern')) {
    const { type, init } = source.parent(pattern);
    for (const property of pattern.properties) {
      const name = keyName(property);
      flag(
        property,
        name,
        NAMES.get(name) ?? (type === 'VariableDeclarator' && init ? onService(name, init) : null)
      );
    }
  }
  for (const property of source.all('ObjectProperty', 'ObjectMethod')) {
    const name = keyName(property);
    if (KEYS.has(name) && source.parent(property).type === 'ObjectExpression') {
      flag(property, name, NAMES.get(name));
    }
    if (name === 'window' && isZeroWidthPetPreset(source, property)) {
      flag(
        property,
        'A PET preset with zero window width',
        'does nothing. For an SUV range from zero, use requiresSUV: true and voiRange: { lower: 0, upper: <numeric level> }'
      );
    }
  }
  for (const { name } of source.all('JSXAttribute')) {
    flag(name, name.name, NAMES.get(name.name));
  }
  for (const { right } of source.all('TSQualifiedName')) {
    flag(right, right.name, NAMES.get(right.name));
  }
  for (const node of source.all('ImportSpecifier')) {
    const from = source.parent(node).source.value;
    const name = node.imported.name ?? node.imported.value;
    flag(
      node,
      name,
      FROM.get(`${from} ${name}`) ?? (from.startsWith('@ohif/') ? NAMES.get(name) : null)
    );
  }
  for (const [name, advice] of NAMES) {
    source
      .uses(name)
      .filter(node => source.isFree(node))
      .forEach(node => flag(node, name, advice));
  }

  for (const [node, value] of source.literals()) {
    if (DERIVED_VIEWPORT.test(value)) {
      flag(node, `'${value}'`, DERIVED_VIEWPORT_ADVICE);
    } else if (!ownCommands.has(value)) {
      flag(node, `'${value}'`, STRINGS.get(value));
    }
  }
  for (const node of namesSrToolGroup(source)) {
    source.flag(
      node,
      `'${SR_TOOL_GROUP}' was the tool group of the old SR viewport. A reported finding is drawn with the tools of its viewport now: remove the group, and add a tool that reports need to the group of the viewport`
    );
  }
  flagBuiltIds(source);
  flagTypeTests(source);
  flagDroppedArguments(source);
}

// The old PET presets used level as the upper bound. The units of a custom
// preset need confirmation before it can be restricted to SUV.
function isZeroWidthPetPreset(source, property) {
  const width = unwrap(property.value)?.value;
  const preset = source.parent(property);
  if ((width !== '0' && width !== 0) || preset.type !== 'ObjectExpression') {
    return false;
  }
  return (
    !!source.property(preset, 'level') &&
    (source.string(source.property(preset, 'description')?.value) === 'SUV' ||
      !!source.ancestor(preset, node => keyName(node) === 'PT'))
  );
}

/** `service`, `service.EVENTS` for a member of its events, or `*end` of a name. */
function isServiceMember(source, receiver, service) {
  if (service.startsWith('*')) {
    const name = source.serviceName(receiver) ?? '';
    return name.toLowerCase().endsWith(service.slice(1).toLowerCase());
  }
  const [owner, member] = service.split('.');
  const node = unwrap(receiver);
  return member
    ? memberName(node) === member && source.isService(node.object, owner)
    : source.isService(node, owner);
}

/** Whether the plugin itself declares the member: on `this`, a local object or its own module. */
function isOwn(source, receiver, name) {
  const node = unwrap(receiver);
  if (node?.type === 'ThisExpression' || node?.type === 'Super') {
    return true;
  }
  const declaration = node?.type === 'Identifier' ? source.resolve(node) : null;
  const object = source.constObject(declaration);
  return (
    (declaration?.kind === 'import' && !declaration.from.startsWith('@ohif/')) ||
    Boolean(object?.properties.some(property => keyName(property) === name))
  );
}

/** Ids put together from parts, which no rewrite reads. */
function flagBuiltIds(source) {
  const parts = [
    ...source.all('StringLiteral').map(node => [node, node.value]),
    ...source.all('TemplateElement').map(node => [node, node.value.cooked ?? '']),
  ];
  for (const [node, text] of parts) {
    if (/(?:^|@ohif\/extension-default)\.?sopClassHandlerModule\.stack\b/.test(text)) {
      source.flag(
        node,
        "names the 'stack' SOP class handler, which is '@ohif/extension-default.sopClassHandlerModule.image' now"
      );
    } else if (/@ohif\/extension-measurement-tracking\.viewportModule\./.test(text)) {
      source.flag(
        node,
        "names the tracked viewport, which no longer exists. Use '@ohif/extension-cornerstone.viewportModule.cornerstone' and keep the tracking panels"
      );
    } else if (
      node.type === 'TemplateElement' &&
      /^\.viewportModule\.dicom-(?:seg|rt|pmap)$/.test(text)
    ) {
      source.flag(node, DERIVED_VIEWPORT_ADVICE);
    }
  }
}

/** Tests that told a stack viewport from a volume viewport by its viewportType. */
function flagTypeTests(source) {
  const isType = node => PLANE_TYPES.test(source.string(node) ?? '');
  const isViewportType = expression => {
    const node = unwrap(expression);
    return (memberName(node) ?? node?.name) === 'viewportType';
  };
  const flag = node =>
    source.flag(
      node,
      "compares viewportType with 'stack' or 'volume', which are both 'planar' now. Test for 'volume3d', or read the orientation of the viewport"
    );
  for (const { left, right, operator } of source.all('BinaryExpression')) {
    if (/^[!=]==?$/.test(operator)) {
      if (isViewportType(left) && isType(right)) {
        flag(right);
      } else if (isViewportType(right) && isType(left)) {
        flag(left);
      }
    }
  }
  for (const { discriminant, cases } of source.all('SwitchStatement')) {
    if (isViewportType(discriminant)) {
      cases.filter(({ test }) => isType(test)).forEach(({ test }) => flag(test));
    }
  }
  for (const call of source.all('CallExpression')) {
    const list = isMember(call.callee) ? unwrap(call.callee.object) : null;
    if (
      memberName(call.callee) === 'includes' &&
      list.type === 'ArrayExpression' &&
      list.elements.some(isType) &&
      isViewportType(call.arguments[0])
    ) {
      flag(list);
    }
  }
}

/** Calls that pass an argument which the method does not take any more. */
function flagDroppedArguments(source) {
  for (const call of source.all('CallExpression', 'OptionalCallExpression')) {
    const callee = unwrap(call.callee);
    const { arguments: args } = call;
    const calls = (service, method) =>
      memberName(callee) === method && source.isService(callee.object, service);
    if (calls('toolGroupService', 'addToolsToToolGroup') && args.length > 2) {
      source.flag(
        args[2],
        'addToolsToToolGroup takes no third argument now: put configuration on each tool entry'
      );
    } else if (
      calls('measurementService', 'addMapping') &&
      // 3.14 needed five. A spread hides how many there are.
      (args.length > 3 || args.some(({ type }) => type === 'SpreadElement'))
    ) {
      source.flag(
        callee.property,
        'addMapping takes (source, toolName, toMeasurement) now, and throws on the old arguments. Remove the matching criteria and the function that makes an annotation. toMeasurement gets only { annotation }, and runs on every read'
      );
    }
  }
}
