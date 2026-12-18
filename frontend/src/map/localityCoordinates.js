// Rounded locality centers derived from OpenStreetMap place features. These are
// approximate display anchors, not donation pickup points or navigation targets.
// Sources: https://mapcarta.com/N2217106695 (Gomti Nagar),
// https://mapcarta.com/N2219522584 (Aliganj),
// https://mapcarta.com/N9914269803 (Hazratganj),
// https://mapcarta.com/N2217106696 (Indira Nagar),
// https://mapcarta.com/N1168603907 (Alambagh),
// https://mapcarta.com/N245754072 (Chowk).
export const LUCKNOW_CENTER = [26.8467, 80.9462];

export const LOCALITY_CENTERS = Object.freeze({
  'Gomti Nagar': Object.freeze({ latitude: 26.85288, longitude: 80.99885 }),
  Aliganj: Object.freeze({ latitude: 26.90515, longitude: 80.94799 }),
  Hazratganj: Object.freeze({ latitude: 26.85481, longitude: 80.94476 }),
  'Indira Nagar': Object.freeze({ latitude: 26.88232, longitude: 80.99003 }),
  Chowk: Object.freeze({ latitude: 26.86772, longitude: 80.90421 }),
  Alambagh: Object.freeze({ latitude: 26.81395, longitude: 80.9078 }),
});

export const MAP_LOCALITIES = Object.freeze(Object.keys(LOCALITY_CENTERS));

export function getLocalityCoordinates(locality) {
  return LOCALITY_CENTERS[locality] ?? null;
}
