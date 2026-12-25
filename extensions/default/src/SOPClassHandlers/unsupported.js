import { DisplaySetMessage, DisplaySetMessageList } from '@ohif/core';

/** The message that names why the instances are not supported. */
function getUnsupportedMessages(instances) {
  const messages = new DisplaySetMessageList();
  const instance = instances[0];

  if (!instances.length) {
    messages.addMessage(DisplaySetMessage.CODES.NO_VALID_INSTANCES);
  } else {
    const sopClassUid = instance.SOPClassUID;
    if (sopClassUid) {
      messages.addMessage(DisplaySetMessage.CODES.UNSUPPORTED_SOP_CLASS_UID, {
        sopClassUid,
      });
    } else {
      messages.addMessage(DisplaySetMessage.CODES.MISSING_SOP_CLASS_UID);
    }
  }
  return messages;
}

/** The fields of an unsupported display set, other than its identity. */
const getUnsupportedFields = instances => ({
  unsupported: true,
  SOPClassHandlerId: 'unsupported',
  isReconstructable: false,
  messages: getUnsupportedMessages(instances),
});

/**
 * Adds the unsupported fields to a display set that a split rule with the
 * `unsupported` handler made, or that names a handler the mode does not have.
 */
export function extendUnsupportedDisplaySet(displaySet) {
  const { instances } = displaySet;
  Object.assign(displaySet, getUnsupportedFields(instances), { instance: instances.at(-1) });
}
