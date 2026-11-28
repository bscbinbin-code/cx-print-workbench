const modelAliases = {
  BLP001: 'X1C',
  BLP002: 'X1',
  C13: 'X1E',
  C11: 'P1P',
  C12: 'P1S',
  N1: 'A1MINI',
  N2S: 'A1',
  A04: 'A1MINI',
  A11: 'A1',
  A12: 'A1MINI',
  N7: 'P2S',
  N6: 'X2D',
  N9: 'A2L',
  N10: 'H3C',
  O1D: 'H2D',
  O1E: 'H2DPRO',
  O2D: 'H2DPRO',
  O1S: 'H2S',
  O1C: 'H2C',
  O1C2: 'H2C',
  X1CARBON: 'X1C',
  A1M: 'A1MINI',
};

const knownModels = new Set([
  'X1',
  'X1C',
  'X1E',
  'X2D',
  'P1P',
  'P1S',
  'P2S',
  'A1',
  'A1MINI',
  'A2L',
  'H2D',
  'H2DPRO',
  'H2S',
  'H2C',
  'H3C',
]);

export function knownModel(name) {
  if (typeof name !== 'string') return null;
  const identifier = name
    .trim()
    .replace(/^Bambu Lab\s+/i, '')
    .split(/\s+(?:\d+\.\d+|nozzle\b)/i)[0]
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase();
  const model = modelAliases[identifier] || identifier;
  return knownModels.has(model) ? model : null;
}
