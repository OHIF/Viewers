import path from 'path';
import loglevel from 'loglevel';
import { ohifLog, coreLog, hpLog, rootLog } from './logging';
import log from './log.js';

describe('OHIF logging', () => {
  afterEach(() => {
    rootLog.setLevel('warn', false);
    rootLog.rebuild();
  });

  it('uses the loglevel instance of dcmjs and of the app', () => {
    const dcmjsDir = path.dirname(require.resolve('@dcmjs-org/core/package.json'));
    const dcmjsLoglevel = require(require.resolve('loglevel', { paths: [dcmjsDir] }));
    expect(rootLog).toBe(dcmjsLoglevel);
    expect(rootLog).toBe(loglevel);
  });

  it('defaults to warn, and a root level change reaches the OHIF and dcmjs loggers', () => {
    const dcmjsLog = loglevel.getLogger('validation.dcmjs');
    for (const logger of [ohifLog, coreLog, hpLog, dcmjsLog]) {
      expect(logger.getLevel()).toBe(loglevel.levels.WARN);
    }
    rootLog.setLevel('debug', false);
    rootLog.rebuild();
    for (const logger of [ohifLog, coreLog, hpLog, dcmjsLog]) {
      expect(logger.getLevel()).toBe(loglevel.levels.DEBUG);
    }
  });

  it('log.debug follows the level of the ohif logger', () => {
    // loglevel writes debug messages with console.log.
    const spy = jest.spyOn(console, 'log').mockImplementation(() => {});
    log.debug('hidden');
    expect(spy).not.toHaveBeenCalled();
    rootLog.setLevel('debug', false);
    rootLog.rebuild();
    log.debug('shown');
    expect(spy).toHaveBeenCalledWith('shown');
    spy.mockRestore();
  });
});
