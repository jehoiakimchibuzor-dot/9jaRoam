export interface KanoLandmark {
  label: string;
  x: number;
  z: number;
}

/** Notable Kano destinations placed in the game's adapted city map. */
export const KANO_LANDMARKS: readonly KanoLandmark[] = [
  { label: 'KURMI MARKET', x: -30, z: -58 },
  { label: 'GIDAN MAKAMA MUSEUM', x: 18, z: 42 },
  { label: "GIDAN RUMFA (EMIR'S PALACE)", x: 52, z: 18 },
  { label: 'KANO CENTRAL MOSQUE', x: 20, z: -4 },
  { label: 'KOFAR MATA DYE PITS', x: -92, z: -258 },
  { label: 'KANO CITY WALLS', x: -142, z: -228 },
  { label: 'DALA HILL', x: 0, z: -152 },
  { label: 'SANI ABACHA STADIUM', x: 50, z: -118 },
  { label: 'ADO BAYERO MALL', x: 120, z: 52 },
  { label: 'MALLAM AMINU KANO INTERNATIONAL AIRPORT', x: 810, z: -200 }
];
