type Receipt = { SOPInstanceUID: string };

function sequencesFromXML(body: string) {
  const doc = new DOMParser().parseFromString(body, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) {
    throw new Error('Invalid XML in the DICOM store response');
  }

  const attributes = Array.from(doc.getElementsByTagNameNS('*', 'DicomAttribute'));
  const items = (tag: string) =>
    attributes
      .filter(attribute => attribute.getAttribute('tag') === tag)
      .flatMap(sequence => Array.from(sequence.getElementsByTagNameNS('*', 'Item')));

  return {
    failed: items('00081198').length,
    accepted: items('00081199').map(item =>
      Array.from(item.getElementsByTagNameNS('*', 'DicomAttribute'))
        .find(attribute => attribute.getAttribute('tag') === '00081155')
        ?.textContent.trim()
    ),
  };
}

function sequencesFromJSON(response: unknown) {
  const records = Array.isArray(response) ? response : [response];
  return {
    failed: records.flatMap(record => record?.['00081198']?.Value ?? []).length,
    accepted: records.flatMap(record =>
      (record?.['00081199']?.Value ?? []).map(item => item['00081155']?.Value?.[0])
    ),
  };
}

/** A STOW request sent by this data source contains exactly one SOP instance. */
export function confirmStore(response: unknown, status: number, SOPInstanceUID: string): Receipt {
  const body = typeof response === 'string' ? response.trim() : response;
  const empty = !body || (Array.isArray(body) && !body.length);
  if (empty) {
    // Some servers omit the response dataset for an unqualified success.
    // A 202 can include failed instances, so it needs a positive receipt.
    if (status === 200 || status === 204) {
      return { SOPInstanceUID };
    }
  } else {
    const { failed, accepted } =
      typeof body === 'string' && body.startsWith('<')
        ? sequencesFromXML(body)
        : sequencesFromJSON(typeof body === 'string' ? JSON.parse(body) : body);
    if (!failed && accepted.length === 1 && accepted[0] === SOPInstanceUID) {
      return { SOPInstanceUID };
    }
  }

  throw new Error('The server did not confirm storage of the requested SOP instance.');
}
