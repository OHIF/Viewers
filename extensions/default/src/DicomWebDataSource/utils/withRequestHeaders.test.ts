import { api } from 'dicomweb-client';
import withRequestHeaders from './withRequestHeaders';

const ROOT = 'https://archive.example.com/dicomweb';

describe('withRequestHeaders', () => {
  let sentRequests: { url?: string; headers: Record<string, string> }[];

  beforeEach(() => {
    const requests = new Map<XMLHttpRequest, { url?: string; headers: Record<string, string> }>();
    sentRequests = [];
    const getRequest = (xhr: XMLHttpRequest) => {
      if (!requests.has(xhr)) {
        requests.set(xhr, { headers: {} });
        sentRequests.push(requests.get(xhr));
      }
      return requests.get(xhr);
    };
    jest.spyOn(XMLHttpRequest.prototype, 'open').mockImplementation(function (
      this: XMLHttpRequest,
      method: string,
      url: string
    ) {
      getRequest(this).url = url;
    });
    jest.spyOn(XMLHttpRequest.prototype, 'setRequestHeader').mockImplementation(function (
      this: XMLHttpRequest,
      key: string,
      value: string
    ) {
      getRequest(this).headers[key] = value;
    });
    jest.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('sends the requests of each view with its own headers and the settings of the client', () => {
    const client = new api.DICOMwebClient({ url: ROOT, headers: {} });

    withRequestHeaders(client, { Authorization: 'Bearer first' }).searchForStudies();
    withRequestHeaders(client, {}).searchForStudies();
    client.searchForStudies();

    expect(sentRequests.map(({ headers }) => headers.Authorization)).toEqual([
      'Bearer first',
      undefined,
      undefined,
    ]);
    expect(sentRequests.map(({ url }) => url)).toEqual([
      `${ROOT}/studies`,
      `${ROOT}/studies`,
      `${ROOT}/studies`,
    ]);
    expect(client.headers).toEqual({});
  });

  it('keeps the headers of a view when the headers of the client change', () => {
    const client = new api.DICOMwebClient({ url: ROOT, headers: {} });
    const view = withRequestHeaders(client, { Authorization: 'Bearer first' });

    client.headers = { Authorization: 'Bearer other' };
    view.searchForStudies();

    expect(sentRequests[0].headers.Authorization).toBe('Bearer first');
  });
});
