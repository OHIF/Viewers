import { PanelStudyBrowser } from './Panels';
import i18n from 'i18next';

function getPanelModule() {
  return [
    {
      name: 'seriesList',
      iconName: 'tab-studies',
      iconLabel: 'Studies',
      label: i18n.t('SidePanel:Studies'),
      component: PanelStudyBrowser,
    },
  ];
}

export default getPanelModule;
