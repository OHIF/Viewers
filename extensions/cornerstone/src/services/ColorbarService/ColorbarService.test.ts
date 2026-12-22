/**
 * A colorbar follows the image layers that Cornerstone commits to its pane:
 * DISPLAY_SETS_CHANGED drops the bar of a layer that left and gives a joining
 * layer a bar, DISPLAY_SET_APPEARANCE_CHANGED keeps the colormap of a bar on
 * the colormap of its layer, and the teardown of the pane (the
 * `VIEWPORT_STATE_CHANGED` of status `empty` of CornerstoneViewportService)
 * and the exit of the mode end it. It never writes the window of a layer.
 *
 * The events are Cornerstone's, fired on the element of a stand-in planar
 * viewport (a `PlanarViewport` by its prototype) that keeps the contract of a
 * commit: the getters answer for the new layers when the event fires.
 */
import { Enums, PlanarViewport, triggerEvent } from '@cornerstonejs/core';
import CornerstoneViewportService from '../ViewportService/CornerstoneViewportService';
import ColorbarService from './ColorbarService';
import { colormaps } from '../../utils/colormaps';

type Appearance = Record<string, unknown> & { colormap?: { name?: string } };
type Layer = { displaySetId: string; appearance?: Appearance };

/** A planar viewport that commits layer changes as Cornerstone 6 does. */
function makePlanarViewport(viewportId: string, initial: Layer[]) {
  const element = document.createElement('div');
  let layers = initial.map(layer => ({ ...layer, appearance: { ...layer.appearance } }));
  const writes: Array<{ displaySetId: string; change: Appearance }> = [];
  const effective = (layer: Layer) => ({ opacity: 1, ...layer.appearance });
  const displaySets = () =>
    layers.map(({ displaySetId }, index) => ({
      displaySetId,
      role: index === 0 ? 'source' : 'overlay',
    }));
  const commit = (added: string[], removed: string[]) =>
    triggerEvent(element, Enums.Events.DISPLAY_SETS_CHANGED, {
      element,
      viewportId,
      renderingEngineId: 'engine',
      displaySets: displaySets(),
      sourceDisplaySetId: layers[0]?.displaySetId,
      added,
      removed,
      sourceChanged: added.includes(layers[0]?.displaySetId),
    });

  const viewport = Object.setPrototypeOf(
    {
      id: viewportId,
      element,
      isDestroyed: false,
      writes,
      getDisplaySets: () => displaySets().map(entry => ({ ...entry, options: {} })),
      getEffectiveDisplaySetAppearance(displaySetId: string) {
        const layer = layers.find(entry => entry.displaySetId === displaySetId);
        return layer && effective(layer);
      },
      setDisplaySetAppearance(displaySetId: string, change: Appearance) {
        const layer = layers.find(entry => entry.displaySetId === displaySetId);
        if (!layer) {
          return;
        }
        writes.push({ displaySetId, change });
        layer.appearance = { ...layer.appearance, ...change };
        triggerEvent(element, Enums.Events.DISPLAY_SET_APPEARANCE_CHANGED, {
          viewportId,
          renderingEngineId: 'engine',
          displaySetId,
          role: layers.indexOf(layer) === 0 ? 'source' : 'overlay',
          cause: 'edit',
          changedKeys: Object.keys(change),
          overrides: { ...layer.appearance },
          effective: effective(layer),
        });
      },
      render: () => undefined,
      addDisplaySet(layer: Layer) {
        layers = [...layers, { ...layer, appearance: { ...layer.appearance } }];
        commit([layer.displaySetId], []);
      },
      removeDisplaySet(displaySetId: string) {
        layers = layers.filter(layer => layer.displaySetId !== displaySetId);
        commit([], [displaySetId]);
      },
      setDisplaySets(...next: Layer[]) {
        const before = layers.map(layer => layer.displaySetId);
        layers = next.map(layer => ({ ...layer, appearance: { ...layer.appearance } }));
        const after = layers.map(layer => layer.displaySetId);
        commit(
          after,
          before.filter(id => !after.includes(id))
        );
      },
    },
    PlanarViewport.prototype
  );
  return viewport as PlanarViewport & {
    writes: typeof writes;
    addDisplaySet(layer: Layer): void;
    removeDisplaySet(displaySetId: string): void;
    setDisplaySets(...layers: Layer[]): void;
  };
}

function setup() {
  const viewports = new Map<string, unknown>();
  const cornerstoneViewportService = new CornerstoneViewportService({ services: {} } as never);
  jest
    .spyOn(cornerstoneViewportService, 'getCornerstoneViewport')
    .mockImplementation(viewportId => (viewports.get(viewportId) as never) ?? null);
  const servicesManager = { services: { cornerstoneViewportService } } as never;
  const colorbarService = new ColorbarService(servicesManager);
  const changes: unknown[] = [];
  colorbarService.subscribe(colorbarService.EVENTS.STATE_CHANGED, change => changes.push(change));

  function pane(viewportId: string, layers: Layer[]) {
    const viewport = makePlanarViewport(viewportId, layers);
    viewports.set(viewportId, viewport);
    cornerstoneViewportService.attachElement(viewportId, viewport.element);
    return viewport;
  }
  const teardownListeners = () =>
    (
      cornerstoneViewportService as unknown as {
        listeners: Record<string, unknown[] | undefined>;
      }
    ).listeners[cornerstoneViewportService.EVENTS.VIEWPORT_STATE_CHANGED]?.length ?? 0;

  return {
    colorbarService,
    cornerstoneViewportService,
    viewports,
    changes,
    pane,
    teardownListeners,
  };
}

const ct = { displaySetId: 'ct' };
const pt = { displaySetId: 'pt', appearance: { colormap: { name: 'hot_iron' }, opacity: 0.5 } };
const options = { colormaps, activeColormapName: 'Grayscale' };
const names = (
  entries: Array<{ displaySetInstanceUID: string; colorbar: { activeColormapName: string } }>
) =>
  entries?.map(({ displaySetInstanceUID, colorbar }) => [
    displaySetInstanceUID,
    colorbar.activeColormapName,
  ]);

describe('ColorbarService', () => {
  it('gives a bar only to the layers that the pane draws', () => {
    const { colorbarService, pane } = setup();
    pane('fusion', [ct, pt]);

    colorbarService.addColorbar('fusion', ['ct', 'pt', 'gone'], options);

    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([
      ['ct', 'Grayscale'],
      ['pt', 'hot_iron'],
    ]);
  });

  it('drops the bar of a layer that leaves the pane, and keeps the bars that still apply', () => {
    const { colorbarService, pane, changes } = setup();
    const viewport = pane('fusion', [ct, pt]);
    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);
    const [ctBar] = colorbarService.getViewportColorbar('fusion');

    // The reader windows the CT: the colorbar keeps its bars as they are.
    viewport.setDisplaySetAppearance('ct', { voiRange: { lower: -500, upper: 500 } });
    changes.length = 0;

    viewport.removeDisplaySet('pt');

    expect(colorbarService.getViewportColorbar('fusion')).toEqual([ctBar]);
    expect(colorbarService.getViewportColorbar('fusion')[0]).toBe(ctBar);
    expect(colorbarService.hasColorbar('fusion')).toBe(true);
    expect(changes).toEqual([expect.objectContaining({ viewportId: 'fusion' })]);
    // The window of the reader stays, and the colorbar wrote nothing.
    expect(viewport.getEffectiveDisplaySetAppearance('ct').voiRange).toEqual({
      lower: -500,
      upper: 500,
    });
    expect(viewport.writes.map(write => write.displaySetId)).toEqual(['ct']);
  });

  it('gives a layer that joins the pane a bar with the colormap it is drawn with', () => {
    const { colorbarService, pane } = setup();
    const viewport = pane('fusion', [ct]);
    colorbarService.addColorbar('fusion', ['ct'], options);
    const [ctBar] = colorbarService.getViewportColorbar('fusion');

    viewport.addDisplaySet(pt);

    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([
      ['ct', 'Grayscale'],
      ['pt', 'hot_iron'],
    ]);
    expect(colorbarService.getViewportColorbar('fusion')[0]).toBe(ctBar);
    expect(viewport.writes).toEqual([]);
  });

  it('shows the colormap that a layer is drawn with, whoever changed it', () => {
    const { colorbarService, pane, changes } = setup();
    const viewport = pane('fusion', [ct, pt]);
    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);
    const [, ptBar] = colorbarService.getViewportColorbar('fusion');
    changes.length = 0;

    // The Color LUT menu colors the CT; a window changes no bar.
    viewport.setDisplaySetAppearance('ct', { colormap: { name: 'hsv' } });
    viewport.setDisplaySetAppearance('ct', { voiRange: { lower: 0, upper: 100 } });

    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([
      ['ct', 'hsv'],
      ['pt', 'hot_iron'],
    ]);
    expect(colorbarService.getViewportColorbar('fusion')[1]).toBe(ptBar);
    expect(changes).toHaveLength(1);

    // The CT bar shows its colormap also when it shows only after the PT left.
    viewport.removeDisplaySet('pt');
    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([['ct', 'hsv']]);
  });

  it('colors a joining layer drawn without a colormap with the colormap the colorbar starts with', () => {
    const { colorbarService, pane } = setup();
    const viewport = pane('fusion', [ct]);
    colorbarService.addColorbar('fusion', ['ct'], { colormaps, activeColormapName: 'hsv' });

    viewport.addDisplaySet(pt);
    viewport.addDisplaySet({ displaySetId: 'mr' });

    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([
      ['ct', 'hsv'],
      ['pt', 'hot_iron'],
      ['mr', 'hsv'],
    ]);
    // The PT keeps its own colormap.
    expect(viewport.writes).toEqual([
      { displaySetId: 'ct', change: { colormap: { name: 'hsv' } } },
      { displaySetId: 'mr', change: { colormap: { name: 'hsv' } } },
    ]);
  });

  it('ends the colorbar of a pane that draws no image layer', () => {
    const { colorbarService, pane, changes, teardownListeners } = setup();
    const viewport = pane('fusion', [ct, pt]);
    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);

    viewport.setDisplaySets();

    expect(colorbarService.hasColorbar('fusion')).toBe(false);
    expect(colorbarService.getState()).toEqual({});
    expect(teardownListeners()).toBe(0);

    // The pane draws images again: the colorbar stays off until it is turned on.
    changes.length = 0;
    viewport.setDisplaySets(ct);
    expect(colorbarService.hasColorbar('fusion')).toBe(false);
    expect(changes).toEqual([]);
  });

  it('ends the colorbar of a pane that is torn down', () => {
    const { colorbarService, cornerstoneViewportService, pane, changes, teardownListeners } =
      setup();
    const viewport = pane('fusion', [ct, pt]);
    const other = pane('ct', [ct]);
    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);
    colorbarService.addColorbar('ct', ['ct'], options);
    changes.length = 0;

    // A layout without the pane, or its unmount, detaches its element.
    cornerstoneViewportService.detachElement('fusion');

    expect(colorbarService.hasColorbar('fusion')).toBe(false);
    expect(colorbarService.hasColorbar('ct')).toBe(true);
    expect(changes).toEqual([
      expect.objectContaining({ viewportId: 'fusion', changeType: 'removed' }),
    ]);

    // The old element of the pane is no longer followed.
    viewport.addDisplaySet({ displaySetId: 'mr' });
    expect(colorbarService.hasColorbar('fusion')).toBe(false);
    expect(teardownListeners()).toBe(1);

    cornerstoneViewportService.detachElement('ct');
    expect(colorbarService.getState()).toEqual({});
    expect(teardownListeners()).toBe(0);
    other.addDisplaySet(pt);
    expect(colorbarService.getState()).toEqual({});
  });

  it('removes every colorbar and every listener when the mode exits', () => {
    const { colorbarService, pane, changes, teardownListeners } = setup();
    const fusion = pane('fusion', [ct, pt]);
    const single = pane('ct', [ct]);
    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);
    colorbarService.addColorbar('ct', ['ct'], options);

    colorbarService.onModeExit();

    expect(colorbarService.getState()).toEqual({});
    expect(teardownListeners()).toBe(0);
    changes.length = 0;
    fusion.removeDisplaySet('pt');
    single.setDisplaySetAppearance('ct', { colormap: { name: 'hsv' } });
    expect(changes).toEqual([]);
  });

  it('turns a colorbar off and on again with the layers the pane draws then', () => {
    const { colorbarService, pane } = setup();
    const viewport = pane('fusion', [ct, pt]);
    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);
    colorbarService.removeColorbar('fusion');
    viewport.removeDisplaySet('pt');

    expect(colorbarService.hasColorbar('fusion')).toBe(false);

    colorbarService.addColorbar('fusion', ['ct', 'pt'], options);
    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([['ct', 'Grayscale']]);
    viewport.addDisplaySet(pt);
    expect(names(colorbarService.getViewportColorbar('fusion'))).toEqual([
      ['ct', 'Grayscale'],
      ['pt', 'hot_iron'],
    ]);
  });
});
