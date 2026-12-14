import DxfParser from 'dxf-parser';

/**
 * Turns a DXF drawing into flat polylines ([x0, y0, x1, y1, …]) in drawing
 * units, ready to scale onto a canvas. Covers the entities that make up most
 * plans and parts: lines, polylines (with arc segments), circles, arcs,
 * ellipses, splines, solids and nested block inserts.
 */

type Pt = { x: number; y: number };
type Xf = (p: Pt) => Pt;
// The parser's entity types are loose; read the fields each kind needs.
type Ent = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const MAX_POINTS = 600_000; // keeps huge drawings quick; the preview stays recognisable
const MAX_DEPTH = 8;

export function dxfPaths(text: string): number[][] {
  const dxf = new DxfParser().parseSync(text);
  if (!dxf) return [];
  const blocks = (dxf.blocks || {}) as Record<string, { entities?: Ent[]; position?: Pt }>;
  const out: number[][] = [];
  let points = 0;

  const emit = (pts: Pt[], xf: Xf, closed = false) => {
    if (pts.length < 2 || points > MAX_POINTS) return;
    const path: number[] = [];
    for (const p of pts) {
      const q = xf(p);
      if (!Number.isFinite(q.x) || !Number.isFinite(q.y)) return;
      path.push(q.x, q.y);
    }
    if (closed) path.push(path[0], path[1]);
    points += pts.length;
    out.push(path);
  };

  const arcPts = (c: Pt, r: number, a0: number, a1: number, rx = r, rot = 0): Pt[] => {
    let sweep = a1 - a0;
    while (sweep <= 0) sweep += Math.PI * 2;
    const n = Math.max(8, Math.min(96, Math.ceil((sweep / (Math.PI * 2)) * 72)));
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const pts: Pt[] = [];
    for (let i = 0; i <= n; i++) {
      const a = a0 + (sweep * i) / n;
      const x = rx * Math.cos(a);
      const y = r * Math.sin(a);
      pts.push({ x: c.x + x * cos - y * sin, y: c.y + x * sin + y * cos });
    }
    return pts;
  };

  /** Polyline vertices, expanding arc segments given by a bulge. */
  const polyPts = (verts: (Pt & { bulge?: number })[], closed: boolean): Pt[] => {
    const pts: Pt[] = [];
    const n = verts.length;
    for (let i = 0; i < n; i++) {
      const a = verts[i];
      pts.push(a);
      const last = i === n - 1;
      if (last && !closed) break;
      const b = verts[(i + 1) % n];
      const bulge = a.bulge || 0;
      if (!bulge) continue;
      const theta = 4 * Math.atan(bulge);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const chord = Math.hypot(dx, dy);
      if (!chord) continue;
      const r = chord / (2 * Math.sin(theta / 2));
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const h = r * Math.cos(theta / 2);
      const c = { x: mid.x - (h * dy) / chord, y: mid.y + (h * dx) / chord };
      const a0 = Math.atan2(a.y - c.y, a.x - c.x);
      const steps = Math.max(4, Math.ceil(Math.abs(theta) * 12));
      for (let s = 1; s < steps; s++) {
        const ang = a0 + (theta * s) / steps;
        const rr = Math.abs(r);
        pts.push({ x: c.x + rr * Math.cos(ang), y: c.y + rr * Math.sin(ang) });
      }
    }
    if (closed && n > 2) pts.push(verts[0]);
    return pts;
  };

  const walk = (ents: Ent[] | undefined, xf: Xf, depth: number) => {
    for (const e of ents || []) {
      if (points > MAX_POINTS) return;
      if (e.visible === false || e.inPaperSpace) continue;
      switch (e.type) {
        case 'LINE':
          emit(e.vertices || [], xf);
          break;
        case 'LWPOLYLINE':
        case 'POLYLINE':
          if (e.isPolyfaceMesh || e.is3dPolygonMesh) {
            emit(e.vertices || [], xf);
          } else {
            emit(polyPts(e.vertices || [], !!e.shape), xf);
          }
          break;
        case 'CIRCLE':
          emit(arcPts(e.center, e.radius, 0, Math.PI * 2), xf);
          break;
        case 'ARC':
          emit(arcPts(e.center, e.radius, e.startAngle ?? 0, e.endAngle ?? Math.PI * 2), xf);
          break;
        case 'ELLIPSE': {
          const m = e.majorAxisEndPoint;
          const major = Math.hypot(m.x, m.y);
          const rot = Math.atan2(m.y, m.x);
          const start = e.startAngle ?? 0;
          let end = e.endAngle ?? Math.PI * 2;
          if (Math.abs(end - start) < 1e-9) end = start + Math.PI * 2;
          emit(arcPts(e.center, major * (e.axisRatio || 1), start, end, major, rot), xf);
          break;
        }
        case 'SPLINE':
          emit(e.fitPoints?.length ? e.fitPoints : e.controlPoints || [], xf, !!e.closed);
          break;
        case 'SOLID':
        case '3DFACE': {
          const p = (e.points || e.vertices || []) as Pt[];
          // SOLID corners are stored in a Z order: 0, 1, 3, 2.
          const ring = e.type === 'SOLID' && p.length === 4 ? [p[0], p[1], p[3], p[2]] : p;
          emit(ring, xf, true);
          break;
        }
        case 'INSERT': {
          const block = blocks[e.name];
          if (!block || depth >= MAX_DEPTH) break;
          const base = block.position || { x: 0, y: 0 };
          const sx = e.xScale ?? 1;
          const sy = e.yScale ?? 1;
          const rot = ((e.rotation || 0) * Math.PI) / 180;
          const cos = Math.cos(rot);
          const sin = Math.sin(rot);
          const cols = Math.max(1, e.columnCount || 1);
          const rows = Math.max(1, e.rowCount || 1);
          for (let r = 0; r < rows; r++)
            for (let c = 0; c < cols; c++) {
              const offX = c * (e.columnSpacing || 0);
              const offY = r * (e.rowSpacing || 0);
              const inner: Xf = (p) => {
                const x = (p.x - base.x) * sx + offX;
                const y = (p.y - base.y) * sy + offY;
                return xf({ x: e.position.x + x * cos - y * sin, y: e.position.y + x * sin + y * cos });
              };
              walk(block.entities, inner, depth + 1);
            }
          break;
        }
      }
    }
  };

  walk(dxf.entities as Ent[], (p) => p, 0);
  return out;
}
