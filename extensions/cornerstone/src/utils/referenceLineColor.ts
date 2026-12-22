const colors = {
  axial: 'rgb(200, 0, 0)',
  sagittal: 'rgb(200, 200, 0)',
  coronal: 'rgb(0, 200, 0)',
};

/** Crosshairs follow the plane of the other pane when the user rotates the layout. */
export function referenceLineColor(grid: AppTypes.ViewportGridService, viewportId: string): string {
  const pane = grid.getState().viewports.get(viewportId);
  const orientation = pane?.assignment?.view?.orientation ?? pane?.viewportOptions.orientation;
  return (typeof orientation === 'string' && colors[orientation.toLowerCase()]) || '#0c0';
}
