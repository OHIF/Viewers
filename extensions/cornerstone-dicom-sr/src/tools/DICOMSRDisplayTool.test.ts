import DICOMSRDisplayTool from './DICOMSRDisplayTool';

type Point = [number, number];
const RADIUS_X = 40;
const RADIUS_Y = 15;
const CENTER: Point = [100, 80];

/** The canvas of a view that is turned by `degrees` and can be mirrored. */
function view(degrees: number, mirrored: boolean) {
  const angle = (degrees * Math.PI) / 180;
  return ([x, y]: number[]): Point => {
    const dx = (mirrored ? -1 : 1) * (x - CENTER[0]);
    const dy = y - CENTER[1];
    return [
      200 + dx * Math.cos(angle) - dy * Math.sin(angle),
      150 + dx * Math.sin(angle) + dy * Math.cos(angle),
    ];
  };
}

function draw(points: number[][], worldToCanvas: (point: number[]) => Point) {
  const nodes: SVGElement[] = [];
  const helper = {
    getSvgNode: () => undefined,
    appendNode: (node: SVGElement) => nodes.push(node),
    setNodeTouched: () => undefined,
  };
  // Only a view: the drawing needs no rotation or presentation of the viewport.
  DICOMSRDisplayTool.prototype.renderEllipse(
    helper,
    { worldToCanvas },
    [points],
    'finding',
    undefined,
    { color: 'rgb(1, 2, 3)', lineWidth: 4, lineDash: '2,3' }
  );
  expect(nodes).toHaveLength(1);
  return nodes[0];
}

const number = (node: SVGElement, name: string) => Number(node.getAttribute(name));

/** 1 for a point on the drawn ellipse. */
function level(node: SVGElement, [x, y]: Point) {
  const [, degrees, cx, cy] = /^rotate\((\S+) (\S+) (\S+)\)$/.exec(node.getAttribute('transform'));
  const angle = (-Number(degrees) * Math.PI) / 180;
  const dx = x - Number(cx);
  const dy = y - Number(cy);
  const along = dx * Math.cos(angle) - dy * Math.sin(angle);
  const across = dx * Math.sin(angle) + dy * Math.cos(angle);
  return (along / number(node, 'rx')) ** 2 + (across / number(node, 'ry')) ** 2;
}

const vertical = [
  [CENTER[0], CENTER[1] - RADIUS_Y, 0],
  [CENTER[0], CENTER[1] + RADIUS_Y, 0],
];
const horizontal = [
  [CENTER[0] - RADIUS_X, CENTER[1], 0],
  [CENTER[0] + RADIUS_X, CENTER[1], 0],
];

describe.each([0, 30, 45, 90, 180, 270])('an ellipse of a report in a view turned by %s', turn => {
  it.each([
    ['as stored', false, [...vertical, ...horizontal]],
    ['mirrored', true, [...vertical, ...horizontal]],
    ['with its axes in the other order', false, [...horizontal, ...vertical]],
  ])('lies on the image, %s', (_name, mirrored, points) => {
    const worldToCanvas = view(turn, mirrored);
    const node = draw(points, worldToCanvas);
    for (let step = 0; step < 12; step++) {
      const angle = (step * Math.PI) / 6;
      const world = [
        CENTER[0] + RADIUS_X * Math.cos(angle),
        CENTER[1] + RADIUS_Y * Math.sin(angle),
      ];
      expect(level(node, worldToCanvas(world))).toBeCloseTo(1, 6);
    }
  });
});

it('draws an ellipse with the style of the finding', () => {
  const node = draw([...vertical, ...horizontal], view(0, false));
  expect(node.getAttribute('stroke')).toBe('rgb(1, 2, 3)');
  expect(node.getAttribute('stroke-width')).toBe('4');
  expect(node.getAttribute('stroke-dasharray')).toBe('2,3');
});

it('draws a 3D circle that names no image around its center', () => {
  const node = draw(
    [
      [...CENTER, 0],
      [CENTER[0] + 20, CENTER[1], 0],
    ],
    view(30, false)
  );
  expect(node.tagName).toBe('circle');
  expect([number(node, 'cx'), number(node, 'cy')]).toEqual([200, 150]);
  expect(number(node, 'r')).toBeCloseTo(20, 6);
});
