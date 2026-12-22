import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useDisplaySets, useSystem, utils } from '@ohif/core';
import { useImageViewer, useViewportGrid, StudyBrowser, Separator } from '@ohif/ui-next';
import type { StudyBrowserStudy, StudyBrowserThumbnail } from '@ohif/ui-next';
import type { Types } from '@ohif/core';

import MoreDropdownMenu from '../../Components/MoreDropdownMenu';
import getStudiesForPatientByMRN from '../getStudiesForPatientByMRN';
import requestDisplaySetCreationForStudy from '../requestDisplaySetCreationForStudy';
import { PanelStudyBrowserHeader } from './PanelStudyBrowserHeader';
import { defaultActionIcons, defaultViewPresets } from './constants';
import { resolveThumbnailDetails } from './resolveThumbnailDetails';
import { SeriesThumbnail } from './SeriesThumbnail';
import type { viewPreset } from './types';

const { formatDate, formatTime, createStudyBrowserTabs, thumbnailNoImageModalities } = utils;
type CallbackCustomization = Types.CallbackCustomization;
type DetailOptions = Parameters<typeof resolveThumbnailDetails>[0];
/** A study of the list, before its series are added. */
type ListedStudy = Omit<StudyBrowserStudy, 'displaySets'>;
/** A series, with the study that lists it. */
type SeriesRow = StudyBrowserThumbnail & { StudyInstanceUID: string };

function ThumbnailMenu(props) {
  return (
    <MoreDropdownMenu
      {...props}
      menuItemsKey="studyBrowser.thumbnailMenuItems"
    />
  );
}

function StudyMenu(props) {
  return (
    <MoreDropdownMenu
      {...props}
      menuItemsKey="studyBrowser.studyMenuItems"
    />
  );
}

async function studiesForPatient(dataSource, uid: string): Promise<ListedStudy[]> {
  const current = await dataSource.query.studies.search({ studyInstanceUid: uid });
  let studies = current;
  try {
    studies = await getStudiesForPatientByMRN(dataSource, current);
  } catch (error) {
    console.warn('Could not retrieve prior studies', error);
  }
  return studies.map(study => ({
    studyInstanceUid: study.studyInstanceUid,
    date: formatDate(study.date) || '',
    description: study.description,
    modalities: study.modalities,
    numInstances: Number(study.instances),
  }));
}

function useStudies(dataSource, primary: readonly string[]) {
  const [studies, setStudies] = useState<ListedStudy[]>([]);
  useEffect(() => {
    let current = true;
    const byId = new Map();
    for (const uid of primary) {
      studiesForPatient(dataSource, uid)
        .then(results => {
          if (!current) {
            return;
          }
          for (const study of results) {
            byId.set(study.studyInstanceUid, study);
          }
          setStudies([...byId.values()]);
        })
        .catch(error => console.warn('Could not retrieve study', error));
    }
    return () => {
      current = false;
    };
  }, [primary, dataSource]);
  return studies;
}

type BrowserProps = {
  trackedSeries?: readonly string[];
  onClickUntrack?: (displaySetInstanceUID: string) => void;
};

/**
 * The study browser of the primary studies of the viewer. What it holds (the
 * listed studies, the tab, the open studies, the layout and a pending reveal)
 * belongs to one list of primary studies. Other UIDs mount a new browser, so
 * no study of the previous list is shown while the new requests wait or after
 * they fail. A new array with the same UIDs keeps the browser.
 */
export default function PanelStudyBrowser(props: BrowserProps) {
  const { StudyInstanceUIDs } = useImageViewer();
  return (
    <PrimaryStudiesPanel
      key={JSON.stringify(StudyInstanceUIDs)}
      primaryStudyInstanceUIDs={StudyInstanceUIDs}
      {...props}
    />
  );
}

function PrimaryStudiesPanel({
  primaryStudyInstanceUIDs,
  trackedSeries,
  onClickUntrack,
}: BrowserProps & { primaryStudyInstanceUIDs: readonly string[] }) {
  // The key gives this browser one list of UIDs. It keeps the array it mounted
  // with, so a new array with the same UIDs does not request the studies again.
  const [StudyInstanceUIDs] = useState(primaryStudyInstanceUIDs);
  const { servicesManager, commandsManager, extensionManager } = useSystem();
  const { displaySetService, customizationService } = servicesManager.services;
  const [dataSource] = extensionManager.getActiveDataSource();
  const studyDisplayList = useStudies(dataSource, StudyInstanceUIDs);
  const [{ activeViewportId, viewports, isHangingProtocolLayout }] = useViewportGrid();
  const studyMode =
    (customizationService.getCustomization('studyBrowser.studyMode') as string) || 'all';
  const [activeTabName, setActiveTabName] = useState(studyMode);
  const [expandedStudyInstanceUIDs, setExpandedStudyInstanceUIDs] = useState(() =>
    studyMode === 'primary' ? StudyInstanceUIDs.slice(0, 1) : [...StudyInstanceUIDs]
  );
  const [viewPresets, setViewPresets] = useState<viewPreset[]>(
    () => customizationService.getCustomization('studyBrowser.viewPresets') ?? defaultViewPresets
  );
  const [actionIcons, setActionIcons] = useState(defaultActionIcons);
  const updateActionIconValue = ({ id }) =>
    setActionIcons(previous =>
      previous.map(icon => (icon.id === id ? { ...icon, value: !icon.value } : icon))
    );
  const updateViewPresetValue = preset => {
    if (preset) {
      setViewPresets(previous =>
        previous.map(item => ({ ...item, selected: item.id === preset.id }))
      );
    }
  };

  const pendingScroll = useRef<string | undefined>(undefined);
  const activeSets = useDisplaySets();
  const items = customizationService.getCustomization('studyBrowser.thumbnailDetails');
  const sources = customizationService.getCustomization(
    'studyBrowser.thumbnailDetailSources'
  ) as DetailOptions['sources'];
  const tests = customizationService.getCustomization(
    'studyBrowser.thumbnailDetailTests'
  ) as DetailOptions['tests'];
  const displaySets = activeSets
    .filter(ds => !ds.excludeFromThumbnailBrowser)
    .map((displaySet): SeriesRow => {
      const { displaySetInstanceUID, thumbnailSrc, Modality } = displaySet;
      const noImage =
        thumbnailNoImageModalities.includes(Modality) ||
        displaySet.unsupported ||
        thumbnailSrc === null;
      return {
        displaySetInstanceUID,
        description: displaySet.SeriesDescription || '',
        seriesNumber: displaySet.SeriesNumber,
        modality: Modality,
        numInstances: displaySet.numImageFrames ?? displaySet.instances?.length,
        countIcon: displaySet.countIcon,
        messages: displaySet.messages,
        StudyInstanceUID: displaySet.StudyInstanceUID,
        componentType: noImage ? 'thumbnailNoImage' : 'thumbnail',
        imageSrc: thumbnailSrc,
        children: !noImage && !thumbnailSrc ? <SeriesThumbnail displaySet={displaySet} /> : null,
        dragData: { type: 'displayset', displaySetInstanceUID },
        isTracked: trackedSeries?.includes(displaySet.SeriesInstanceUID),
        details: resolveThumbnailDetails({
          items,
          displaySet,
          sources,
          tests,
          formatters: { formatDate, formatTime },
        }),
      };
    });
  const tabs = createStudyBrowserTabs(
    StudyInstanceUIDs,
    studyDisplayList,
    displaySets,
    undefined,
    displaySetService
  );

  // A series made in the viewer opens its study, in a tab that lists it, and
  // the browser scrolls to its thumbnail when that is shown, which can be in a
  // later render. A series that is not listed has no thumbnail to wait for.
  const reveal = useEffectEvent((displaySet: AppTypes.DisplaySet) => {
    const { StudyInstanceUID: studyId, displaySetInstanceUID } = displaySet;
    const lists = (tabName: string) =>
      tabs
        .find(tab => tab.name === tabName)
        ?.studies.some(study => study.studyInstanceUid === studyId);
    if (displaySet.excludeFromThumbnailBrowser || !lists('all')) {
      return;
    }
    pendingScroll.current = displaySetInstanceUID;
    setExpandedStudyInstanceUIDs(previous =>
      previous.includes(studyId) ? previous : [...previous, studyId]
    );
    if (!lists(activeTabName)) {
      setActiveTabName(StudyInstanceUIDs.includes(studyId) ? 'primary' : 'all');
    }
  });
  useEffect(() => {
    const subscription = displaySetService.subscribe(
      displaySetService.EVENTS.DISPLAY_SETS_ADDED,
      ({
        displaySetsAdded,
        options,
      }: {
        displaySetsAdded: AppTypes.DisplaySet[];
        options?: { madeInClient?: boolean };
      }) => {
        const last = displaySetsAdded.at(-1);
        if (options?.madeInClient && last) {
          reveal(last);
        }
      }
    );
    return () => subscription.unsubscribe();
  }, [displaySetService]);

  useEffect(() => {
    if (pendingScroll.current) {
      const element = document.getElementById('thumbnail-' + pendingScroll.current);
      if (element) {
        element.scrollIntoView({ behavior: 'smooth' });
        pendingScroll.current = undefined;
      }
    }
  }, [tabs, expandedStudyInstanceUIDs, activeTabName]);

  function handleStudyClick(studyId: string) {
    if (expandedStudyInstanceUIDs.includes(studyId)) {
      setExpandedStudyInstanceUIDs(previous => previous.filter(id => id !== studyId));
      return;
    }
    setExpandedStudyInstanceUIDs(previous => [...previous, studyId]);
    requestDisplaySetCreationForStudy(dataSource, displaySetService, studyId, true);
  }

  async function openThumbnail(displaySetInstanceUID: string) {
    const custom = customizationService.getCustomization(
      'studyBrowser.thumbnailDoubleClickCallback'
    ) as CallbackCustomization;
    for (const callback of custom?.callbacks ?? []) {
      const handler = callback({
        activeViewportId,
        commandsManager,
        servicesManager,
        isHangingProtocolLayout,
        appConfig: extensionManager.appConfig,
      });
      await handler(displaySetInstanceUID);
    }
  }

  const activePane = viewports.get(activeViewportId);
  const activeDisplaySetInstanceUIDs = [
    ...(activePane?.displaySetInstanceUIDs ?? []),
    ...Object.entries(activePane?.assignment?.display?.collections ?? {})
      .filter(([, access]) => access !== 'hide')
      .map(([id]) => id),
  ];
  const opened = activePane?.assignment?.opened;
  if (opened && activePane.assignment.display?.collections?.[opened] !== 'hide') {
    activeDisplaySetInstanceUIDs.push(opened);
  }

  return (
    <>
      <>
        <PanelStudyBrowserHeader
          viewPresets={viewPresets}
          updateViewPresetValue={updateViewPresetValue}
          actionIcons={actionIcons}
          updateActionIconValue={updateActionIconValue}
        />
        <Separator
          orientation="horizontal"
          className="bg-background"
          thickness="2px"
        />
      </>

      <StudyBrowser
        tabs={tabs}
        servicesManager={servicesManager}
        activeTabName={activeTabName}
        expandedStudyInstanceUIDs={expandedStudyInstanceUIDs}
        onClickStudy={handleStudyClick}
        onClickTab={clickedTabName => {
          setActiveTabName(clickedTabName);
        }}
        onClickUntrack={onClickUntrack}
        onClickThumbnail={() => {}}
        onDoubleClickThumbnail={openThumbnail}
        activeDisplaySetInstanceUIDs={activeDisplaySetInstanceUIDs}
        showSettings={actionIcons.find(icon => icon.id === 'settings')?.value}
        viewPresets={viewPresets}
        ThumbnailMenuItems={ThumbnailMenu}
        StudyMenuItems={StudyMenu}
      />
    </>
  );
}
