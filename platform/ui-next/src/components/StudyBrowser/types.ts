import type { ComponentProps, ComponentType, MouseEventHandler } from 'react';

import type { StudyBrowserSort } from '../StudyBrowserSort';
import type { Thumbnail } from '../Thumbnail';

type ThumbnailProps = ComponentProps<typeof Thumbnail>;

/**
 * One series of a study. The thumbnail list passes a row on to its
 * `Thumbnail` and sets the selection, the layout, the handlers and the menu
 * itself.
 */
export type StudyBrowserThumbnail = Omit<
  ThumbnailProps,
  | 'isActive'
  | 'onClick'
  | 'onDoubleClick'
  | 'onClickUntrack'
  | 'thumbnailType'
  | 'viewPreset'
  | 'ThumbnailMenuItems'
> & {
  /** A `thumbnailNoImage` series is listed as a row in both layouts. */
  componentType: 'thumbnail' | 'thumbnailNoImage';
};

/** A study and its series, in the order they are shown. */
export type StudyBrowserStudy = {
  studyInstanceUid: string;
  date?: string;
  description?: string;
  modalities?: string;
  numInstances?: number;
  displaySets?: readonly StudyBrowserThumbnail[];
};

export type StudyBrowserTab = {
  name: string;
  label: string;
  studies: readonly StudyBrowserStudy[];
};

/** The id of the selected preset, `thumbnails` or `list`, is the layout of the series. */
export type StudyBrowserViewPreset = {
  id: string;
  selected?: boolean;
};

/** Called with the display set instance UID of the series. */
type SeriesHandler = (displaySetInstanceUID: string) => void;

export type StudyItemProps = Pick<
  StudyBrowserStudy,
  'date' | 'description' | 'modalities' | 'numInstances' | 'displaySets'
> & {
  StudyInstanceUID: string;
  /** Whether the study is open when it mounts. */
  isActive?: boolean;
  /** Whether the series are shown. The study opens or closes when this changes. */
  isExpanded?: boolean;
  onClick?: MouseEventHandler<HTMLDivElement>;
  activeDisplaySetInstanceUIDs?: readonly string[];
  onClickThumbnail: SeriesHandler;
  onDoubleClickThumbnail: SeriesHandler;
  onClickUntrack: SeriesHandler;
  viewPreset?: string;
  ThumbnailMenuItems?: ThumbnailProps['ThumbnailMenuItems'];
  StudyMenuItems?: ComponentType<{ StudyInstanceUID: string }>;
};

export type StudyBrowserViewOptionsProps = {
  tabs: readonly StudyBrowserTab[];
  activeTabName: string;
  onSelectTab: (tabName: string) => void;
};

export type StudyBrowserProps = {
  tabs: readonly StudyBrowserTab[];
  activeTabName: string;
  /** The studies whose series are shown. A click on a study calls `onClickStudy`. */
  expandedStudyInstanceUIDs: readonly string[];
  activeDisplaySetInstanceUIDs?: StudyItemProps['activeDisplaySetInstanceUIDs'];
  onClickTab?: StudyBrowserViewOptionsProps['onSelectTab'];
  onClickStudy?: (studyInstanceUid: string) => void;
  onClickThumbnail?: SeriesHandler;
  onDoubleClickThumbnail?: SeriesHandler;
  onClickUntrack?: SeriesHandler;
  /** Read by the sort picker that `showSettings` shows. */
  servicesManager?: ComponentProps<typeof StudyBrowserSort>['servicesManager'];
  showSettings?: boolean;
  viewPresets?: readonly StudyBrowserViewPreset[];
  ThumbnailMenuItems?: StudyItemProps['ThumbnailMenuItems'];
  StudyMenuItems?: StudyItemProps['StudyMenuItems'];
};
