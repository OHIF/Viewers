import { HeadersInterface } from '@ohif/core/src/types/RequestHeaders';

/**
 * Gets a view of a DICOMweb client that sends its requests with the given headers. The view uses
 * the methods and the settings of the client, and has its own headers.
 *
 * The data source shares one client, and the authorization header can be different for each
 * request. A request can wait before the client sends it, and in that time another request can
 * change the headers of the shared client. A view keeps the headers of its own requests.
 */
export default function withRequestHeaders<T extends object>(
  client: T,
  headers: HeadersInterface
): T {
  return Object.create(client, {
    headers: { value: headers, writable: true },
  });
}
