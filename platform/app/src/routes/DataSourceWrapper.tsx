import { useEffect, useEffectEvent, useState, type ComponentType } from 'react';
import { ExtensionManager, MODULE_TYPES } from '@ohif/core';
import { useParams } from 'react-router';
import useSearchParams from '../hooks/useSearchParams';
import { useAppConfig } from '@state';
import { useStudyListQuery } from '../hooks';

export type WorkListProps = withAppTypes & {
  data: any[];
  dataTotal: number;
  dataSource: any;
  isLoadingData: boolean;
  hasFetchedOnce?: boolean;
  isDataSourceInitialized?: boolean;
  dataPath?: string;
  onRefresh: () => void;
};

/**
 * Uses route properties to determine the data source that should be passed
 * to the child layout template. In some instances, initiates requests and
 * passes data as props.
 *
 * @param {object} props
 * @param {function} props.children - Layout Template React Component
 */
function DataSourceWrapper(props: withAppTypes<{ children: ComponentType<WorkListProps> }>) {
  const { servicesManager, extensionManager } = props;
  const { children: LayoutTemplate, ...rest } = props;
  const params = useParams();
  const lowerCaseSearchParams = useSearchParams({ lowerCaseKeys: true });
  const query = useSearchParams();
  const [appConfig] = useAppConfig();

  // Keep the source and the path used to open studies in one selection.
  // A configuration update may replace a source without changing its name.
  const [selection, setSelection] = useState(() => {
    let name = lowerCaseSearchParams.get('datasources');
    if (!name && !appConfig.defaultDataSourceName) {
      // Historical configurations may omit a default.
      name = extensionManager
        .getModulesByType(MODULE_TYPES.DATA_SOURCE)
        .flatMap(({ module }) => module)
        .filter(ds => ds.type === 'webApi')
        .map(ds => ds.name)
        .find(id => extensionManager.getDataSources(id)?.[0]);
    }
    const source = name
      ? extensionManager.getDataSources(name)?.[0]
      : extensionManager.getActiveDataSource()?.[0];
    if (!source) {
      throw new Error(`No data source found for ${name || 'the worklist'}`);
    }
    return { dataSource: source, dataSourcePath: name ? `/${name}` : '' };
  });
  const { dataSource, dataSourcePath } = selection;
  const [initialized, setInitialized] = useState<typeof selection>();
  const [failure, setFailure] = useState<{ selection: typeof selection; error: unknown }>();
  const isDataSourceInitialized = initialized === selection;
  const { studies, isLoading, hasFetchedOnce, refresh } = useStudyListQuery({
    dataSource,
    isDataSourceInitialized,
    servicesManager,
  });

  // Read the URL on activation. Updating search filters alone does not
  // require the server to initialize again.
  const initialize = useEffectEvent(async source => source.initialize({ params, query }));
  useEffect(() => {
    let current = true;
    initialize(selection.dataSource).then(
      () => {
        if (current) {
          setInitialized(selection);
        }
      },
      error => {
        if (current) {
          setFailure({ selection, error });
        }
      }
    );
    return () => {
      current = false;
    };
  }, [selection]);

  useEffect(() => {
    const sub = extensionManager.subscribe(
      ExtensionManager.EVENTS.ACTIVE_DATA_SOURCE_CHANGED,
      () => {
        refresh();
        setSelection({ dataSource: extensionManager.getActiveDataSource()[0], dataSourcePath: '' });
      }
    );
    return () => sub.unsubscribe();
  }, [extensionManager, refresh]);

  if (failure?.selection === selection) {
    throw failure.error;
  }

  return (
    <LayoutTemplate
      {...rest}
      data={studies}
      dataTotal={studies.length}
      dataPath={dataSourcePath}
      dataSource={dataSource}
      isLoadingData={isLoading}
      hasFetchedOnce={hasFetchedOnce}
      isDataSourceInitialized={isDataSourceInitialized}
      onRefresh={refresh}
    />
  );
}

export default DataSourceWrapper;
