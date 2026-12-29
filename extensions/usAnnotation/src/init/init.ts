import { metaData } from '@cornerstonejs/core';

import FanShapeGeometryProvider from '../providers/FanShapeGeometryProvider';

export default function init() {
  const fanShapeGeometryProvider = new FanShapeGeometryProvider();
  metaData.addProvider(fanShapeGeometryProvider.get.bind(fanShapeGeometryProvider), 9999);
}
