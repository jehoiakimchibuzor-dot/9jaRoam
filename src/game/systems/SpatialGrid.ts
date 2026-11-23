/**
 * Uniform XZ spatial hash for static world bounds.
 *
 * Colliders that span multiple cells are returned once per query. The visited
 * marker lives on the stored entry, so a query needs no Set allocation; hot
 * loops can also pass a reusable output array.
 */

export interface SpatialBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

interface GridEntry<T> {
  value: T;
  token: number;
}

export class SpatialGrid<T extends SpatialBounds> {
  private readonly cells = new Map<string, GridEntry<T>[]>();
  private readonly entries: GridEntry<T>[] = [];
  private token = 0;
  readonly cellSize: number;

  constructor(cellSize = 32) {
    if (!Number.isFinite(cellSize) || cellSize <= 0) {
      throw new Error('SpatialGrid cellSize must be a positive finite number');
    }
    this.cellSize = cellSize;
  }

  get count(): number {
    return this.entries.length;
  }

  insert(value: T): void {
    const entry: GridEntry<T> = { value, token: 0 };
    this.entries.push(entry);
    const s = this.cellSize;
    const x0 = Math.floor(value.minX / s);
    const x1 = Math.floor(value.maxX / s);
    const z0 = Math.floor(value.minZ / s);
    const z1 = Math.floor(value.maxZ / s);
    for (let x = x0; x <= x1; x += 1) {
      for (let z = z0; z <= z1; z += 1) {
        const key = `${x}:${z}`;
        let bucket = this.cells.get(key);
        if (!bucket) {
          bucket = [];
          this.cells.set(key, bucket);
        }
        bucket.push(entry);
      }
    }
  }

  /** Replace `out` with every collider whose XZ bounds touch the query box. */
  query(minX: number, maxX: number, minZ: number, maxZ: number, out: T[] = []): T[] {
    out.length = 0;
    const mark = ++this.token;
    const s = this.cellSize;
    const x0 = Math.floor(minX / s);
    const x1 = Math.floor(maxX / s);
    const z0 = Math.floor(minZ / s);
    const z1 = Math.floor(maxZ / s);
    for (let x = x0; x <= x1; x += 1) {
      for (let z = z0; z <= z1; z += 1) {
        const bucket = this.cells.get(`${x}:${z}`);
        if (!bucket) continue;
        for (const entry of bucket) {
          if (entry.token === mark) continue;
          entry.token = mark;
          out.push(entry.value);
        }
      }
    }
    return out;
  }

  queryRadius(x: number, z: number, radius: number, out: T[] = []): T[] {
    return this.query(x - radius, x + radius, z - radius, z + radius, out);
  }

  clear(): void {
    this.cells.clear();
    this.entries.length = 0;
    this.token = 0;
  }
}
