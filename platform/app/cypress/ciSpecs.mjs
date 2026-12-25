// Prints the Cypress spec files for a CI container, separated by commas.
//
//   node cypress/ciSpecs.mjs                   Every spec file with code in it.
//   node cypress/ciSpecs.mjs <index> <total>   The share of one of <total> containers.
//
// `cypress run --parallel` shares the spec files only with the record key. A pull
// request from a fork has no key, so there every container would run every file.
//
// Each container works out the shares for itself, from the files alone. All of them
// get the same answer, and each file is in exactly one share.

import { parseSync } from '@babel/core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Seconds of each file on CircleCI, class `large`. They only balance the shares: a file
// that is missing here still runs, and counts as DEFAULT_SECONDS.
const SECONDS = {
  'MultiStudy.spec.js': 8,
  'OHIFPdfDisplay.spec.js': 5,
  'OHIFVideoDisplay.spec.js': 7,
  'customization/HangingProtocol.spec.js': 19,
  'customization/OHIFDoubleClick.spec.js': 12,
  'measurement-tracking/OHIFContextMenuCustomization.spec.js': 10,
  'measurement-tracking/OHIFCornerstoneHotkeys.spec.js': 18,
  'measurement-tracking/OHIFCornerstoneToolbar.spec.js': 27,
  'measurement-tracking/OHIFGeneralViewer.spec.js': 10,
  'measurement-tracking/OHIFMeasurementPanel.spec.js': 22,
  'measurement-tracking/OHIFStudyBrowser.spec.js': 16,
};
const DEFAULT_SECONDS = 15;
// The start of the browser for each file.
const START_SECONDS = 3;

const SPEC_DIR = 'cypress/integration';
const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A file that holds only comments has no test, and Cypress takes 5 seconds to find that out. */
function hasCode(file) {
  const source = fs.readFileSync(path.join(APP_DIR, SPEC_DIR, file), 'utf8');
  const { program } = parseSync(source, {
    babelrc: false,
    configFile: false,
    filename: file,
    parserOpts: { plugins: ['typescript'] },
  });
  return program.body.length > 0;
}

function shareOut(files, total) {
  const cost = file => (SECONDS[file] ?? DEFAULT_SECONDS) + START_SECONDS;
  const shares = Array.from({ length: total }, () => ({ files: [], seconds: 0 }));
  // The longest file first, each to the share with the least work so far.
  for (const file of [...files].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const share = shares.reduce((least, next) => (next.seconds < least.seconds ? next : least));
    share.files.push(file);
    share.seconds += cost(file);
  }
  return shares;
}

const [index = 0, total = 1] = process.argv.slice(2).map(Number);
if (!Number.isInteger(index) || !Number.isInteger(total) || index < 0 || index >= total) {
  throw new Error('Usage: node cypress/ciSpecs.mjs [<index> <total>], with 0 <= index < total');
}

const files = fs
  .readdirSync(path.join(APP_DIR, SPEC_DIR), { recursive: true })
  .map(file => file.split(path.sep).join('/'))
  .filter(file => /\.spec\.[jt]s$/.test(file))
  .sort();
const withCode = files.filter(hasCode);
const share = shareOut(withCode, total)[index];

// An empty list would make Cypress run every file.
if (!share.files.length) {
  throw new Error(`No spec file is left for container ${index} of ${total}: use fewer containers`);
}

console.error(
  `Container ${index + 1} of ${total}: ${share.files.length} of ${withCode.length} spec files, about ${share.seconds} s. ` +
    `Files without code: ${files.filter(file => !withCode.includes(file)).join(', ') || 'none'}.`
);
console.log(share.files.map(file => `${SPEC_DIR}/${file}`).join(','));
