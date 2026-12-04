import loglevel from 'loglevel';

/**
 * The `ohif.uiNext` logger. `@ohif/ui-next` does not depend on `@ohif/core`,
 * so this logger comes from `loglevel` directly and has no `getLogger`. Use
 * `loglevel.getLogger('ohif.uiNext.<area>')` for an area logger.
 */
export const uiNextLog = loglevel.getLogger('ohif.uiNext');
