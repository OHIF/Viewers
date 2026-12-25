import { volumePreset, shiftedPreset, litPreset, opacityRange } from './volumeAppearance';

it('edits only a private copy of a named preset', () => {
  const preset = volumePreset('CT-Bone');
  const original = { ...preset };
  const shifted = shiftedPreset(preset, 4);
  const { lower, upper } = opacityRange(preset);
  expect(opacityRange(shifted)).toEqual({ lower: lower + 4, upper: upper + 4 });
  const illuminated = litPreset(shifted, { shade: false, ambient: 0 });
  expect(illuminated).toMatchObject({ shade: '0', ambient: '0' });
  expect(volumePreset('CT-Bone')).toEqual(original);
  expect(volumePreset('unknown')).toBeUndefined();
});
