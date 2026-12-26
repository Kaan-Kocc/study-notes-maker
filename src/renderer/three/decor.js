/* decor.js - the small things between the books: plant, cactus, pencil pot, clock, globe, stacked books, polaroid, bookend.
 *
 * API
 *   DECOR_NAMES                            all names that addDecor() knows
 *   paintDecor(atlas)          -> pics     paints the few small pictures they need (no text) into the shared atlas, once
 *   addDecor(m, name, { pics, seed })      adds one thing to a Mesher. Origin: middle of its foot; it looks towards the reader (+z)
 *
 * The colours are those of the flat bookcase (DECOR in covers.js). 1 unit = 100 px there.
 */
import * as THREE from './engine.js';
import { lin, lerp, clamp } from './mesher.js';
import { PLAIN, CARD, LAMP, METAL } from './paint.js';
import { addBook } from './books3d.js';

export const DECOR_NAMES = ['plant', 'cactus', 'pencils', 'clock', 'stack', 'polaroid', 'globe', 'bookend', 'lamp'];
const TAU = Math.PI * 2;
const noise = (a) => {
  const x = Math.sin(a * 91.7 + 17.3) * 43758.5453;
  return x - Math.floor(x);
};
const MATT = [PLAIN, 0.78, 0, 1];
const GLAZE = [PLAIN, 0.34, 0, 1];

/* ---------- pictures ---------- */
export const DECOR_PICTURES = [
  [124, 124],
  [256, 128],
  [44, 230],
  [44, 230],
  [44, 230],
]; // the room paintDecor() needs
export function paintDecor(atlas) {
  const paint = (w, h, draw) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const rect = atlas.alloc(w, h);
    if (rect) atlas.put(rect, c);
    return (u, v) => (rect ? atlas.uv(rect, u, v) : [0, 0]);
  };
  const blob = (g, pts) => {
    // soft closed line through these points
    g.beginPath();
    pts.forEach(([x, y], i) => {
      const [nx, ny] = pts[(i + 1) % pts.length];
      if (!i) g.moveTo((pts.at(-1)[0] + x) / 2, (pts.at(-1)[1] + y) / 2);
      g.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    });
    g.closePath();
    g.fill();
  };
  return {
    photo: paint(124, 124, (g, w, h) => {
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#7cc6ee');
      sky.addColorStop(1, '#d9f0fa');
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffd23f';
      g.beginPath();
      g.arc(w * 0.76, h * 0.26, w * 0.11, 0, TAU);
      g.fill();
      g.fillStyle = '#86c07c';
      blob(g, [
        [-20, 130],
        [-6, 84],
        [26, 62],
        [56, 82],
        [92, 66],
        [130, 92],
        [146, 140],
      ]);
      g.fillStyle = '#4f9b4b';
      blob(g, [
        [-20, 140],
        [-8, 104],
        [40, 84],
        [84, 108],
        [132, 96],
        [146, 146],
      ]);
    }),
    map: paint(256, 128, (g, w, h) => {
      const sea = g.createLinearGradient(0, 0, 0, h);
      sea.addColorStop(0, '#dff2fb');
      sea.addColorStop(0.09, '#6ec6f2');
      sea.addColorStop(0.9, '#57b3e4');
      sea.addColorStop(1, '#eef7fb');
      g.fillStyle = sea;
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#73c466';
      blob(g, [
        [14, 24],
        [38, 14],
        [70, 18],
        [82, 30],
        [66, 42],
        [56, 54],
        [46, 50],
        [30, 38],
      ]); // north and south, west side
      blob(g, [
        [62, 62],
        [80, 66],
        [88, 76],
        [78, 92],
        [70, 110],
        [64, 90],
        [58, 74],
      ]);
      g.fillStyle = '#8bcf6a';
      blob(g, [
        [122, 22],
        [150, 16],
        [168, 26],
        [150, 36],
        [128, 40],
        [118, 32],
      ]);
      blob(g, [
        [118, 50],
        [144, 46],
        [160, 58],
        [154, 76],
        [142, 96],
        [134, 82],
        [120, 66],
      ]);
      g.fillStyle = '#6fbf62';
      blob(g, [
        [166, 18],
        [206, 12],
        [240, 22],
        [232, 38],
        [214, 52],
        [196, 62],
        [178, 46],
        [164, 34],
      ]);
      blob(g, [
        [212, 82],
        [234, 78],
        [242, 92],
        [226, 102],
        [210, 96],
      ]);
    }),
    // spines of the lying books: only bands and lines
    spines: ['#3a86d4', '#e8913a', '#8e5bd6'].map((c, i) =>
      paint(44, 230, (g, w, h) => {
        g.fillStyle = c;
        g.fillRect(0, 0, w, h);
        g.fillStyle = 'rgba(255,255,255,.62)';
        g.fillRect(w * 0.46, h * 0.16, w * 0.1, h * (i === 2 ? 0.4 : 0.52));
        if (i === 0) {
          g.fillStyle = '#ffd23f';
          g.fillRect(0, h * 0.8, w, 6);
          g.fillRect(0, h * 0.86, w, 6);
        }
        if (i === 1) {
          g.fillStyle = '#fff3e0';
          g.fillRect(0, h * 0.08, w, 7);
        }
        if (i === 2) {
          g.fillStyle = '#ffd3de';
          g.fillRect(0, h * 0.74, w, 12);
        }
      }),
    ),
  };
}

/* ---------- shapes ---------- */
/** A turned shape like a pot. profile: [[radius, y], ...] along the outside from bottom to top; a point given twice makes a sharp edge. */
function turned(m, profile, { c, mat = MATT, seg = 26 }) {
  const differs = (a, b) => a && (a[0] !== b[0] || a[1] !== b[1]);
  const rows = profile.map((p, k) => {
    const a = differs(profile[k - 1], p) ? profile[k - 1] : p,
      b = differs(profile[k + 1], p) ? profile[k + 1] : p;
    const dr = b[0] - a[0],
      dy = b[1] - a[1],
      row = [];
    for (let i = 0; i <= seg; i++) {
      const f = (i / seg) * TAU,
        x = Math.cos(f),
        z = Math.sin(f);
      row.push(m.v([p[0] * x, p[1], p[0] * z], [dy * x, -dr, dy * z], { c: p[2] || c, mat }));
    }
    return row;
  });
  m.grid(rows);
}
/** A round stem along a line of points [x, y, z, radius]. ribs: number of folds like on a cactus. */
function stem(m, pts, { c, mat = MATT, seg = 10, ribs = 0, fold = 0.12 }) {
  const P = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
  let side = null;
  const n = ribs ? ribs * 2 : seg;
  m.grid(
    P.map((p, k) => {
      const a = Math.max(k - 1, 0),
        b = Math.min(k + 1, P.length - 1);
      const t = P[b].clone().sub(P[a]);
      const len = t.length() || 1;
      t.divideScalar(len);
      if (!side) side = Math.abs(t.x) < 0.8 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
      side = side.clone().addScaledVector(t, -side.dot(t)).normalize();
      const up = new THREE.Vector3().crossVectors(t, side),
        slope = (pts[b][3] - pts[a][3]) / len,
        row = [];
      for (let i = 0; i <= n; i++) {
        const f = (i / n) * TAU,
          out = side.clone().multiplyScalar(Math.cos(f)).addScaledVector(up, Math.sin(f));
        const deep = ribs && i % 2 ? 1 - fold : 1,
          q = p.clone().addScaledVector(out, pts[k][3] * deep);
        const shade = ribs && i % 2 ? 0.72 : 1;
        row.push(m.v(q.toArray(), out.addScaledVector(t, -slope).toArray(), { c: c.map((v) => v * shade), mat }));
      }
      return row;
    }),
  );
}
/** A long leaf that bends outwards; seen from both sides. */
function blade(m, { turn, lean, bend, length, width, color }) {
  const N = 9,
    top = [[], [], []],
    under = [[], [], []];
  let r = 0.03,
    y = 0;
  const cx = Math.cos(turn),
    cz = Math.sin(turn);
  for (let k = 0; k <= N; k++) {
    const s = k / N,
      e = lean + bend * s * s; // angle from upright
    const w =
      width * (s < 0.42 ? lerp(0.42, 1, Math.sin(((s / 0.42) * Math.PI) / 2)) : Math.max(0, 1 - ((s - 0.42) / 0.58) ** 1.8));
    const nr = -Math.cos(e),
      ny = Math.sin(e); // upper side looks inwards and up
    for (let j = -1; j <= 1; j++) {
      const x = r * cx - j * w * cz - (j ? 0 : nr * cx * w * 0.32),
        z = r * cz + j * w * cx - (j ? 0 : nr * cz * w * 0.32);
      const yy = y - (j ? 0 : ny * w * 0.32),
        tilt = -j * 0.5;
      const nx = nr * cx - tilt * cz * -1,
        nz = nr * cz + tilt * cx * -1;
      const c = color.map((v) => v * lerp(0.55, 1.12, s) * (j ? 1 : 1.18));
      top[j + 1].push(m.v([x, yy, z], [nx, ny, nz], { c, mat: [PLAIN, 0.5, 0, 1] }));
      under[j + 1].push(m.v([x, yy, z], [-nx, -ny, -nz], { c: c.map((v) => v * 0.86), mat: [PLAIN, 0.55, 0, 1] }));
    }
    r += (Math.sin(e) * length) / N;
    y += (Math.cos(e) * length) / N;
  }
  m.grid(top);
  m.grid(under);
}
/** A box with soft edges, from [x0, y0, z0] to [x1, y1, z1]. */
function block(m, lo, hi, { c, mat = MATT, r = 0.012 }) {
  for (let axis = 0; axis < 3; axis++)
    for (const sign of [1, -1]) {
      const a = (axis + 1) % 3,
        b = (axis + 2) % 3;
      const grid = [0, 1, 2, 3].map((j) =>
        [0, 1, 2, 3].map((i) => {
          const p = [0, 0, 0],
            n = [0, 0, 0];
          n[axis] = sign;
          const set = (ax, k) => {
            const outer = k === 0 || k === 3,
              s = k < 2 ? -1 : 1;
            p[ax] = (k < 2 ? lo[ax] : hi[ax]) - s * r * (outer ? 0.29 : 1);
            if (outer) n[ax] = s * 0.8;
            return outer;
          };
          const edge = [set(a, i), set(b, j)].some(Boolean);
          p[axis] = (sign > 0 ? hi[axis] : lo[axis]) - sign * (edge ? r * 0.29 : 0);
          return m.v(p, n, { c, mat, loc: [p[a], p[b]] });
        }),
      );
      m.grid(grid);
    }
}
const place = (x, y, z, rx = 0, ry = 0, rz = 0) =>
  new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(rx, ry, rz, 'YZX')).setPosition(x, y, z);
const pot = (m, { rim, top, foot, h, lip, c, cLip, mat = MATT }) =>
  turned(
    m,
    [
      [0, 0.004],
      [foot - 0.012, 0.004],
      [foot, 0.016],
      [top, h - lip],
      [top, h - lip],
      [rim - 0.006, h - lip],
      [rim - 0.006, h - lip],
      [rim, h - lip + 0.012],
      [rim, h - 0.014],
      [rim - 0.014, h],
      [rim - 0.034, h],
      [rim - 0.042, h - 0.02],
      [top - 0.05, h - 0.1],
    ].map((p, i) => (i > 4 ? [...p, lin(cLip)] : p)),
    { c: lin(c), mat, seg: 30 },
  );

/* ---------- the things ---------- */
const THINGS = {
  plant(m, { seed }) {
    pot(m, { rim: 0.265, top: 0.225, foot: 0.17, h: 0.42, lip: 0.11, c: '#d2703f', cLip: '#e2855a', mat: [PLAIN, 0.86, 0, 1] });
    turned(
      m,
      [
        [0.23, 0.355],
        [0, 0.37],
      ],
      { c: lin('#4a3222') },
    );
    const greens = ['#5fae55', '#4c9a47', '#6cc04a', '#5aa850'];
    for (let i = 0; i < 12; i++) {
      // upright leaves in the middle, wider ones that bend outwards around them
      const inner = i < 4,
        a = i * 2.4 + noise(seed + i) * 0.4 + 0.6;
      m.at(place(0, 0.36, 0), () =>
        blade(m, {
          turn: a,
          lean: inner ? 0.05 + 0.12 * noise(i + 3) : 0.26 + 0.16 * noise(i + 5),
          bend: inner ? 0.3 : 0.75 + 0.4 * noise(seed + i * 3),
          length: inner ? 0.62 + 0.12 * noise(i) : 0.46 + 0.16 * noise(i + 9),
          width: inner ? 0.075 : 0.092,
          color: lin(greens[i % 4]),
        }),
      );
    }
  },
  cactus(m, { seed }) {
    pot(m, { rim: 0.205, top: 0.178, foot: 0.14, h: 0.32, lip: 0.08, c: '#6f9ddb', cLip: '#8fb8ec', mat: GLAZE });
    turned(
      m,
      [
        [0.17, 0.262],
        [0, 0.272],
      ],
      { c: lin('#5a4030') },
    );
    for (let i = 0; i < 9; i++) {
      // white dots on the pot
      const a = (i / 9) * TAU + 0.2,
        y = 0.12 + (i % 2) * 0.025,
        r = lerp(0.14, 0.178, (y - 0.016) / 0.224) + 0.001;
      m.at(place(Math.cos(a) * r, y, Math.sin(a) * r, 0, -a, 0.14 - Math.PI / 2), () =>
        turned(
          m,
          [
            [0.022, 0],
            [0.018, 0.003],
            [0, 0.004],
          ],
          { c: [0.9, 0.9, 0.9], mat: GLAZE, seg: 10 },
        ),
      );
    }
    const green = lin('#57a64e'),
      skin = [PLAIN, 0.62, 0, 1];
    const round = (pts, r) => {
      // the same stem with a round end
      const out = pts.map((p) => [...p, r]),
        e = pts.at(-1),
        b = pts.at(-2),
        d = Math.hypot(e[0] - b[0], e[1] - b[1], e[2] - b[2]);
      for (const f of [0.45, 0.75, 0.92, 1]) {
        out.push([...[0, 1, 2].map((q) => e[q] + ((e[q] - b[q]) / d) * r * f), Math.max(r * Math.sqrt(1 - f * f), 0.0015)]);
      }
      return out;
    };
    stem(
      m,
      round(
        [
          [0, 0.24, 0],
          [0.004, 0.36, 0],
          [0, 0.5, 0],
          [-0.004, 0.62, 0],
          [0, 0.72, 0],
        ],
        0.088,
      ),
      { c: green, mat: skin, ribs: 9 },
    );
    const arm = (s, y, h) =>
      round(
        [
          [s * 0.06, y, 0],
          [s * 0.12, y, 0.005],
          [s * 0.155, y + 0.012, 0.01],
          [s * 0.176, y + 0.045, 0.012],
          [s * 0.18, y + 0.09, 0.012],
          [s * 0.178, y + h, 0.01],
        ],
        0.046,
      );
    stem(m, arm(-1, 0.45, 0.16), { c: green, mat: skin, ribs: 7 });
    stem(m, arm(1, 0.54, 0.13), { c: green, mat: skin, ribs: 7 });
    for (let i = 0; i < 7; i++) {
      // flower
      const a = (i / 7) * TAU + seed;
      m.at(place(0, 0.8, 0, 0, a, -0.75), () =>
        turned(
          m,
          [
            [0, 0],
            [0.019, 0.018],
            [0.024, 0.044],
            [0.013, 0.066],
            [0, 0.07],
          ],
          { c: lin(i % 2 ? '#ff7aa8' : '#ff92b8'), seg: 8 },
        ),
      );
    }
    turned(
      m,
      [
        [0.02, 0.8],
        [0.018, 0.83],
        [0, 0.838],
      ],
      { c: lin('#ffd23f'), seg: 8 },
    );
  },
  pencils(m, { seed }) {
    const cream = lin('#f4efe6'),
      pink = lin('#e79ab0');
    const r = (y) => lerp(0.178, 0.216, y / 0.54),
      wall = [
        [0, 0.004],
        [0.168, 0.004],
        [0.178, 0.014],
      ];
    for (const [y, c] of [
      [0.13, cream],
      [0.13, pink],
      [0.18, pink],
      [0.18, cream],
      [0.36, cream],
      [0.36, pink],
      [0.41, pink],
      [0.41, cream],
      [0.53, cream],
    ])
      wall.push([r(y), y, c]);
    turned(m, [...wall, [0.212, 0.54], [0.2, 0.54], [0.196, 0.53], [0.17, 0.06], [0, 0.06]], { c: cream, mat: GLAZE, seg: 30 });
    const pens = [
      ['#f6bb30', 0.98, 'rubber'],
      ['#5b7cfa', 0.94, 'tip'],
      ['#ff6b5b', 0.86, 'tip'],
      ['#73c466', 0.9, 'tip'],
      ['#f6bb30', 0.82, 'tip'],
      ['#8e5bd6', 0.88, 'tip'],
    ];
    pens.forEach(([color, h, end], i) => {
      const a = i * 1.05 + 0.5 + noise(seed + i) * 0.3,
        foot = 0.09,
        head = 0.15;
      const from = new THREE.Vector3(-Math.cos(a) * foot, 0.07, -Math.sin(a) * foot),
        to = new THREE.Vector3(Math.cos(a) * head, 0.54, Math.sin(a) * head);
      const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
      m.at(new THREE.Matrix4().makeRotationFromQuaternion(q).setPosition(from), () => pencil(m, { r: 0.037, h, color, end }));
    });
  },
  clock(m) {
    const red = lin('#f2604f'),
      cy = 0.385,
      metal = lin('#d9dce2'),
      ink = lin('#2b2433');
    m.at(place(0, cy, 0, Math.PI / 2), () => {
      // the case, lying on its side: the axis points to the reader
      turned(
        m,
        [
          [0, -0.13],
          [0.2, -0.13],
          [0.262, -0.1],
          [0.28, -0.05],
          [0.28, 0.06],
          [0.272, 0.095],
          [0.25, 0.108],
          [0.226, 0.1],
          [0.222, 0.07],
        ],
        { c: red, mat: GLAZE, seg: 40 },
      );
      turned(
        m,
        [
          [0.224, 0.072],
          [0, 0.072],
        ],
        { c: lin('#fffaf0'), mat: [PLAIN, 0.6, 0, 1], seg: 40 },
      );
    });
    const flat = (x, y, w, h, turn, c, z) =>
      m.at(place(x, y, z, 0, 0, turn), () => block(m, [-w / 2, -h / 2, -0.004], [w / 2, h / 2, 0.004], { c, r: 0.003 }));
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU,
        big = i % 3 === 0;
      flat(Math.sin(a) * 0.185, cy + Math.cos(a) * 0.185, big ? 0.016 : 0.01, big ? 0.04 : 0.022, -a, ink, 0.076);
    }
    const hand = (a, l, w, z) => flat(Math.sin(a) * l * 0.42, cy + Math.cos(a) * l * 0.42, w, l, -a, ink, z);
    hand(-0.98, 0.115, 0.02, 0.084);
    hand(0.98, 0.165, 0.015, 0.091); // ten past ten
    m.at(place(0, cy, 0.09, Math.PI / 2), () =>
      turned(
        m,
        [
          [0.018, 0],
          [0.018, 0.01],
          [0, 0.014],
        ],
        { c: lin('#f6bb30'), seg: 14 },
      ),
    );
    for (const s of [-1, 1]) {
      const a = s * 0.56,
        x = Math.sin(a) * 0.3,
        y = cy + Math.cos(a) * 0.3;
      m.at(place(x, y, 0, 0, 0, -a), () => {
        turned(
          m,
          [
            [0.012, -0.03],
            [0.012, 0.03],
          ],
          { c: metal, mat: [METAL, 0.35, 0.9, 1], seg: 8 },
        );
        turned(
          m,
          [
            [0, 0.02],
            [0.082, 0.02],
            [0.092, 0.026],
            [0.09, 0.05],
            [0.072, 0.082],
            [0.04, 0.102],
            [0, 0.108],
          ],
          { c: red, mat: GLAZE, seg: 24 },
        );
      });
      stem(
        m,
        [
          [s * 0.15, 0.17, 0, 0.018],
          [s * 0.2, 0.02, 0, 0.018],
          [s * 0.203, 0.006, 0, 0.012],
        ],
        { c: metal, mat: [METAL, 0.35, 0.9, 1], seg: 10 },
      );
    }
    stem(
      m,
      [
        [-0.11, 0.7, 0, 0.011],
        [-0.08, 0.79, 0, 0.011],
        [0, 0.825, 0, 0.011],
        [0.08, 0.79, 0, 0.011],
        [0.11, 0.7, 0, 0.011],
      ],
      { c: metal, mat: [METAL, 0.35, 0.9, 1], seg: 8 },
    );
  },
  stack(m, { pics }) {
    const lying = (i, y, len, t, deep, x, turn) =>
      m.at(place(x, y, 0.36, 0, turn), () => {
        // a book on its back: the spine looks at the reader, its head to the left
        const lay = new THREE.Matrix4().makeBasis(
          new THREE.Vector3(0, 0, -1),
          new THREE.Vector3(-1, 0, 0),
          new THREE.Vector3(0, 1, 0),
        );
        m.at(lay.setPosition(len / 2, t / 2, 0), () =>
          addBook(
            m,
            { kind: 'canvas', W: deep, H: len, T: t, seed: 7 + i, tint: ['#3a86d4', '#e8913a', '#8e5bd6'][i] },
            { front: null, spine: pics.spines[i], back: null },
          ),
        );
      });
    lying(0, 0, 1.04, 0.19, 0.78, 0, 0.015);
    lying(1, 0.19, 0.92, 0.18, 0.72, 0.03, -0.05);
    lying(2, 0.37, 0.96, 0.16, 0.7, -0.03, 0.07);
  },
  polaroid(m, { pics }) {
    const wood = lin('#c08a55'),
      white = lin('#fbf8f0');
    block(m, [-0.26, 0, -0.1], [0.26, 0.085, 0.1], { c: wood, mat: [CARD, 0.7, 0, 1], r: 0.016 });
    m.at(place(-0.01, 0.055, -0.01, -0.13, 0.05, 0.05), () => {
      block(m, [-0.31, 0, -0.006], [0.31, 0.78, 0.006], { c: white, mat: [CARD, 0.5, 0, 1], r: 0.004 });
      const p = (x, y, u, v) => m.v([x, y, 0.0068], [0, 0, 1], { uv: pics.photo(u, v), mat: [PLAIN, 0.28, 0, 1] });
      m.quad(p(-0.25, 0.72, 0, 0), p(0.25, 0.72, 1, 0), p(0.25, 0.21, 1, 1), p(-0.25, 0.21, 0, 1));
      const line = [];
      for (let k = 0; k <= 16; k++) {
        const x = -0.13 + k * 0.0165,
          y = 0.105 + 0.014 * Math.sin(k * 0.8);
        line.push([
          [x, y + 0.006],
          [x, y - 0.006],
        ]);
      }
      const ink = { c: lin('#3557c4'), mat: MATT }; // a pen squiggle
      m.grid([0, 1].map((j) => line.map((q) => m.v([q[j][0], q[j][1], 0.0072], [0, 0, 1], ink))));
      m.at(place(0.01, 0.775, 0.012, 0, 0, 0.07), () =>
        block(m, [-0.11, -0.045, -0.002], [0.11, 0.045, 0.002], { c: lin('#ffb3c7'), r: 0.002 }),
      ); // tape
    });
  },
  globe(m, { pics }) {
    const wood = lin('#b9824e'),
      brass = lin('#d9b25a'),
      cy = 0.66,
      r = 0.235,
      tilt = -0.41;
    turned(
      m,
      [
        [0, 0.004],
        [0.165, 0.004],
        [0.175, 0.016],
        [0.17, 0.034],
        [0.09, 0.062],
        [0.045, 0.085],
        [0.026, 0.12],
        [0.02, 0.2],
        [0.02, 0.38],
      ],
      { c: wood, mat: [CARD, 0.42, 0, 1], seg: 30 },
    );
    m.at(place(0, cy, 0, 0, 0, tilt), () => {
      const N = 18,
        S = 32,
        rows = [];
      for (let j = 0; j <= N; j++) {
        const t = (j / N) * Math.PI,
          row = [];
        for (let i = 0; i <= S; i++) {
          const f = (i / S) * TAU,
            n = [Math.sin(t) * Math.cos(f), Math.cos(t), Math.sin(t) * -Math.sin(f)];
          row.push(
            m.v(
              n.map((v) => v * r),
              n,
              { uv: pics.map((i / S) * 0.996 + 0.002, clamp(j / N, 0.01, 0.99)), mat: [PLAIN, 0.3, 0, 1] },
            ),
          );
        }
        rows.push(row);
      }
      m.grid(rows);
      const ring = [];
      for (let k = 0; k <= 22; k++) {
        const a = Math.PI / 2 - (k / 22) * Math.PI;
        ring.push([-Math.cos(a) * 0.272, Math.sin(a) * 0.272, 0, 0.0125]);
      }
      stem(m, [[0, 0.272, 0, 0.0125], ...ring.slice(1, -1), [0, -0.272, 0, 0.0125]], {
        c: brass,
        mat: [METAL, 0.32, 0.85, 1],
        seg: 8,
      });
      for (const s of [-1, 1])
        turned(
          m,
          [
            [0.012, s * 0.23],
            [0.012, s * 0.29],
            [0.016, s * 0.295],
            [0, s * 0.31],
          ].sort((a, b) => a[1] - b[1]),
          { c: brass, mat: [METAL, 0.32, 0.85, 1], seg: 8 },
        );
    });
  },
  /** A small round lamp under a plank; origin: on the wood above it. */
  lamp(m) {
    turned(
      m,
      [
        [0, -0.034],
        [0.05, -0.034],
        [0.05, -0.034],
        [0.062, -0.034],
      ],
      { c: lin('#fff3d8'), mat: [LAMP, 0.5, 0, 1], seg: 20 },
    );
    turned(
      m,
      [
        [0.05, -0.036],
        [0.066, -0.036],
        [0.072, -0.028],
        [0.072, 0],
      ],
      { c: lin('#c9a45c'), mat: [METAL, 0.4, 0.8, 1], seg: 20 },
    );
  },
  /** Folded steel; origin: its lower left corner at the front. The foot goes under the first books. */
  bookend(m) {
    const steel = lin('#a9b0bb'),
      mat = [METAL, 0.42, 0.85, 1],
      H = 1.18,
      D = 0.95,
      w = 0.05,
      R = 0.22;
    const edge = [[0, 0, 1, 0]]; // outline seen from the side: z, y and the direction it faces
    for (let k = 0; k <= 16; k++) {
      const a = (k / 16) * Math.PI,
        nz = Math.cos(a),
        ny = Math.sin(a);
      edge.push([(k > 8 ? R - D : -R) + R * nz, H - R + R * ny, nz, ny]);
      if (k === 8) edge.push([R - D, H, 0, 1]);
    }
    edge.push([-D, 0, -1, 0]);
    for (const x of [0, w]) {
      // both faces
      const o = { c: steel, mat },
        n = [x ? 1 : -1, 0, 0],
        mid = m.v([x, H / 2, -D / 2], n, o),
        ring = edge.map(([z, y]) => m.v([x, y, z], n, o));
      for (let k = 0; k < ring.length - 1; k++) m.tri(mid, ring[k], ring[k + 1]);
    }
    m.grid(
      [0, 0.012, w - 0.012, w].map((x, i) =>
        edge.map(([z, y, nz, ny]) => m.v([x, y, z], [[-0.6, 0, 0, 0.6][i], ny, nz], { c: steel, mat })),
      ),
    );
    block(m, [0, 0, -D], [0.44, 0.014, 0], { c: steel, mat, r: 0.005 });
  },
};
function pencil(m, { r, h, color, end }) {
  const paint = lin(color),
    body = h - (end === 'tip' ? 0.13 : 0.1);
  const at = (k, y, rr) => [Math.cos((k / 6) * TAU) * rr, y, Math.sin((k / 6) * TAU) * rr];
  for (let k = 0; k < 6; k++) {
    const f = ((k + 0.5) / 6) * TAU,
      n = [Math.cos(f), 0, Math.sin(f)],
      o = { c: paint.map((v) => v * (k % 2 ? 1 : 0.9)), mat: [PLAIN, 0.38, 0, 1] };
    m.quad(m.v(at(k, 0, r), n, o), m.v(at(k + 1, 0, r), n, o), m.v(at(k + 1, body, r), n, o), m.v(at(k, body, r), n, o));
  }
  if (end === 'tip') {
    turned(
      m,
      [
        [r * 0.98, body],
        [r * 0.3, h - 0.03],
      ],
      { c: lin('#efcf9c'), seg: 12 },
    );
    turned(
      m,
      [
        [r * 0.3, h - 0.03],
        [0.002, h],
      ],
      { c: color === '#f6bb30' ? lin('#33303a') : paint, seg: 8 },
    );
  } else {
    turned(
      m,
      [
        [r * 1.02, body - 0.01],
        [r * 1.02, body + 0.05],
      ],
      { c: lin('#c9c9d2'), mat: [METAL, 0.35, 0.85, 1], seg: 14 },
    );
    turned(
      m,
      [
        [r * 0.98, body + 0.05],
        [r * 0.98, h - 0.012],
        [r * 0.75, h],
        [0, h + 0.004],
      ],
      { c: lin('#f2989b'), seg: 14 },
    );
  }
}

export function addDecor(m, name, { pics, seed = 1 } = {}) {
  if (THINGS[name]) THINGS[name](m, { pics, seed });
}
