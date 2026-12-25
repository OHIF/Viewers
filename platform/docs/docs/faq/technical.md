---
id: technical
title: Technical FAQ
summary: Technical explanations and solutions for OHIF Viewer implementation challenges, including required metadata fields, handling large volumes for MPR/rendering, dynamically loading measurements, customizing series sorting, and addressing common rendering issues.
---

# Technical FAQ

* [How to add a custom icon to the viewport corners](./add-viewport-icon.md)


## Viewer opens but does not show any thumbnails

Thumbnails may not appear in your DICOMWeb application for various reasons. This guide focuses on one primary scenario, which is you are using
the `supportsWildcard: true` in your configuration file while your sever does not support it.
One

For instance for the following filtering in the worklist tab we send this request

![](../assets/img/filtering-worklist.png)

`https://d33do7qe4w26qo.cloudfront.net/dicomweb/studies?PatientName=*Head*&limit=101&offset=0&fuzzymatching=false&includefield=00081030%2C00080060`

Which our server can respond properly. If your server does not support this type of filtering, you can disable it by setting `supportsWildcard: false` in your configuration file,
or edit your server code to support it for instance something like

```js
Pseudocode:
For each filter in filters:
    if filter.value contains "*":
        Convert "*" to SQL LIKE wildcard ("%")
        Add "metadataField LIKE ?" to query
    else:
        Add "metadataField = ?" to query
```



## What are the list of required metadata for the OHIF Viewer to work?

When you use the DICOM JSON data source, the viewer does not query a DICOMweb server for missing instance metadata later. The JSON file must therefore contain the metadata that OHIF needs to create display sets, render pixels, sort instances, and enable modality-specific tools.

The minimum set depends on the modality and on the features that you want to support. The tables below are a practical starting point for generated DICOM JSON files. If you do not need to reduce the JSON payload size, keep the source DICOM metadata and do not remove tags.

### Baseline Image Metadata

| Scope | Include these tags | Why |
| --- | --- | --- |
| Identity and routing | `StudyInstanceUID`, `SeriesInstanceUID`, `SOPInstanceUID`, `SOPClassUID`, `Modality` | OHIF uses these tags to group instances into studies, series, and display sets, and to select the SOP class handler. |
| Pixel description | `Rows`, `Columns`, `SamplesPerPixel`, `PhotometricInterpretation`, `BitsAllocated`, `BitsStored`, `HighBit`, `PixelRepresentation` | The metadata provider and the image loader use these tags to decode the pixel data. |
| Color pixel data | `PlanarConfiguration` when `SamplesPerPixel` is greater than `1` | DICOM makes this tag Type 1C for color data. The tag gives the order of the color samples. |
| Geometry and measurements | `PixelSpacing`, `PixelAspectRatio` (only when the aspect ratio is not 1:1), `ImagePositionPatient`, `ImageOrientationPatient`, `FrameOfReferenceUID` | OHIF uses these tags for calibrated measurements, stack geometry, MPR, segmentation overlays, and alignment between series. |
| Sorting and user context | `InstanceNumber`, `SeriesNumber`, `SeriesDate`, `SeriesTime`, `StudyDescription`, `SeriesDescription` | These tags give a stable order and useful labels in the study browser. |

### Rendering Metadata

For grayscale images, include these tags when the source object has them:

- `RescaleIntercept`, `RescaleSlope`: the Modality LUT that converts stored pixel values. CT images always have these tags. Many MR images do not have them.
- `WindowCenter`, `WindowWidth`, and `VOILUTFunction`, or `VOILUTSequence`: the VOI LUT for the initial display.

Do not add empty or invented values to satisfy a generic metadata template. For example, an RGB ultrasound image does not need `WindowCenter` and `WindowWidth`. If a tag is optional for the image type and you do not have a valid value, omit the tag.

### Feature and Modality Metadata

| Feature or modality | Additional tags and sequences | Notes |
| --- | --- | --- |
| CT, MR | `PixelSpacing`, `RescaleIntercept`, `RescaleSlope`, `WindowCenter`, `WindowWidth` | These are the common tags for calibrated grayscale display and measurements. |
| DX, CR, MG, XA (projection radiography) | `ImagerPixelSpacing`, `PixelSpacing` when present, `PixelSpacingCalibrationType`, `EstimatedRadiographicMagnificationFactor` | Many projection images have `ImagerPixelSpacing` (the detector plane) and no `PixelSpacing`. OHIF uses these tags to calibrate measurements. |
| MPR and volume tools | `ImagePositionPatient`, `ImageOrientationPatient`, `PixelSpacing`, `FrameOfReferenceUID` | Without patient-space geometry, MPR and spatial tools do not work correctly. |
| Any multi-frame image object | `NumberOfFrames` | OHIF creates one image ID for each frame. Copy the value from the source object. |
| Enhanced multi-frame (for example Enhanced CT, Enhanced MR) | `SharedFunctionalGroupsSequence`, `PerFrameFunctionalGroupsSequence` | These objects keep the pixel spacing, the plane position, and the plane orientation in the functional groups, not at the top level. |
| US, including cine | `NumberOfFrames`, `FrameTime`, `SequenceOfUltrasoundRegions` | OHIF uses `SequenceOfUltrasoundRegions` for calibrated ultrasound measurements. |
| Color US or RGB images | `SamplesPerPixel`, `PhotometricInterpretation`, `PlanarConfiguration` | `PlanarConfiguration` is required when the pixel data has more than one sample for each pixel. |
| Palette color images | `RedPaletteColorLookupTableDescriptor`, `GreenPaletteColorLookupTableDescriptor`, `BluePaletteColorLookupTableDescriptor`, and the three `...PaletteColorLookupTableData` tags | These tags are required when `PhotometricInterpretation` is `PALETTE COLOR`. The data tags are usually a `BulkDataURI`. |
| PT with SUV correction | `RadiopharmaceuticalInformationSequence`, `SeriesDate`, `SeriesTime`, `CorrectedImage`, `Units`, `DecayCorrection`, `AcquisitionDate`, `AcquisitionTime`, `PatientWeight` | The radiopharmaceutical sequence must include `RadionuclideHalfLife`, `RadionuclideTotalDose`, and `RadiopharmaceuticalStartDateTime` or `RadiopharmaceuticalStartTime`. |
| Dynamic or multi-frame PT | `FrameReferenceTime`, `ActualFrameDuration` when available | These tags give the timing of each PET frame. |
| SEG | `FrameOfReferenceUID`, `ReferencedSeriesSequence`, `SharedFunctionalGroupsSequence`, `PerFrameFunctionalGroupsSequence` | OHIF uses these tags to put the segmentation frames on the referenced images. |
| RTSTRUCT | `ReferencedFrameOfReferenceSequence`, `ReferencedSeriesSequence` when present, `ROIContourSequence`, `StructureSetROISequence`, `RTROIObservationsSequence` | The RT Structure Set IOD has no top-level `FrameOfReferenceUID`. OHIF reads the frame of reference from `ReferencedFrameOfReferenceSequence`. OHIF reads the referenced series from `ReferencedSeriesSequence`, or else from the `RTReferencedStudySequence` in `ReferencedFrameOfReferenceSequence`. |
| SR | `ConceptNameCodeSequence`, `ContentSequence`, `ContentTemplateSequence`, `CurrentRequestedProcedureEvidenceSequence`, `CodingSchemeIdentificationSequence` | OHIF uses these sequences for the report content and the measurement references. |
| PDF | `EncapsulatedDocument` | This tag contains the PDF document, usually as a `BulkDataURI`. |
| Video | `NumberOfFrames` | OHIF uses this tag as the video frame count. |

### DICOM JSON Specific Notes

- Put the URL of the DICOM file next to the `metadata` object of each instance. The URL is not a DICOM tag.
- Use the same study, series, and instance UIDs at every level of the JSON file. The DICOM JSON data source merges the study and series metadata into each instance.
- A `frame` query parameter in an image URL is the DICOM frame number. The first frame is `frame=1`, as in WADO-RS `/frames/1` and in `ReferencedFrameNumber`. Do not use `frame=0`.
- `NumberOfFrames` must match the source object and the image URLs. A wrong value makes OHIF create the wrong number of image IDs.

### Optional Metadata

Other DICOM attributes are not required for basic rendering, but they improve the viewer experience. These include patient demographics, study information, series information, instance information, acquisition details, and frame information.


## How do I handle large studies for MPR and volume rendering?

Use a planar acquisition view for a direct image read. Switching to an
oblique plane or adding a fusion layer can require a volume. Check whether
the problem is image retrieval, the image cache or GPU texture allocation
before changing quality settings.

- Use `volumeRetrieveOptions` on a data source to change progressive retrieval.
- Review `maxCacheSize` in bytes for the client image cache.
- For GPU texture pressure, evaluate the `cornerstone.gpuSettingsPreset`
  customization and `lossyDownsampling` options on the target hardware.
  Inspect the fidelity indicator while interacting and after rendering
  settles. See [rendering settings](../configuration/configurationFiles.md#rendering-and-editing).

The viewer no longer reads `useNorm16Texture`, `preferSizeOverAccuracy` or
`useSharedArrayBuffer`. Remove those entries and use the standard viewer
configuration in place of `default_16bit.js`.

## How do I show stored measurements in a viewport?

Open a DICOM SR through the grid. Its handler resolves the referenced images
and opens the measurements read-only in that viewport. **Load** shares the
same measurements with compatible viewports and unlocks them where editing
is allowed. Opening the same row again shows your edits. To read the stored
report again, delete the loaded report and reopen its row.

```ts
const { viewportGridService, measurementService } = servicesManager.services;
const viewportId = viewportGridService.getActiveViewportId();
await viewportGridService.open(viewportId, reportDisplaySetId);
```

After the viewport has committed its source and collections, read the
measurements and their access in that viewport.

```ts
const rows = measurementService.getViewportMeasurements(viewportId);
const stored = rows.map(row => ({ uid: row.uid, display: row.viewport }));
```

For application annotations that already have Cornerstone geometry and
image references, add them to the default collection as read-only. See the [route example](../platform/modes/routes.md).
The tracking panel follows the tracking workflow. A panel that should list
all measurements in the viewport can use `getViewportMeasurements` directly.

## How do I sort the series in the study panel by a specific value

You need to enable the experimental StudyBrowserSort component by setting the `experimentalStudyBrowserSort` to true in your config file. This will add a dropdown in the study panel to sort the series by a specific value. This component is experimental
since we are re-deigning the study panel and it might change in the future, but the functionality will remain the same.

```js
{
  experimentalStudyBrowserSort: true,
}
```
The component will appear in the study panel and will allow you to sort the series by a specific value. It comes with 3 default sorting functions, Series Number, Series Image Count, and Series Date.

You can sort the series in the study panel by a specific value by adding a custom sorting function in the customizationModule, you can use the existing customizationModule in `extensions/default/src/getCustomizationModule.tsx` or create your own in your extension.

The value to be used for the entry is `studyBrowser.sortFunctions` and should be under the `default` key.

### Example

```js
export default function getCustomizationModule({ servicesManager, extensionManager }) {
  return [
    {
      name: 'default',
      value: [

        {
          id: 'studyBrowser.sortFunctions',
          values: [
            {
              label: 'Series Number',
              sortFunction: (a, b) => {
                return a?.SeriesNumber - b?.SeriesNumber;
              },
            },
            // Add more sort functions as needed
          ],
        },
      ],
    },
  ];
}
```

### Explanation
This function will be retrieved by the StudyBrowserSort component and will be used to sort all displaySets, it will reflect in all parts of the app since it works at the displaySetService level, which means the thumbnails in the study panel will also be sorted by the desired value.
You can define multiple functions and pick which sort to use via the dropdown in the StudyBrowserSort component that appears in the study panel.


## How can i change the sorting of the thumbnail / study panel / study browser
We are currently redesigning the study panel and the study browser. During this process, you can enable our undesigned component via the `experimentalStudyBrowserSort` flag. This will look like:

![alt text](study-sorting.png)

You can also add your own sorting functions by utilizing the `customizationService` and adding the `studyBrowser.sortFunctions` key, as shown below:

```
customizationService.addModeCustomizations([
  {
    id: 'studyBrowser.sortFunctions',
    values: [{
      label: 'Series Images',
      sortFunction: (a, b) => {
        return a?.numImageFrames - b?.numImageFrames;
      },
    }],
  },
]);
```

:::note
Notice the arrays and objects, the values are arrays
:::


## How do I change which modalities show cine controls?

Set the `autoCineModalities` customization to an array of modality codes.
The default is `['OT', 'US']`. Dynamic sources also expose dimension group
controls. See [Cine Service](../platform/services/ui/cine-service.md) for
playback and synchronization.
