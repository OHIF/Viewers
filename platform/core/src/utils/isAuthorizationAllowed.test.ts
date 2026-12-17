import isAuthorizationAllowed, { AuthorizationDataSourceConfig } from './isAuthorizationAllowed';

const ROOT = 'https://archive.example.com/dicomweb';
const STUDY_URL = `${ROOT}/studies/1.2.3`;
const OTHER_URL = 'https://other.example.com/dicomweb/studies/1.2.3';

const dataSource = (settings: Partial<AuthorizationDataSourceConfig> = {}) => ({
  qidoRoot: ROOT,
  wadoRoot: ROOT,
  ...settings,
});

describe('isAuthorizationAllowed', () => {
  describe('the app configuration', () => {
    it('turns the header off for every request with allowAuthorization: false', () => {
      expect(
        isAuthorizationAllowed(
          { url: STUDY_URL, dataSourceConfig: dataSource({ allowAuthorization: true }) },
          {
            allowAuthorization: false,
            dangerouslySendAuthorizationHeaderHosts: ['archive.example.com'],
          }
        )
      ).toBe(false);
    });

    it('allows only its hosts for a request without a data source', () => {
      const appConfig = { dangerouslySendAuthorizationHeaderHosts: ['archive.example.com'] };

      expect(isAuthorizationAllowed({ url: STUDY_URL }, appConfig)).toBe(true);
      expect(isAuthorizationAllowed({ url: OTHER_URL }, appConfig)).toBe(false);
      expect(isAuthorizationAllowed({ url: STUDY_URL })).toBe(false);
    });

    it('allows any host with allowAuthorization: true for a request without a data source', () => {
      expect(isAuthorizationAllowed({ url: OTHER_URL }, { allowAuthorization: true })).toBe(true);
    });

    it('allows its hosts for the requests of every data source', () => {
      expect(
        isAuthorizationAllowed(
          { url: OTHER_URL, dataSourceConfig: dataSource() },
          { dangerouslySendAuthorizationHeaderHosts: ['other.example.com'] }
        )
      ).toBe(true);
    });

    it('allows any host with allowAuthorization: true, unless the data source sets hosts', () => {
      const appConfig = { allowAuthorization: true };

      expect(
        isAuthorizationAllowed({ url: OTHER_URL, dataSourceConfig: dataSource() }, appConfig)
      ).toBe(true);
      expect(
        isAuthorizationAllowed(
          {
            url: OTHER_URL,
            dataSourceConfig: dataSource({ allowAuthorizationHeaderHosts: ['third.example.com'] }),
          },
          appConfig
        )
      ).toBe(false);
    });
  });

  describe('the data source settings', () => {
    it('allow the origins of the data source roots and deny other hosts', () => {
      expect(isAuthorizationAllowed({ url: STUDY_URL, dataSourceConfig: dataSource() })).toBe(true);
      expect(isAuthorizationAllowed({ url: OTHER_URL, dataSourceConfig: dataSource() })).toBe(
        false
      );
    });

    it('allow a relative root on the origin of the viewer', () => {
      const config = { wadoRoot: '/dicomweb' };

      expect(
        isAuthorizationAllowed({ url: '/dicomweb/studies/1.2.3', dataSourceConfig: config })
      ).toBe(true);
      expect(isAuthorizationAllowed({ url: OTHER_URL, dataSourceConfig: config })).toBe(false);
    });

    it('turn the header off with allowAuthorization: false, also for the roots', () => {
      expect(
        isAuthorizationAllowed(
          { url: STUDY_URL, dataSourceConfig: dataSource({ allowAuthorization: false }) },
          { allowAuthorization: true }
        )
      ).toBe(false);
    });

    it('allow any host with allowAuthorization: true', () => {
      expect(
        isAuthorizationAllowed({
          url: OTHER_URL,
          dataSourceConfig: dataSource({ allowAuthorization: true }),
        })
      ).toBe(true);
    });

    it('allow more hosts with allowAuthorizationHeaderHosts', () => {
      const config = dataSource({ allowAuthorizationHeaderHosts: ['other.example.com'] });

      expect(isAuthorizationAllowed({ url: OTHER_URL, dataSourceConfig: config })).toBe(true);
      expect(isAuthorizationAllowed({ url: STUDY_URL, dataSourceConfig: config })).toBe(true);
    });
  });

  describe('the configurationByAe entry of the series', () => {
    const config = dataSource({
      configurationByAe: {
        NOAUTH: { allowAuthorization: false },
        ANYHOST: { allowAuthorization: true },
        OTHERHOST: { allowAuthorizationHeaderHosts: ['other.example.com'] },
      },
    });

    it('turns the header off for the series of its archive', () => {
      expect(
        isAuthorizationAllowed({
          url: STUDY_URL,
          dataSourceConfig: config,
          retrieveAETitle: 'NOAUTH',
        })
      ).toBe(false);
      expect(isAuthorizationAllowed({ url: STUDY_URL, dataSourceConfig: config })).toBe(true);
    });

    it('allows any host for the series of its archive', () => {
      expect(
        isAuthorizationAllowed({
          url: OTHER_URL,
          dataSourceConfig: config,
          retrieveAETitle: 'anyhost ',
        })
      ).toBe(true);
      expect(
        isAuthorizationAllowed({
          url: OTHER_URL,
          dataSourceConfig: config,
          retrieveAETitle: 'ELSE',
        })
      ).toBe(false);
    });

    it('allows its hosts for the series of its archive', () => {
      expect(
        isAuthorizationAllowed({
          url: OTHER_URL,
          dataSourceConfig: config,
          retrieveAETitle: ['ELSE', 'OTHERHOST'],
        })
      ).toBe(true);
    });
  });

  describe('the authorizationLimit of a data source whose configuration comes from a URL', () => {
    it('denies the roots of the configuration from the URL', () => {
      expect(
        isAuthorizationAllowed({
          url: STUDY_URL,
          dataSourceConfig: dataSource({ authorizationLimit: {} }),
        })
      ).toBe(false);
    });

    it('allows its own hosts', () => {
      expect(
        isAuthorizationAllowed({
          url: STUDY_URL,
          dataSourceConfig: dataSource({
            authorizationLimit: { allowAuthorizationHeaderHosts: ['archive.example.com'] },
          }),
        })
      ).toBe(true);
    });

    it('ignores the settings from the URL that allow the header', () => {
      expect(
        isAuthorizationAllowed({
          url: STUDY_URL,
          dataSourceConfig: dataSource({
            allowAuthorization: true,
            allowAuthorizationHeaderHosts: ['archive.example.com'],
            configurationByAe: { ARCHIVE: { allowAuthorization: true } },
            authorizationLimit: {},
          }),
          retrieveAETitle: 'ARCHIVE',
        })
      ).toBe(false);
    });

    it('keeps the settings from the URL that turn the header off', () => {
      expect(
        isAuthorizationAllowed({
          url: STUDY_URL,
          dataSourceConfig: dataSource({
            allowAuthorization: false,
            authorizationLimit: { allowAuthorization: true },
          }),
        })
      ).toBe(false);
    });

    it('has its own configurationByAe entries', () => {
      const config = dataSource({
        authorizationLimit: { configurationByAe: { ARCHIVE: { allowAuthorization: true } } },
      });

      expect(
        isAuthorizationAllowed({
          url: OTHER_URL,
          dataSourceConfig: config,
          retrieveAETitle: 'ARCHIVE',
        })
      ).toBe(true);
      expect(isAuthorizationAllowed({ url: OTHER_URL, dataSourceConfig: config })).toBe(false);
    });
  });

  describe('the host entries', () => {
    const allowed = (url: string, hosts: string | string[]) =>
      isAuthorizationAllowed({ url }, { dangerouslySendAuthorizationHeaderHosts: hosts });

    it('match a host on the default port only', () => {
      expect(allowed('https://Archive.Example.com/dicomweb', ['archive.example.com'])).toBe(true);
      expect(allowed('http://archive.example.com/dicomweb', ['archive.example.com'])).toBe(true);
      expect(allowed('https://archive.example.com:8443/dicomweb', ['archive.example.com'])).toBe(
        false
      );
      expect(allowed('https://evil-archive.example.com/dicomweb', ['archive.example.com'])).toBe(
        false
      );
    });

    it('match a host on the given port', () => {
      expect(
        allowed('https://archive.example.com:8443/dicomweb', ['archive.example.com:8443'])
      ).toBe(true);
      expect(allowed('https://archive.example.com/dicomweb', ['archive.example.com:443'])).toBe(
        true
      );
      expect(allowed('https://archive.example.com/dicomweb', ['archive.example.com:8443'])).toBe(
        false
      );
    });

    it('match an IPv6 address in brackets', () => {
      expect(allowed('http://[::1]:8042/dicom-web', ['[::1]:8042'])).toBe(true);
      expect(allowed('http://[::1]:8043/dicom-web', ['[::1]:8042'])).toBe(false);
    });

    it('match the origin of the viewer with /', () => {
      expect(allowed(`${window.location.origin}/dicomweb`, ['/'])).toBe(true);
      expect(allowed(STUDY_URL, ['/'])).toBe(false);
    });

    it('can be a list in a string, separated by commas', () => {
      expect(allowed(OTHER_URL, 'archive.example.com, other.example.com')).toBe(true);
    });

    it('do not match a URL or a path', () => {
      expect(allowed(STUDY_URL, ['https://archive.example.com'])).toBe(false);
      expect(allowed(STUDY_URL, ['archive.example.com/dicomweb'])).toBe(false);
    });
  });

  describe('the request URL', () => {
    const appConfig = { dangerouslySendAuthorizationHeaderHosts: ['archive.example.com'] };

    it('can be the image ID of an image request', () => {
      for (const scheme of ['wadors:', 'wadouri:', 'dicomweb:']) {
        expect(isAuthorizationAllowed({ url: `${scheme}${STUDY_URL}` }, appConfig)).toBe(true);
        expect(isAuthorizationAllowed({ url: `${scheme}${OTHER_URL}` }, appConfig)).toBe(false);
      }
    });

    it('never gets the header when it is not HTTP or HTTPS, or not valid', () => {
      const anyHost = { allowAuthorization: true };

      expect(isAuthorizationAllowed({ url: 'dicomfile:0' }, anyHost)).toBe(false);
      expect(isAuthorizationAllowed({ url: 'ftp://archive.example.com/x' }, anyHost)).toBe(false);
      expect(isAuthorizationAllowed({ url: 'https://[invalid' }, anyHost)).toBe(false);
      expect(isAuthorizationAllowed({ url: '' }, anyHost)).toBe(false);
      expect(isAuthorizationAllowed({ url: undefined }, anyHost)).toBe(false);
    });
  });
});
