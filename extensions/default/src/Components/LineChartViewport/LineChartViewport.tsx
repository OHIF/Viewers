import { LineChart } from '@ohif/ui-next';

type ChartData = {
  axis: { x: { label: string }; y: { label: string } };
  series: React.ComponentProps<typeof LineChart>['series'];
};

const LineChartViewport = ({ displaySets, onViewportReady }: AppTypes.ViewportGrid.HostProps) => {
  const displaySet = displaySets[0];
  const { axis: chartAxis, series: chartSeries } = displaySet.instance.chartData as ChartData;

  return (
    <LineChart
      onReady={onViewportReady}
      showLegend
      legendWidth={150}
      axis={{
        x: {
          label: chartAxis.x.label,
          indexRef: 0,
          range: {
            min: 0,
          },
        },
        y: {
          label: chartAxis.y.label,
          indexRef: 1,
        },
      }}
      series={chartSeries}
    />
  );
};

export { LineChartViewport as default };
