import { ohifLog } from './logging';

// The getters return the current loglevel method, so a level change applies,
// and the browser shows the line of the caller.
const log = {
  get error() {
    return ohifLog.error;
  },
  get warn() {
    return ohifLog.warn;
  },
  get info() {
    return ohifLog.info;
  },
  get trace() {
    return ohifLog.trace;
  },
  get debug() {
    return ohifLog.debug;
  },
  time: key => {
    log.timingKeys[key] = true;
    console.time(key);
  },
  timeEnd: key => {
    if (!log.timingKeys[key]) {
      return;
    }
    log.timingKeys[key] = false;
    console.timeEnd(key);
  },
  // Store the timing keys to allow knowing whether or not to log events
  /** @type {Record<string, unknown>} */
  timingKeys: {
    // script time values are added during the index.html initial load,
    // before log (this file) is loaded, and the log
    // can't depend on the enums, so for this case recreate the string.
    // See TimingEnum for details
    scriptToView: true,
  },
};

export default log;
