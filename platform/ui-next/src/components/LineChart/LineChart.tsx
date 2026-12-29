import { useLayoutEffect, useId, useRef } from 'react';
import classnames from 'classnames';
import { select } from 'd3-selection';
import { lineChart } from './d3LineChart';
import './LineChart.css';

type ChartAxis = {
  label: string;
  unit?: string;
  indexRef: 0 | 1;
  range?: { min?: number; max?: number };
};

type Props = {
  axis: { x: ChartAxis; y: ChartAxis };
  series: { label: string; points: [number, number][]; color?: string }[];
  width?: number;
  height?: number;
  showAxisGrid?: boolean;
  showAxisLabels?: boolean;
  showLegend?: boolean;
  legendWidth?: number;
  transparentChartBackground?: boolean;
  containerClassName?: string;
  chartContainerClassName?: string;
  onReady?: () => void;
};

export default function LineChart({
  width,
  height,
  axis,
  series,
  showAxisLabels = true,
  showAxisGrid = true,
  showLegend = false,
  legendWidth = 120,
  transparentChartBackground = false,
  containerClassName,
  chartContainerClassName,
  onReady,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const clipId = 'chart-' + useId();

  useLayoutEffect(() => {
    const container = containerRef.current;
    const svg = select(container)
      .append('svg')
      .attr('role', 'img')
      .attr(
        'aria-label',
        [axis.y.label, axis.x.label, ...series.map(curve => curve.label)].join(', ')
      )
      .attr('data-cy', 'line-chart')
      .style('display', 'block');
    let rendered = false;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (!width || !height) {
        return;
      }
      svg
        .attr('width', width)
        .attr('height', height)
        .attr('viewBox', [0, 0, width, height].join(' '));
      lineChart.addLineChartNode({
        d3SVGRef: svg,
        clipId,
        axis,
        series,
        width,
        height,
        showAxisLabels,
        showAxisGrid,
        showLegend,
        legendWidth,
        transparentChartBackground,
      });
      if (!rendered) {
        rendered = true;
        onReady?.();
      }
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
      svg.remove();
    };
  }, [
    axis,
    series,
    clipId,
    showAxisLabels,
    showAxisGrid,
    showLegend,
    legendWidth,
    transparentChartBackground,
    onReady,
  ]);

  return (
    <div
      className={classnames('LineChart text-foreground h-full w-full', containerClassName)}
      style={{ width, height }}
    >
      <div
        ref={containerRef}
        className={classnames('h-full w-full', chartContainerClassName)}
      />
    </div>
  );
}
