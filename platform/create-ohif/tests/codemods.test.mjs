// The OHIF 3.15 codemods, site by site. Each case gives source text and the text
// it becomes; every result goes through the codemods again, which must find
// nothing more to change. codemod-cli.test.mjs runs the command on a workspace.
import assert from 'node:assert/strict';
import test from 'node:test';

import { migrate } from '../codemods/ohif-3.15/index.mjs';

const asFiles = (input, path) =>
  typeof input === 'string'
    ? [{ path, text: input }]
    : Object.entries(input).map(([name, text]) => ({ path: `/plugin/${name}`, text }));

/** Runs the codemods on one text, or on the files of a package. */
function run(input, path = '/plugin/src/plugin.ts') {
  const files = asFiles(input, path);
  const results = migrate(files);
  const texts = Object.fromEntries(
    files.map(file => [
      file.path,
      results.find(result => result.path === file.path)?.text ?? file.text,
    ])
  );
  const report = results.flatMap(({ entries }) => entries);
  return {
    texts,
    text: texts[files[0].path],
    rewrites: report.filter(({ kind }) => kind === 'rewrite'),
    flags: report.filter(({ kind }) => kind === 'flag'),
  };
}

function assertFlags(flags, expected, context) {
  assert.equal(flags.length, expected.length, `${context}\n${JSON.stringify(flags, null, 1)}`);
  expected.forEach((part, index) => {
    const { message } = flags[index];
    assert.ok(message.includes(part), `flag ${index} must mention "${part}": ${message}`);
  });
}

/** The text becomes `after`, once, and leaves these flags. */
function changes(before, after, { path, flags = [] } = {}) {
  const first = run(before, path);
  assert.equal(first.text, after);
  assert.ok(first.rewrites.length > 0, 'the report names the change');
  assertFlags(first.flags, flags, after);
  const second = run(first.text, path);
  assert.equal(second.text, after, 'a second run changes nothing');
  assert.deepEqual(second.rewrites, [], 'a second run reports no rewrite');
}

/** The text stays as it is, with these flags. */
function stays(text, { path, flags = [] } = {}) {
  const result = run(text, path);
  assert.equal(result.text, text);
  assert.deepEqual(result.rewrites, []);
  assertFlags(result.flags, flags, text);
}

const CONFIG = { path: '/site/app-config.js' };

test('flags the obsolete hydration setting and asks for the units of zero-width PET presets', () => {
  stays('window.config = { disableConfirmationPrompts: true };', {
    ...CONFIG,
    flags: ['disableConfirmationPrompts has no effect'],
  });
  stays('{"PT":[{"window":"0","level":"7"},{"window":"5","level":"2.5"}]}', {
    path: '/site/customizations/presets.jsonc',
    flags: ['requiresSUV: true'],
  });
  stays("const preset = { description: 'SUV', level: 3, window: 0 };", {
    flags: ['voiRange'],
  });
  stays('const unrelated = { window: 0, level: 3 };');
});

// ---------------------------------------------------------------------------
// Modes
// ---------------------------------------------------------------------------

test('renamed ids change wherever they are a whole string', () => {
  changes(
    [
      "const handler = '@ohif/extension-default.sopClassHandlerModule.stack';",
      'const viewport = `@ohif/extension-measurement-tracking.viewportModule.cornerstone-tracked`;',
      'section(["modalityLoadBadge"]);',
      "const button = { uiType: 'ohif.modalityLoadBadge', evaluate: 'evaluate.modalityLoadBadge' };",
      "run('setVolumeRenderingQulaity', { viewportId, volumeQuality: 3 });",
    ].join('\n'),
    [
      "const handler = '@ohif/extension-default.sopClassHandlerModule.image';",
      'const viewport = `@ohif/extension-cornerstone.viewportModule.cornerstone`;',
      'section(["openedBadge"]);',
      "const button = { uiType: 'ohif.openedBadge', evaluate: 'evaluate.openedBadge' };",
      "run('setVolumeRenderingQuality', { viewportId, volumeQuality: 3 });",
    ].join('\n')
  );
});

test('renames leave comments, other extensions and longer strings alone', () => {
  stays(
    [
      "// '@ohif/extension-default.sopClassHandlerModule.stack' was the old id",
      "const own = '@acme/extension.sopClassHandlerModule.stack';",
      "const text = 'See modalityLoadBadge in the old docs';",
    ].join('\n')
  );
});

test('an id put together from parts is flagged', () => {
  stays('const id = `${defaultExtension}.sopClassHandlerModule.stack`;', {
    flags: ["names the 'stack' SOP class handler"],
  });
  stays('const id = `${segExtension}.viewportModule.dicom-seg`;', {
    flags: ['names a viewport that no longer exists'],
  });
});

test('layout entries of SEG, RTSTRUCT and parametric map viewports go, with their unused ids', () => {
  changes(
    `const dicomSeg = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
  viewport: '@ohif/extension-cornerstone-dicom-seg.viewportModule.dicom-seg',
};
const layout = {
  viewports: [
    { namespace: 'a', displaySetsToDisplay: ['b'] },
    {
      namespace: dicomSeg.viewport,
      displaySetsToDisplay: [dicomSeg.sopClassHandler],
    },
    {
      namespace: '@ohif/extension-cornerstone-dicom-pmap.viewportModule.dicom-pmap',
      displaySetsToDisplay: ['@ohif/extension-cornerstone-dicom-pmap.sopClassHandlerModule.dicom-pmap'],
    },
  ],
  sopClassHandlers: [dicomSeg.sopClassHandler],
};
`,
    `const dicomSeg = {
  sopClassHandler: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
};
const layout = {
  viewports: [
    { namespace: 'a', displaySetsToDisplay: ['b'] },
  ],
  sopClassHandlers: [dicomSeg.sopClassHandler],
};
`
  );
});

test('a layout entry that does more than show a finding is flagged, not removed', () => {
  const seg = '@ohif/extension-cornerstone-dicom-seg';
  stays(
    `const viewports = [
  {
    namespace: '${seg}.viewportModule.dicom-seg',
    displaySetsToDisplay: ['${seg}.sopClassHandlerModule.dicom-seg', '@acme/x.sopClassHandlerModule.map'],
  },
  { namespace: '${seg}.viewportModule.dicom-seg', displaySetsToDisplay: handlers },
  {
    namespace: '${seg}.viewportModule.dicom-seg',
    displaySetsToDisplay: ['${seg}.sopClassHandlerModule.dicom-seg'],
    count: countEntry(),
  },
];`,
    { flags: Array(3).fill('this entry does more than show its objects') }
  );
});

test('ids that other files or the modes of OHIF export resolve', () => {
  const { texts, flags } = run({
    'src/ids.ts': `export const seg = {
  viewport: '@ohif/extension-cornerstone-dicom-seg.viewportModule.dicom-seg',
  handler: '@ohif/extension-cornerstone-dicom-seg.sopClassHandlerModule.dicom-seg',
};`,
    'src/index.ts': `import { seg } from './ids';
import { dicomRT } from '@ohif/mode-basic';
import { tracked } from '@ohif/mode-longitudinal';
export const viewports = [
  { namespace: tracked.viewport, displaySetsToDisplay: [images] },
  { namespace: seg.viewport, displaySetsToDisplay: [seg.handler] },
  { namespace: dicomRT.viewport, displaySetsToDisplay: [dicomRT.sopClassHandler] },
];`,
  });
  assert.equal(
    texts['/plugin/src/index.ts'],
    `import { seg } from './ids';
import { dicomRT } from '@ohif/mode-basic';
import { tracked } from '@ohif/mode-longitudinal';
export const viewports = [
  { namespace: '@ohif/extension-cornerstone.viewportModule.cornerstone', displaySetsToDisplay: [images] },
];`
  );
  // An exported id may have readers that the codemod cannot see.
  assertFlags(flags, ['names a viewport that no longer exists'], 'src/ids.ts');
});

const SR_TOOL_GROUP = `function initSRToolGroup(extensionManager, toolGroupService) {
  const SRUtilityModule = extensionManager.getModuleEntry(
    '@ohif/extension-cornerstone-dicom-sr.utilityModule.tools'
  );
  if (!SRUtilityModule) {
    return;
  }
  const { toolNames } = SRUtilityModule.exports;
  const toolGroupId = 'SRToolGroup';
  toolGroupService.createToolGroupAndAddTools(toolGroupId, {
    enabled: [{ toolName: toolNames.DICOMSRDisplay }],
  });
}
`;

test('a function that only makes the SR tool group goes with its call', () => {
  changes(
    `function initDefaultToolGroup(toolGroupService, toolGroupId) {}

// The tools of a report.
${SR_TOOL_GROUP}
export default function init(extensionManager, toolGroupService) {
  initDefaultToolGroup(toolGroupService, 'default');
  initSRToolGroup(extensionManager, toolGroupService);
}
`,
    `function initDefaultToolGroup(toolGroupService, toolGroupId) {}

export default function init(extensionManager, toolGroupService) {
  initDefaultToolGroup(toolGroupService, 'default');
}
`
  );
});

test('an SR tool group function that does more, or that others may call, is flagged', () => {
  const flags = ["'SRToolGroup' was the tool group of the old SR viewport"];
  stays(`export ${SR_TOOL_GROUP}`, { flags });
  stays(`${SR_TOOL_GROUP}const groups = [initSRToolGroup];`, { flags });
  stays(`${SR_TOOL_GROUP}initSRToolGroup(getManager(), service);`, { flags });
  // Without this statement, `if` would hold the next one.
  stays(`${SR_TOOL_GROUP}if (isSr) initSRToolGroup(manager, service);\nstart();`, { flags });
  stays(
    `${SR_TOOL_GROUP.replace("  const toolGroupId = 'SRToolGroup';\n", "  registerMyTools();\n  const toolGroupId = 'SRToolGroup';\n")}initSRToolGroup(a, b);`,
    { flags }
  );
});

const lineColorMode = (sagittal, tools = "'@ohif/extension-cornerstone.utilityModule.tools'") => `
const colours = {
  'viewport-0': 'rgb(200, 0, 0)',
  'viewport-1': 'rgb(200, 200, 0)',
  'viewport-2': 'rgb(0, 200, 0)',
};
const colorsByOrientation = {
  axial: 'rgb(200, 0, 0)',
  sagittal: '${sagittal}',
  coronal: 'rgb(0, 200, 0)',
};
function init(extensionManager) {
  const utilityModule = extensionManager.getModuleEntry(${tools});
  const serviceManager = extensionManager._servicesManager;
  const { cornerstoneViewportService } = serviceManager.services;
  return {
    getReferenceLineColor: viewportId => {
      const viewportInfo = cornerstoneViewportService.getViewportInfo(viewportId);
      const viewportOptions = viewportInfo?.viewportOptions;
      if (viewportOptions) {
        return (
          colours[viewportOptions.id] ||
          colorsByOrientation[viewportOptions.orientation] ||
          '#0c0'
        );
      } else {
        console.warn('missing viewport?', viewportId);
        return '#0c0';
      }
    },
  };
}
`;

test('the SR tool group stays while another file of the package needs it', () => {
  const init = `${SR_TOOL_GROUP}initSRToolGroup(manager, service);\n`;
  const migrated = other => {
    const { texts, flags } = run({ 'src/init.ts': init, 'src/other.ts': other });
    return [texts['/plugin/src/init.ts'], flags.length];
  };
  // A group that does not exist is skipped in a list, and is an error in a call.
  assert.deepEqual(migrated("const button = { toolGroupIds: ['default', 'SRToolGroup'] };"), [
    '',
    0,
  ]);
  assert.deepEqual(migrated("toolGroupService.addToolsToToolGroup('SRToolGroup', tools);"), [
    init,
    2,
  ]);
  assert.deepEqual(migrated("const viewportOptions = { toolGroupId: 'SRToolGroup' };"), [init, 2]);
});

test("an unchanged copy of OHIF's getReferenceLineColor uses the one of the tools module", () => {
  changes(
    lineColorMode('rgb(200, 200, 0)'),
    `
function init(extensionManager) {
  const utilityModule = extensionManager.getModuleEntry('@ohif/extension-cornerstone.utilityModule.tools');
  return {
    getReferenceLineColor: utilityModule.exports.getReferenceLineColor,
  };
}
`
  );
});

test('a getReferenceLineColor with other colors, or no tools module, is flagged', () => {
  const flags = ['use getReferenceLineColor from the exports of'];
  stays(lineColorMode('rgb(1, 2, 3)'), { flags });
  stays(lineColorMode('rgb(200, 200, 0)', "'@acme/x.utilityModule.tools'"), { flags });
});

test('the listener for a command that never existed goes; other listeners stay', () => {
  changes(
    `const button = {
  listeners: {
    [EVENTS.VIEWPORT_NEW_IMAGE_SET]: { commandName: 'toggleImageSliceSync' },
  },
  evaluate: 'a',
};`,
    `const button = {
  evaluate: 'a',
};`
  );
  changes(
    `const listeners = {
  [EVENTS.A]: { commandName: 'mine' },
  [EVENTS.B]: { commandName: 'toggleImageSliceSync' },
};`,
    `const listeners = {
  [EVENTS.A]: { commandName: 'mine' },
};`
  );
  // The spread may have a listener for the same event, which this one replaced.
  stays("const listeners = { ...shared, [EVENTS.A]: { commandName: 'toggleImageSliceSync' } };", {
    flags: ["'toggleImageSliceSync' is not a command"],
  });
});

// ---------------------------------------------------------------------------
// Hanging protocols
// ---------------------------------------------------------------------------

test('stack and volume viewports become planar in viewport options', () => {
  changes(
    [
      "const a = { viewportOptions: { viewportType: 'stack', toolGroupId: 'default' } };",
      "const b = { viewportOptions: { viewportType: 'volume', orientation: 'sagittal' } };",
      "const c = { viewportOptions: { viewportType: 'STACK', orientation: 'acquisition' } };",
      "const mprViewportOptions = { viewportType: 'orthographic' };",
      'const d = { viewportOptions: { viewportType: Enums.ViewportType.ORTHOGRAPHIC } };',
      "const e: Options = { viewportType: 'volume' as const, allowUnmatchedView: true };",
    ].join('\n'),
    [
      "const a = { viewportOptions: { viewportType: 'planar', toolGroupId: 'default' } };",
      "const b = { viewportOptions: { viewportType: 'planar', orientation: 'sagittal' } };",
      "const c = { viewportOptions: { viewportType: 'planar', orientation: 'acquisition' } };",
      "const mprViewportOptions = { viewportType: 'planar' };",
      'const d = { viewportOptions: { viewportType: Enums.ViewportType.PLANAR } };',
      "const e: Options = { viewportType: 'planar' as const, allowUnmatchedView: true };",
    ].join('\n')
  );
});

test('other viewport types, and a viewportType outside viewport options, stay', () => {
  stays(
    [
      "const a = { viewportOptions: { viewportType: 'volume3d', orientation: 'coronal' } };",
      "const b = { viewportType: 'stack' };",
      "const c = { type: 'stack', viewportId };",
    ].join('\n')
  );
});

test("a stack pane with an orientation is a person's choice: 3.14 ignored it", () => {
  const flags = ["3.14 ignored the orientation of a 'stack' viewport"];
  stays("const a = { viewportOptions: { viewportType: 'stack', orientation: 'sagittal' } };", {
    flags,
  });
  stays("const a = { viewportOptions: { ...unknown, viewportType: 'stack' } };", { flags });
  stays(
    "const base = { orientation: 'axial' };\nconst a = { viewportOptions: { ...base, viewportType: 'stack' } };",
    { flags }
  );
  for (const text of [
    "const a = { viewportOptions: { viewportType: 'stack', [getKey()]: 'axial' } };",
    "const TYPE = 'stack';\nconst a = { viewportOptions: { viewportType: TYPE, orientation: 'axial' } };",
    "const a = { viewportOptions: isMpr ? { viewportType: 'stack', orientation: 'axial' } : {} };",
    // The orientation comes later, or where another object takes these options over.
    "const viewportOptions = { viewportType: 'stack' };\nviewportOptions.orientation = 'axial';",
    "const base = { toolGroupId: 'x', viewportType: 'stack' };\nconst a = { viewportOptions: { ...base, orientation: 'axial' } };",
  ]) {
    stays(text, { flags });
  }
  changes(
    "const base = { toolGroupId: 'x' };\nconst a = { viewportOptions: { ...base, viewportType: 'stack' } };",
    "const base = { toolGroupId: 'x' };\nconst a = { viewportOptions: { ...base, viewportType: 'planar' } };"
  );
});

test('code that tells stack panes from volume panes is flagged', () => {
  stays(
    [
      "const a = { viewportOptions: { viewportType: mpr ? 'volume' : 'stack' } };",
      "if (state.viewportOptions.viewportType === 'stack') {}",
      "switch (viewportType) { case 'volume': break; case 'volume3d': break; }",
      "['stack', 'volume'].includes(options.viewportType);",
      "if (viewportType === 'volume3d') {}",
    ].join('\n'),
    {
      flags: [
        'chooses between',
        'compares viewportType',
        'compares viewportType',
        'compares viewportType',
      ],
    }
  );
});

test('hydrateseg sync groups go, inline, by constant and by import', () => {
  const { texts, flags } = run({
    'src/sync.ts': `export const VOI = { type: 'voi', id: 'ct' };
export const HYDRATE = { type: 'hydrateseg', id: 'sameFORId' };`,
    'src/protocol.ts': `import { HYDRATE, VOI } from './sync';

/** Shares the segmentations. */
const LOCAL = { type: 'hydrateseg' };

export const viewports = [
  { viewportOptions: { toolGroupId: 'mpr', syncGroups: [VOI, HYDRATE] } },
  { viewportOptions: { toolGroupId: 'mpr', syncGroups: [LOCAL] } },
  { viewportOptions: { ...shared, syncGroups: [{ type: 'hydrateSeg' }] } },
  { viewportOptions: { syncGroups: ['hydrateseg', 'voi'] } },
];`,
  });
  assert.equal(
    texts['/plugin/src/protocol.ts'],
    `import { VOI } from './sync';

export const viewports = [
  { viewportOptions: { toolGroupId: 'mpr', syncGroups: [VOI] } },
  { viewportOptions: { toolGroupId: 'mpr' } },
  { viewportOptions: { ...shared, syncGroups: [] } },
  { viewportOptions: { syncGroups: ['voi'] } },
];`
  );
  assertFlags(flags, ["'hydrateseg' is not a synchronizer type any more"], 'src/sync.ts');
});

test('an import goes with its last use when the other file only declares', () => {
  const protocol = `import { HYDRATE } from './sync';

export const options = { viewportOptions: { toolGroupId: 'mpr', syncGroups: [HYDRATE] } };`;
  const migrated = sync =>
    run({ 'src/sync.ts': sync, 'src/protocol.ts': protocol }).texts['/plugin/src/protocol.ts'];
  const options = "export const options = { viewportOptions: { toolGroupId: 'mpr' } };";
  const sync = "export const HYDRATE = { type: 'hydrateseg' };";
  assert.equal(migrated(sync), options);
  // This import also runs the file.
  const kept = `import { HYDRATE } from './sync';\n\n${options}`;
  assert.equal(migrated(`${sync}\nregisterSync(HYDRATE);`), kept);
  assert.equal(migrated(`import './register';\n${sync}`), kept);
});

test("'stackImage' was a second name of the 'imageSlice' synchronizer", () => {
  changes(
    "syncGroupService.addViewportToSyncGroup(id, engineId, { type: 'stackImage', id: 'scroll' });",
    "syncGroupService.addViewportToSyncGroup(id, engineId, { type: 'imageSlice', id: 'scroll' });"
  );
});

test('imageLoadStrategy goes from a protocol with its line, and is flagged elsewhere', () => {
  changes(
    `const protocol = {
  id: 'a',
  imageLoadStrategy: 'interleaveCenter', // "default", "interleaveCenter"
  stages: [],
};`,
    `const protocol = {
  id: 'a',
  stages: [],
};`
  );
  stays("const options = { imageLoadStrategy: 'nth' };\nprotocol.imageLoadStrategy = 'nth';", {
    flags: ['imageLoadStrategy is gone', 'imageLoadStrategy is gone'],
  });
});

test('the opacity of a colormap moves to where Cornerstone 6 reads it', () => {
  changes(
    [
      'const RAMP = [{ value: 0, opacity: 0 }];',
      "const a = { id: 'pt', options: { colormap: { name: 'hsv', opacity: RAMP } } };",
      "const b = { options: { colormap: { name: 'hsv', opacity: 0.4 }, voi } };",
      'const c = { options: { colormap: { opacity: 0.4 } } };',
      "commandsManager.run('setViewportColormap', { colormap: { name: 'hsv', opacity: 0.4 } });",
    ].join('\n'),
    [
      'const RAMP = [{ value: 0, opacity: 0 }];',
      "const a = { id: 'pt', options: { colormap: { name: 'hsv', opacityMapping: RAMP } } };",
      "const b = { options: { colormap: { name: 'hsv' }, opacity: 0.4, voi } };",
      'const c = { options: { opacity: 0.4 } };',
      "commandsManager.run('setViewportColormap', { colormap: { name: 'hsv' }, opacity: 0.4 });",
    ].join('\n')
  );
});

test('a colormap opacity that needs a look is flagged', () => {
  for (const text of [
    "const a = { options: { colormap: { name: 'hsv', opacity: getRamp() } } };",
    "const a = { options: { colormap: { name: 'hsv', opacity: 0.4 }, opacity: 0.2 } };",
    'const a = { options: { colormap: { opacity: 0.4, ...custom } } };',
    'const a = { options: { colormap: { opacity: 0.4, opacity: 0.2 } } };',
    "const a = { options: { colormap: { name: 'hsv', opacity: 0.4 }, ...custom } };",
    "const a = { options: { colormap: isPt ? { name: 'hsv', opacity: 0.4 } : gray } };",
    "const a = { options: merge(shared, { colormap: { name: 'hsv', opacity: 0.4 } }) };",
    "const colormap = { name: 'hsv', opacity: 0.4 };\nconst a = { options: { colormap } };",
    // The other object would get this opacity with its own colormap.
    "const options = { colormap: { name: 'hsv', opacity: 0.4 } };\nconst a = { layer: { ...options, colormap: gray } };",
  ]) {
    stays(text, { flags: ['colormap.opacity is ignored now'] });
  }
});

test("the appearance that code gives a viewport is Cornerstone's", () => {
  stays(
    [
      "viewport.setProperties({ colormap: { name: 'hsv', opacity: 0.4 } });",
      'commandsManager.run({',
      "  commandOptions: { onReady: () => viewport.setProperties({ colormap: { name: 'hsv', opacity: 0.4 } }) },",
      '});',
    ].join('\n')
  );
});

// ---------------------------------------------------------------------------
// Site configuration
// ---------------------------------------------------------------------------

test('the settings that stop the viewer are replaced', () => {
  const cases = [
    ['strictZSpacingForVolumeViewport: false', 'strictSliceSpacing: false'],
    ["'strictZSpacingForVolumeViewport': true", "'strictSliceSpacing': true"],
    ['useCPURendering: true', "renderBackend: 'cpu'"],
    ['"useCPURendering": true', '"renderBackend": "cpu"'],
    ['useCPURendering: /* tablets */ true', "renderBackend: /* tablets */ 'cpu'"],
    ['useCPURendering: isTablet()', "renderBackend: isTablet() ? 'cpu' : 'auto'"],
    ['useCPURendering: a ? b : c', "renderBackend: (a ? b : c) ? 'cpu' : 'auto'"],
    ['useCPURendering: (log(), isTablet())', "renderBackend: (log(), isTablet()) ? 'cpu' : 'auto'"],
    ["genericViewports: { viewportRendering: 'webgl' }", "renderBackend: 'gpu'"],
    ["genericViewports: { enabled: true, viewportRendering: ' CPU ' }", "renderBackend: 'cpu'"],
  ];
  for (const [before, after] of cases) {
    changes(
      `window.config = { a: 1, ${before}, b: 2 };`,
      `window.config = { a: 1, ${after}, b: 2 };`,
      CONFIG
    );
  }
});

test("the renderer that 3.14 took by default needs no setting, and 'cpu' or 'webgl' rendering won", () => {
  changes(
    `window.config = {
  useCPURendering: false,
  genericViewports: { enabled: false },
  useGenericViewport: true,
  showStudyList: true,
};`,
    `window.config = {
  showStudyList: true,
};`,
    CONFIG
  );
  changes(
    `window.config = {
  useCPURendering: true,
  genericViewports: { viewportRendering: 'webgl' },
};`,
    `window.config = {
  renderBackend: 'gpu',
};`,
    CONFIG
  );
});

test('the config is found in a function, a spread, Object.assign, a type and an assignment', () => {
  changes(
    [
      'const base = { useCPURendering: true, routerBasename: null };',
      'window.config = ({ servicesManager }) => {',
      '  return { ...base, showStudyList: true };',
      '};',
      'Object.assign(window.config, { strictZSpacingForVolumeViewport: true });',
      'window.config.useCPURendering = process.env.CPU;',
      'window.config.strictZSpacingForVolumeViewport = false;',
    ].join('\n'),
    [
      "const base = { renderBackend: 'cpu', routerBasename: null };",
      'window.config = ({ servicesManager }) => {',
      '  return { ...base, showStudyList: true };',
      '};',
      'Object.assign(window.config, { strictSliceSpacing: true });',
      "window.config.renderBackend = process.env.CPU ? 'cpu' : 'auto';",
      'window.config.strictSliceSpacing = false;',
    ].join('\n'),
    CONFIG
  );
  changes(
    'const config: AppTypes.Config = { useCPURendering: true };',
    "const config: AppTypes.Config = { renderBackend: 'cpu' };"
  );
});

test('settings that need a choice are flagged and stay', () => {
  stays(
    `window.config = {
  useCPURendering: true,
  genericViewports: { viewportRendering: { default: 'webgl', orthographic: 'cpu' } },
};`,
    { ...CONFIG, flags: ['useCPURendering stops the viewer', 'genericViewports stops the viewer'] }
  );
  stays("window.config = { renderBackend: 'gpu', useCPURendering: true };", {
    ...CONFIG,
    flags: ['useCPURendering stops the viewer'],
  });
  stays("window.config = { strictZSpacingForVolumeViewport: 'yes' };", {
    ...CONFIG,
    flags: ['strictZSpacingForVolumeViewport stops the viewer'],
  });
  // A backend that the site registers itself.
  stays("window.config = { genericViewports: { viewportRendering: 'webgpu' } };", {
    ...CONFIG,
    flags: ['genericViewports stops the viewer'],
  });
  stays('window.config.genericViewports = {};\nconst settings = { useCPURendering: true };', {
    ...CONFIG,
    flags: ['genericViewports stops the viewer', 'useCPURendering stops the viewer'],
  });
  stays('if (appConfig.useCPURendering) {}', { flags: ['is no longer a setting'] });
});

test('settings that only running the code can tell are flagged and stay', () => {
  const cpu = 'useCPURendering stops the viewer';
  const generic = 'genericViewports stops the viewer';
  for (const [text, ...flags] of [
    ['window.config = { ...shared, useCPURendering: false };', cpu],
    ['window.config = { useCPURendering: false, [getKey()]: true };', cpu],
    ['window.config = { useCPURendering: false, useCPURendering: true };', cpu],
    ['const saved = (window.config.useCPURendering = true);', cpu],
    // genericViewports won over useCPURendering, wherever each of them was.
    [
      "window.config = { genericViewports: { viewportRendering: 'webgl' } };\nwindow.config.useCPURendering = true;",
      generic,
      cpu,
    ],
    [
      "const base = { genericViewports: { viewportRendering: 'webgl' } };\nwindow.config = { ...base, useCPURendering: true };",
      generic,
      cpu,
    ],
  ]) {
    stays(text, { ...CONFIG, flags });
  }
});

test("Cornerstone's own configuration is left to its codemods", () => {
  stays('init({ rendering: { useCPURendering: true, strictZSpacingForVolumeViewport: true } });');
});

test('the switch that turned the split rules on goes', () => {
  changes(
    `window.config = {
  customizationService: [
    '@ohif/extension-default.customizationModule.metadataDisplaySet',
    '@acme/extension.customizationModule.rules',
  ],
};`,
    `window.config = {
  customizationService: [
    '@acme/extension.customizationModule.rules',
  ],
};`,
    CONFIG
  );
});

test('JSON stays JSON', () => {
  const path = '/site/customizations/a.jsonc';
  for (const [before, after] of [
    [
      '{"dataSources":[],"useCPURendering":true,"strictZSpacingForVolumeViewport":true}',
      '{"dataSources":[],"renderBackend":"cpu","strictSliceSpacing":true}',
    ],
    [
      '{"showStudyList":true,"useCPURendering":true,"genericViewports":{"viewportRendering":"webgl"}}',
      '{"showStudyList":true,"renderBackend":"gpu"}',
    ],
    [
      '{"options":{"colormap":{"name":"PT","opacity":0.7},"voi":{}}}',
      '{"options":{"colormap":{"name":"PT"}, "opacity":0.7,"voi":{}}}',
    ],
    [
      '{"stages":[{"viewportOptions":{"syncGroups":["voi","hydrateseg"]}}],"imageLoadStrategy":"nth"}',
      '{"stages":[{"viewportOptions":{"syncGroups":["voi"]}}]}',
    ],
  ]) {
    changes(before, after, { path });
    JSON.parse(after);
  }
  stays('{"dataSources":[],"useCPURendering":"yes"}', {
    path,
    flags: ['useCPURendering stops the viewer'],
  });
  stays('{"dataSources":[],"useCPURendering":isTablet()}', { path, flags: ['holds data'] });
});

test('a JSONC customization is read, and gets no trailing comma', () => {
  changes(
    `// A protocol.
{
  "requires": ["split/enableNewSplit"],
  "global": {
    "hangingProtocols.@acme/a": {
      "stages": [
        {
          "viewports": [
            {
              "viewportOptions": {
                "viewportType": "volume", // MPR
                "syncGroups": [{ "type": "hydrateseg" }]
              }
            }
          ]
        }
      ]
    }
  }
}
`,
    `// A protocol.
{
  "global": {
    "hangingProtocols.@acme/a": {
      "stages": [
        {
          "viewports": [
            {
              "viewportOptions": {
                "viewportType": "planar" // MPR
              }
            }
          ]
        }
      ]
    }
  }
}
`,
    { path: '/site/customizations/a.jsonc' }
  );
});

// ---------------------------------------------------------------------------
// Services
// ---------------------------------------------------------------------------

test('setDisplaySetMetadataInvalidated says what changed', () => {
  changes(
    [
      'displaySetService.setDisplaySetMetadataInvalidated(id);',
      'services.displaySetService.setDisplaySetMetadataInvalidated(id, false);',
      'this._displaySetService?.setDisplaySetMetadataInvalidated((log(), id));',
      'const { displaySetService: sets } = servicesManager.services;',
      'sets.setDisplaySetMetadataInvalidated(id, true);',
    ].join('\n'),
    [
      "displaySetService.notifyDisplaySetUpdated(id, 'reload');",
      "services.displaySetService.notifyDisplaySetUpdated(id, 'metadata');",
      "this._displaySetService?.notifyDisplaySetUpdated((log(), id), 'reload');",
      'const { displaySetService: sets } = servicesManager.services;',
      "sets.notifyDisplaySetUpdated(id, 'reload');",
    ].join('\n')
  );
  const { rewrites } = run('displaySetService.setDisplaySetMetadataInvalidated(id);');
  assert.match(rewrites[0].message, /Check: 'reload' reads the source again/);
  const flags = ['is notifyDisplaySetUpdated(id, change) now'];
  stays('service.setDisplaySetMetadataInvalidated(id);', { flags });
  // Undefined meant true, so `isNew ? … : …` would not say the same.
  stays('displaySetService.setDisplaySetMetadataInvalidated(id, isNew);', { flags });
});

test('the invalidation event changes only for a listener that reads just the id', () => {
  const subscribe = listener =>
    `sets.subscribe(sets.EVENTS.DISPLAY_SET_SERIES_METADATA_INVALIDATED, ${listener});`;
  const updated = listener => `sets.subscribe(sets.EVENTS.DISPLAY_SET_UPDATED, ${listener});`;
  for (const listener of [
    '() => refresh()',
    '({ displaySetInstanceUID }) => refresh(displaySetInstanceUID)',
    'function (event) { refresh(event.displaySetInstanceUID); }',
  ]) {
    changes(subscribe(listener), updated(listener));
  }
  for (const listener of [
    'refresh',
    '({ displaySetInstanceUID, invalidateData }) => refresh(invalidateData)',
    'event => refresh(event)',
  ]) {
    stays(subscribe(listener), { flags: ['is DISPLAY_SET_UPDATED now'] });
  }
});

test('segment navigation keeps its arguments, in the order they are evaluated', () => {
  const cases = [
    ['jumpToSegmentCenter(id, index)', 'jumpToSegment(id, index)'],
    ['jumpToSegmentCenter(id, index, viewportId)', 'jumpToSegment(id, index, { viewportId })'],
    ['jumpToSegmentNext(id, index, undefined, -1)', 'jumpToSegment(id, index, { direction: -1 })'],
    [
      'jumpToSegmentCenter(id, index, viewportId, take(), take(), duration)',
      'jumpToSegment(id, index, { viewportId, highlight: { opacity: take(), enabled: take(), durationMs: duration } })',
    ],
    [
      'jumpToSegmentNext(id, index, pane, direction, 0.5, true, 750, false, Easing.LINEAR)',
      'jumpToSegment(id, index, { viewportId: pane, direction, highlight: { opacity: 0.5, enabled: true, durationMs: 750, easing: Easing.LINEAR } })',
    ],
    [
      'jumpToSegmentCenter(id, index, (getViewport(), getActive()), take(), take())',
      'jumpToSegment(id, index, { viewportId: (getViewport(), getActive()), highlight: { opacity: take(), enabled: take() } })',
    ],
    [
      'jumpToSegmentCenter(\n  id,\n  index,\n  viewportId\n)',
      'jumpToSegment(\n  id,\n  index,\n  { viewportId }\n)',
    ],
  ];
  for (const [before, after] of cases) {
    changes(`segmentationService.${before};`, `segmentationService.${after};`);
  }
});

test('segment navigation is left alone when an argument would be lost', () => {
  for (const call of [
    // One argument more than the method had.
    'jumpToSegmentNext(id, index, pane, direction, take(), enabled, duration, false, ease, extra())',
    'jumpToSegmentCenter(...args)',
    'jumpToSegmentCenter(id, index, /* the active pane */ viewportId)',
    'jumpToSegmentCenter(id, index, viewportId, 0.9, true, 750, hideOthers)',
    'jumpToSegmentCenter(id, index, viewportId, 0.9, true, 750, false, easing, center)',
  ]) {
    stays(`segmentationService.${call};`, { flags: ['is segmentationService.jumpToSegment('] });
  }
});

test('clearSegmentationRepresentations had one argument', () => {
  changes(
    'segmentationService.clearSegmentationRepresentations(viewportId);',
    'segmentationService.removeRepresentationsFromViewport(viewportId);'
  );
  stays('segmentationService.clearSegmentationRepresentations(viewportId, options);', {
    flags: ['Use removeRepresentationsFromViewport(viewportId)'],
  });
});

test('tool configurations move to the native group and still replace the old one', () => {
  changes(
    `const config = toolGroupService.getToolConfiguration(groupId, name);
toolGroupService.setToolConfiguration(
  groupId,
  name,
  { ...config, a: 1 }
);`,
    `const config = toolGroupService.getToolGroup(groupId)?.getToolConfiguration(name);
toolGroupService.getToolGroup(groupId).setToolConfiguration(
  name,
  { ...config, a: 1 },
  true
);`
  );
  changes(
    'toolGroupService.setToolConfiguration(first(), second(), (log(), third()));',
    'toolGroupService.getToolGroup(first()).setToolConfiguration(second(), (log(), third()), true);'
  );
  // The native group has a method of the same name.
  stays('toolGroup.getToolConfiguration(name);\ntoolGroup.setToolConfiguration(name, config);');
});

test('code that writes to the configuration it got is flagged: that is a copy now', () => {
  for (const code of [
    'const config = toolGroupService.getToolConfiguration(g, t);\nconfig.a = 1;',
    'const config = toolGroupService.getToolConfiguration(g, t);\nObject.assign(config, more);',
    'toolGroupService.getToolConfiguration(g, t).a.b = 1;',
    'delete toolGroupService.getToolConfiguration(g, t).a;',
    'const config = toolGroupService.getToolConfiguration(g, t);\n(config as any).a = 1;',
  ]) {
    stays(code, { flags: ['which returns a copy'] });
  }
});

test('timePointScope changes in the options of a new segmentation', () => {
  changes(
    [
      "segmentationService.createLabelmapForDisplaySet(displaySet, { timePointScope: 'each' });",
      "commandsManager.runCommand('createLabelmapForViewport', { viewportId, options: { timePointScope } });",
      "const button = { commandOptions: { options: { timePointScope: 'all' } } };",
    ].join('\n'),
    [
      "segmentationService.createLabelmapForDisplaySet(displaySet, { dimensionGroupScope: 'each' });",
      "commandsManager.runCommand('createLabelmapForViewport', { viewportId, options: { dimensionGroupScope: timePointScope } });",
      "const button = { commandOptions: { options: { dimensionGroupScope: 'all' } } };",
    ].join('\n')
  );
  const flags = ['is dimensionGroupScope now'];
  stays("const state = { timePointScope: 'all' };", { flags });
  stays("run('a', { timePointScope: 'all', dimensionGroupScope: 'each' });", { flags });
});

// ---------------------------------------------------------------------------
// Code that runs
// ---------------------------------------------------------------------------

test('no edit drops code that runs: the site stays and is flagged', () => {
  for (const [text, flag] of [
    [
      'window.config = { useGenericViewport: trackEvent() };',
      'useGenericViewport does nothing now',
    ],
    [
      "window.config = { genericViewports: { enabled: log(), viewportRendering: 'webgl' } };",
      'genericViewports stops the viewer',
    ],
    ["const syncGroups = [{ type: 'hydrateseg', options: doSomething() }];", "'hydrateseg' is not"],
    ["const syncGroups = [, 'hydrateseg'];", "'hydrateseg' is not"],
    ['const protocol = { stages: [], imageLoadStrategy: pick() };', 'imageLoadStrategy is gone'],
    ['const protocol = { stages: [], imageLoadStrategy: (count += 1) };', 'imageLoadStrategy is'],
    ['const protocol = { stages: [], imageLoadStrategy: new Strategy() };', 'imageLoadStrategy is'],
    ['const protocol = { stages: [], imageLoadStrategy: css`a` };', 'imageLoadStrategy is gone'],
    [
      "const listeners = { [getEvent()]: { commandName: 'toggleImageSliceSync' } };",
      "'toggleImageSliceSync' is not a command",
    ],
  ]) {
    stays(text, { flags: [flag] });
  }
  // A constant that ran something stays when its last use goes.
  changes(
    "const HYDRATE = { type: 'hydrateseg', id: makeId() };\nconst syncGroups = [VOI, HYDRATE];",
    "const HYDRATE = { type: 'hydrateseg', id: makeId() };\nconst syncGroups = [VOI];",
    { flags: ["'hydrateseg' is not"] }
  );
});

// ---------------------------------------------------------------------------
// Flags
// ---------------------------------------------------------------------------

test('removed names are flagged as members, props, imports, globals and types', () => {
  stays(
    [
      "import { useViewportGridStore, getEnabledElement } from '@ohif/extension-cornerstone';",
      'cornerstoneViewportService?.setViewportData(id, data);',
      'const { cornerstoneCacheService } = servicesManager.services;',
      'const view = <Viewport onElementEnabled={onEnabled} />;',
      'getViewportAdapter(viewport);',
      'let options: AppTypes.PublicViewportOptions;',
      "getCustomization('viewportNotification.hydrateSEGMessage');",
      'grid.viewportGridService.set(state);',
      'HangingProtocolService.EVENTS.NEW_LAYOUT;',
      'segDisplaySet.isHydrated;',
      'const { ImageSet } = classes;',
      "toolGroupService.addToolsToToolGroup('default', tools, configs);",
    ].join('\n'),
    {
      path: '/plugin/src/view.tsx',
      flags: [
        'useViewportGridStore is gone',
        'getEnabledElement is gone from the Cornerstone extension',
        'setViewportData mounts a viewport by hand',
        'cornerstoneCacheService is gone',
        'onElementEnabled belongs to the old readiness calls',
        'getViewportAdapter belongs to the removed viewport adapters',
        'PublicViewportOptions belongs to the removed viewport adapters',
        'belongs to the removed hydration step',
        'set is gone from the viewport grid',
        'NEW_LAYOUT is gone',
        'isHydrated is gone',
        'ImageSet is gone',
        'takes no third argument',
      ],
    }
  );
});

test('a removed name is reported with its replacement', () => {
  for (const [code, replacement] of [
    ['cornerstoneViewportService.getViewportInfo(id);', 'viewportGridService.get(viewportId)'],
    ['cornerstoneViewportService?.setViewportData(id, data);', 'viewportGridService.open('],
    ['viewportGridService.setDisplaySetsForViewports(updated);', '{ view, layers, display }'],
    ['grid.getActiveViewportOptionByKey("toolGroupId");', 'getViewportState'],
    ['segDisplaySet.isHydrated;', '?.opened'],
    ['hangingProtocolService.getMissingViewport(id, 0, {});', 'resizeLayout({ numRows, numCols })'],
    ['const { cornerstoneCacheService } = services;', 'displaySetService'],
    ['const adapter = getViewportAdapter(viewport);', 'getCornerstoneViewport'],
    ['const cache = service.getDisplaySetCache();', 'getActiveDisplaySets'],
    ['const { onElementEnabled } = props;', 'onViewportReady'],
    ['viewportGridService.setViewportIsReady(id, true);', 'onViewportReady'],
    ['useToggleOneUpViewportGridStore.getState();', 'toggleOneUp'],
    ['measurementService.addRawMeasurement(source, data);', 'annotation'],
    ['if (service.getIsMeasurementDeletedIndividually()) {}', 'hasUnsavedChanges()'],
    ['const { setIsMeasurementDeletedIndividually } = service;', 'hasUnsavedChanges()'],
    ['segmentationService.addOrUpdateSegmentation(data);', 'createLabelmapForDisplaySet'],
    ["getCustomization('viewportNotification.hydrateSEGMessage');", 'read-only'],
    ["getCustomization('measurement.promptHydrateStructuredReport');", 'read-only'],
    ["run('hydrateRTSDisplaySet', { displaySet, viewportId });", 'loadOpened command'],
    ["const id = '@ohif/seg';", 'hanging protocol'],
    ['const tools = [{ toolName: SRToolNames.SRLength }];', 'the normal tools of its viewport'],
    ['const toolGroupAdditions = { SRToolGroup: [tools] };', 'these tools are not added'],
    ["import 'split/enableNewSplit';", 'the split rules always make the display sets'],
  ]) {
    stays(code, { flags: [replacement] });
  }
  stays(
    [
      "const sr = '@ohif/extension-cornerstone-dicom-sr.viewportModule.dicom-sr';",
      "const { toolNames } = getModuleEntry('@ohif/extension-cornerstone-dicom-sr.utilityModule.tools').exports;",
      'const tools = [{ toolName: toolNames.DICOMSRDisplay }];',
      'getViewportState(id);',
      'segmentationService.jumpToSegment(id, index);',
      'props.onViewportReady?.();',
    ].join('\n')
  );
});

test('only annotation calls are told to record an undo step', () => {
  const { flags } = run("commandsManager.run('triggerCreateAnnotationMemo', { annotation });");
  assert.equal(flags.length, 1);
  assert.match(flags[0].message, /recordHistory: true to an annotation call/);
  assert.match(flags[0].message, /segment or contour edit .* takes no such option/);
});

test('addMapping is flagged for the arguments of 3.14, and only on the measurement service', () => {
  for (const code of [
    "measurementService.addMapping(source, 'Length', [{ points: 2 }], () => null, toMeasurement);",
    "MeasurementService.addMapping(source, 'Length', criteria, toAnnotation, toMeasurement);",
    "services.measurementService?.addMapping(source, 'Length', ...mapping);",
    "const { measurementService: service } = services;\nservice.addMapping(source, 'Length', a, b, c);",
  ]) {
    stays(code, { flags: ['addMapping takes (source, toolName, toMeasurement) now'] });
  }
  stays(
    [
      "measurementService.addMapping(source, 'Length', toMeasurement);",
      "keyboard.addMapping(source, 'Length', criteria, toAnnotation, toMeasurement);",
      'this.addMapping(a, b, c, d, e);',
      'addMapping(a, b, c, d, e);',
      'expect(measurementService.addMapping).toHaveBeenCalledWith(a, b, c, d, e);',
    ].join('\n')
  );
});

test("names of the plugin itself, of Cornerstone and of other objects aren't flagged", () => {
  stays(
    [
      "import { getEnabledElement } from '@cornerstonejs/core';",
      "import * as helpers from './helpers';",
      'type PublicViewportOptions = { a: number };',
      'interface CornerstoneCacheService {}',
      'const options: PublicViewportOptions = { a: 1 };',
      'const api = { getViewportInfo: () => 1 };',
      'api.getViewportInfo();',
      'helpers.getViewportInfo();',
      'class Own { getViewportInfo() {} read() { return this.getViewportInfo(); } }',
      'const own = { getIsMeasurementDeletedIndividually: () => true };',
      'own.getIsMeasurementDeletedIndividually();',
      'function getViewportAdapter() {}',
      'getViewportAdapter();',
      'annotationState.getAnnotation(uid);',
      'engine.enableViewport(input);',
      'new Map().set(1, 2);',
      'const [isHydrated] = useState(false);',
      '// getViewportInfo, setDisplaySetsForViewport and onElementEnabled',
    ].join('\n')
  );
});

test('a command that the plugin defines itself is its own', () => {
  const { flags } = run({
    'src/commandsModule.ts':
      'export default () => ({ definitions: { hydrateStructuredReport: { commandFn: load } } });',
    'src/panel.ts': "run('hydrateStructuredReport');\nrun('hydrateSecondaryDisplaySet');",
  });
  assertFlags(flags, ["'hydrateSecondaryDisplaySet' belongs to the removed hydration"], 'panel');
});

test('a package whose viewport never reports ready is flagged once per viewport', () => {
  const index = "export default { getViewportModule: () => [{ name: 'a', component: View }] };";
  assertFlags(run({ 'src/index.ts': index }).flags, ['never calls onViewportReady'], index);
  for (const view of [
    'export const View = ({ onViewportReady }) => { onViewportReady(); };',
    'export const View = props => <OHIFCornerstoneViewport {...props} />;',
  ]) {
    assert.deepEqual(run({ 'src/index.ts': index, 'src/View.jsx': view }).flags, []);
  }
});

test('a file that does not parse is reported and the others still change', () => {
  const { texts, flags } = run({
    'src/broken.ts': 'const viewportType = {;',
    'src/fine.ts': "const id = 'ohif.modalityLoadBadge';",
  });
  assert.equal(texts['/plugin/src/fine.ts'], "const id = 'ohif.openedBadge';");
  assertFlags(flags, ['could not be read'], 'broken');
});

test('edits keep Windows line endings, and lines point at the file before and after', () => {
  const { text, flags } = run(
    [
      'const protocol = {',
      "  imageLoadStrategy: 'nth',",
      '  stages: [],',
      '};',
      'viewportGridService.getNumViewportPanes();',
    ].join('\r\n')
  );
  assert.equal(
    text,
    [
      'const protocol = {',
      '  stages: [],',
      '};',
      'viewportGridService.getNumViewportPanes();',
    ].join('\r\n')
  );
  assert.deepEqual([flags[0].line, flags[0].newLine], [5, 4]);
});
