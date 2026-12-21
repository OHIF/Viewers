import UserAuthenticationService from './UserAuthenticationService';

const ARCHIVE_URL = 'https://archive.example.com/dicomweb/studies/1.2.3';
const OTHER_URL = 'https://other.example.com/dicomweb/studies/1.2.3';

function createService(configuration = {}) {
  const service = UserAuthenticationService.REGISTRATION.create({ configuration });
  const getAuthorizationHeader = jest.fn(() => ({ Authorization: 'Bearer token' }));
  service.setServiceImplementation({ getAuthorizationHeader });
  return { service, getAuthorizationHeader };
}

describe('UserAuthenticationService.getAuthorizationHeader', () => {
  it('gives the header of the implementation for an allowed request, with the request', () => {
    const { service, getAuthorizationHeader } = createService({
      dangerouslySendAuthorizationHeaderHosts: ['archive.example.com'],
    });
    const request = { url: ARCHIVE_URL, kind: 'qido' as const };

    expect(service.getAuthorizationHeader(request)).toEqual({ Authorization: 'Bearer token' });
    expect(getAuthorizationHeader).toHaveBeenCalledWith(request);
  });

  it('gives no header for a request that the settings do not allow', () => {
    const { service, getAuthorizationHeader } = createService({
      dangerouslySendAuthorizationHeaderHosts: ['archive.example.com'],
    });

    expect(service.getAuthorizationHeader({ url: OTHER_URL })).toBeUndefined();
    expect(
      service.getAuthorizationHeader({
        url: ARCHIVE_URL,
        dataSourceConfig: { wadoRoot: ARCHIVE_URL, allowAuthorization: false },
      })
    ).toBeUndefined();
    expect(getAuthorizationHeader).not.toHaveBeenCalled();
  });

  it('does not filter the header without a request', () => {
    const { service } = createService({ allowAuthorization: false });

    expect(service.getAuthorizationHeader()).toEqual({ Authorization: 'Bearer token' });
  });

  it('keeps the hosts of the configuration it was created with', () => {
    const hosts = ['archive.example.com'];
    const { service } = createService({ dangerouslySendAuthorizationHeaderHosts: hosts });
    hosts.push('other.example.com');

    expect(service.getAuthorizationHeader({ url: OTHER_URL })).toBeUndefined();
  });
});
