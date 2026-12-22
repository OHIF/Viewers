import { expect, test, visitStudy, waitForViewportsRendered } from './utils';
import { getPaneFindings } from './utils/findings';
import type { IViewportPageObject } from './pages/ViewportPageObject';
import {
  UltrasoundAnnotationPageObject,
  type FanPoint,
} from './pages/UltrasoundAnnotationPageObject';

/**
 * An echocardiogram: one series of nine instances with no frame of reference,
 * no position and no pixel spacing, all but one multiframe. Instance 1 has 94
 * frames and instance 4 has 37, both of 800 x 600 pixels.
 */
const STUDY_UID = '1.2.840.113663.1500.1.248223208.1.1.20110323.105903.687';
const INSTANCE_1 = '1.2.840.113663.1500.1.248223208.3.1.20110323.110042.375';
const INSTANCE_4 = '1.2.840.113663.1500.1.248223208.3.4.20110323.110138.828';

/** A pleura line across 60 degrees of the fan, and a B-line across a third of it. */
const PLEURA: [FanPoint, FanPoint] = [
  { angle: 60, radius: 250 },
  { angle: 120, radius: 250 },
];
const B_LINE: [FanPoint, FanPoint] = [
  { angle: 80, radius: 300 },
  { angle: 100, radius: 300 },
];

/**
 * Each end of an exported line is the pixel of the image that the user
 * dragged from or to, within the rounding of the screen.
 */
function expectPixels(line: number[][], pixels: [number, number][]) {
  expect(line).toHaveLength(2);
  line.forEach(([column, row, z], end) => {
    expect(Math.abs(column - pixels[end][0])).toBeLessThanOrEqual(2);
    expect(Math.abs(row - pixels[end][1])).toBeLessThanOrEqual(2);
    expect(z).toBe(0);
  });
}

test.describe('Ultrasound pleura B-line annotation', () => {
  let us: UltrasoundAnnotationPageObject;

  /** The share of the pleura that the B-lines cover, as the overlay shows it, near `expected`. */
  async function expectPercentage(viewport: IViewportPageObject, expected: number) {
    await expect
      .poll(async () => Math.abs((await us.readPercentage(viewport)) - expected))
      .toBeLessThan(1.5);
  }

  test.beforeEach(async ({ page }) => {
    us = new UltrasoundAnnotationPageObject(page);
    await visitStudy(page, STUDY_UID, 'usAnnotation', 2000);
    await waitForViewportsRendered(page);
  });

  test('exports each line in the pixels of its own frame of the instance', async ({
    viewportPageObject,
    rightPanelPageObject,
  }) => {
    const viewport = await viewportPageObject.active;
    // The mode opens with the pleura B-line tool on the primary button.
    await expect(us.moreToolsPrimary).toHaveAttribute('data-tool', 'UltrasoundPleuraBLineTool');
    await expect(us.moreToolsPrimary).toHaveAttribute('data-active', 'true');
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/94)');
    await expect(us.percentage(viewport)).toHaveText('B-Line/Pleura : 0.00 %');

    await us.panel.pleuraLine.click();
    const pleura1 = await us.drawLine(viewport, ...PLEURA);
    await us.panel.bLine.click();
    const bLine1 = await us.drawLine(viewport, ...B_LINE);

    await expectPercentage(viewport, 100 / 3);
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1']);

    // Frame 5 shows none of the lines of frame 1.
    await viewport.sliceNavigation.toSlice(4);
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(5/94)');
    await expect(us.drawnLines(viewport)).toHaveCount(0);
    await expect(us.percentage(viewport)).toHaveText('B-Line/Pleura : 0.00 %');

    await us.panel.pleuraLine.click();
    const pleura5 = await us.drawLine(
      viewport,
      { angle: 65, radius: 220 },
      { angle: 115, radius: 220 }
    );
    await us.panel.bLine.click();
    const bLine5 = await us.drawLine(
      viewport,
      { angle: 85, radius: 260 },
      { angle: 95, radius: 260 }
    );

    // 10 of the 50 degrees of the pleura of frame 5.
    await expectPercentage(viewport, 20);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1', '5/1/1']);

    // The export names the instance, and each frame has the pixels of its lines.
    const fan = await us.getFan();
    const json = await us.downloadJSON();
    expect(json.SOPInstanceUID).toBe(INSTANCE_1);
    expect([json.image_size_rows, json.image_size_cols]).toEqual([600, 800]);
    expect([json.angle1, json.angle2, json.radius1, json.radius2]).toEqual([
      fan.startAngle,
      fan.endAngle,
      fan.innerRadius,
      fan.outerRadius,
    ]);
    expect(Object.keys(json.frame_annotations).sort()).toEqual(['0', '4']);
    const [frame1, frame5] = [json.frame_annotations['0'], json.frame_annotations['4']];
    expect([frame1.pleura_lines.length, frame1.b_lines.length]).toEqual([1, 1]);
    expect([frame5.pleura_lines.length, frame5.b_lines.length]).toEqual([1, 1]);
    expectPixels(frame1.pleura_lines[0], pleura1);
    expectPixels(frame1.b_lines[0], bLine1);
    expectPixels(frame5.pleura_lines[0], pleura5);
    expectPixels(frame5.b_lines[0], bLine5);

    // A row of the annotated frames shows its frame.
    await us.panel.frameRows.first().click();
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/94)');
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await expectPercentage(viewport, 100 / 3);

    // The measurements name the series, the instance and the frame of each line.
    await rightPanelPageObject.measurementsPanel.select();
    const { panel } = rightPanelPageObject.measurementsPanel;
    await expect(panel.rows).toHaveCount(4);
    const expected = [
      ['Annotation : pleura', 'S: 1 I: 1 F: 1'],
      ['Annotation : bLine', 'S: 1 I: 1 F: 1'],
      ['Annotation : pleura', 'S: 1 I: 1 F: 5'],
      ['Annotation : bLine', 'S: 1 I: 1 F: 5'],
    ];
    for (const [index, [primary, secondary]] of expected.entries()) {
      const { stats } = panel.nthMeasurement(index);
      await expect(stats.primary.lines).toHaveText([primary]);
      await expect(stats.secondary.lines).toHaveText([secondary]);
    }
  });

  test('keeps the lines of each instance with that instance', async ({
    page,
    viewportPageObject,
    leftPanelPageObject,
  }) => {
    const viewport = await viewportPageObject.active;
    await us.panel.pleuraLine.click();
    const pleura1 = await us.drawLine(viewport, ...PLEURA);
    await us.panel.bLine.click();
    await us.drawLine(viewport, ...B_LINE);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1']);

    // Instance 4 has none of the lines of instance 1.
    await leftPanelPageObject.thumbnailAt(1).load();
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/37)');
    await waitForViewportsRendered(page);
    await expect(us.percentage(viewport)).toHaveText('B-Line/Pleura : 0.00 %');
    await expect(us.drawnLines(viewport)).toHaveCount(0);
    await expect(us.panel.frameRows).toHaveCount(0);
    let json = await us.downloadJSON();
    expect(json.SOPInstanceUID).toBe(INSTANCE_4);
    expect(json.frame_annotations).toEqual({});

    // Lines on frame 3 of instance 4.
    await viewport.sliceNavigation.toSlice(2);
    await us.panel.pleuraLine.click();
    const pleura4 = await us.drawLine(viewport, ...PLEURA);
    await us.panel.bLine.click();
    await us.drawLine(viewport, ...B_LINE);
    await expect.poll(() => us.panel.readFrames()).toEqual(['3/1/1']);
    json = await us.downloadJSON();
    expect(json.SOPInstanceUID).toBe(INSTANCE_4);
    expect(Object.keys(json.frame_annotations)).toEqual(['2']);
    expectPixels(json.frame_annotations['2'].pleura_lines[0], pleura4);

    // Instance 1 again: its own lines, frame and export.
    await leftPanelPageObject.thumbnailAt(0).load();
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/94)');
    await waitForViewportsRendered(page);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1']);
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await expectPercentage(viewport, 100 / 3);
    json = await us.downloadJSON();
    expect(json.SOPInstanceUID).toBe(INSTANCE_1);
    expect(Object.keys(json.frame_annotations)).toEqual(['0']);
    expectPixels(json.frame_annotations['0'].pleura_lines[0], pleura1);
  });

  test('delete shortcuts affect only editable lines on the displayed frame', async ({
    page,
    viewportPageObject,
  }) => {
    const viewport = await viewportPageObject.active;
    const id = await page.evaluate(() =>
      (window as any).services.viewportGridService.getActiveViewportId()
    );
    const setEditing = async (editing: boolean) => {
      await page.evaluate(
        ({ id, editing }) => {
          const grid = (window as any).services.viewportGridService;
          grid.setDisplays([
            { viewportId: id, display: { collections: { default: 'edit' }, editing } },
          ]);
        },
        { id, editing }
      );
      await expect.poll(async () => (await getPaneFindings(page, id)).editing).toBe(editing);
    };
    await page.keyboard.press('w');
    await expect(us.panel.pleuraLine).toHaveAttribute('aria-selected', 'true');
    await us.drawLine(viewport, ...PLEURA);
    await page.keyboard.press('s');
    await expect(us.panel.bLine).toHaveAttribute('aria-selected', 'true');
    await us.drawLine(viewport, ...B_LINE);
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1']);

    await page.keyboard.press('o');
    await expect(us.panel.showOverlay).not.toBeChecked();
    await expect(us.drawnFans(viewport)).toHaveCount(0);
    await page.keyboard.press('o');
    await expect(us.panel.showOverlay).toBeChecked();
    await expect(us.drawnFans(viewport)).toHaveCount(2);

    // An empty frame must not consume an annotation on the previous image.
    await viewport.sliceNavigation.toSlice(4);
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(5/94)');
    await expect(us.drawnLines(viewport)).toHaveCount(0);
    await page.keyboard.press('d');
    await viewport.sliceNavigation.toSlice(0);
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/94)');
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await setEditing(false);
    await page.keyboard.press('d');
    await page.keyboard.press('e');
    await setEditing(true);
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1']);

    await page.keyboard.press('d');
    await expect(us.drawnLines(viewport)).toHaveCount(1);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/0']);
    await page.keyboard.press('e');
    await expect(us.drawnLines(viewport)).toHaveCount(0);
    await expect.poll(() => us.panel.readFrames()).toEqual([]);
  });

  test('follows the overlay switches, cine and the eye of a B-line', async ({
    viewportPageObject,
    mainToolbarPageObject,
    rightPanelPageObject,
  }) => {
    const viewport = await viewportPageObject.active;
    await us.panel.pleuraLine.click();
    await us.drawLine(viewport, ...PLEURA);
    await us.panel.bLine.click();
    await us.drawLine(viewport, ...B_LINE);
    await us.drawLine(viewport, { angle: 105, radius: 300 }, { angle: 115, radius: 300 });
    // 20 and 10 of the 60 degrees of the pleura.
    await expectPercentage(viewport, 50);
    await expect(us.drawnLines(viewport)).toHaveCount(3);
    await expect(us.drawnFans(viewport)).not.toHaveCount(0);

    await us.panel.showPercentage.click();
    await expect(us.percentage(viewport)).toHaveCount(0);
    await us.panel.showPercentage.click();
    await expectPercentage(viewport, 50);

    // The overlay switch hides the fans and the percentage, and keeps the lines.
    await us.panel.showOverlay.click();
    await expect(us.drawnFans(viewport)).toHaveCount(0);
    await expect(us.percentage(viewport)).toHaveCount(0);
    await expect(us.drawnLines(viewport)).toHaveCount(3);
    await us.panel.showOverlay.click();
    await expect(us.drawnFans(viewport)).not.toHaveCount(0);
    await expectPercentage(viewport, 50);

    // Cine plays the frames, and the overlay follows them: only frame 1 has lines.
    await mainToolbarPageObject.moreTools.click();
    await us.cineMenuItem.click();
    await us.cinePlayPause.click();
    await expect(viewport.overlayText.bottomRight.instanceNumber).not.toContainText('(1/94)');
    await us.cinePlayPause.click();
    await expect(us.percentage(viewport)).toHaveText('B-Line/Pleura : 0.00 %');
    await expect(us.drawnLines(viewport)).toHaveCount(0);
    await us.panel.frameRows.first().click();
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/94)');
    await expectPercentage(viewport, 50);

    // A hidden B-line no longer counts, and counts again once shown.
    await rightPanelPageObject.measurementsPanel.select();
    const firstBLine = rightPanelPageObject.measurementsPanel.panel.nthMeasurement(1);
    await firstBLine.toggleVisibility();
    await expect(us.drawnLines(viewport)).toHaveCount(2);
    await expectPercentage(viewport, 100 / 6);
    await firstBLine.toggleVisibility();
    await expect(us.drawnLines(viewport)).toHaveCount(3);
    await expectPercentage(viewport, 50);
  });

  test('starts a new session when the mode is entered again', async ({
    page,
    viewportPageObject,
  }) => {
    let viewport = await viewportPageObject.active;
    await us.panel.pleuraLine.click();
    await us.drawLine(viewport, ...PLEURA);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/0']);

    // Leave for the work list, and come back with the browser history. The
    // work list replaces its entry with its data source once it shows.
    const viewerUrl = page.url();
    await us.returnToWorkList.click();
    await page.waitForURL(
      url => url.pathname === '/' && url.searchParams.get('dataSources') === 'ohif'
    );
    await page.goBack();
    await page.waitForURL(viewerUrl);
    viewport = await viewportPageObject.active;
    await expect(viewport.overlayText.bottomRight.instanceNumber).toContainText('(1/94)');
    await waitForViewportsRendered(page);

    await expect(us.moreToolsPrimary).toHaveAttribute('data-tool', 'UltrasoundPleuraBLineTool');
    await expect(us.moreToolsPrimary).toHaveAttribute('data-active', 'true');
    // One overlay, and none of the lines of the last session.
    await expect(us.percentage(viewport)).toHaveCount(1);
    await expect(us.percentage(viewport)).toHaveText('B-Line/Pleura : 0.00 %');
    await expect(us.drawnLines(viewport)).toHaveCount(0);
    await expect(us.panel.frameRows).toHaveCount(0);

    await us.panel.pleuraLine.click();
    await us.drawLine(viewport, ...PLEURA);
    await us.panel.bLine.click();
    await us.drawLine(viewport, ...B_LINE);
    await expect.poll(() => us.panel.readFrames()).toEqual(['1/1/1']);
    await expectPercentage(viewport, 100 / 3);
  });
});
