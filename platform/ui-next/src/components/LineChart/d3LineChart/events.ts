import * as d3Shape from 'd3-shape';
import * as d3Zoom from 'd3-zoom';

import chart from './chart';

const DEFAULT_MAX_ZOOM_SCALE = 20;

const bindMouseEvents = (
  root,
  gX,
  gY,
  xAxisScale,
  yAxisScale,
  xAxisGenerator,
  yAxisGenerator,
  parseXPoint,
  parseYPoint,
  datasets
) => {
  // Each binding captures its own axes and series, even across simultaneous charts.
  const zoom = d3Zoom.zoom().scaleExtent([1, DEFAULT_MAX_ZOOM_SCALE]).on('zoom', onZoom);
  root.call(zoom).on('dblclick.zoom', () => {
    root.call(zoom.transform, d3Zoom.zoomIdentity);
  });

  function onZoom(event) {
    const transformedXAxisScale = event.transform.rescaleX(xAxisScale);
    const transformedYAxisScale = event.transform.rescaleY(yAxisScale);

    chart.axis.scaleGraphics(
      gX,
      gY,
      xAxisGenerator,
      yAxisGenerator,
      transformedXAxisScale,
      transformedYAxisScale
    );

    datasets.forEach((dataset, seriesIndex) => {
      const seriesContainer = root.select('[data-series="' + seriesIndex + '"]');
      // create line
      const line = d3Shape
        .line()
        .x(parseXPoint(transformedXAxisScale))
        .y(parseYPoint(transformedYAxisScale));

      chart.lines.updateNode(seriesContainer, dataset, line);

      chart.points.updateNode(
        seriesContainer,
        dataset,
        parseXPoint(transformedXAxisScale),
        parseYPoint(transformedYAxisScale)
      );
    });
  }
};

export default { bindMouseEvents };
