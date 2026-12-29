import { StructuredReportSession } from './StructuredReportSession';

const sessions = new WeakMap<object, StructuredReportSession>();

/** The structured report session of an app: one for each services manager. */
export function getStructuredReportSession(
  servicesManager: AppTypes.ServicesManager,
  extensionManager: AppTypes.ExtensionManager
): StructuredReportSession {
  let session = sessions.get(servicesManager);
  if (!session) {
    session = new StructuredReportSession(servicesManager, extensionManager);
    sessions.set(servicesManager, session);
  }
  return session;
}

/** The session of an app, when one was made. */
export function findStructuredReportSession(
  servicesManager: AppTypes.ServicesManager
): StructuredReportSession | undefined {
  return sessions.get(servicesManager);
}
