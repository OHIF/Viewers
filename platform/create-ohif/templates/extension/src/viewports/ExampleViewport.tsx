import { useEffect } from 'react';

type ExampleViewportProps = {
  /** The pane's source display set first, then its loaded layers. */
  displaySets?: { displaySetInstanceUID: string; label?: string }[];
  /** Tells the grid that the pane shows its current assignment. */
  onViewportReady?: () => void;
  /** The other host props: viewportId, assignment, viewportOptions, dataSource, ... */
  [prop: string]: unknown;
};

/**
 * Example viewport: the host of a grid pane whose source display set has a
 * `SOPClassHandlerId` the mode's layout maps to this viewport. Style only with
 * classes compiled into this package's own stylesheet and Tailwind utilities —
 * never rely on host styles.
 */
function ExampleViewport({ displaySets = [], onViewportReady }: ExampleViewportProps) {
  const [source] = displaySets;

  // A layout is ready, and a hanging protocol's onViewportDataInitialized runs,
  // only when every pane has called onViewportReady. This pane shows its
  // content as it renders; a viewport that loads data calls it after the load.
  useEffect(() => {
    onViewportReady?.();
  }, [source, onViewportReady]);

  return (
    <div className="{{dirName}}-example flex h-full flex-col items-center justify-center">
      <span className="text-lg">Example viewport from {'{{dirName}}'}</span>
      <span>{source ? source.label || source.displaySetInstanceUID : 'No display set'}</span>
    </div>
  );
}

export default ExampleViewport;
