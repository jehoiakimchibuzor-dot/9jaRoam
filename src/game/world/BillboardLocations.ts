/**
 * Shared placement for the two roadside LED walls. Game builds the meshes,
 * PhotoMode frames them, and MapRenderer pins them — keeping one source of
 * truth stops the map and the camera drifting away from the actual boards.
 */
export const GANO_BILLBOARD = { x: 14, z: 28, width: 18, height: 24 } as const;
export const APP_BILLBOARD = { x: -14, z: 82, width: 18, height: 24 } as const;

/** Screen centre is the 2.6 m post height plus half the panel height. */
export function billboardCentreY(board: { height: number }): number {
  return 2.6 + board.height / 2;
}
