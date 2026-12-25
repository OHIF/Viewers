import fusion from './fusion';
import SegmentPanel from './SegmentPanel';
import DoseViewport from './DoseViewport';

const id = '@acme/extension-review';

export default {
  id,
  getHangingProtocolModule: () => [{ name: fusion.id, protocol: fusion }],
  getPanelModule: ({ servicesManager }) => [
    {
      name: 'segments',
      component: props => (
        <SegmentPanel
          {...props}
          servicesManager={servicesManager}
        />
      ),
    },
  ],
  getViewportModule: () => [{ name: 'dose', component: DoseViewport }],
  getSopClassHandlerModule: () => [
    {
      name: 'dose',
      sopClassUids: ['1.2.840.10008.5.1.4.1.1.481.2'],
      getDisplaySetsFromSeries: instances => [{ instances }],
    },
  ],
};
