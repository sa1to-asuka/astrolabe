import type { PixelPoint } from './types';

export interface LabelBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type LabelAnchor = 'start' | 'end';

export interface LabelPlacement {
  x: number;
  y: number;
  anchor: LabelAnchor;
  box: LabelBox;
}

export function boxesOverlap(a: LabelBox, b: LabelBox): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x &&
    a.y < b.y + b.height && a.y + a.height > b.y;
}

/**
 * Place a star label at the first collision-free quadrant. The candidate
 * order follows normal astronomical figure conventions: upper-right first,
 * then left and below so labels remain attached to their measured star.
 */
export function placeStarLabel(
  point: PixelPoint,
  textWidth: number,
  font: number,
  gap: number,
  frameWidth: number,
  frameHeight: number,
  occupied: LabelBox[]
): LabelPlacement | null {
  const paddingX = font * .22;
  const height = font * 1.3;
  const candidates: LabelPlacement[] = [
    {
      x: point.x + gap,
      y: point.y - gap * .86,
      anchor: 'start',
      box: {
        x: point.x + gap - paddingX,
        y: point.y - gap * .86 - font * 1.12,
        width: textWidth + paddingX * 2,
        height
      }
    },
    {
      x: point.x - gap,
      y: point.y - gap * .86,
      anchor: 'end',
      box: {
        x: point.x - gap - textWidth - paddingX,
        y: point.y - gap * .86 - font * 1.12,
        width: textWidth + paddingX * 2,
        height
      }
    },
    {
      x: point.x + gap,
      y: point.y + font * 1.22,
      anchor: 'start',
      box: {
        x: point.x + gap - paddingX,
        y: point.y + font * .04,
        width: textWidth + paddingX * 2,
        height
      }
    },
    {
      x: point.x - gap,
      y: point.y + font * 1.22,
      anchor: 'end',
      box: {
        x: point.x - gap - textWidth - paddingX,
        y: point.y + font * .04,
        width: textWidth + paddingX * 2,
        height
      }
    }
  ];

  return candidates.find(candidate => {
    const box = candidate.box;
    return box.x >= 0 && box.y >= 0 &&
      box.x + box.width <= frameWidth && box.y + box.height <= frameHeight &&
      occupied.every(other => !boxesOverlap(box, other));
  }) ?? null;
}
