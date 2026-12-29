import { confirmStore } from './confirmStore';

const uid = '1.2.3';
const item = { '00081155': { vr: 'UI', Value: [uid] } };
const success = { '00081199': { vr: 'SQ', Value: [item] } };
const failure = { '00081198': { vr: 'SQ', Value: [item] } };

describe('single instance STOW receipts', () => {
  it('checks referenced instances in JSON and DICOM XML', () => {
    expect(confirmStore(JSON.stringify([success]), 202, uid)).toEqual({ SOPInstanceUID: uid });
    const xml = `<NativeDicomModel xmlns="http://dicom.nema.org/PS3.19/models/NativeDICOM">
      <DicomAttribute tag="00081199" vr="SQ"><Item number="1">
        <DicomAttribute tag="00081155" vr="UI"><Value number="1">${uid}</Value></DicomAttribute>
      </Item></DicomAttribute>
    </NativeDicomModel>`;
    expect(confirmStore(xml, 200, uid)).toEqual({ SOPInstanceUID: uid });
    expect(() => confirmStore(xml, 202, 'another')).toThrow();
    expect(() => confirmStore(xml.replace('00081199', '00081198'), 202, uid)).toThrow();
  });

  it('rejects failed, mismatched and ambiguous successes', () => {
    expect(() => confirmStore(failure, 202, uid)).toThrow();
    expect(() => confirmStore({ ...success, ...failure }, 200, uid)).toThrow();
    expect(() => confirmStore(success, 200, 'another')).toThrow();
    expect(() => confirmStore('', 202, uid)).toThrow();
    expect(() => confirmStore('<html>Sign in</html>', 200, uid)).toThrow();
  });

  it('accepts an unqualified success for the one posted instance', () => {
    expect(confirmStore('', 200, uid)).toEqual({ SOPInstanceUID: uid });
    expect(confirmStore([], 204, uid)).toEqual({ SOPInstanceUID: uid });
  });
});
