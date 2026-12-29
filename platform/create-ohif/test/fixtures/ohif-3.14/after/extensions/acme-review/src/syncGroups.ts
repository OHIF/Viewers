export const VOI_SYNC_GROUP = { type: 'voi', id: 'fusion', source: true, target: true };

export const HYDRATE_SEG_SYNC_GROUP = {
  type: 'hydrateseg',
  id: 'sameFORId',
  source: true,
  target: true,
  options: { matchingRules: ['sameFOR'] },
};
