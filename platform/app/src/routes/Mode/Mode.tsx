import React, { useState, useEffect } from 'react';
import { useParams, useLocation } from 'react-router';
import { useNavigate } from 'react-router-dom';
import { ImageViewerProvider, DragAndDropProvider } from '@ohif/ui-next';
import { useSearchParams } from '../../hooks';
import { useAppConfig } from '@state';
import ViewportGrid from '../../components/ViewportGrid';
import Compose from './Compose';
import { UnsavedChangesGuard } from './UnsavedChangesGuard';
import {
  prepareRoute,
  enterRoute,
  type ModeRouteProps,
  type RouteEntry,
  type PreparedRoute,
} from './modeSession';

export type { ValidateModeEntryProps } from './modeSession';

export default function ModeRoute(props: ModeRouteProps) {
  const location = useLocation();
  // A new history entry has a new lifetime, even between studies in the same mode.
  return (
    <>
      <UnsavedChangesGuard servicesManager={props.servicesManager} />
      <ModeSession
        key={[location.key, props.mode.id, props.dataSourceName].join('/')}
        {...props}
      />
    </>
  );
}

function ModeSession(props: ModeRouteProps) {
  const [appConfig] = useAppConfig();
  const location = useLocation();
  const params = useParams();
  const query = useSearchParams();
  const lowerCaseSearchParams = useSearchParams({ lowerCaseKeys: true });
  const navigate = useNavigate();
  // Capture inputs once for this history entry. In particular a new instance
  // of URLSearchParams on an unrelated render must not restart the catalog.
  const [entry] = useState<RouteEntry>(() => ({
    ...props,
    appConfig,
    location,
    params,
    query,
    lowerCaseSearchParams,
    navigate,
  }));
  const [prepared, setPrepared] = useState<PreparedRoute>();
  const [error, setError] = useState<Error>();

  useEffect(() => {
    const controller = new AbortController();
    prepareRoute(entry, controller.signal)
      .then(result => {
        if (result && !controller.signal.aborted) {
          setPrepared(result);
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setError(error);
        }
      });
    return () => controller.abort();
  }, [entry]);

  // Mount the layout first. Its grid and panels must receive the first
  // protocol assignment, including for synchronous and cached studies.
  useEffect(() => {
    if (prepared) {
      return enterRoute(entry, prepared, setError);
    }
  }, [entry, prepared]);

  if (error) {
    throw error;
  }
  if (!prepared) {
    return null;
  }
  const { leftPanels, rightPanels, ...layoutProps } = prepared.layout.props;
  return (
    <ImageViewerProvider StudyInstanceUIDs={prepared.studyInstanceUIDs}>
      <Compose components={prepared.providers}>
        <DragAndDropProvider>
          {React.createElement(prepared.layoutComponent, {
            ...layoutProps,
            ViewportGridComp: ViewportGrid,
          })}
        </DragAndDropProvider>
      </Compose>
    </ImageViewerProvider>
  );
}
