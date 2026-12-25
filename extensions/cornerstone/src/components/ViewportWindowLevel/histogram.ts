/** A display histogram. Ignore padding outside the requested range and non-finite float pixels. */
export function calculateHistogram({
  data,
  min = -Infinity,
  max = Infinity,
}: {
  data: ArrayLike<number>;
  min?: number;
  max?: number;
}) {
  let lower = Infinity;
  let upper = -Infinity;
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (Number.isFinite(value) && value >= min && value <= max) {
      lower = Math.min(lower, value);
      upper = Math.max(upper, value);
    }
  }
  if (lower >= upper) {
    return;
  }

  const numBins = 256;
  const bins = new Int32Array(numBins);
  const scale = numBins / (upper - lower);
  for (let i = 0; i < data.length; i++) {
    const value = data[i];
    if (value >= lower && value <= upper) {
      // The inclusive upper endpoint would otherwise write past the last bin.
      const index = Math.min(numBins - 1, Math.floor((value - lower) * scale));
      bins[index]++;
    }
  }

  const maxBinValue = Math.max(...bins);
  return {
    bins,
    numBins,
    maxBin: bins.indexOf(maxBinValue),
    maxBinValue,
    range: { min: lower, max: upper },
  };
}
