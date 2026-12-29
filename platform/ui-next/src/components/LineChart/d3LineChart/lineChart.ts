import * as d3Array from 'd3-array';
import * as d3Axis from 'd3-axis';
import * as d3Scale from 'd3-scale';
import * as d3ScaleChromatic from 'd3-scale-chromatic';
import * as d3Selection from 'd3-selection';
import * as d3Shape from 'd3-shape';

import chart from './chart';
import events from './events';

const LEGEND = { width: 100, margin: 10 };
const MARGIN = { top: 20, right: 20, bottom: 50, left: 50 };

function _createAxisScale(domainBottom, domainUpper, rangeBottom, rangeUpper) {
  return d3Scale
    .scaleLinear()
    .domain([domainBottom, domainUpper * 1.05])
    .range([rangeBottom, rangeUpper]);
}

const _getSeriesColor = series => {
  const seriesLabels = series.reduce((labels, series) => [...labels, series.label], []);

  return d3Scale.scaleOrdinal().domain(seriesLabels).range(d3ScaleChromatic.schemeSet2);
};

const _updateSeriesColors = series => {
  const seriesColor = _getSeriesColor(series);

  return series.map(series => ({
    ...series,
    color: series.color ?? seriesColor(series.label),
  }));
};

const _textEllipses = (width, padding = 0) => {
  return function (...args) {
    const self = d3Selection.select(this);
    let textLength = self.node().getComputedTextLength();
    let text = self.text();

    while (textLength > width - 2 * padding && text.length > 0) {
      text = text.slice(0, -1);
      self.text(text + '...');
      textLength = self.node().getComputedTextLength();
    }
  };
};

const _addLegend = (root, series, chartWidth, chartHeight, legendWidth) => {
  const legendItemHeight = 25;
  const legendHeight = legendItemHeight * series.length;

  const legendContainer = chart.legend.addNode(
    root,
    legendWidth,
    legendHeight,
    chartWidth + LEGEND.margin,
    chartHeight / 2 - legendHeight / 2
  );

  const seriesLabels = series.reduce((labels, series) => [...labels, series.label], []);

  const seriesColors = series.reduce((colors, series) => [...colors, series.color], []);

  chart.legend.setLabels(
    legendContainer,
    seriesLabels,
    seriesColors,
    legendItemHeight,
    legendWidth,
    _textEllipses
  );
};

/**
 * It creates a svg chart containing lines, dots, axis, labels
 *
 * @param {object} d3SVGRef svg content reference to append chart
 * @param {Object<string, TimecoursePointDef>} axis definition of axis
 * @param {object} points list of points to be created
 * @param {number} width width for whole content including lines, dots, axis, labels
 * @param {number} height height for whole content including lines, dots, axis, labels
 * @param {boolean} showAxisLabels flag to display labels or not
 *
 * @modifies {d3SVGRef}
 */
const addLineChartNode = ({
  d3SVGRef,
  clipId,
  axis,
  series,
  width,
  height,
  legendWidth = LEGEND.width,
  showAxisLabels = true,
  showAxisGrid = false,
  showLegend = false,
  transparentChartBackground = false,
}) => {
  // Leave a plot area when the grid narrows the pane.
  const showKey = showLegend && width > MARGIN.left + legendWidth + 2 * LEGEND.margin + 40;
  const marginRight = showKey ? legendWidth + 2 * LEGEND.margin : MARGIN.right;
  const _width = Math.max(1, width - MARGIN.left - marginRight);
  const _height = Math.max(1, height - MARGIN.top - MARGIN.bottom);
  const { x: XAxis, y: YAxis } = axis;

  series = _updateSeriesColors(series);

  const points: [number, number][] = series.flatMap(curve => curve.points);
  function extent({ indexRef, range }) {
    const [min, max] = d3Array.extent(points, point => point[indexRef] as number);
    return [range?.min ?? min ?? 0, range?.max ?? max ?? 1];
  }
  const [minX, maxX] = extent(XAxis);
  const [minY, maxY] = extent(YAxis);
  const xAxisScale = _createAxisScale(minX, maxX, 0, _width);
  const yAxisScale = _createAxisScale(minY, maxY, _height, 0);

  const parseXPoint = axisScale => point => {
    return (axisScale || xAxisScale)(point.x);
  };

  const parseYPoint = axisScale => point => {
    return (axisScale || yAxisScale)(point.y);
  };

  // Remove old D3 elements
  chart.removeContents(d3SVGRef);

  const chartWrapper = chart.container.addNode(d3SVGRef, width, height, MARGIN.left, MARGIN.top);

  // add background
  chart.background.addNode(chartWrapper, _width, _height, clipId, transparentChartBackground);

  // call the x axis in a group tag
  const xAxisGenerator = d3Axis.axisBottom(xAxisScale);

  if (showAxisGrid) {
    xAxisGenerator.tickSize(-_height).tickPadding(10);
  }
  const gXAxis = chart.axis.addNode(
    chartWrapper,
    XAxis,
    undefined,
    _height,
    undefined,
    () => xAxisGenerator,
    showAxisLabels,
    _width / 2,
    _height + MARGIN.bottom / 2 + 10,
    undefined,
    showAxisGrid
  );
  const yAxisGenerator = d3Axis.axisLeft(yAxisScale);

  if (showAxisGrid) {
    yAxisGenerator.tickSize(-_width).tickPadding(10);
  }
  // add y axis
  const gYAxis = chart.axis.addNode(
    chartWrapper,
    YAxis,
    undefined,
    undefined,
    undefined,
    () => yAxisGenerator,
    showAxisLabels,
    0 - _height / 2,
    0 - MARGIN.left,
    [
      { key: 'transform', value: 'rotate(-90)' },
      { key: 'dy', value: '1em' },
    ],
    showAxisGrid
  );

  const datasets = [];

  series.forEach((currentSeries, seriesIndex) => {
    const { points } = currentSeries;
    const line = d3Shape.line().x(parseXPoint(xAxisScale)).y(parseYPoint(yAxisScale));

    const dataset = points.map((point, pointIndex) => {
      return { x: point[XAxis.indexRef], y: point[YAxis.indexRef], seriesIndex, pointIndex };
    });

    const seriesContainer = chart.series.addNode(chartWrapper, seriesIndex, {
      clipId,
      color: currentSeries.color || '#00ff00',
    });

    chart.lines.addNode(seriesContainer, dataset, line);

    // add chart points
    chart.points.addNode(
      seriesContainer,
      dataset,
      parseXPoint(xAxisScale),
      parseYPoint(yAxisScale)
    );

    datasets.push(dataset);
  });

  if (showKey) {
    _addLegend(chartWrapper, series, _width, _height, legendWidth);
  }

  // bind events
  events.bindMouseEvents(
    chartWrapper,
    gXAxis,
    gYAxis,
    xAxisScale,
    yAxisScale,
    xAxisGenerator,
    yAxisGenerator,
    parseXPoint,
    parseYPoint,
    datasets
  );

  return chartWrapper;
};

export { addLineChartNode };
