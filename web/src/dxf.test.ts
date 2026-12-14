import { describe, expect, it } from 'vitest';
import { dxfPaths } from './dxf';

/** A minimal ASCII DXF: group code / value pairs, one per line. */
function dxf(blocks: string[][], entities: string[][]) {
  const pairs = (rows: string[][]) => rows.flat().join('\n');
  return [
    '0\nSECTION\n2\nBLOCKS',
    ...blocks.map((b) => b.join('\n')),
    '0\nENDSEC\n0\nSECTION\n2\nENTITIES',
    pairs(entities),
    '0\nENDSEC\n0\nEOF\n',
  ].join('\n');
}

const line = (x1: number, y1: number, x2: number, y2: number) => [
  '0', 'LINE', '8', '0', '10', `${x1}`, '20', `${y1}`, '30', '0', '11', `${x2}`, '21', `${y2}`, '31', '0',
];

describe('dxfPaths', () => {
  it('reads lines, circles and bulged polylines', () => {
    const text = dxf(
      [],
      [
        line(0, 0, 10, 0),
        ['0', 'CIRCLE', '8', '0', '10', '5', '20', '5', '30', '0', '40', '2'],
        // A closed square whose first side bulges into a half circle.
        ['0', 'LWPOLYLINE', '8', '0', '90', '4', '70', '1',
          '10', '0', '20', '0', '42', '1', '10', '4', '20', '0', '10', '4', '20', '4', '10', '0', '20', '4'],
      ],
    );
    const paths = dxfPaths(text);
    expect(paths).toHaveLength(3);
    expect(paths[0]).toEqual([0, 0, 10, 0]);
    const circleXs = paths[1].filter((_, i) => i % 2 === 0);
    expect(Math.min(...circleXs)).toBeCloseTo(3);
    expect(Math.max(...circleXs)).toBeCloseTo(7);
    // The bulge adds arc points dipping below y = 0 (a half circle of radius 2).
    const ys = paths[2].filter((_, i) => i % 2 === 1);
    expect(Math.min(...ys)).toBeCloseTo(-2, 1);
  });

  it('places block inserts with scale and rotation', () => {
    const text = dxf(
      [['0', 'BLOCK', '8', '0', '2', 'DOOR', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'DOOR', ...line(0, 0, 1, 0), '0', 'ENDBLK']],
      [['0', 'INSERT', '8', '0', '2', 'DOOR', '10', '100', '20', '50', '30', '0', '41', '2', '42', '2', '50', '90']],
    );
    const [p] = dxfPaths(text);
    expect(p[0]).toBeCloseTo(100);
    expect(p[1]).toBeCloseTo(50);
    expect(p[2]).toBeCloseTo(100);
    expect(p[3]).toBeCloseTo(52);
  });
});
