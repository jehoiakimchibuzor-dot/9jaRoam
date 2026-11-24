/**
 * Turns the current WebGL frame into a branded 1280x720 share card. The HUD is
 * never part of the source canvas, so the exported PNG is always a clean shot.
 */
export interface PhotoCardMeta {
  zone: string;
  time: string;
  phase: string;
}

const CARD_WIDTH = 1280;
const CARD_HEIGHT = 720;

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + r);
  ctx.lineTo(x + width, y + height - r);
  ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
  ctx.lineTo(x + r, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  width: number,
  height: number
): void {
  const sourceWidth = source.width || CARD_WIDTH;
  const sourceHeight = source.height || CARD_HEIGHT;
  const sourceAspect = sourceWidth / sourceHeight;
  const cardAspect = width / height;
  let cropWidth = sourceWidth;
  let cropHeight = sourceHeight;
  if (sourceAspect > cardAspect) {
    cropWidth = sourceHeight * cardAspect;
  } else {
    cropHeight = sourceWidth / cardAspect;
  }
  ctx.drawImage(
    source,
    (sourceWidth - cropWidth) / 2,
    (sourceHeight - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    width,
    height
  );
}

/** Creates the PNG data URL; callers decide whether to download or preview it. */
export function createPhotoCard(source: HTMLCanvasElement, meta: PhotoCardMeta): string {
  const card = document.createElement('canvas');
  card.width = CARD_WIDTH;
  card.height = CARD_HEIGHT;
  const ctx = card.getContext('2d');
  if (!ctx) throw new Error('2D canvas unavailable for photo card');

  drawCover(ctx, source, CARD_WIDTH, CARD_HEIGHT);

  // Darken the edges only, so the shot stays the hero and captions stay legible.
  const top = ctx.createLinearGradient(0, 0, 0, 190);
  top.addColorStop(0, 'rgba(4, 8, 10, 0.72)');
  top.addColorStop(1, 'rgba(4, 8, 10, 0)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, CARD_WIDTH, 190);

  const bottom = ctx.createLinearGradient(0, CARD_HEIGHT - 230, 0, CARD_HEIGHT);
  bottom.addColorStop(0, 'rgba(4, 8, 10, 0)');
  bottom.addColorStop(1, 'rgba(4, 8, 10, 0.86)');
  ctx.fillStyle = bottom;
  ctx.fillRect(0, CARD_HEIGHT - 230, CARD_WIDTH, 230);

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.lineWidth = 3;
  ctx.strokeRect(18, 18, CARD_WIDTH - 36, CARD_HEIGHT - 36);
  ctx.strokeStyle = '#55e18c';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(18, 92);
  ctx.lineTo(18, 18);
  ctx.lineTo(92, 18);
  ctx.moveTo(CARD_WIDTH - 92, CARD_HEIGHT - 18);
  ctx.lineTo(CARD_WIDTH - 18, CARD_HEIGHT - 18);
  ctx.lineTo(CARD_WIDTH - 18, CARD_HEIGHT - 92);
  ctx.stroke();

  // Top-left game lockup.
  ctx.fillStyle = '#55e18c';
  roundedRect(ctx, 48, 48, 52, 52, 12);
  ctx.fill();
  ctx.fillStyle = '#08120c';
  ctx.font = '900 25px Segoe UI, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('9J', 74, 75);
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'left';
  ctx.font = '900 34px Segoe UI, Arial, sans-serif';
  ctx.fillText('9JA ROAM', 114, 82);

  // Bottom-left sponsor badge.
  ctx.fillStyle = '#20c46b';
  roundedRect(ctx, 48, CARD_HEIGHT - 118, 204, 70, 14);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 34px Segoe UI, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('GANO', 150, CARD_HEIGHT - 84);
  ctx.font = '700 12px Segoe UI, Arial, sans-serif';
  ctx.fillText('POWERED BY GANO', 150, CARD_HEIGHT - 62);

  // Bottom-right place and time stamp.
  ctx.textAlign = 'right';
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 28px Segoe UI, Arial, sans-serif';
  ctx.fillText(meta.zone.toUpperCase(), CARD_WIDTH - 50, CARD_HEIGHT - 92);
  ctx.fillStyle = '#ffd25e';
  ctx.font = '700 18px Segoe UI, Arial, sans-serif';
  ctx.fillText(`${meta.time} · ${meta.phase}`, CARD_WIDTH - 50, CARD_HEIGHT - 62);

  return card.toDataURL('image/png');
}

/** Saves the PNG using the normal browser download path, including mobile PWA. */
export function downloadPhotoCard(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}
