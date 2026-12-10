import { hpLog } from '../../../logging';

export default (study, extraData) => {
  const ret = extraData?.displaySets?.filter(ds => ds.numImageFrames > 0)?.length;
  hpLog.debug('number of display sets with images', ret);
  return ret;
};
