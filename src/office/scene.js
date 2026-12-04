// 生成的文件，别手改 — node scripts/export-scene.js
// 3D office scene (three.js, low-poly). The page calls: init(), update(state), focusRoom(name), setMode(mode), focusAgent(id).
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

const H = 3.6; // wall height (high ceilings)
const T = 0.22; // wall thickness
const U = H + 0.3; // level of the upper floor (work); the ground floor (fun) is at 0
const colliders = []; // {minX,maxX,minZ,maxZ,floor,wall} for walk mode (wall: full height, blocks the follow camera too)
// The staircase: from the ground at z = STAIR.zBot up to the upper floor at z = STAIR.zTop
const STAIR = { x1: 16, x2: 18.6, zTop: 4.5, zBot: 12.5 };

// floor: 1 = upstairs (work), 0 = downstairs (fun). Looking at one floor hides the other one's people.
export const ROOMS = {
  overview: { label: '全景', floor: 2, pos: [22, 25 + U, 54], target: [0, 2.5, 7] }, // both floors + terrace
  up: { label: '楼上全景', floor: 1, pos: [24, 30 + U, 36], target: [0, U, 0] },
  workspace: { label: 'Sales 部', floor: 1, pos: [8, 10 + U, 10], target: [8, U + 1.4, -8], sign: [8, -13.5] },
  pa: { label: 'Pa 办公室', floor: 1, pos: [-16, 11 + U, 3], target: [-16, U, -9], sign: [-16, -13.5] },
  meeting: { label: '会议室', floor: 1, pos: [-8, 11 + U, 3], target: [-8, U, -9], sign: [-8, -13.5] },
  kitchen: { label: '茶水间', floor: 1, pos: [-10, 12 + U, 22], target: [-10, U, 8], sign: [-10, 3] },
  reading: { label: '阅读角', floor: 1, pos: [8, 12 + U, 23], target: [8, U, 8], sign: [4, 3] },
  bath: { label: '🚻 洗手间', floor: 1, pos: [-12, 10 + U, 16], target: [-18, U, 6] },
  down: { label: '楼下全景', floor: 0, pos: [24, 30, 36], target: [0, 0, 0] },
  ktv: { label: 'KTV', floor: 0, pos: [-14, 11, 4], target: [-14, 0, -9], sign: [-14, -13.5] },
  gym: { label: '健身房', floor: 0, pos: [-3, 11, 4], target: [-3, 0, -9], sign: [-3, -13.5] },
  games: { label: '游戏区', floor: 0, pos: [11, 13, 6], target: [11, 0, -8], sign: [11, -13.5] },
  lounge: { label: '休息区', floor: 0, pos: [4, 12, 22], target: [4, 0, 7], sign: [1, 3] },
  bar: { label: '酒吧', floor: 0, pos: [-14, 11, 21], target: [-14, 0, 7], sign: [-14, 3] },
  snooker: { label: '🎱 桌球', floor: 0, pos: [13, 6, 15], target: [10, 0.6, 7.5] },
  terrace: { label: '户外露台', floor: 0, pos: [2, 15, 42], target: [2, 0, 21], sign: [2, 27.5] },
  car: { label: '🏎️ 911', floor: 0, pos: [-6.5, 2.6, 36], target: [-12.5, 0.4, 29.6] },
};

// --- navigation graph (room centres + doors), [x, z, floor height] ---
const NODES = {
  // upstairs: work
  ws: [8, -2.6, U], wsW: [-3.2, -1, U], corr: [-12, -1, U], mgrD: [-16, -4, U], mgr: [-16, -7, U], meetD: [-8, -4, U], meet: [-8, -6.5, U],
  wsS: [8, 2, U], hall: [8, 6.5, U], kitD: [-10, 2, U], kit: [-10, 9.5, U], kitE: [-4, 8.5, U], bathD: [-17.75, 2, U], bath: [-18, 6, U],
  stairTop: [17.3, 3.8, U], stairT2: [17.3, STAIR.zTop, U],
  // the stairs and downstairs: fun
  stairB2: [17.3, STAIR.zBot, 0], stairBot: [17.3, 13.3, 0],
  gDoor: [7.5, 12.5, 0], gMid: [7.5, 3, 0], gBack: [7.5, -3, 0], gamesE: [15, -5, 0], gym: [-3, -4.5, 0], gWest: [-7, -2, 0],
  tDoor: [7.5, 15.5, 0], tPool: [-2.5, 15.6, 0], tPool2: [-2.5, 24.3, 0], tCourt: [10.2, 21, 0],
  ktvD: [-10, -4, 0], ktv: [-10, -6, 0], ktvIn: [-12.4, -8.8, 0], lounge: [2.6, 6.5, 0], bar: [-13, 5, 0],
};
const EDGES = [
  ['ws', 'wsW'], ['wsW', 'corr'], ['corr', 'mgrD'], ['mgrD', 'mgr'], ['corr', 'meetD'], ['meetD', 'meet'], ['ws', 'wsS'],
  ['wsS', 'hall'], ['corr', 'kitD'], ['kitD', 'kit'], ['kit', 'kitE'], ['kitE', 'hall'], ['corr', 'bathD'], ['bathD', 'bath'],
  ['hall', 'stairTop'], ['stairTop', 'stairT2'], ['stairT2', 'stairB2'], ['stairB2', 'stairBot'], ['stairBot', 'gDoor'], ['gDoor', 'tDoor'], ['tDoor', 'tPool'], ['tPool', 'tPool2'], ['tDoor', 'tCourt'],
  ['gDoor', 'gMid'], ['gMid', 'gBack'], ['gBack', 'gamesE'], ['gBack', 'gym'], ['gym', 'gWest'], ['gWest', 'ktvD'], ['ktvD', 'ktv'], ['ktv', 'ktvIn'],
  ['gMid', 'lounge'], ['gWest', 'bar'], ['lounge', 'bar'],
];
function route(from, to) {
  const prev = { [from]: null };
  const q = [from];
  while (q.length) {
    const n = q.shift();
    if (n === to) break;
    for (const [a, b] of EDGES) {
      const m = a === n ? b : b === n ? a : null;
      if (m && !(m in prev)) {
        prev[m] = n;
        q.push(m);
      }
    }
  }
  const path = [];
  for (let n = to; n; n = prev[n]) path.unshift(n);
  return path;
}

// Where agents go. face: rotation.y (0 = facing +z). sit: sits down. The floor comes from the node.
export const SPOTS = {
  'desk:adminwhatsapp': { node: 'ws', p: [5.8, -5.2], face: Math.PI, sit: true },
  'desk:admintelegram': { node: 'ws', p: [9.2, -5.2], face: Math.PI, sit: true },
  'desk:pa': { node: 'mgr', p: [-16, -9.6], face: Math.PI, sit: true },
  'desk:adsmeta': { node: 'ws', p: [12.6, -5.2], face: Math.PI, sit: true },
  'desk:marketing': { node: 'ws', p: [16, -5.2], face: Math.PI, sit: true },
  'desk:accountant': { node: 'ws', p: [2.4, -5.2], face: Math.PI, sit: true },
  // upstairs breaks
  coffee: { node: 'kit', p: [-10, 12], face: 0, say: '☕ 冲咖啡' },
  coffee2: { node: 'kit', p: [-8.6, 12], face: 0, say: '☕ 等咖啡' },
  table: { node: 'kit', p: [-11.2, 7.1], face: Math.PI / 2, sit: true, say: '🍪 吃点心' },
  water: { node: 'kit', p: [-5, 12.55], face: 0, say: '💧 喝水' },
  window: { node: 'corr', p: [-14, -1.6], face: Math.PI, say: '🌤️ 看风景' },
  meeting: { node: 'meet', p: [-9.2, -8.3], face: Math.PI, sit: true, say: '📋 想事情' },
  'talk:0': { node: 'meet', p: [-8, -8.3], face: Math.PI, sit: true, say: '💬 讨论中' },
  'talk:1': { node: 'meet', p: [-6.8, -8.3], face: Math.PI, sit: true, say: '💬 讨论中' },
  'talk:2': { node: 'meet', p: [-8, -10.7], face: 0, sit: true, say: '💬 讨论中' },
  'talk:3': { node: 'meet', p: [-6.8, -10.7], face: 0, sit: true, say: '💬 讨论中' },
  bath: { node: 'bath', p: [-18, 7], face: 0, say: '🚻 洗手间' },
  read1: { node: 'hall', p: [3, 10.6], face: Math.PI, sit: true, say: '📖 看书' },
  read2: { node: 'hall', p: [5, 10.6], face: Math.PI, sit: true, say: '📖 看书' },
  nap: { node: 'hall', p: [11, 12.25], face: Math.PI, sit: true, say: '😴 午睡' },
  // downstairs fun
  ktvSing: { node: 'ktv', p: [-10.4, -11], face: -2.2, say: '🎤 唱K' },
  ktv1: { node: 'ktvIn', p: [-15.6, -8.05], face: Math.PI, sit: true, say: '🎶 听歌打拍子' },
  ktv2: { node: 'ktvIn', p: [-14.2, -8.05], face: Math.PI, sit: true, say: '🎶 听歌打拍子' },
  tread1: { node: 'gym', p: [-6, -10.4], y: 0.18, face: Math.PI, say: '🏃 跑步机' },
  tread2: { node: 'gym', p: [-4, -10.4], y: 0.18, face: Math.PI, say: '🏃 跑步机' },
  boxing: { node: 'gym', p: [0.5, -9.9], face: Math.PI, say: '🥊 打沙包' },
  yoga: { node: 'gym', p: [-2, -6.8], face: Math.PI, sit: true, say: '🧘 做瑜伽' },
  pp1: { node: 'gBack', p: [5.8, -9], face: Math.PI / 2, say: '🏓 打乒乓' },
  pp2: { node: 'gBack', p: [10.2, -9], face: -Math.PI / 2, say: '🏓 打乒乓' },
  foos1: { node: 'gamesE', p: [14.2, -9], face: Math.PI / 2, say: '⚽ 桌上足球' },
  foos2: { node: 'gamesE', p: [15.8, -9], face: -Math.PI / 2, say: '⚽ 桌上足球' },
  darts: { node: 'gamesE', p: [17.4, -11.6], face: Math.PI / 2, say: '🎯 射飞镖' },
  arcade: { node: 'gBack', p: [12, -12.2], face: Math.PI, say: '🕹️ 打游戏' },
  arcade2: { node: 'gBack', p: [13.3, -12.2], face: Math.PI, say: '🕹️ 打游戏' },
  pool: { node: 'gMid', p: [10, 5.6], face: 0, say: '🎱 打桌球' },
  pool2: { node: 'gDoor', p: [10, 9.4], face: Math.PI, say: '🎱 打桌球' },
  sofa: { node: 'lounge', p: [-0.7, 8.55], face: Math.PI, sit: true, say: '📺 看电视' },
  sofa2: { node: 'lounge', p: [0.7, 8.55], face: Math.PI, sit: true, say: '🎮 打电动' },
  bar1: { node: 'bar', p: [-16.5, 8.1], face: 0, sit: true, say: '🧋 喝奶茶' },
  bar2: { node: 'bar', p: [-14.5, 8.1], face: 0, sit: true, say: '🍹 喝果汁' },
  // outdoor terrace
  swim1: { node: 'tPool', p: [-10, 19.5], y: -0.6, face: 1.2, say: '🏊 游泳' },
  swim2: { node: 'tPool', p: [-7, 21], y: -0.6, face: -2, say: '🏊 游泳' },
  sun1: { node: 'tPool2', p: [-12, 25], face: Math.PI, sit: true, say: '😎 晒太阳' },
  sun2: { node: 'tPool2', p: [-9.5, 25], face: Math.PI, sit: true, say: '😎 晒太阳' },
  bad1: { node: 'tCourt', p: [14, 17.8], face: 0, say: '🏸 打羽毛球' },
  bad2: { node: 'tCourt', p: [14, 24.2], face: Math.PI, say: '🏸 打羽毛球' },
  massage: { node: 'gWest', p: [-18.6, -1.6], face: Math.PI / 2, sit: true, say: '💆 按摩椅' },
};
const LEISURE = Object.keys(SPOTS).filter((k) => !k.startsWith('desk:') && !k.startsWith('talk:'));
export const BASE_LEISURE = ['coffee', 'coffee2', 'table', 'water', 'window', 'meeting', 'bath'];
// The sales department's 6 seats: the back row of desks in the Sales room (z −10), where the people who sit down
// in the RALLY app are drawn (setHumans). seat 1–6 left to right; p is the chair, face: towards the desk.
// The AI agents work at the front row (z −6), so nobody else ever sits here.
export const SALES_SEATS = [-1, 2.4, 5.8, 9.2, 12.6, 16].map((x, i) => ({ seat: i + 1, x, z: -10, p: [x, -9.2], face: Math.PI }));

// Each agent dressed after one of the owner's five hero designs (colours + signature gear, low-poly).
// Owner's order: 1 frost mage, 2 fire mage, 3 moon knight, 4 winged spirit, 5 forest ranger. These block figures are
const AGENT_LOOK = {
  // frost mage: blonde, blue hooded robe with white fur, crystal staff
  adminwhatsapp: { shirt: 0x3d6fd6, pants: 0x2b3f99, boots: 0x3a4fb8, skin: 0xf0c8a8, hair: 0xd9b56a, long: true,
    skirt: 0x2f55c0, cape: 0x2f55c0, trim: 0xf2f2f7, hood: 0x2f55c0, weapon: 'staff', glow: 0x6fd3ff, start: [6, 8] },
  // fire mage: big red hair, crimson dress with gold, flame in hand
  admintelegram: { shirt: 0x9a1f22, pants: 0xf0b898, boots: 0x8a1c1f, skin: 0xf0b898, hair: 0xd8461e, long: true, bigHair: true,
    skirt: 0x8a1c1f, trim: 0xe0a030, weapon: 'flame', glow: 0xff7a1a, start: [-10, 9] },
  // moon knight: silver ponytail, violet armour with silver, crescent helm, crescent blades
  pa: { shirt: 0x5b3fb0, pants: 0x3a2a7a, boots: 0xb9bcd6, skin: 0xe6b9a0, hair: 0xe2e2ec, long: true,
    skirt: 0x4b33a0, trim: 0xc9cbe0, helm: 0xc9cbe0, horns: 0x8fc7ff, weapon: 'blades', glow: 0xb9a8ff, start: [-16, -7] },
  // winged night spirit: blue-violet skin, purple feather wings, horns, glowing eyes, blades
  adsmeta: { shirt: 0x4a2f7a, pants: 0x7a7fd6, boots: 0x4a3a80, skin: 0x7a7fd6, hair: 0xb9b6e6, long: true, bigHair: true,
    skirt: 0x8a2f7a, trim: 0xa98be0, wings: 0x7a3fd0, horns: 0x7a3fd0, eyes: 0xf0c8ff, weapon: 'blades', glow: 0xc58bff, start: [12, 3] },
  // forest ranger: red hair, green hooded cape with gold trim, leather, bow + quiver
  marketing: { shirt: 0x4f8a2b, pants: 0x5a3d26, boots: 0x6b4a2a, skin: 0xeab894, hair: 0xc2401c, long: true,
    cape: 0x467a26, trim: 0xc9a23a, quiver: true, weapon: 'bow', start: [3, 6] },
  // accountant: dark green suit with gold trim (no hero picture yet)
  accountant: { shirt: 0x1f4f43, pants: 0x22303a, boots: 0x3a2a1e, skin: 0xeec3a0, hair: 0x2a1e18,
    trim: 0xd8b04a, glow: 0xffd56a, start: [2, 4] },
};
const LABEL = { pa: 'Pa', adsmeta: 'Meta 广告部', marketing: '营销部', accountant: '会计' };
const label = (id) => LABEL[id] ?? id;

let renderer, scene, camera, controls, clock, labelsEl, screenCtx, screenTex;
let mode = 'overview';
const walkOnly = new THREE.Group(); // ceiling + lamp fittings: only shown when walking inside
walkOnly.visible = false;
let onAgentClick = () => {};
let onFloor = () => {};
let onMedia = () => {};
let onRoom = () => {};
let onPet = () => {}; // tap on a pet (or its name): the page shows its card // tap on a room sign: the page shows that room's menu // tap on a wall photo / TV: the page shows it big
const MEDIA = []; // meshes that open a photo / video when tapped // tells the page which floor is shown (upstairs 1 / downstairs 0)
let toldFloor = null;
const agents = {};
const roomLabels = [];
let fly = null;
const walk = { yaw: Math.PI, pitch: 0, keys: new Set(), pad: new Set(), floor: 0 };
const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
// Remote mode (init opts.remote, the RALLY app's sales room): no office server behind the page, so the owner's own
// wall photo / TV video and hero pictures are never asked for. Every such URL goes through own() — the export
// script (scripts/export-scene.js) refuses a picture path that does not.
let remote = false;
const own = (url) => (remote ? null : url);
// Base office (remote mode unless init opts.full, i.e. the leader's offices.legacy_full): rooms, desks and chairs only —
// the downstairs fun rooms stay empty, no reading corner or pets, and the agents only take breaks (the terrace and car are
// outside, open in every office: people walk out there)
// upstairs. The local office page always gets the full office.
let full = true;
let abort = null, resizeObs = null; // window listeners + size watcher of the current init(), undone by dispose()
const FLOORS = [new THREE.Group(), new THREE.Group()]; // 0 = downstairs (fun), 1 = upstairs (work)
FLOORS[1].position.y = U;
const LIGHTS = [[], []]; // lamps per floor: only the floor being looked at is lit
let root = null, curFloor = 0; // where build() puts things
let view = 2; // the floor being looked at: 2 = the whole building
const shownFloor = (f) => (mode === 'walk' || mode === 'player' ? f === walk.floor : view === 2 || f === view);

// ---------- helpers ----------
const mat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.85, flatShading: true, ...o });
function box(w, h, d, m, x, y, z, parent = root, { cast = true, receive = true, collide = false, wall = false } = {}) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), typeof m === 'number' ? mat(m) : m);
  mesh.position.set(x, y + h / 2, z);
  mesh.castShadow = cast;
  mesh.receiveShadow = receive;
  parent.add(mesh);
  if (collide) colliders.push({ minX: x - w / 2, maxX: x + w / 2, minZ: z - d / 2, maxZ: z + d / 2, floor: curFloor, wall });
  return mesh;
}
function floor(x1, z1, x2, z2, color) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(x2 - x1, z2 - z1), mat(color, { roughness: 0.95 }));
  m.rotation.x = -Math.PI / 2;
  m.position.set((x1 + x2) / 2, 0.01, (z1 + z2) / 2);
  m.receiveShadow = true;
  root.add(m);
  return m;
}
const WALL = mat(0xf3f0ea);
const WALL_DARK = mat(0xe6dfd3);
const GLASS = new THREE.MeshStandardMaterial({ color: 0xdfeef5, transparent: true, opacity: 0.18, roughness: 0.1, metalness: 0.1 });
const FRAME = mat(0xb59c7a);
// Wall along x (axis 'x', fixed z) or along z (axis 'z', fixed x), with door gaps [[a,b],...].
function wall(axis, fixed, a, b, gaps = [], m = WALL) {
  const cuts = [a, ...gaps.flat(), b];
  for (let i = 0; i < cuts.length; i += 2) {
    const s = cuts[i], e = cuts[i + 1];
    if (e - s < 0.05) continue;
    const len = e - s, mid = (s + e) / 2;
    if (axis === 'x') box(len, H, T, m, mid, 0, fixed, root, { collide: true, wall: true, cast: !m.transparent });
    else box(T, H, len, m, fixed, 0, mid, root, { collide: true, wall: true, cast: !m.transparent });
    if (m === GLASS) {
      const n = Math.floor(len / 2.5);
      for (let k = 1; k < n; k++) {
        const q = s + (k * len) / n;
        if (axis === 'x') box(0.06, H, T + 0.04, FRAME, q, 0, fixed, root, { cast: false });
        else box(T + 0.04, H, 0.06, FRAME, fixed, 0, q, root, { cast: false });
      }
      // frame top + posts so the glass reads as glass
      if (axis === 'x') box(len, 0.08, T + 0.04, FRAME, mid, H - 0.08, fixed, root, { cast: false });
      else box(T + 0.04, 0.08, len, FRAME, fixed, H - 0.08, mid, root, { cast: false });
    }
  }
  for (const [s, e] of gaps) {
    // door frame header
    const mid = (s + e) / 2, len = e - s;
    if (axis === 'x') box(len, 0.35, T, m === GLASS ? FRAME : m, mid, H - 0.35, fixed, root, { cast: false });
    else box(T, 0.35, len, m === GLASS ? FRAME : m, fixed, H - 0.35, mid, root, { cast: false });
  }
}
function lamp(x, z, intensity = 28, color = 0xfff4e6) {
  const l = new THREE.PointLight(color, intensity * 1.3, 18, 2);
  l.position.set(x, H - 0.3, z);
  root.add(l);
  LIGHTS[curFloor].push(l);
  const y0 = (curFloor ? U : 0) + H;
  const shade = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.06, 0.12), new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4e0, emissiveIntensity: 1.6 }));
  shade.position.set(x, y0 - 0.75, z);
  walkOnly.add(shade);
  for (const dx of [-0.6, 0.6]) {
    const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.72, 4), mat(0x555555));
    wire.position.set(x + dx, y0 - 0.37, z);
    walkOnly.add(wire);
  }
}
function plant(x, z, s = 1) {
  box(0.4 * s, 0.4 * s, 0.4 * s, 0xf2f0ea, x, 0, z);
  const leaves = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42 * s, 0), mat(0x5f9a4a));
  leaves.position.set(x, 0.75 * s, z);
  leaves.castShadow = true;
  root.add(leaves);
}
function desk(x, z, { rot = 0, screen = 0x1d2733, partition = true } = {}) {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.y = rot;
  root.add(g);
  box(1.6, 0.06, 0.8, 0xe8d6b5, 0, 0.72, 0, g);
  for (const sx of [-0.74, 0.74]) box(0.06, 0.72, 0.7, 0xf4f4f2, sx, 0, 0, g);
  box(0.6, 0.38, 0.04, 0x15181d, 0, 0.92, -0.25, g);
  const scr = box(0.54, 0.31, 0.01, new THREE.MeshStandardMaterial({ color: screen, emissive: screen, emissiveIntensity: 0.9 }), 0, 0.955, -0.228, g, { cast: false });
  box(0.06, 0.14, 0.06, 0x15181d, 0, 0.78, -0.27, g);
  box(0.42, 0.02, 0.14, 0xeeeeee, 0, 0.78, 0.05, g);
  if (partition) box(1.6, 0.55, 0.05, 0xe7e3da, 0, 0.75, -0.42, g);
  // chair
  box(0.5, 0.08, 0.5, 0xc8a27a, 0, 0.44, 0.78, g);
  box(0.5, 0.55, 0.07, 0xc8a27a, 0, 0.5, 1.02, g);
  box(0.06, 0.44, 0.06, 0xd0d0d0, 0, 0, 0.78, g);
  const c = Math.abs(Math.cos(rot)) > 0.5;
  colliders.push({ ...(c ? { minX: x - 0.8, maxX: x + 0.8, minZ: z - 0.45, maxZ: z + 0.4 } : { minX: x - 0.45, maxX: x + 0.4, minZ: z - 0.8, maxZ: z + 0.8 }), floor: curFloor });
  return scr;
}
function textCanvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- building ----------
// Two floors: FLOORS[1] (upstairs, work) sits at y = U on a slab with an opening for the stairs; FLOORS[0]
// (downstairs, fun) is at 0. Looking at the ground floor hides the upper floor so you can see in.
function build() {
  scene.add(walkOnly, FLOORS[0], FLOORS[1]);
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(40, 28), mat(0xf8f7f3, { side: THREE.DoubleSide }));
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(0, U + H, 0);
  walkOnly.add(ceil);
  root = scene;
  curFloor = 0;
  // outside
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(240, 240), mat(0x7aa363, { roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.31;
  ground.receiveShadow = true;
  scene.add(ground);
  box(42, 0.3, 30, 0xd9d4ca, 0, -0.3, 0);
  box(3.6, 0.05, 30, 0xd8d2c6, 7.5, -0.3, 29.2, scene, { cast: false }); // path
  const rand = mulberry(7);
  for (let i = 0; i < 140; i++) {
    const a = rand() * Math.PI * 2, r = 30 + rand() * 45;
    const x = Math.cos(a) * r * 1.15, z = Math.sin(a) * r;
    if (Math.abs(z - 36) < 7 || (Math.abs(x) < 26 && z > 14)) continue; // road, terrace
    const s = 0.8 + rand() * 1.1;
    box(0.35 * s, 1.2 * s, 0.35 * s, 0x7a5a3c, x, -0.3, z);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(1.3 * s, 3.4 * s, 6), mat(rand() > 0.5 ? 0x4a8a4c : 0x5c9a55));
    cone.position.set(x, -0.3 + 1.1 * s + 1.7 * s, z);
    cone.castShadow = true;
    scene.add(cone);
  }

  root = FLOORS[1];
  curFloor = 1;
  buildWork();
  root = FLOORS[0];
  curFloor = 0;
  buildFun();
  buildTerrace(); // outdoors is open in every office (people walk out there), only the fun rooms wait for full
  root = scene;
  buildCity();
  buildCar();
  root = scene;

  // room signs (HTML labels)
  for (const [key, r] of Object.entries(ROOMS)) {
    if (!r.sign) continue;
    if (!full && ((r.floor === 0 && key !== 'terrace') || key === 'reading')) continue; // base office: those rooms are empty
    const el = document.createElement('div');
    el.className = 'room-label tap';
    el.textContent = r.label;
    el.addEventListener('click', () => onRoom(key));
    labelsEl.appendChild(el);
    roomLabels.push({ el, pos: new THREE.Vector3(r.sign[0], (r.floor ? U : 0) + H + 0.4, r.sign[1]), key, floor: r.floor });
  }
  const bathSign = document.createElement('div');
  bathSign.className = 'room-label tap';
  bathSign.textContent = '🚻';
  bathSign.addEventListener('click', () => onRoom('bath'));
  labelsEl.appendChild(bathSign);
  roomLabels.push({ el: bathSign, pos: new THREE.Vector3(-18, U + H + 0.4, 3), floor: 1 });
}

// stair railing (upstairs, around the opening) or side walls (downstairs, under the stairs) for walk mode
function stairColliders(f) {
  const { x1, x2, zTop, zBot } = STAIR;
  colliders.push({ minX: x1 - 0.06, maxX: x1 + 0.06, minZ: zTop, maxZ: zBot, floor: f });
  colliders.push({ minX: x2 - 0.06, maxX: x2 + 0.06, minZ: zTop, maxZ: zBot, floor: f });
  if (f === 1) colliders.push({ minX: x1, maxX: x2, minZ: zBot - 0.06, maxZ: zBot + 0.06, floor: 1 });
  else colliders.push({ minX: x1, maxX: x2, minZ: zTop - 0.06, maxZ: zTop + 0.06, floor: 0 });
}

// ---------- upstairs: work ----------
function buildWork() {
  const { x1, x2, zTop, zBot } = STAIR;
  // the slab between the floors; its top is this floor
  const SLAB = 0xece8e0;
  box(x1 + 20, 0.3, 28, SLAB, (x1 - 20) / 2, -0.3, 0);
  box(20 - x2, 0.3, 28, SLAB, (x2 + 20) / 2, -0.3, 0);
  box(x2 - x1, 0.3, zTop + 14, SLAB, (x1 + x2) / 2, -0.3, (zTop - 14) / 2);
  box(x2 - x1, 0.3, 14 - zBot, SLAB, (x1 + x2) / 2, -0.3, (zBot + 14) / 2);

  // floors
  floor(-4, -14, 20, 2, 0xd3b98e); // workspace: light oak
  floor(-20, -14, -12, -4, 0xd4bd98); // Pa office
  floor(-12, -14, -4, -4, 0xe2d2b4); // meeting wood
  floor(-20, -4, -4, 2, 0xd8c29d); // corridor
  floor(-4, 2, x1, 14, 0xd6bf98); // reading corner + stair hall
  floor(x2, 2, 20, 14, 0xd6bf98);
  floor(x1, 2, x2, zTop, 0xd6bf98);
  floor(x1, zBot, x2, 14, 0xd6bf98);
  floor(-16, 2, -4, 14, 0xecebe6); // kitchen tile
  floor(-20, 2, -16, 14, 0xf1f3f3); // bathroom tile
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(5, 3.4), mat(0xd9d2c3));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(4, 0.02, 10.2);
  rug.receiveShadow = true;
  root.add(rug);

  // outer walls
  wall('x', -14, -20, 20, [], WALL_DARK); // back wall stays solid
  wall('x', 14, -20, -16, [], WALL_DARK); // bathroom
  wall('x', 14, -16, 20, [], GLASS); // glass front
  wall('z', -20, -14, 2, [], GLASS);
  wall('z', -20, 2, 14, [], WALL_DARK); // bathroom
  wall('z', 20, -14, 14, [], GLASS);
  // inner walls: glass rooms, open kitchen
  wall('x', -4, -20, -4, [[-17, -15], [-9, -7]], GLASS); // Pa office + meeting / corridor
  wall('z', -12, -14, -4, [], GLASS); // Pa office | meeting
  wall('z', -4, -14, 2, [[-2, 0]], GLASS); // corridor | workspace (glass)
  wall('x', 2, -4, 20, [[6, 10]], GLASS); // workspace | stair hall (glass)
  wall('x', 2, -20, -16, [[-18.5, -17]]); // corridor | bathroom (the kitchen is open)
  wall('z', -16, 2, 14, []); // bath | kitchen

  // workspace: 2 rows of 6 desks + big screen
  const xs = [-1, 2.4, 5.8, 9.2, 12.6, 16];
  const tints = [0x1d2733, 0x24364a, 0x1b2b26, 0x2d2440];
  xs.forEach((x, i) => {
    desk(x, -10, { screen: tints[i % 4] });
    desk(x, -6, { screen: i === 1 ? 0x8a7420 : i === 2 ? 0x1f8a4c : i === 3 ? 0x1f6fb0 : i === 4 ? 0x8a4a1f : i === 5 ? 0x7a2550 : tints[(i + 1) % 4] });
  });
  screenTex = textCanvas(1024, 512, (ctx) => (screenCtx = ctx));
  const scr = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 2.7), new THREE.MeshBasicMaterial({ map: screenTex }));
  scr.position.set(8, 1.55, -13.86);
  root.add(scr);
  box(5.6, 2.9, 0.06, 0x111111, 8, 0.1, -13.92, root, { cast: false });
  wallVideo(own('/photos/sales-tv.mp4'), 2.3, -13.86); // TV left of the big screen, the owner's own video on loop
  wallPhoto(own('/photos/sales-wall.jpg'), 12.9, -13.86, 2.2);
  for (let i = 0; i < 4; i++) box(0.7, 1.3, 0.5, 0xf2f0ea, 19.4, 0, -12 + i * 0.8, root, { collide: true }); // cabinets
  plant(-3.3, -13.3);
  plant(19.3, -2.6);
  plant(19.3, 1.2, 0.8);
  [[2, -8], [8, -8], [14, -8], [2, -1], [14, -1]].forEach(([x, z]) => lamp(x, z, 24));

  // Pa office
  box(2.2, 0.08, 1, 0xd2b68c, -16, 0.72, -10.6, root, { collide: true });
  box(2.1, 0.7, 0.9, 0xf2efe8, -16, 0, -10.6);
  box(0.6, 0.38, 0.04, 0x15181d, -16, 0.8, -10.9);
  box(0.54, 0.31, 0.01, new THREE.MeshStandardMaterial({ color: 0x8a5cd6, emissive: 0x8a5cd6, emissiveIntensity: 0.8 }), -16, 0.835, -10.875, root, { cast: false });
  box(0.6, 0.1, 0.6, 0xc8a27a, -16, 0.44, -9.55);
  box(0.6, 0.85, 0.1, 0xc8a27a, -16, 0.5, -9.25);
  for (let i = 0; i < 3; i++) {
    box(0.45, 2.1, 1.2, 0xd9d2c3, -19.6, 0, -12.4 + i * 1.25, root, { collide: true });
    for (let s = 0; s < 4; s++) box(0.3, 0.32, 0.9, [0x7a3b2e, 0x2e4f7a, 0x6b7a2e, 0x444][(i + s) % 4], -19.5, 0.2 + s * 0.5, -12.4 + i * 1.25, root, { cast: false });
  }
  box(1.6, 0.42, 0.7, 0xd8cfc0, -13.4, 0, -6.2, root, { collide: true }); // sofa
  box(1.6, 0.4, 0.15, 0xd8cfc0, -13.4, 0.42, -5.9);
  plant(-12.7, -13.2);
  const goldFrame = box(0.8, 0.6, 0.04, 0xc8a24a, -16, 1.6, -13.86, root, { cast: false });
  goldFrame.material.emissive = new THREE.Color(0x3a2a08);
  lamp(-16, -9, 26);

  // meeting room
  box(3.8, 0.08, 1.5, 0xd9c29c, -8, 0.72, -9.5, root, { collide: true });
  box(0.3, 0.72, 0.3, 0xc9b08a, -9.4, 0, -9.5);
  box(0.3, 0.72, 0.3, 0xc9b08a, -6.6, 0, -9.5);
  for (const x of [-9.2, -8, -6.8]) {
    for (const [z, r] of [[-8.3, 0], [-10.7, Math.PI]]) {
      const c = new THREE.Group();
      c.position.set(x, 0, z);
      c.rotation.y = r;
      root.add(c);
      box(0.48, 0.07, 0.48, 0xf2efe9, 0, 0.44, 0, c);
      box(0.48, 0.5, 0.06, 0xf2efe9, 0, 0.5, 0.22, c);
    }
  }
  const wb = textCanvas(512, 256, (ctx) => {
    ctx.fillStyle = '#f7f7f2';
    ctx.fillRect(0, 0, 512, 256);
    ctx.strokeStyle = '#c0392b';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(30, 210);
    [[110, 170], [180, 185], [260, 120], [340, 135], [470, 50]].forEach(([x, y]) => ctx.lineTo(x, y));
    ctx.stroke();
    ctx.fillStyle = '#2c3e50';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText('SALES 📈', 30, 50);
  });
  const board = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 1.2), new THREE.MeshStandardMaterial({ map: wb, roughness: 0.6 }));
  board.position.set(-8, 1.6, -13.87);
  root.add(board);
  lamp(-8, -9.5, 24);

  // corridor
  plant(-19.3, -3.3);
  plant(-4.8, 1.3, 0.8);
  box(1.2, 0.9, 0.5, 0x3c3c3c, -14, 0, 1.4, root, { collide: true }); // printer
  lamp(-12, -1, 18);

  if (full) {
    // reading corner: bookshelves, two armchairs, a nap couch
    for (let i = 0; i < 3; i++) {
      const x = 1.6 + i * 1.6;
      box(1.5, 2.2, 0.4, 0xd9c29c, x, 0, 13.7, root, { collide: true });
      for (let s = 0; s < 4; s++)
        for (let b = 0; b < 6; b++) box(0.16, 0.36, 0.26, [0xc0392b, 0x2e86c1, 0xf1c40f, 0x27ae60, 0x8e44ad, 0xe67e22][(b + s + i) % 6], x - 0.55 + b * 0.2 + (s % 2) * 0.05, 0.2 + s * 0.5, 13.6, root, { cast: false });
    }
    for (const x of [3, 5]) {
      box(0.9, 0.42, 0.8, 0xd6c7ad, x, 0, 11.05, root, { collide: true }); // armchair, facing the hall
      box(0.9, 0.6, 0.2, 0xd6c7ad, x, 0.42, 11.4);
      for (const s of [-1, 1]) box(0.14, 0.6, 0.8, 0xc8b89c, x + s * 0.45, 0, 11.05);
    }
    box(0.5, 0.5, 0.5, 0xd2b68c, 4, 0, 11.2); // side table
    const tea = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.05, 0.1, 10), mat(0xffffff));
    tea.position.set(4, 0.55, 11.2);
    root.add(tea);
    box(2.2, 0.42, 0.8, 0xc9c3b6, 11, 0, 12.6, root, { collide: true }); // nap couch
    box(2.2, 0.55, 0.22, 0xc9c3b6, 11, 0.42, 12.95);
    box(0.5, 0.18, 0.4, 0xf5f0e6, 10.2, 0.42, 12.6); // pillow
    plant(-3.3, 13.3);
    plant(14.8, 13.3);
    plant(19.3, 3);
    lamp(4, 9, 20);
    lamp(11, 9, 18);
  }
  // railing around the stair opening
  const railGlass = (w, d, x, z) => {
    box(w, 1, d, GLASS, x, 0, z, root, { cast: false });
    box(w + 0.04, 0.06, d + 0.04, FRAME, x, 1, z, root, { cast: false });
  };
  railGlass(0.05, zBot - zTop, x1, (zTop + zBot) / 2);
  railGlass(0.05, zBot - zTop, x2, (zTop + zBot) / 2);
  railGlass(x2 - x1, 0.05, (x1 + x2) / 2, zBot);
  stairColliders(1);

  // kitchen (pantry)
  box(9, 0.92, 0.7, 0xe8e2d6, -10.5, 0, 13.4, root, { collide: true });
  box(9, 0.05, 0.75, 0x3d3d3d, -10.5, 0.92, 13.4, root, { cast: false });
  box(0.45, 0.5, 0.4, 0x222222, -10, 0.97, 13.4); // coffee machine
  box(0.12, 0.08, 0.1, 0xff4d2e, -10, 1.3, 13.18, root, { cast: false }).material.emissive = new THREE.Color(0xff3300);
  FX.machine = new THREE.Vector3(-10, U + 1.5, 13.4);
  box(0.4, 0.45, 0.4, 0x8a8a8a, -8.6, 0.97, 13.4); // microwave
  box(1, 2.1, 0.8, 0xdfe6e9, -15.3, 0, 13.3, root, { collide: true }); // fridge
  box(0.4, 1.2, 0.4, 0x74b9ff, -5, 0, 13.4, root, { collide: true }); // water cooler
  const bottle = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.42, 14), new THREE.MeshStandardMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.55, roughness: 0.1 }));
  bottle.position.set(-5, 1.41, 13.4);
  root.add(bottle);
  box(0.06, 0.06, 0.08, 0x2d6cdf, -5, 0.96, 13.17); // tap
  box(0.24, 0.03, 0.14, 0x3a3a3a, -5, 0.74, 13.13); // drip tray
  box(2.2, 0.06, 1.2, 0xf5f0e6, -10, 0.74, 7.1, root, { collide: true });
  box(0.12, 0.74, 0.12, 0x555555, -10, 0, 7.1);
  for (const [x, z] of [[-11.2, 7.1], [-8.8, 7.1]]) box(0.4, 0.46, 0.4, 0xd2b68c, x, 0, z);
  lamp(-10, 7.5, 14, 0xfff0d8);
  lamp(-10, 12, 12, 0xfff0d8);

  // bathroom
  box(0.5, 0.42, 0.65, 0xffffff, -18.8, 0, 12.8, root, { collide: true });
  box(0.5, 0.55, 0.2, 0xffffff, -18.8, 0.42, 13.2);
  box(0.6, 0.85, 0.45, 0xffffff, -17, 0, 13.5, root, { collide: true });
  box(0.7, 0.9, 0.03, new THREE.MeshStandardMaterial({ color: 0xcfe3ec, metalness: 0.6, roughness: 0.1 }), -17, 1.2, 13.86, root, { cast: false });
  lamp(-18, 8, 14, 0xf0f6ff);
}


// ---------- outside: terrace (pool, badminton, loungers), road, city ----------
function buildTerrace() {
  // wooden deck in front of the ground floor, low white parapet, gap for the path to the road
  box(42, 0.3, 13, 0xb98a5a, 0, -0.3, 21.5, root, { cast: false });
  for (let z = 15.5; z < 28; z += 1.2) box(42, 0.005, 0.02, 0xa67a4c, 0, 0, z, root, { cast: false }); // deck boards
  const PAR = 0xf4f2ee;
  box(15.5, 0.9, 0.25, PAR, -13.25, 0, 28, root, { collide: true });
  box(11.5, 0.9, 0.25, PAR, 15.25, 0, 28, root, { collide: true });
  for (const x of [-21, 21]) box(0.25, 0.9, 13, PAR, x, 0, 21.5, root, { collide: true });

  // raised pool: white basin, tiled inside, water at y 0.75 (people standing in it look submerged — the deck hides their legs)
  const P = { x1: -14, x2: -4, z1: 16.5, z2: 23.5 };
  const pw = P.x2 - P.x1, pd = P.z2 - P.z1, pcx = (P.x1 + P.x2) / 2, pcz = (P.z1 + P.z2) / 2;
  box(pw + 0.5, 0.9, 0.25, PAR, pcx, 0, P.z1 - 0.12);
  box(pw + 0.5, 0.9, 0.25, PAR, pcx, 0, P.z2 + 0.12);
  box(0.25, 0.9, pd, PAR, P.x1 - 0.12, 0, pcz);
  box(0.25, 0.9, pd, PAR, P.x2 + 0.12, 0, pcz);
  const tiles = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd), mat(0x8fd3e8));
  tiles.rotation.x = -Math.PI / 2;
  tiles.position.set(pcx, 0.012, pcz);
  root.add(tiles);
  FX.water = new THREE.Mesh(new THREE.PlaneGeometry(pw, pd, 1, 1), new THREE.MeshStandardMaterial({ color: 0x4fc3e8, transparent: true, opacity: 0.62, roughness: 0.05, metalness: 0.1 }));
  FX.water.rotation.x = -Math.PI / 2;
  FX.water.position.set(pcx, 0.75, pcz);
  root.add(FX.water);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.1, 8, 16), mat(0xffc04d));
  ring.rotation.x = -Math.PI / 2;
  ring.position.set(-6, 0.8, 18.2);
  root.add(ring);
  FX.ring = ring;
  colliders.push({ minX: P.x1 - 0.25, maxX: P.x2 + 0.25, minZ: P.z1 - 0.25, maxZ: P.z2 + 0.25, floor: 0 });
  // loungers + umbrella
  for (const x of [-12, -9.5, -7]) {
    const g = new THREE.Group();
    g.position.set(x, 0, 25.6);
    root.add(g);
    box(0.7, 0.35, 1.7, 0xffffff, 0, 0, 0.1, g);
    const back = box(0.7, 0.08, 0.8, 0xffffff, 0, 0.55, 0.85, g);
    back.rotation.x = 0.9;
    box(0.6, 0.05, 1.2, 0x5fb8c9, 0, 0.35, -0.1, g);
  }
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 2.6, 6), mat(0xdddddd));
  pole.position.set(-10.75, 1.3, 26.6);
  root.add(pole);
  const shade = new THREE.Mesh(new THREE.ConeGeometry(1.6, 0.6, 8), mat(0xf4efe2));
  shade.position.set(-10.75, 2.6, 26.6);
  root.add(shade);

  // badminton court with net
  const C = { x1: 11, x2: 17, z1: 15.6, z2: 26.4 };
  const court = new THREE.Mesh(new THREE.PlaneGeometry(C.x2 - C.x1, C.z2 - C.z1), mat(0x5aa77a));
  court.rotation.x = -Math.PI / 2;
  court.position.set((C.x1 + C.x2) / 2, 0.015, (C.z1 + C.z2) / 2);
  root.add(court);
  const line = (w, d, x, z) => box(w, 0.006, d, 0xffffff, x, 0.016, z, root, { cast: false });
  line(C.x2 - C.x1, 0.05, (C.x1 + C.x2) / 2, C.z1);
  line(C.x2 - C.x1, 0.05, (C.x1 + C.x2) / 2, C.z2);
  line(0.05, C.z2 - C.z1, C.x1, (C.z1 + C.z2) / 2);
  line(0.05, C.z2 - C.z1, C.x2, (C.z1 + C.z2) / 2);
  line(0.05, C.z2 - C.z1, 14, (C.z1 + C.z2) / 2);
  for (const z of [19, 23]) line(C.x2 - C.x1, 0.05, (C.x1 + C.x2) / 2, z);
  for (const x of [C.x1 - 0.1, C.x2 + 0.1]) box(0.06, 1.55, 0.06, 0xdddddd, x, 0, 21);
  box(C.x2 - C.x1 + 0.2, 0.7, 0.02, new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.45 }), 14, 0.85, 21, root, { cast: false });
  box(C.x2 - C.x1 + 0.2, 0.05, 0.03, 0xffffff, 14, 1.55, 21, root, { cast: false });
  FX.shuttle = new THREE.Group();
  const cork = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), mat(0xffffff));
  FX.shuttle.add(cork);
  const skirt = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.14, 8, 1, true), mat(0xffffff, { side: THREE.DoubleSide }));
  skirt.position.y = 0.09;
  FX.shuttle.add(skirt);
  FX.shuttle.scale.setScalar(1.5);
  FX.shuttle.visible = false;
  root.add(FX.shuttle);

  // planters on the deck
  for (const [x, z] of [[-19.5, 15.8], [-19.5, 27], [-1.5, 27], [4.6, 27], [10.3, 27], [19.5, 15.8], [19.5, 27]]) plant(x, z, 1.2);
  // lamp posts along the path
  for (const z of [16, 22, 27]) {
    box(0.1, 3, 0.1, 0x3a3a3a, 5.1, 0, z, root, { cast: false });
    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6), new THREE.MeshStandardMaterial({ color: 0xfff4dc, emissive: 0xffe6b0, emissiveIntensity: 1.2 }));
    bulb.position.set(5.1, 3.1, z);
    root.add(bulb);
  }
}

// when it is missing nothing is hung.
const curFloorOf = (parent) => (parent === FLOORS[1] ? 1 : 0);
function wallPhoto(url, x, z, h) {
  if (!url) return; // remote mode
  const parent = root;
  texLoader.load(url, (t) => {
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    const w = (h * t.image.width) / t.image.height, y = 1.75;
    const g = new THREE.Group();
    g.position.set(x, y, z);
    parent.add(g);
    const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.16, h + 0.16, 0.05), mat(0xc9a97c));
    frame.position.z = 0.025;
    g.add(frame);
    const pic = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: t, toneMapped: false }));
    pic.position.z = 0.055;
    g.add(pic);
    for (const m of [frame, pic]) m.userData.media = { type: 'photo', url, floor: curFloorOf(parent) };
    MEDIA.push(frame, pic);
    const spot = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.05, 0.12), mat(0x333333));
    spot.position.set(0, h / 2 + 0.25, 0.12);
    g.add(spot);
  });
}

// A wall TV playing a video on endless loop (muted, so browsers let it start by itself). The video lives in
function wallVideo(url, x, z) {
  if (!url) return; // remote mode
  const parent = root;
  const v = document.createElement('video');
  Object.assign(v, { src: url, loop: true, muted: true, playsInline: true, autoplay: true, preload: 'auto', crossOrigin: 'anonymous' });
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.addEventListener('loadedmetadata', () => {
    const ar = v.videoWidth / v.videoHeight || 16 / 9;
    const maxW = 3.0, maxH = 2.1;
    const w = Math.min(maxW, maxH * ar), h = w / ar;
    const g = new THREE.Group();
    g.position.set(x, 1.75, z);
    parent.add(g);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(w + 0.12, h + 0.12, 0.07), mat(0x111111, { roughness: 0.4 }));
    bezel.position.z = 0.035;
    g.add(bezel);
    const tex = new THREE.VideoTexture(v);
    tex.colorSpace = THREE.SRGBColorSpace;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    scr.position.z = 0.072;
    g.add(scr);
    for (const m of [bezel, scr]) m.userData.media = { type: 'video', url, floor: curFloorOf(parent) };
    MEDIA.push(bezel, scr);
    const led = new THREE.Mesh(new THREE.SphereGeometry(0.015, 6, 4), new THREE.MeshBasicMaterial({ color: 0x4cd28a }));
    led.position.set(w / 2 - 0.05, -h / 2 - 0.035, 0.075);
    g.add(led);
  }, { once: true });
  const kick = () => v.play().catch(() => {});
  kick();
  // phones may hold the first play back until the page is touched
  const signal = abort?.signal;
  for (const ev of ['pointerdown', 'touchstart', 'keydown']) addEventListener(ev, kick, { once: true, passive: true, signal });
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && kick(), { signal });
}

// A yellow 911-style sports car parked on its own pad in front of the terrace (side profile extruded, low-poly).
function buildCar() {
  const YEL = new THREE.MeshStandardMaterial({ color: 0xffd21a, roughness: 0.3, metalness: 0.1 });
  const BLACK = mat(0x15161a, { roughness: 0.6 });
  const GLASSD = new THREE.MeshStandardMaterial({ color: 0x1b2530, roughness: 0.08, metalness: 0.6 });
  // parking pad between the terrace wall and the kerb
  box(7, 0.06, 2.8, 0xcfc9bd, -12.5, -0.31, 29.6, scene, { cast: false });
  for (const x of [-16, -9]) box(0.08, 0.005, 2.6, 0xffffff, x, -0.245, 29.6, scene, { cast: false });

  const car = new THREE.Group();
  car.position.set(-12.5, -0.25, 29.55);
  car.rotation.y = Math.PI + 0.12; // nose to -x, rear (light bar) towards the camera side
  scene.add(car);

  const prof = (pts) => {
    const sh = new THREE.Shape();
    sh.moveTo(...pts[0]);
    for (const q of pts.slice(1)) sh.lineTo(...q);
    sh.closePath();
    return sh;
  };
  const extrude = (shape, depth, m, bevel = 0) => {
    const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: Math.min(bevel, 0.025), bevelSegments: 4, curveSegments: 6 });
    geo.translate(0, 0, -depth / 2);
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    car.add(mesh);
    return mesh;
  };
  // body side profile (x: rear -2.25 … nose +2.25, y up from the ground)
  extrude(prof([
    [-2.15, 0.32], [-2.28, 0.5], [-2.26, 0.74], [-2.12, 0.86], [-1.7, 0.96], [-1.2, 1.1], [-0.6, 1.24], [-0.15, 1.29],
    [0.3, 1.27], [0.65, 1.13], [1.05, 0.93], [1.55, 0.84], [1.95, 0.77], [2.22, 0.66], [2.28, 0.48], [2.2, 0.32],
    [1.75, 0.3], [1.68, 0.48], [1.45, 0.62], [1.1, 0.62], [0.9, 0.48], [0.85, 0.3], [-1.0, 0.3], [-1.05, 0.48],
    [-1.25, 0.63], [-1.6, 0.63], [-1.82, 0.48], [-1.88, 0.32],
  ]), 1.58, YEL, 0.11);
  // side windows (dark glass just proud of the body sides)
  extrude(prof([[-1.3, 0.95], [-0.85, 1.14], [-0.2, 1.22], [0.3, 1.2], [0.92, 0.95]]), 1.84, GLASSD);
  // windscreen and rear screen (narrower, sitting on the body line)
  extrude(prof([[0.28, 1.32], [0.66, 1.18], [1.09, 0.975], [0.95, 0.93], [0.25, 1.22]]), 1.4, GLASSD);
  extrude(prof([[-0.4, 1.305], [-1.15, 1.15], [-1.62, 1.005], [-1.45, 0.95], [-0.4, 1.2]]), 1.35, GLASSD);
  // full-width rear light bar + engine grille + ducktail
  const red = new THREE.MeshStandardMaterial({ color: 0xb3001b, emissive: 0xff1030, emissiveIntensity: 0.9 });
  box(0.05, 0.06, 1.7, red, -2.27, 0.8, 0, car, { cast: false });
  box(0.4, 0.015, 1.0, BLACK, -1.75, 0.955, 0, car, { cast: false }).rotation.z = 0.28;
  box(0.25, 0.03, 1.5, YEL, -2.05, 0.9, 0, car, { cast: false });
  // rear bumper: black diffuser, two exhausts, plate
  box(0.1, 0.16, 1.4, BLACK, -2.29, 0.32, 0, car, { cast: false });
  for (const z of [-0.55, 0.55]) {
    const ex = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.12, 10), mat(0x9a9a9a, { metalness: 0.8, roughness: 0.3 }));
    ex.rotation.z = Math.PI / 2;
    ex.position.set(-2.33, 0.4, z);
    car.add(ex);
  }
  const plateTex = textCanvas(256, 64, (c) => {
    c.fillStyle = '#111';
    c.fillRect(0, 0, 256, 64);
    c.fillStyle = '#fff';
    c.font = 'bold 44px sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText('911', 128, 34);
  });
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.52, 0.13), new THREE.MeshBasicMaterial({ map: plateTex }));
  plate.position.set(-2.335, 0.55, 0);
  plate.rotation.y = -Math.PI / 2;
  car.add(plate);
  // round headlights on the front wings
  const lightM = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff6dd, emissiveIntensity: 0.6, roughness: 0.1 });
  for (const z of [-0.62, 0.62]) {
    const hl = new THREE.Mesh(new THREE.SphereGeometry(0.15, 14, 10), lightM);
    hl.scale.set(0.7, 0.8, 1);
    hl.position.set(2.0, 0.76, z);
    car.add(hl);
  }
  box(0.08, 0.12, 1.2, BLACK, 2.26, 0.34, 0, car, { cast: false }); // front intake
  // mirrors
  for (const z of [-0.95, 0.95]) box(0.18, 0.1, 0.14, YEL, 0.85, 0.98, z, car, { cast: false });
  // wheels: tyre + silver rim + red caliper
  const tyreG = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 22);
  const rimG = new THREE.CylinderGeometry(0.24, 0.24, 0.27, 12);
  for (const [x, z] of [[-1.44, -0.8], [-1.44, 0.8], [1.27, -0.79], [1.27, 0.79]]) {
    const tyre = new THREE.Mesh(tyreG, mat(0x1a1a1a, { roughness: 0.9 }));
    tyre.rotation.x = Math.PI / 2;
    tyre.position.set(x, 0.34, z);
    tyre.castShadow = true;
    car.add(tyre);
    const rim = new THREE.Mesh(rimG, mat(0xb8bcc2, { metalness: 0.8, roughness: 0.25 }));
    rim.rotation.x = Math.PI / 2;
    rim.position.set(x, 0.34, z);
    car.add(rim);
    box(0.12, 0.16, 0.04, 0xc8102e, x + 0.1, 0.36, z * 1.04, car, { cast: false });
  }
  colliders.push({ minX: -15, maxX: -10, minZ: 28.5, maxZ: 30.7, floor: 0 });
}

// road in front and a ring of city towers (daytime glass)
function buildCity() {
  const road = new THREE.Mesh(new THREE.PlaneGeometry(400, 9), mat(0x5c5f63, { roughness: 0.95 }));
  road.rotation.x = -Math.PI / 2;
  road.position.set(0, -0.28, 36);
  road.receiveShadow = true;
  scene.add(road);
  for (let x = -150; x < 150; x += 5) box(2.4, 0.01, 0.18, 0xf2f2f2, x, -0.27, 36, scene, { cast: false });
  for (const z of [31.3, 40.7]) box(400, 0.12, 0.6, 0xd8d4cc, 0, -0.3, z, scene, { cast: false }); // kerbs
  const winTex = textCanvas(64, 128, (c) => {
    c.fillStyle = '#9fb6c8';
    c.fillRect(0, 0, 64, 128);
    for (let y = 4; y < 128; y += 16)
      for (let x = 4; x < 64; x += 15) {
        c.fillStyle = Math.random() < 0.25 ? '#e8f1f7' : '#bcd0de';
        c.fillRect(x, y, 10, 11);
      }
  });
  winTex.wrapS = winTex.wrapT = THREE.RepeatWrapping;
  const rand = mulberry(11);
  for (let i = 0; i < 26; i++) {
    const a = rand() * Math.PI * 2, r = 85 + rand() * 45;
    const x = Math.cos(a) * r, z = Math.sin(a) * r * 0.8;
    if (z > 20 && Math.abs(x) < 40) continue; // keep the view over the road open
    const w = 8 + rand() * 10, d = 8 + rand() * 10, h = 22 + rand() * 55;
    const t = winTex.clone();
    t.needsUpdate = true;
    t.repeat.set(Math.max(1, Math.round(w / 4)), Math.max(1, Math.round(h / 8)));
    const tower = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshStandardMaterial({ map: t, color: [0xffffff, 0xe8eef2, 0xf2ece4][i % 3], roughness: 0.4, metalness: 0.2 }));
    tower.position.set(x, h / 2 - 0.3, z);
    scene.add(tower);
  }
}

function glow(c, i = 1.1) {
  return new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: i });
}
function neon(text, color, w, h, x, y, z, rotY = 0) {
  const tex = textCanvas(512, 128, (ctx) => {
    ctx.fillStyle = 'rgba(0,0,0,0)';
    ctx.clearRect(0, 0, 512, 128);
    ctx.font = 'bold 76px -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = color;
    ctx.shadowBlur = 24;
    ctx.fillStyle = color;
    ctx.fillText(text, 256, 68);
  });
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true }));
  m.position.set(x, y, z);
  m.rotation.y = rotY;
  root.add(m);
  return m;
}

// ---------- downstairs: fun ----------
function buildFun() {
  const { x1, x2, zTop, zBot } = STAIR;
  floor(-20, -14, -8, -4, 0x564a70); // KTV carpet
  floor(-8, -14, 2, -4, 0xc4c8c8); // gym mats
  floor(2, -14, 20, -4, 0xc7d3dc); // games
  floor(-20, -4, 20, 14, 0xd3b98e); // lounge + bar: light oak
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(6, 5.2), mat(0xd9d2c3));
  rug.rotation.x = -Math.PI / 2;
  rug.position.set(0, 0.02, 6.4);
  rug.receiveShadow = true;
  root.add(rug);
  const mat2 = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.9), mat(0x7a2e2e));
  mat2.rotation.x = -Math.PI / 2;
  mat2.position.set(7.5, 0.02, 13.2);
  root.add(mat2);

  // outer walls + the KTV room
  wall('x', -14, -20, 20, [], WALL_DARK);
  wall('x', 14, -20, 20, [[6, 9]], GLASS);
  wall('z', -20, -14, 14, [], GLASS);
  wall('z', 20, -14, 14, [], GLASS);
  const KTVW = new THREE.MeshStandardMaterial({ color: 0x9b7fd1, transparent: true, opacity: 0.38, roughness: 0.1 });
  wall('x', -4, -20, -8, [[-11, -9]], KTVW);
  wall('z', -8, -14, -4, [], KTVW);

  // stairs up to the work floor
  const n = 20, rise = U / n, run = (zBot - zTop) / n, sx = (x1 + x2) / 2, sw = x2 - x1;
  for (let i = 0; i < n; i++) box(sw, (i + 1) * rise, run, i % 2 ? 0xe2d2b4 : 0xd5c09c, sx, 0, zBot - (i + 0.5) * run);
  const len = Math.hypot(zBot - zTop, U);
  for (const x of [x1 + 0.04, x2 - 0.04]) {
    const r = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, len), FRAME);
    r.position.set(x, U / 2 + 0.95, (zTop + zBot) / 2);
    r.rotation.x = Math.atan2(U, zBot - zTop);
    root.add(r);
    for (let i = 0; i <= 4; i++) box(0.04, 0.95, 0.04, FRAME, x, (i / 4) * U, zBot - (i / 4) * (zBot - zTop), root, { cast: false });
  }
  stairColliders(0);
  neon('⬆ 楼上 · 工作', '#9ad0ff', 2.2, 0.55, sx, 1.9, 13.86, Math.PI);
  if (!full) return; // base office: the fun rooms below stay empty

  // KTV: big screen, speakers, sofa, disco ball
  box(3.8, 2.1, 0.08, 0x111111, -14, 0.45, -13.86, root, { cast: false });
  const ktvTex = textCanvas(512, 256, (ctx) => {
    const g = ctx.createLinearGradient(0, 0, 512, 256);
    g.addColorStop(0, '#3a1c71');
    g.addColorStop(0.5, '#d76d77');
    g.addColorStop(1, '#ffaf7b');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 54px -apple-system, "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('🎤 KTV 🎶', 256, 110);
    ctx.font = '30px -apple-system, "Segoe UI", sans-serif';
    ctx.fillText('♪ ♫ ♪ ♫ ♪ ♫ ♪', 256, 180);
  });
  FX.ktvScreen = new THREE.MeshBasicMaterial({ map: ktvTex, color: 0x333333 });
  const ks = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.9), FX.ktvScreen);
  ks.position.set(-14, 1.5, -13.8);
  root.add(ks);
  for (const x of [-16.6, -11.4]) {
    box(0.6, 1.4, 0.5, 0x1b1b1b, x, 0, -13.5, root, { collide: true });
    for (const y of [0.4, 1]) {
      const cone = new THREE.Mesh(new THREE.CircleGeometry(0.2, 16), mat(0x444444));
      cone.position.set(x, y, -13.24);
      root.add(cone);
    }
  }
  box(4, 0.42, 0.7, 0x7a2e5c, -15, 0, -7.85, root, { collide: true }); // sofa, facing the screen
  box(4, 0.55, 0.22, 0x7a2e5c, -15, 0.42, -7.4);
  for (const s of [-1, 1]) box(0.22, 0.62, 0.7, 0x5e2347, -15 + s * 2.1, 0, -7.85);
  box(1.6, 0.4, 0.6, 0x222222, -15, 0, -9.8, root, { collide: true });
  for (const [x, c] of [[-15.4, 0xf5b041], [-14.7, 0xe74c3c]]) {
    const gl = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.04, 0.14, 8), mat(c));
    gl.position.set(x, 0.47, -9.8);
    root.add(gl);
  }
  FX.disco = new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 1), new THREE.MeshStandardMaterial({ color: 0xdddddd, metalness: 0.9, roughness: 0.15, flatShading: true }));
  FX.disco.position.set(-14, H - 0.45, -9.5);
  root.add(FX.disco);
  FX.discoLight = new THREE.PointLight(0xff4fd8, 0, 11, 2);
  FX.discoLight.position.set(-14, H - 0.8, -9.5);
  root.add(FX.discoLight);
  LIGHTS[0].push(FX.discoLight);
  lamp(-14, -6, 10, 0xb28cff);

  // gym: treadmills, punching bag, yoga mat, dumbbells, mirror
  for (const x of [-6, -4]) {
    box(0.8, 0.18, 1.9, 0x2b2b2b, x, 0, -11.2, root, { collide: true });
    box(0.6, 0.02, 1.7, 0x111111, x, 0.18, -11.1, root, { cast: false });
    for (const s of [-1, 1]) box(0.06, 1.15, 0.06, 0x777777, x + s * 0.36, 0, -12.05);
    box(0.8, 0.25, 0.15, 0x333333, x, 1.1, -12.05);
    box(0.4, 0.14, 0.01, glow(0x2ecc71, 0.9), x, 1.16, -11.97, root, { cast: false });
  }
  const bag = new THREE.Group();
  bag.position.set(0.5, H - 0.02, -11);
  root.add(bag);
  const chain = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.5, 6), mat(0x888888));
  chain.position.y = -0.25;
  bag.add(chain);
  const sack = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 1.1, 12), mat(0xb03a2e, { flatShading: false }));
  sack.position.y = -1.05;
  sack.castShadow = true;
  bag.add(sack);
  FX.bag = { pivot: bag, a: 0, v: 0 };
  const yoga = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 1.8), mat(0x5fb8a0));
  yoga.rotation.x = -Math.PI / 2;
  yoga.position.set(-2, 0.025, -7.1);
  root.add(yoga);
  box(1.6, 0.7, 0.45, 0x333333, 0.6, 0, -13.5, root, { collide: true }); // dumbbell rack
  for (let i = 0; i < 5; i++) {
    const db = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.3, 8), mat(0x1b1b1b));
    db.rotation.z = Math.PI / 2;
    db.position.set(0 + i * 0.3, 0.78, -13.5);
    root.add(db);
  }
  box(5, 1.6, 0.03, new THREE.MeshStandardMaterial({ color: 0xcfe3ec, metalness: 0.7, roughness: 0.08 }), -4, 0.6, -13.86, root, { cast: false });
  neon('GYM 💪', '#7dffb2', 1.8, 0.45, -4, 2.4, -13.84);
  lamp(-3, -9, 22, 0xf0f6ff);

  // games: ping pong, foosball, darts, two arcades, claw machine
  box(2.74, 0.05, 1.525, 0x1f5fa8, 8, 0.71, -9, root, { collide: true });
  box(2.74, 0.006, 0.02, 0xffffff, 8, 0.761, -9, root, { cast: false });
  box(0.02, 0.15, 1.6, 0xeeeeee, 8, 0.76, -9, root, { cast: false });
  for (const [dx, dz] of [[-1.2, -0.6], [1.2, -0.6], [-1.2, 0.6], [1.2, 0.6]]) box(0.06, 0.71, 0.06, 0x222222, 8 + dx, 0, -9 + dz);
  FX.pp = new THREE.Mesh(new THREE.SphereGeometry(0.035, 8, 6), new THREE.MeshStandardMaterial({ color: 0xff9f1a, emissive: 0x803000 }));
  FX.pp.position.set(8, 0.8, -9);
  FX.pp.visible = false;
  root.add(FX.pp);
  box(0.75, 0.5, 1.4, 0x2d6a3e, 15, 0.38, -9, root, { collide: true }); // foosball
  for (const [dx, dz] of [[-0.3, -0.6], [0.3, -0.6], [-0.3, 0.6], [0.3, 0.6]]) box(0.07, 0.38, 0.07, 0x1b1b1b, 15 + dx, 0, -9 + dz);
  box(0.66, 0.01, 1.3, 0x46b35c, 15, 0.88, -9, root, { cast: false });
  FX.foos = { rods: [], ball: null };
  [-0.45, -0.15, 0.15, 0.45].forEach((dz, i) => {
    const rod = new THREE.Group();
    rod.position.set(15, 0.98, -9 + dz);
    root.add(rod);
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 1.15, 6), mat(0xcccccc));
    bar.rotation.z = Math.PI / 2;
    rod.add(bar);
    for (const dx of [-0.2, 0, 0.2]) {
      const man = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.12, 0.04), mat(i % 2 ? 0x2e86c1 : 0xc0392b));
      man.position.set(dx, -0.05, 0);
      rod.add(man);
    }
    FX.foos.rods.push(rod);
  });
  FX.foos.ball = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 6), mat(0xffffff));
  FX.foos.ball.position.set(15, 0.91, -9);
  root.add(FX.foos.ball);
  FX.foos.v = new THREE.Vector2(0.3, 0.5);
  const board2 = new THREE.Group();
  board2.position.set(19.86, 1.7, -11.6);
  board2.rotation.y = -Math.PI / 2;
  root.add(board2);
  [[0.28, 0x1b1b1b], [0.23, 0xe8dcc0], [0.16, 0xc0392b], [0.1, 0xe8dcc0], [0.05, 0x27ae60], [0.02, 0xc0392b]].forEach(([r, c], i) => {
    const d = new THREE.Mesh(new THREE.CircleGeometry(r, 24), mat(c, { flatShading: false }));
    d.position.z = 0.002 * (i + 1);
    board2.add(d);
  });
  FX.board = new THREE.Vector3(19.84, 1.7, -11.6);
  FX.arcadeAt = [];
  [[12, 0x6c3483, 0x00ffcc], [13.3, 0x1f618d, 0xff5ea8]].forEach(([x, body, scr]) => {
    box(0.9, 1.9, 0.8, body, x, 0, -13.4, root, { collide: true });
    const m = box(0.7, 0.5, 0.02, glow(scr, 1.2), x, 1.2, -12.99, root, { cast: false }).material;
    m.userData.base = scr;
    FX.arcade.push(m);
    box(0.7, 0.06, 0.3, 0x222222, x, 0.95, -12.85);
    FX.arcadeAt.push(new THREE.Vector3(x, 2.05, -12.9));
  });
  box(1, 1.1, 1, 0xff6fae, 18.6, 0, -13.2, root, { collide: true }); // claw machine
  box(1, 0.9, 1, GLASS, 18.6, 1.1, -13.2, root, { cast: false });
  box(1.04, 0.12, 1.04, 0xff6fae, 18.6, 2, -13.2);
  for (let i = 0; i < 6; i++) {
    const toy = new THREE.Mesh(new THREE.IcosahedronGeometry(0.12, 0), mat([0xf1c40f, 0x8e44ad, 0x3498db, 0xe67e22, 0x2ecc71, 0xffffff][i]));
    toy.position.set(18.3 + (i % 3) * 0.3, 1.2 + Math.floor(i / 3) * 0.15, -13.35 + (i % 2) * 0.3);
    root.add(toy);
  }
  neon('GAME ZONE 🎮', '#ff6bd5', 3.2, 0.8, 9, 2.15, -13.84);
  lamp(8, -9, 24);
  lamp(15, -9, 22);

  // lounge: TV + game console, sofa, beanbags, coffee table, jukebox
  box(2.4, 0.5, 0.5, 0x2b2b2b, 0, 0, 3.4, root, { collide: true });
  box(2.6, 1.5, 0.06, 0x111111, 0, 0.55, 3.3, root, { cast: false });
  const tv = box(2.45, 1.35, 0.02, new THREE.MeshStandardMaterial({ color: 0x3a6ea5, emissive: 0x2b5d93, emissiveIntensity: 0.9 }), 0, 0.625, 3.34, root, { cast: false });
  tv.userData.tv = true;
  FX.tv = tv.material;
  box(0.36, 0.08, 0.26, 0xeeeeee, 0.85, 0.5, 3.4); // console
  box(3.2, 0.45, 0.8, 0xcfc8bb, 0, 0, 8.9, root, { collide: true }); // sofa, facing the TV
  box(3.2, 0.5, 0.25, 0xcfc8bb, 0, 0.45, 9.25);
  for (const s of [-1, 1]) box(0.25, 0.65, 0.8, 0xbdb6a8, s * 1.7, 0, 8.9);
  box(1.2, 0.35, 0.6, 0xd9c29c, 0, 0, 6.9, root, { collide: true }); // coffee table
  const chips = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.12, 0.08, 10), mat(0xf1c40f));
  chips.position.set(0.2, 0.39, 6.9);
  root.add(chips);
  for (const [x, z, c] of [[4.6, 9.6, 0xc0392b], [-3.2, 8, 0xe67e22], [5.4, 4.6, 0x8e44ad]]) {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.55, 8, 6), mat(c));
    b.scale.y = 0.6;
    b.position.set(x, 0.33, z);
    b.castShadow = true;
    root.add(b);
  }
  box(0.8, 1.5, 0.5, 0x8e4a1f, 4.6, 0, 13.6, root, { collide: true }); // jukebox
  box(0.6, 0.5, 0.02, glow(0xffc94d, 1), 4.6, 0.85, 13.34, root, { cast: false });
  plant(-3.3, 3);
  plant(13.5, 13.3);
  lamp(0, 6.5, 22);
  lamp(7.5, 11.5, 16);

  // pool table
  FX.pool = { x: 10, z: 7.5, hx: 1.15, hz: 0.6, y: 0.915 };
  box(2.6, 0.12, 1.5, 0xd2b68c, 10, 0.72, 7.5, root, { collide: true });
  box(2.4, 0.03, 1.3, 0x2f7a46, 10, 0.84, 7.5, root, { cast: false });
  for (const [dx, dz] of [[-1.1, -0.6], [1.1, -0.6], [-1.1, 0.6], [1.1, 0.6]]) box(0.16, 0.72, 0.16, 0xc9b08a, 10 + dx, 0, 7.5 + dz);
  [[9.6, 7.3, 0xd63c3c], [10.4, 7.6, 0xf2c230], [10.6, 7.2, 0x2e86c1]].forEach(([x, z, c]) => {
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.06, 8, 6), mat(c, { flatShading: false }));
    b.position.set(x, 0.915, z);
    root.add(b);
  });
  lamp(10, 7.5, 20);

  // bar: counter, stools, bottle shelf, drinks fridge
  box(6.5, 1.05, 0.6, 0xc9a97c, -15, 0, 9, root, { collide: true });
  box(6.7, 0.05, 0.72, 0x2a2a2a, -15, 1.05, 9, root, { cast: false });
  for (const x of [-16.5, -14.5, -12.8]) {
    const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), mat(0xc0392b));
    seat.position.set(x, 0.72, 8.25);
    root.add(seat);
    box(0.06, 0.7, 0.06, 0x888888, x, 0, 8.25);
  }
  box(6.2, 2.1, 0.4, 0xd6bf98, -15, 0, 13.6, root, { collide: true });
  for (const y of [0.8, 1.35, 1.9])
    for (let i = 0; i < 12; i++) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.28, 8), new THREE.MeshStandardMaterial({ color: [0x27ae60, 0xc0392b, 0xf1c40f, 0x8e44ad, 0x3498db][(i + y * 10) % 5 | 0], transparent: true, opacity: 0.85, roughness: 0.2 }));
      b.position.set(-17.7 + i * 0.48, y + 0.14, 13.35);
      root.add(b);
    }
  box(1, 1.9, 0.7, 0xdfe6e9, -19.3, 0, 11.5, root, { collide: true }); // drinks fridge
  box(0.8, 1.4, 0.02, glow(0x9fd8ff, 0.6), -18.79, 0.3, 11.5, root, { cast: false }).rotation.y = Math.PI / 2;
  neon('BAR 🍹', '#ffb347', 2, 0.55, -15, 2.4, 13.38, Math.PI);
  lamp(-15, 8, 18, 0xffb070);

  // massage chair
  box(0.8, 0.5, 0.8, 0x3a3a3a, -19, 0, -1.6, root, { collide: true });
  box(0.25, 1.25, 0.8, 0x2b2b2b, -19.45, 0.4, -1.6);
  for (const s of [-1, 1]) box(0.8, 0.3, 0.14, 0x2b2b2b, -19, 0.5, -1.6 + s * 0.42);
  plant(-19.3, 1.4);
  lamp(-15, -1, 14);

  // pet corner: two beds, water + food bowls, a ball
  for (const [x, c] of [[-5.2, 0x8e6bbf], [-3.6, 0x5fa8d3]]) {
    const bed = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.13, 8, 16), mat(c, { flatShading: false }));
    bed.rotation.x = -Math.PI / 2;
    bed.position.set(x, 0.12, 12.8);
    root.add(bed);
    const cushion = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 0.06, 16), mat(0xf5ecd7));
    cushion.position.set(x, 0.05, 12.8);
    root.add(cushion);
  }
  for (const [x, c] of [[-2.4, 0x4aa3df], [-1.9, 0x8a5a3b]]) {
    const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.11, 0.08, 12), mat(0xdddddd));
    bowl.position.set(x, 0.04, 13.2);
    root.add(bowl);
    const fill = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.01, 12), mat(c));
    fill.position.set(x, 0.08, 13.2);
    root.add(fill);
  }
  const toy = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 8), mat(0xe74c3c, { flatShading: false }));
  toy.position.set(-1.6, 0.09, 11.9);
  root.add(toy);
  neon('🐾 狗狗角', '#ffe2a8', 1.6, 0.4, -4.4, 1.4, 13.86, Math.PI);
}

function mulberry(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- people ----------
function makePerson(id, look) {
  const g = new THREE.Group();
  const tag = (m) => {
    m.castShadow = true;
    m.userData.agent = id;
    m.traverse?.((c) => (c.userData.agent = id));
    return m;
  };
  const part = (w, h, d, c, x, y, z, parent) => {
    const m = tag(new THREE.Mesh(new THREE.BoxGeometry(w, h, d), typeof c === 'number' ? mat(c) : c));
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  const glowMat = (c) => mat(c, { emissive: c, emissiveIntensity: 1.2, roughness: 0.4 });
  const pivot = (x, y, z, parent = g) => {
    const p = new THREE.Group();
    p.position.set(x, y, z);
    parent.add(p);
    return p;
  };
  const legL = pivot(-0.12, 0.88, 0), legR = pivot(0.12, 0.88, 0);
  for (const leg of [legL, legR]) {
    part(0.19, 0.84, 0.22, look.pants, 0, -0.42, 0, leg);
    part(0.21, 0.42, 0.24, look.boots ?? 0x1b1b1b, 0, -0.66, 0.01, leg); // tall boots
    part(0.2, 0.08, 0.3, look.boots ?? 0x1b1b1b, 0, -0.84, 0.04, leg);
    if (look.trim) part(0.22, 0.04, 0.25, look.trim, 0, -0.46, 0.01, leg);
  }
  part(0.52, 0.62, 0.28, look.shirt, 0, 1.2, 0, g);
  part(0.54, 0.06, 0.3, look.trim ?? 0x2a2a2a, 0, 0.93, 0, g); // belt
  if (look.skirt) {
    const sk = tag(new THREE.Mesh(new THREE.CylinderGeometry(0.27, 0.42, 0.62, 8, 1, true), mat(look.skirt, { side: THREE.DoubleSide })));
    sk.position.set(0, 0.62, 0);
    g.add(sk);
    const hem = tag(new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.43, 0.05, 8, 1, true), mat(look.trim ?? look.skirt, { side: THREE.DoubleSide })));
    hem.position.set(0, 0.33, 0);
    g.add(hem);
  }
  if (look.trim) {
    part(0.2, 0.08, 0.32, look.trim, -0.27, 1.5, 0, g); // shoulder guards
    part(0.2, 0.08, 0.32, look.trim, 0.27, 1.5, 0, g);
  }
  if (look.cape) {
    part(0.6, 1.15, 0.04, look.cape, 0, 0.95, -0.17, g);
    part(0.62, 0.06, 0.05, look.trim ?? look.cape, 0, 0.39, -0.17, g);
  }
  if (look.quiver) {
    const q = tag(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.62, 6), mat(0x6b4a2a)));
    q.position.set(0.12, 1.32, -0.24);
    q.rotation.z = -0.45;
    g.add(q);
    for (const dx of [-0.03, 0.03]) part(0.04, 0.1, 0.04, 0x7bd23a, 0.27 + dx, 1.66, -0.24, g);
  }
  let wings = null;
  if (look.wings) {
    wings = [];
    for (const side of [-1, 1]) {
      const w = pivot(side * 0.16, 1.42, -0.2);
      for (let i = 0; i < 4; i++) {
        const f = part(0.95 - i * 0.14, 0.16, 0.03, i % 2 ? look.trim : look.wings, side * (0.45 - i * 0.05), 0.22 - i * 0.17, 0, w);
        f.rotation.z = side * (0.55 - i * 0.22);
      }
      w.rotation.y = side * 0.35;
      w.userData.side = side;
      wings.push(w);
    }
  }
  const armL = pivot(-0.34, 1.47, 0), armR = pivot(0.34, 1.47, 0);
  for (const arm of [armL, armR]) {
    part(0.14, 0.58, 0.16, look.shirt, 0, -0.27, 0, arm);
    part(0.16, 0.2, 0.18, look.trim ?? look.shirt, 0, -0.46, 0, arm); // bracers
    part(0.13, 0.12, 0.14, look.skin, 0, -0.6, 0, arm);
  }
  // signature weapon, held in the right hand (blades in both)
  const hand = (arm) => pivot(0, -0.62, 0.06, arm);
  if (look.weapon === 'bow') {
    const bow = tag(new THREE.Mesh(new THREE.TorusGeometry(0.42, 0.025, 4, 12, Math.PI), mat(0x8a5a2b)));
    bow.rotation.set(0, Math.PI / 2, Math.PI / 2);
    hand(armL).add(bow);
  } else if (look.weapon === 'staff') {
    const h = hand(armR);
    part(0.05, 1.5, 0.05, 0x2b3f99, 0, 0.2, 0, h);
    part(0.12, 0.06, 0.12, 0xc9a23a, 0, 0.94, 0, h);
    const c = tag(new THREE.Mesh(new THREE.OctahedronGeometry(0.13), glowMat(look.glow)));
    c.position.set(0, 1.1, 0);
    c.scale.y = 1.6;
    h.add(c);
  } else if (look.weapon === 'blades') {
    for (const arm of [armL, armR]) {
      const b = tag(new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.03, 3, 10, Math.PI * 1.1), glowMat(look.glow)));
      b.rotation.set(Math.PI / 2, 0, arm === armL ? 2.2 : -1.1);
      b.position.set(0, -0.05, 0.1);
      hand(arm).add(b);
    }
  } else if (look.weapon === 'flame') {
    const f = tag(new THREE.Mesh(new THREE.ConeGeometry(0.09, 0.26, 6), glowMat(look.glow)));
    f.position.set(0, 0.02, 0.06);
    f.rotation.x = Math.PI;
    hand(armR).add(f);
  }
  const head = pivot(0, 1.53, 0);
  part(0.36, 0.38, 0.34, look.skin, 0, 0.2, 0, head);
  part(look.bigHair ? 0.46 : 0.38, look.bigHair ? 0.18 : 0.12, look.bigHair ? 0.42 : 0.36, look.hair, 0, 0.42, -0.02, head);
  part(look.bigHair ? 0.5 : 0.4, look.long ? 0.62 : 0.2, 0.1, look.hair, 0, look.long ? 0.08 : 0.3, -0.18, head);
  if (look.long) {
    part(0.07, 0.42, 0.26, look.hair, -0.21, 0.12, -0.04, head);
    part(0.07, 0.42, 0.26, look.hair, 0.21, 0.12, -0.04, head);
  }
  if (look.hood) {
    part(0.46, 0.5, 0.44, look.hood, 0, 0.27, -0.05, head);
    part(0.48, 0.07, 0.08, look.trim, 0, 0.5, 0.17, head); // fur rim
    part(0.07, 0.42, 0.08, look.trim, -0.22, 0.25, 0.17, head);
    part(0.07, 0.42, 0.08, look.trim, 0.22, 0.25, 0.17, head);
  }
  if (look.helm) part(0.4, 0.08, 0.38, look.helm, 0, 0.36, 0, head);
  if (look.horns) {
    for (const side of [-1, 1]) {
      const h = tag(new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.26, 5), mat(look.horns)));
      h.position.set(side * 0.13, 0.52, 0.02);
      h.rotation.z = -side * 0.5;
      head.add(h);
    }
  }
  const eye = look.eyes ? glowMat(look.eyes) : 0x111111;
  part(0.05, 0.05, 0.02, eye, -0.08, 0.23, 0.17, head);
  part(0.05, 0.05, 0.02, eye, 0.08, 0.23, 0.17, head);
  part(0.12, 0.025, 0.02, 0x9b4a3a, 0, 0.11, 0.17, head);
  g.position.set(look.start[0], 0, look.start[1]);
  scene.add(g);
  return { g, legL, legR, armL, armR, head, wings };
}

// ---------- hero picture figures ----------
// picture, turned to the view that matches where the camera stands; otherwise the block figure above is used.
const VIEWS = ['front', 'back', 'left', 'right'];
const HERO_H = 2.35;
const texLoader = new THREE.TextureLoader();
function loadHero(id) {
  if (remote) return Promise.resolve(null);
  const one = (v) =>
    new Promise((res, rej) =>
      texLoader.load(own(`/avatars/${id}/${v}.png`), (t) => {
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = 4;
        res(t);
      }, undefined, rej),
    );
  return Promise.all(VIEWS.map(one)).then((ts) => Object.fromEntries(VIEWS.map((v, i) => [v, ts[i]]))).catch(() => null);
}
// The picture is cut at the hips into three sprites — upper body and the left / right half of the legs — so the
// legs can step while the agent walks instead of the whole picture gliding.
const HIP = 0.44; // share of the picture height below the hips
function cutView(t) {
  const part = (ox, oy, rx, ry) => {
    const c = t.clone();
    c.offset.set(ox, oy);
    c.repeat.set(rx, ry);
    c.needsUpdate = true;
    return c;
  };
  return { top: part(0, HIP, 1, 1 - HIP), legL: part(0, 0, 0.5, HIP), legR: part(0.5, 0, 0.5, HIP), image: t.image };
}
function useHero(a, tex) {
  for (const c of a.body.g.children) c.visible = false;
  const cut = Object.fromEntries(VIEWS.map((v) => [v, cutView(tex[v])]));
  const mk = (map, cx, cy) => {
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map, transparent: true, alphaTest: 0.08 }));
    sp.center.set(cx, cy);
    sp.userData.agent = a.id;
    a.body.g.add(sp);
    return sp;
  };
  // Legs hang from the hip line: the left half's top-right corner and the right half's top-left corner sit at the hips.
  const parts = { top: mk(cut.front.top, 0.5, 0), legL: mk(cut.front.legL, 1, 1), legR: mk(cut.front.legR, 0, 1) };
  const blob = new THREE.Mesh(new THREE.CircleGeometry(0.38, 20), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false }));
  blob.rotation.x = -Math.PI / 2;
  blob.position.y = 0.02;
  a.body.g.add(blob);
  a.hero = { parts, cut, view: '', stride: 0 };
}
function heroView(a, t, dt = 0.016) {
  const { parts, cut } = a.hero, p = a.body.g.position;
  const toCam = Math.atan2(camera.position.x - p.x, camera.position.z - p.z);
  const rel = angleDelta(a.body.g.rotation.y, toCam); // 0: camera in front of her, ±π: behind
  const v = Math.abs(rel) < Math.PI / 4 ? 'front' : Math.abs(rel) > (3 * Math.PI) / 4 ? 'back' : rel > 0 ? 'right' : 'left'; // left.png shows her left side = facing screen right
  if (v !== a.hero.view) {
    a.hero.view = v;
    for (const k of ['top', 'legL', 'legR']) {
      parts[k].material.map = cut[v][k];
      parts[k].material.needsUpdate = true;
    }
    a.hero.w = (HERO_H * cut[v].image.width) / cut[v].image.height;
  }
  const walking = (a.path.length > 0 || a.pose?.run) && !reduceMotion;
  // Ease into and out of the stride so starting and stopping don't snap.
  a.hero.stride += ((walking ? 1 : 0) - a.hero.stride) * Math.min(1, dt * 8);
  const k = a.hero.stride, ph = t * 9.4 + a.phase; // ~1.5 steps a second at walking speed: feet don't slide
  const s = Math.sin(ph);
  const breath = reduceMotion ? 0 : Math.sin(t * 1.8 + a.phase) * 0.012 * (1 - k); // idle: a slow breath
  const w = a.hero.w * (1 - breath * 0.5), legH = HERO_H * HIP, topH = HERO_H * (1 - HIP);
  const bob = Math.abs(Math.cos(ph)) * 0.07 * k; // body rises over each planted foot
  const hip = legH + bob;
  const pose = a.pose ?? { lift: 0, rot: 0, alpha: 1, seat: false };
  parts.top.scale.set(w, topH * (1 + breath * 2), 1);
  parts.top.position.y = hip - 0.01 + pose.lift; // tiny overlap so no seam shows at the hips
  parts.top.material.rotation = s * 0.03 * k + pose.rot; // shoulders sway with the steps
  for (const p of Object.values(parts)) p.material.opacity = pose.alpha;
  for (const [leg, sign] of [[parts.legL, 1], [parts.legR, -1]]) {
    const swing = sign * s;
    leg.position.y = hip;
    if (pose.seat) {
      // Seated: knees bent, so only the shins show below the seat.
      leg.scale.set(w / 2, legH * 0.55, 1);
      leg.material.rotation = 0;
      continue;
    }
    if (v === 'left' || v === 'right') {
      // Side view: legs swing forward and back like a pendulum from the hip.
      leg.scale.set(w / 2, legH, 1);
      leg.material.rotation = swing * 0.38 * k * (v === 'left' ? -1 : 1);
    } else {
      // Front / back view: the stepping leg lifts (shorter from the hip), the planted one stays long.
      leg.scale.set(w / 2, legH * (1 - Math.max(0, swing) * 0.16 * k), 1);
      leg.material.rotation = swing * 0.05 * k;
    }
  }
}

function addAgent(id) {
  const look = AGENT_LOOK[id];
  const body = makePerson(id, look);
  const el = document.createElement('button');
  el.className = 'agent-label';
  el.innerHTML = `<b><i></i>${label(id)}</b><span></span>`;
  el.addEventListener('click', () => onAgentClick(id));
  if (remote) {
    el.tabIndex = -1; // remote: name tags only, nothing to open
    el.setAttribute('aria-hidden', 'true');
  }
  labelsEl.appendChild(el);
  const nearest = Object.entries(NODES).sort((a, b) => dist2(a[1], look.start) - dist2(b[1], look.start))[0][0];
  body.g.position.y = NODES[nearest][2];
  agents[id] = { id, body, el, state: 'idle', task: '', node: nearest, path: [], spot: null, nextWander: 2 + Math.random() * 4, say: '', phase: Math.random() * 10 };
  loadHero(id).then((tex) => tex && useHero(agents[id], tex));
}
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2;

// ---------- seated people (the RALLY sales room) ----------
// Real property agents sitting at the sales seats. They are plain office workers — shirt, trousers, shoes, hair and
// a lanyard with a name badge — never one of the hero looks above. Their look comes from the name, so
// the same person looks the same on every phone.
const humans = new Map(); // seat → { key, body, el, phase }
const WORKER = {
  shirt: [0xf4f4f2, 0xbcd4ec, 0xd9dde3, 0x2f3e5c, 0xe9dcc6, 0x9fb7a4, 0xf0d7d7],
  pants: [0x2b2f36, 0x24324a, 0x5a5048, 0x3a3f45],
  hair: [0x1a1512, 0x2a1e18, 0x3a2a20, 0x14110f],
  skin: [0xf0c8a8, 0xe6b48f, 0xc98e66, 0xa86f4c],
};
function nameHash(s) {
  let h = 2166136261;
  for (const c of String(s)) h = Math.imul(h ^ c.codePointAt(0), 16777619);
  return h >>> 0;
}
function makeWorker(seat, name, me) {
  // the look comes from the name, so the same person looks the same seated and walking (players below)
  const body = makePerson(`human:${seat.seat}`, workerLook(name || String(seat.seat), seat.p));
  badge(body, me);
  // seated at the desk, like an agent at work (see animate)
  body.g.position.set(seat.p[0], U - 0.4, seat.p[1]);
  body.g.rotation.y = seat.face;
  body.legL.rotation.x = body.legR.rotation.x = -Math.PI / 2;
  body.armL.rotation.x = body.armR.rotation.x = -1.1;
  return body;
}
function dropHuman(seat) {
  const hm = humans.get(seat);
  if (!hm) return;
  hm.el.remove();
  scene.remove(hm.body.g);
  hm.body.g.traverse((o) => o.geometry?.dispose());
  humans.delete(seat);
}
/** The people seated in the sales room: [{seat: 1–6, name, me}]. Seats left out (or with no name) are empty. */
export function setHumans(seated = []) {
  if (!scene) return;
  const want = new Map();
  for (const s of seated) {
    const seat = SALES_SEATS.find((x) => x.seat === s?.seat);
    if (seat && s.name != null) want.set(seat.seat, { seat, name: String(s.name), me: !!s.me });
  }
  for (const seat of [...humans.keys()]) if (!want.has(seat)) dropHuman(seat);
  for (const [n, w] of want) {
    const key = `${w.name}\u0000${w.me}`;
    if (humans.get(n)?.key === key) continue;
    dropHuman(n);
    const el = document.createElement('div');
    el.className = 'human-label' + (w.me ? ' me' : '');
    el.textContent = w.name || '…';
    labelsEl.appendChild(el);
    humans.set(n, { key, body: makeWorker(w.seat, w.name, w.me), el, phase: n * 1.7 });
  }
}
const taken = () => new Set(Object.values(agents).map((a) => a.spot));

function goTo(a, spotKey) {
  if (a.spot === spotKey) return; // already there or on the way
  const s = SPOTS[spotKey];
  const nodes = route(a.node, s.node);
  a.path = [...nodes.map((n) => NODES[n]), [s.p[0], s.p[1], NODES[s.node][2] + (s.y ?? 0)]];
  a.node = s.node;
  a.spot = spotKey;
  a.seated = false;
}

function brain(a, dt) {
  const st = a.state;
  if (a.called && st !== 'working' && st !== 'error') {
    if ((a.called.left -= dt) > 0) {
      goTo(a, a.called.spot);
      const s = SPOTS[a.called.spot];
      a.say = a.path.length ? '🏃 马上来' : a.called.say ?? s?.say ?? '…';
      return;
    }
    a.called = null;
    a.nextWander = 0;
  }
  if (st === 'working' || st === 'error') {
    goTo(a, `desk:${a.id}`);
    a.say = st === 'error' ? '⚠️ 出错了' : a.task || '工作中…';
    return;
  }
  a.nextWander -= dt;
  if (a.nextWander <= 0 || !a.spot || a.spot.startsWith('desk:')) {
    const busy = taken();
    const free = (full ? LEISURE : BASE_LEISURE).filter((k) => !busy.has(k) && k !== a.spot);
    if (a.id === 'pa' && Math.random() < 0.35) goTo(a, 'desk:pa');
    else goTo(a, free[Math.floor(Math.random() * free.length)]);
    a.nextWander = 18 + Math.random() * 22;
  }
  const s = SPOTS[a.spot];
  a.say = a.path.length ? '🚶 走动中' : s?.say ?? (a.spot === 'desk:pa' ? '📂 整理文件' : '待命');
}

function animate(a, dt, t) {
  const { g, legL, legR, armL, armR, head, wings } = a.body;
  if (wings && !reduceMotion) for (const w of wings) w.rotation.y = w.userData.side * (0.35 + Math.sin(t * 2.2 + a.phase) * 0.12);
  const speed = 2.1;
  if (a.path.length) {
    const [tx, tz, ty] = a.path[0];
    const dx = tx - g.position.x, dz = tz - g.position.z;
    const d = Math.hypot(dx, dz);
    if (d < 0.08) {
      g.position.y = ty;
      a.path.shift();
    } else {
      const k = Math.min(d, speed * dt) / d;
      g.position.x += dx * k;
      g.position.z += dz * k;
      g.position.y += (ty - g.position.y) * k; // up or down the stairs
      const want = Math.atan2(dx, dz);
      g.rotation.y += angleDelta(g.rotation.y, want) * Math.min(1, dt * 10);
    }
    const sw = reduceMotion ? 0 : Math.sin(t * 9 + a.phase) * 0.55;
    legL.rotation.x = sw;
    legR.rotation.x = -sw;
    armL.rotation.x = -sw * 0.8;
    armR.rotation.x = sw * 0.8;
    return;
  }
  const s = SPOTS[a.spot];
  const base = s ? NODES[s.node][2] + (s.y ?? 0) : g.position.y;
  if (s) g.rotation.y += angleDelta(g.rotation.y, s.face) * Math.min(1, dt * 6);
  if (s?.sit) {
    g.position.y = base - (a.hero ? 0.48 : 0.4); // picture figures fold their legs instead (heroView)
    legL.rotation.x = legR.rotation.x = -Math.PI / 2;
    const typing = a.state === 'working' && !reduceMotion;
    armL.rotation.x = -1.1 + (typing ? Math.sin(t * 22) * 0.08 : 0);
    armR.rotation.x = -1.1 + (typing ? Math.sin(t * 22 + 1.6) * 0.08 : 0);
    head.rotation.x = typing ? 0.12 : 0;
  } else {
    g.position.y = base;
    legL.rotation.x = legR.rotation.x = 0;
    const playing = a.act?.kind && a.act.kind !== 'bath' && a.act.kind !== 'window';
    armL.rotation.x = playing ? -0.9 : a.state === 'error' ? -2.6 : 0;
    armR.rotation.x = playing ? -0.9 : reduceMotion ? 0 : Math.sin(t * 1.4 + a.phase) * 0.06;
    head.rotation.x = 0;
  }
}
const angleDelta = (from, to) => {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
};

// ---------- activities ----------
// What an agent really does at a spot: water from the cooler to the mouth, coffee brewed then sipped, a cookie
// eaten bite by bite, a cue that strikes a rolling ball, a mic for KTV, a paddle that meets the ping-pong ball,
// darts that fly into the board, the TV / arcade / KTV screens lighting up, little floating emoji.
// Props hang on the agent (body.g), so they follow its position and facing (+z = the way it faces).
const FX = { tv: null, tvNext: 0, arcade: [], arcadeAt: [] };
const MOUTH = 2.0, HAND = 1.2;
const HANDP = new THREE.Vector3(0.45, HAND, 0.2), MOUTHP = new THREE.Vector3(0.06, MOUTH, 0.3);
const WORK_FX = {
  adminwhatsapp: ['💬', '✅', '📝'],
  admintelegram: ['📨', '💰', '🧾'],
  pa: ['🔍', '📋', '✔️'],
  adsmeta: ['📊', '📈', '💡'],
  marketing: ['🎨', '🖼️', '✨'],
  accountant: ['💰', '🧮', '📒'],
};
const KINDS = {
  water: 'water', coffee: 'coffee', coffee2: 'coffee', table: 'snack', window: 'window', meeting: 'think', bath: 'bath',
  read1: 'read', read2: 'read', nap: 'nap',
  ktvSing: 'sing', ktv1: 'cheer', ktv2: 'cheer', tread1: 'run', tread2: 'run', boxing: 'boxing', yoga: 'yoga',
  pp1: 'pingpong', pp2: 'pingpong', foos1: 'foos', foos2: 'foos', darts: 'darts', arcade: 'arcade', arcade2: 'arcade',
  pool: 'pool', pool2: 'pool', sofa: 'tv', sofa2: 'console', bar1: 'drink', bar2: 'drink', massage: 'massage',
  swim1: 'swim', swim2: 'swim', sun1: 'sun', sun2: 'sun', bad1: 'badminton', bad2: 'badminton',
};
function kindOf(a) {
  const k = a.spot || '';
  if (k.startsWith('desk:')) return a.state === 'working' ? 'work' : a.state === 'error' ? 'error' : 'files';
  if (k.startsWith('talk:')) return 'talk';
  return KINDS[k] ?? null;
}
// Hand to mouth and back: up, hold (drinking / biting), down, rest. 0 = hand, 1 = mouth.
const ease = (x) => x * x * (3 - 2 * x);
function sipK(t, period) {
  if (reduceMotion) return 0;
  const p = (t % period) / period;
  return p < 0.18 ? ease(p / 0.18) : p < 0.45 ? 1 : p < 0.6 ? ease(1 - (p - 0.45) / 0.15) : 0;
}

// floating emoji, steam, bubbles, crumbs
const DOT = new THREE.SphereGeometry(1, 8, 6);
const textTexs = new Map();
function textTex(txt) {
  let r = textTexs.get(txt);
  if (r) return r;
  const c = document.createElement('canvas'), x = c.getContext('2d');
  const font = 'bold 88px "Segoe UI Emoji","Apple Color Emoji","Noto Color Emoji",sans-serif';
  x.font = font;
  const w = Math.max(128, Math.ceil(x.measureText(txt).width) + 28);
  c.width = w;
  c.height = 128;
  x.font = font;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.lineWidth = 8;
  x.strokeStyle = 'rgba(0,0,0,.45)';
  x.strokeText(txt, w / 2, 68);
  x.fillStyle = '#fff';
  x.fillText(txt, w / 2, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  r = { tex, aspect: w / 128 };
  textTexs.set(txt, r);
  return r;
}
const puffs = [];
function puff(pos, what, { size = 0.32, vy = 0.5, vx = 0, vz = 0, grav = 0, life = 1.6, opacity = 1 } = {}) {
  if (reduceMotion) return;
  let obj;
  if (typeof what === 'string') {
    const { tex, aspect } = textTex(what);
    obj = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
    obj.scale.set(size * aspect, size, 1);
  } else {
    obj = new THREE.Mesh(DOT, new THREE.MeshBasicMaterial({ color: what, transparent: true, opacity, depthWrite: false }));
    obj.scale.setScalar(size);
  }
  obj.position.copy(pos);
  scene.add(obj);
  puffs.push({ obj, vx, vy, vz, grav, life, age: 0, opacity, floor: pos.y > U - 0.3 ? 1 : 0 });
}
function stepPuffs(dt) {
  for (let i = puffs.length - 1; i >= 0; i--) {
    const f = puffs[i];
    f.age += dt;
    f.vy -= f.grav * dt;
    f.obj.position.x += f.vx * dt;
    f.obj.position.y += f.vy * dt;
    f.obj.position.z += f.vz * dt;
    f.obj.material.opacity = f.opacity * Math.min(1, (1 - f.age / f.life) * 2.5);
    f.obj.visible = shownFloor(f.floor);
    if (f.age >= f.life || f.obj.position.y < (f.floor ? U : 0) + 0.02) {
      scene.remove(f.obj);
      f.obj.material.dispose();
      puffs.splice(i, 1);
    }
  }
}

// props
function cupProp(color, liquid) {
  const c = new THREE.Group();
  c.add(new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.06, 0.16, 12), mat(color, { flatShading: false })));
  const h = new THREE.Mesh(new THREE.TorusGeometry(0.04, 0.012, 6, 10), mat(color));
  h.position.x = 0.085;
  c.add(h);
  const l = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.01, 12), mat(liquid, { flatShading: false }));
  l.position.y = 0.075;
  c.add(l);
  c.position.copy(HANDP);
  c.scale.setScalar(1.4); // a bit bigger than life so it reads from the overview camera
  return c;
}
function glassProp(liquid, boba) {
  const c = new THREE.Group();
  c.add(new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.22, 12), new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, roughness: 0.1 })));
  const l = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.055, 0.16, 12), mat(liquid, { flatShading: false }));
  l.position.y = -0.025;
  c.add(l);
  if (boba)
    for (let i = 0; i < 6; i++) {
      const b = new THREE.Mesh(DOT, mat(0x1b1b1b));
      b.scale.setScalar(0.015);
      b.position.set(Math.cos(i) * 0.035, -0.09, Math.sin(i) * 0.035);
      c.add(b);
    }
  const straw = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.3, 6), mat(boba ? 0xe84393 : 0x2ecc71));
  straw.position.set(0.02, 0.1, 0);
  straw.rotation.z = -0.15;
  c.add(straw);
  c.position.copy(HANDP);
  c.scale.setScalar(1.4);
  return c;
}
function stream(color, x, y1, y2, z) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, y1 - y2, 6), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.8 }));
  m.position.set(x, (y1 + y2) / 2, z);
  m.visible = false;
  return m;
}
function setAct(a, kind) {
  const g = a.body.g, old = a.act;
  if (old) {
    g.remove(old.props);
    for (const o of old.extra) scene.remove(o);
  }
  const props = new THREE.Group();
  g.add(props);
  const A = (a.act = { kind, t: 0, tm: {}, props, p: {}, extra: [] });
  if (kind === 'water') {
    A.p.cup = cupProp(0xffffff, 0x9fd8ff);
    A.p.stream = stream(0x7cc8ff, 0, 0.95, 0.86, 0.57);
    props.add(A.p.cup, A.p.stream);
  } else if (kind === 'coffee') {
    A.p.cup = cupProp(0xf4efe6, 0x5a3418);
    A.p.drip = stream(0x5a3418, 0, 1.22, 1.08, 1.12);
    props.add(A.p.cup, A.p.drip);
  } else if (kind === 'drink') {
    A.p.cup = a.spot === 'bar1' ? glassProp(0xc89f72, true) : glassProp(0xf39c12, false);
    props.add(A.p.cup);
  } else if (kind === 'snack') {
    const ck = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.03, 12), mat(0xc68a3e));
    ck.rotation.x = Math.PI / 2;
    for (const [x, y] of [[-0.03, 0.02], [0.03, -0.02], [0.01, 0.04]]) {
      const chip = new THREE.Mesh(DOT, mat(0x3b2412));
      chip.scale.setScalar(0.014);
      chip.position.set(x, 0.016, y);
      ck.add(chip);
    }
    ck.position.copy(HANDP);
    A.p.cookie = ck;
    A.bites = 0;
    props.add(ck);
  } else if (kind === 'tv') {
    const bucket = new THREE.Group();
    bucket.add(new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.08, 0.2, 10), mat(0xd63031)));
    const corn = new THREE.Mesh(DOT, mat(0xfff3c4));
    corn.scale.set(0.1, 0.05, 0.1);
    corn.position.y = 0.1;
    bucket.add(corn);
    bucket.position.set(0.28, 1.12, 0.3);
    props.add(bucket);
  } else if (kind === 'console') {
    const pad = new THREE.Group();
    pad.add(new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.05, 0.11), mat(0x2b2b2b)));
    for (const s of [-1, 1]) {
      const grip = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.12), mat(0x2b2b2b));
      grip.position.set(s * 0.11, -0.01, 0.05);
      grip.rotation.y = s * 0.3;
      pad.add(grip);
      const btn = new THREE.Mesh(DOT, mat(s > 0 ? 0xe74c3c : 0x3498db));
      btn.scale.setScalar(0.014);
      btn.position.set(s * 0.06, 0.03, 0);
      pad.add(btn);
    }
    pad.position.set(0, 1.25, 0.36);
    pad.scale.setScalar(1.3);
    A.p.pad = pad;
    props.add(pad);
  } else if (kind === 'sing') {
    const mic = new THREE.Group();
    mic.add(new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.02, 0.2, 8), mat(0x1b1b1b)));
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.05, 10, 8), mat(0xcfd2d6, { flatShading: false, metalness: 0.6, roughness: 0.3 }));
    head.position.y = 0.12;
    mic.add(head);
    mic.position.set(0.12, MOUTH - 0.2, 0.3);
    mic.rotation.x = -0.5;
    mic.scale.setScalar(1.4);
    A.p.mic = mic;
    props.add(mic);
  } else if (kind === 'badminton') {
    const r = new THREE.Group();
    const frame = new THREE.Mesh(new THREE.TorusGeometry(0.11, 0.012, 6, 16), mat(0x2e86c1));
    frame.scale.y = 1.3;
    frame.position.y = 0.36;
    r.add(frame);
    const strings = new THREE.Mesh(new THREE.CircleGeometry(0.105, 14), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.4, side: THREE.DoubleSide }));
    strings.scale.y = 1.3;
    strings.position.y = 0.36;
    r.add(strings);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.3, 6), mat(0xcccccc));
    shaft.position.y = 0.12;
    r.add(shaft);
    r.add(new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.1, 6), mat(0x222222)));
    r.position.set(0.45, 1.2, 0.2);
    r.scale.setScalar(1.4);
    A.p.racket = r;
    props.add(r);
  } else if (kind === 'pingpong') {
    const bat = new THREE.Group();
    const face = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.015, 14), mat(0xc0392b));
    face.rotation.x = Math.PI / 2;
    face.position.y = 0.11;
    bat.add(face);
    bat.add(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.12, 0.025), mat(0x8a5a2b)));
    bat.position.set(0.45, 1.25, 0.3);
    bat.scale.setScalar(1.4);
    A.p.bat = bat;
    props.add(bat);
  } else if (kind === 'read') {
    const book = new THREE.Group();
    for (const s of [-1, 1]) {
      const page = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.2, 0.01), mat(0xf7f2e6));
      page.position.x = s * 0.075;
      page.rotation.y = -s * 0.35;
      book.add(page);
      const cover = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.21, 0.01), mat(0x2e86c1));
      cover.position.set(s * 0.078, 0, -0.008);
      cover.rotation.y = -s * 0.35;
      book.add(cover);
    }
    book.position.set(0, 1.4, 0.38);
    book.rotation.x = -0.6;
    book.scale.setScalar(1.4);
    props.add(book);
  } else if (kind === 'pool') {
    const L = 1.45, holder = new THREE.Group(), stick = new THREE.Group();
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.032, L, 8), mat(0xd9b77a, { flatShading: false }));
    shaft.rotation.x = Math.PI / 2;
    stick.add(shaft);
    const tip = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, 0.04, 8), mat(0x3b6fd6));
    tip.rotation.x = Math.PI / 2;
    tip.position.z = L / 2;
    stick.add(tip);
    holder.add(stick);
    const butt = new THREE.Vector3(0.3, 1.15, -0.15), aim = new THREE.Vector3(0.02, 0.93, 1.22);
    holder.position.copy(butt);
    holder.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), aim.clone().sub(butt).normalize());
    A.p.stick = stick;
    A.p.reach = aim.distanceTo(butt);
    props.add(holder);
    A.ball = new THREE.Mesh(new THREE.SphereGeometry(0.06, 12, 8), mat(0xffffff, { flatShading: false, roughness: 0.3 }));
    A.ball.castShadow = true;
    scene.add(A.ball);
    A.extra.push(A.ball);
    A.vel = new THREE.Vector2();
    A.cycle = -1;
  } else if (kind === 'files') {
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.21, 0.29), mat(0xffffff, { side: THREE.DoubleSide }));
    paper.position.set(0, HAND, 0.32);
    A.p.paper = paper;
    props.add(paper);
  }
  return A;
}
const wp = (a, x, y, z) => {
  a.body.g.updateMatrixWorld();
  return a.body.g.localToWorld(new THREE.Vector3(x, y, z));
};
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
function dartMesh() {
  const d = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.14, 6), mat(0xc9a23a));
  body.rotation.x = Math.PI / 2;
  d.add(body);
  const fin = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.04), mat(0xe74c3c));
  fin.position.z = -0.08;
  d.add(fin);
  d.scale.setScalar(1.5);
  return d;
}

function act(a, dt, t) {
  const kind = a.path.length ? null : kindOf(a);
  if (!a.act || a.act.kind !== kind) setAct(a, kind);
  const A = a.act, T = (A.t += dt);
  const pose = (a.pose = { lift: 0, rot: 0, alpha: 1, seat: !!(kind && SPOTS[a.spot]?.sit), run: false });
  // every(key, sec): true once per `sec` seconds (random start, so two agents don't fire together)
  const every = (key, sec) => {
    A.tm[key] = (A.tm[key] ?? Math.random() * sec) + dt;
    if (A.tm[key] < sec) return false;
    A.tm[key] -= sec;
    return true;
  };
  const above = (dy = 0) => wp(a, (Math.random() - 0.5) * 0.3, HERO_H + 0.1 + dy, 0);
  const sip = (cup, period, tilt = 1.1) => {
    const k = sipK(T, period);
    cup.position.lerpVectors(HANDP, MOUTHP, k);
    cup.rotation.x = -k * tilt;
    pose.rot = k * 0.03;
    return k;
  };
  switch (kind) {
    case 'water': {
      const cup = A.p.cup;
      if (T < 2.6) {
        // fill the cup at the tap; bubbles rise in the bottle
        cup.position.set(0, 0.84, 0.55);
        cup.rotation.x = 0;
        A.p.stream.visible = !reduceMotion;
        if (every('b', 0.22)) puff(wp(a, (Math.random() - 0.5) * 0.15, 1.25, 0.85), 0xffffff, { size: 0.025, vy: 0.4, life: 0.5, opacity: 0.8 });
        a.say = '💧 装水';
      } else {
        A.p.stream.visible = false;
        const k = sipK(T - 2.6, 4.5);
        cup.position.lerpVectors(HANDP, MOUTHP, k);
        cup.rotation.x = -k * 1.1;
        pose.rot = k * 0.03;
        if (k > 0.95 && every('g', 0.8)) puff(wp(a, 0.25, MOUTH + 0.1, 0.3), '💧', { size: 0.2, vy: 0.4, life: 0.9 });
        a.say = '💧 喝水';
      }
      break;
    }
    case 'coffee': {
      const cup = A.p.cup;
      if (a.spot === 'coffee' && T < 5) {
        // brewing: cup under the spout, coffee drips, the machine steams
        cup.position.set(0, 1.05, 1.12);
        cup.rotation.x = 0;
        A.p.drip.visible = !reduceMotion;
        if (every('s', 0.3)) puff(FX.machine.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.15, 0, 0)), 0xffffff, { size: 0.05, vy: 0.45, vx: (Math.random() - 0.5) * 0.1, life: 1.4, opacity: 0.5 });
        a.say = '☕ 冲咖啡';
      } else {
        A.p.drip.visible = false;
        sip(cup, 5.5, 1);
        if (every('s', 0.45)) puff(wp(a, cup.position.x, cup.position.y + 0.12, cup.position.z), 0xffffff, { size: 0.03, vy: 0.3, life: 1, opacity: 0.45 });
        a.say = '☕ 喝咖啡';
      }
      break;
    }
    case 'drink': {
      const k = sip(A.p.cup, 4.8, 0.5);
      if (k > 0.95 && every('y', 2.5)) puff(above(), pick(['😋', a.spot === 'bar1' ? '🧋' : '🍹', '👍']), { size: 0.3 });
      break;
    }
    case 'snack': {
      const ck = A.p.cookie, k = sipK(T, 3.4);
      ck.position.lerpVectors(HANDP, MOUTHP, k);
      if (k > 0.98 && !A.bit) {
        // a bite: the cookie gets smaller, crumbs fall
        A.bit = true;
        A.bites = (A.bites + 1) % 4;
        ck.scale.setScalar(A.bites ? 1 - A.bites * 0.22 : 1);
        for (let i = 0; i < 4; i++) puff(wp(a, 0.06, MOUTH - 0.1, 0.32), 0xc68a3e, { size: 0.015, vy: 0.2, vx: (Math.random() - 0.5) * 0.4, vz: Math.random() * 0.3, grav: 4, life: 1 });
        if (Math.random() < 0.3) puff(above(), '😋', { size: 0.3 });
      }
      if (k < 0.5) A.bit = false;
      a.say = '🍪 吃点心';
      break;
    }
    case 'tv': {
      if (every('pop', 4.5)) puff(wp(a, 0.1, MOUTH + 0.05, 0.3), '🍿', { size: 0.22, vy: 0.25, life: 1 });
      if (every('laugh', 7 + Math.random() * 3)) {
        A.laugh = T;
        puff(above(), pick(['😂', '🤣', '😆', '😮']), { size: 0.36 });
      }
      if (A.laugh != null && T - A.laugh < 1.2 && !reduceMotion) pose.lift = Math.abs(Math.sin((T - A.laugh) * 14)) * 0.05;
      break;
    }
    case 'console': {
      if (!reduceMotion) {
        pose.lift = Math.abs(Math.sin(t * 13)) * 0.015;
        pose.rot = Math.sin(t * 2.3) * 0.04; // leaning into the turns
        A.p.pad.rotation.z = Math.sin(t * 2.3) * 0.25;
      }
      if (every('c', 3)) puff(above(), pick(['🎮', '🔥', '😤', '🏁', 'WIN!']), { size: 0.3 });
      break;
    }
    case 'pool': {
      const P = FX.pool, cyc = Math.floor(T / 4.2), c = T % 4.2;
      if (cyc !== A.cycle) {
        // new shot: the cue ball waits in front of the cue
        A.cycle = cyc;
        A.ball.position.copy(wp(a, 0.02, P.y, A.p.reach + 0.08));
        A.ball.position.y = P.y;
        A.vel.set(0, 0);
        A.struck = false;
      }
      let slide = 0;
      if (c < 2.2) slide = Math.sin(c * 6) * 0.05; // lining up
      else if (c < 2.7) slide = -((c - 2.2) / 0.5) * 0.3; // draw back
      else if (c < 2.8) slide = -0.3 + ((c - 2.7) / 0.1) * 0.38; // strike
      else slide = 0.08;
      if (reduceMotion) slide = 0;
      A.p.stick.position.z = slide;
      pose.lift = -0.08;
      if (c >= 2.78 && !A.struck && !reduceMotion) {
        A.struck = true;
        const f = a.body.g.rotation.y, sp = 2.6 + Math.random();
        A.vel.set(Math.sin(f) * sp + (Math.random() - 0.5) * 0.8, Math.cos(f) * sp);
        puff(A.ball.position.clone().add(new THREE.Vector3(0, 0.15, 0)), '💥', { size: 0.2, vy: 0.2, life: 0.5 });
      }
      // roll, slow down, bounce off the cushions
      const b = A.ball.position;
      b.x += A.vel.x * dt;
      b.z += A.vel.y * dt;
      A.vel.multiplyScalar(Math.max(0, 1 - 1.1 * dt));
      if (b.x < P.x - P.hx || b.x > P.x + P.hx) (A.vel.x *= -0.8), (b.x = Math.min(P.x + P.hx, Math.max(P.x - P.hx, b.x)));
      if (b.z < P.z - P.hz || b.z > P.z + P.hz) (A.vel.y *= -0.8), (b.z = Math.min(P.z + P.hz, Math.max(P.z - P.hz, b.z)));
      if (A.struck && A.vel.length() < 0.05 && !A.cheered) {
        A.cheered = true;
        if (Math.random() < 0.5) puff(above(), pick(['🎱', '👍', '😎']), { size: 0.32 });
      }
      if (!A.struck) A.cheered = false;
      break;
    }
    case 'arcade': {
      if (!reduceMotion) {
        pose.lift = Math.abs(Math.sin(t * 15)) * 0.02;
        pose.rot = Math.sin(t * 3.1) * 0.04; // leaning with the game
      }
      const at = FX.arcadeAt[a.spot === 'arcade2' ? 1 : 0];
      if (at && every('hit', 1.3 + Math.random())) puff(at.clone().add(new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, 0)), pick(['⭐', '+100', '💥', 'COMBO', '+50']), { size: 0.26, vy: 0.6, life: 1.1 });
      if (every('win', 11)) puff(above(), pick(['🏆', '🤩', '😤']), { size: 0.36 });
      break;
    }
    case 'sing': {
      if (!reduceMotion) {
        pose.rot = Math.sin(t * 2.6) * 0.06; // swaying to the song
        pose.lift = Math.max(0, Math.sin(t * 5.2)) * 0.03;
      }
      if (every('n', 0.7)) puff(wp(a, (Math.random() - 0.2) * 0.6, MOUTH + 0.1, 0.4), pick(['🎵', '🎶', '♪', '🎤']), { size: 0.26, vy: 0.5, vx: (Math.random() - 0.5) * 0.3, life: 1.4 });
      break;
    }
    case 'cheer': {
      if (!reduceMotion) pose.lift = Math.max(0, Math.sin(t * 5.2 + a.phase)) * 0.03;
      if (every('c', 1.8)) puff(above(), pick(['👏', '🎶', '🙌', '🥳']), { size: 0.3 });
      break;
    }
    case 'run': {
      pose.run = true; // legs keep stepping on the belt
      if (every('s', 3)) puff(above(-0.1), pick(['💦', '🔥', '🏃']), { size: 0.26, vy: 0.4 });
      break;
    }
    case 'boxing': {
      const c = T % 0.9;
      if (!reduceMotion) pose.rot = c < 0.15 ? -0.08 : 0;
      if (c < dt * 1.5 && !reduceMotion) {
        FX.bag.v += 1.4 + Math.random() * 0.6;
        puff(wp(a, 0, 1.55, 0.95), '💥', { size: 0.24, vy: 0.2, life: 0.4 });
      }
      if (every('m', 5)) puff(above(), pick(['💪', '🥊', '😤']), { size: 0.3 });
      break;
    }
    case 'yoga':
      if (!reduceMotion) pose.lift = Math.sin(t * 0.9) * 0.02;
      if (every('y', 4)) puff(above(), pick(['🧘', '✨', '😌']), { size: 0.3, vy: 0.25 });
      break;
    case 'pingpong': {
      const bx = FX.pp?.position.x ?? 8, me = a.body.g.position.x;
      const near = Math.max(0, 1 - Math.abs(bx - me) / 1.6);
      A.p.bat.rotation.y = reduceMotion ? 0 : -near * 1.2 * Math.sign(8 - me);
      A.p.bat.position.y = 1.15 + near * 0.15;
      if (!reduceMotion) pose.lift = Math.abs(Math.sin(t * 8)) * 0.015;
      if (every('p', 6)) puff(above(), pick(['🏓', '💪', '😆']), { size: 0.3 });
      break;
    }
    case 'foos': {
      if (!reduceMotion) {
        pose.lift = Math.abs(Math.sin(t * 16 + a.phase)) * 0.02;
        pose.rot = Math.sin(t * 9 + a.phase) * 0.03;
      }
      if (every('g', 7 + Math.random() * 4)) puff(above(), pick(['⚽', 'GOAL!', '🥅', '😤']), { size: 0.32 });
      break;
    }
    case 'darts': {
      // one throw every 2.2 s: the dart flies from the hand to the board and sticks
      const c = T % 2.2;
      pose.rot = c > 1 && c < 1.2 && !reduceMotion ? -0.05 : 0;
      if (c >= 1.1 && !A.thrown && !reduceMotion) {
        A.thrown = true;
        const d = dartMesh();
        const from = wp(a, 0.4, 1.6, 0.3);
        const to = FX.board.clone().add(new THREE.Vector3(-0.08, (Math.random() - 0.5) * 0.36, (Math.random() - 0.5) * 0.36));
        d.position.copy(from);
        d.lookAt(to);
        scene.add(d);
        A.extra.push(d);
        A.fly = { d, from, to, k: 0 };
        if (A.extra.length > 4) scene.remove(A.extra.shift()); // pull the old darts out
      }
      if (c < 1.1) A.thrown = false;
      if (A.fly) {
        const f = A.fly;
        f.k = Math.min(1, f.k + dt / 0.35);
        f.d.position.lerpVectors(f.from, f.to, f.k);
        f.d.position.y += Math.sin(f.k * Math.PI) * 0.15;
        if (f.k >= 1) {
          A.fly = null;
          puff(f.to.clone().add(new THREE.Vector3(-0.2, 0.25, 0)), pick(['🎯', '+20', '+50', 'BULL!', '+5']), { size: 0.24, vy: 0.3, life: 1 });
        }
      }
      break;
    }
    case 'swim': {
      // laps round the spot, splashing
      const s0 = SPOTS[a.spot], g = a.body.g;
      if (!reduceMotion) {
        const ang = T * 0.35 + a.phase;
        g.position.x = s0.p[0] + Math.cos(ang) * 1.1;
        g.position.z = s0.p[1] + Math.sin(ang) * 0.77;
        g.rotation.y = Math.atan2(-Math.sin(ang), 0.7 * Math.cos(ang));
        pose.lift = Math.sin(t * 3 + a.phase) * 0.05;
      }
      if (every('s', 0.5)) puff(new THREE.Vector3(g.position.x + (Math.random() - 0.5) * 0.5, 0.8, g.position.z + (Math.random() - 0.5) * 0.5), 0xffffff, { size: 0.05, vy: 0.9, vx: (Math.random() - 0.5) * 0.5, grav: 4, life: 0.6, opacity: 0.8 });
      if (every('e', 4.5)) puff(above(-0.6), pick(['💦', '🏊', '😆', '🌊']), { size: 0.3 });
      break;
    }
    case 'sun':
      pose.rot = 0.06;
      if (every('s', 5)) puff(above(), pick(['😎', '☀️', '🍹', '😌']), { size: 0.3, vy: 0.25 });
      break;
    case 'badminton': {
      const sh = FX.shuttle?.position, me = a.body.g.position;
      const near = sh ? Math.max(0, 1 - Math.abs(sh.z - me.z) / 1.6) : 0;
      A.p.racket.rotation.x = reduceMotion ? 0 : -near * 1.6;
      A.p.racket.position.y = 1.2 + near * 0.5;
      if (!reduceMotion) pose.lift = Math.abs(Math.sin(t * 6 + a.phase)) * 0.03;
      if (every('b', 6)) puff(above(), pick(['🏸', '💪', '😆', 'NICE!']), { size: 0.3 });
      break;
    }
    case 'massage':
      if (!reduceMotion) pose.lift = Math.sin(t * 34) * 0.01;
      if (every('m', 4)) puff(above(), pick(['😌', '💆', '😴', '✨']), { size: 0.3, vy: 0.25 });
      break;
    case 'read':
      if (!reduceMotion) pose.lift = Math.sin(t * 1.2 + a.phase) * 0.006;
      if (every('r', 5)) puff(above(), pick(['📖', '🤔', '💡']), { size: 0.28, vy: 0.25 });
      break;
    case 'nap':
      pose.rot = 0.1; // head drooping
      if (!reduceMotion) pose.lift = Math.sin(t * 1.1) * 0.012;
      if (every('z', 1.8)) puff(above(-0.1), '💤', { size: 0.3, vy: 0.3, vx: 0.1 });
      break;
    case 'window':
      if (!reduceMotion) pose.rot = Math.sin(t * 0.8 + a.phase) * 0.02;
      if (every('star', 3.5)) puff(wp(a, (Math.random() - 0.5) * 2, 2.3, 1.2), pick(['☁️', '🐦', '✨']), { size: 0.22, vy: 0.08, life: 2.2 });
      break;
    case 'think':
      if (every('t', 3)) puff(above(), (A.n = (A.n ?? 0) + 1) % 4 ? '💭' : '💡', { size: 0.34, vy: 0.35 });
      break;
    case 'talk':
      if (!reduceMotion) pose.lift = Math.max(0, Math.sin(t * 5 + a.phase)) * 0.015;
      if (every('t', 2.2 + Math.random() * 1.5)) puff(above(), pick(['💬', '💬', '👍', '🤔', '😄']), { size: 0.32, vy: 0.35 });
      break;
    case 'bath':
      // into the stall: fade out after arriving
      pose.alpha = Math.max(0, Math.min(1, 1 - (T - 1) / 0.5));
      break;
    case 'work':
      if (!reduceMotion) pose.lift = Math.abs(Math.sin(t * 16 + a.phase)) * 0.012; // typing
      if (every('w', 2.4)) puff(wp(a, (Math.random() - 0.5) * 0.6, 2.2, 0.6), pick(WORK_FX[a.id] ?? ['✅']), { size: 0.26, vy: 0.4 });
      break;
    case 'error':
      if (!reduceMotion) pose.rot = Math.sin(t * 20) * 0.025;
      if (every('e', 1.6)) puff(above(), '⚠️', { size: 0.34 });
      break;
    case 'files': {
      const k = reduceMotion ? 0 : Math.sin(T * 1.1);
      A.p.paper.position.x = k * 0.35;
      A.p.paper.rotation.z = k * 0.2;
      if (every('f', 5)) puff(above(), pick(['📂', '📎', '🗂️']), { size: 0.3 });
      break;
    }
  }
}

// Screens and machines: the TV is on only while someone watches or plays the console, the arcade flashes while
// played, the KTV screen + disco ball + coloured light come on for a singer, the punching bag swings, the
// ping-pong ball flies between the bats, the foosball rods spin.
function stepScreens(t, dt) {
  const kinds = new Set(Object.values(agents).map((a) => a.act?.kind));
  const busy = (spot) => Object.values(agents).some((a) => a.spot === spot && a.act?.kind);
  if (FX.tv) {
    if (kinds.has('tv') || kinds.has('console')) {
      if (t > FX.tvNext) {
        FX.tvNext = t + (kinds.has('console') ? 0.4 : 1) + Math.random() * 2; // scene change
        FX.tv.emissive.setHSL(Math.random(), 0.55, 0.42);
        FX.tv.color.copy(FX.tv.emissive);
      }
      FX.tv.emissiveIntensity = reduceMotion ? 0.9 : 0.85 + Math.sin(t * 13) * 0.08;
    } else {
      FX.tv.emissive.setHex(0x080a0e);
      FX.tv.color.setHex(0x101318);
      FX.tv.emissiveIntensity = 0.4;
      FX.tvNext = 0;
    }
  }
  FX.arcade.forEach((m, i) => {
    if (busy(i ? 'arcade2' : 'arcade') && !reduceMotion) {
      if (t > (m.userData.next ?? 0)) {
        m.userData.next = t + 0.08 + Math.random() * 0.15;
        m.emissive.setHSL(Math.random(), 1, 0.5);
      }
      m.emissiveIntensity = 1.5;
    } else {
      m.emissive.setHex(m.userData.base);
      m.emissiveIntensity = reduceMotion ? 1.2 : 0.9 + Math.sin(t * 2 + i) * 0.3; // attract mode
    }
  });
  const party = kinds.has('sing') || kinds.has('cheer');
  if (FX.ktvScreen) {
    if (party) FX.ktvScreen.color.setHSL((t * 0.08) % 1, 0.35, reduceMotion ? 0.8 : 0.72 + Math.sin(t * 4) * 0.08);
    else FX.ktvScreen.color.setHex(0x333333);
    if (!reduceMotion) FX.disco.rotation.y += dt * (party ? 1.6 : 0.2);
    FX.discoLight.intensity = party ? 9 : 0;
    if (party) FX.discoLight.color.setHSL((t * 0.35) % 1, 1, 0.55);
  }
  if (FX.bag) {
    // a damped pendulum
    const B = FX.bag;
    B.v += (-9 * B.a - 1.6 * B.v) * dt;
    B.a += B.v * dt * 0.35;
    B.pivot.rotation.x = B.a;
  }
  if (FX.pp) {
    const on = kinds.has('pingpong') && !reduceMotion;
    FX.pp.visible = on;
    if (on) {
      const u = (t / 1.1) % 2, f = u % 1, going = u < 1;
      FX.pp.position.x = going ? 6.5 + f * 3 : 9.5 - f * 3;
      FX.pp.position.y = 0.79 + Math.abs(Math.sin(f * Math.PI * 2)) * 0.28;
      FX.pp.position.z = -9 + Math.sin(t * 1.3) * 0.45;
    }
  }
  if (FX.shuttle) {
    const on = kinds.has('badminton') && !reduceMotion;
    FX.shuttle.visible = on;
    if (on) {
      const u = (t / 1.7) % 2, f = u % 1, going = u < 1;
      FX.shuttle.position.set(14 + Math.sin(t * 0.7) * 1.2, 1.8 + Math.sin(f * Math.PI) * 2.2, going ? 18.3 + f * 5.4 : 23.7 - f * 5.4);
      FX.shuttle.rotation.x = going ? -Math.PI / 2 : Math.PI / 2;
    }
  }
  if (FX.ring && !reduceMotion) {
    FX.ring.position.y = 0.8 + Math.sin(t * 1.3) * 0.03;
    FX.ring.rotation.z = t * 0.2;
  }
  if (FX.foos && kinds.has('foos') && !reduceMotion) {
    FX.foos.rods.forEach((r, i) => (r.rotation.x = Math.sin(t * (7 + i) + i) * 0.9));
    const b = FX.foos.ball.position, v = FX.foos.v;
    if (Math.random() < dt * 2.5) v.set((Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 1.6);
    b.x = Math.min(15.28, Math.max(14.72, b.x + v.x * dt));
    b.z = Math.min(-8.4, Math.max(-9.6, b.z + v.y * dt));
  }
}

// ---------- pets ----------
// Two local dogs (菜狗) and two Pomeranians (博美) roam both floors: they nap in their beds, eat, sniff around,
// lie by an agent's desk or sit begging next to an agent on a break, and take the stairs like everyone else.
const PETS = [
  { id: 'wangcai', name: '旺财', kind: 'local', coat: 0xc8915a, belly: 0xf3e0c4, start: 'gDoor' },
  { id: 'xiaohei', name: '小黑', kind: 'local', coat: 0x2a2522, belly: 0xb9824e, start: 'bar' },
  { id: 'maomao', name: '毛毛', kind: 'pom', coat: 0xea9445, belly: 0xf7d9ad, start: 'lounge' },
  { id: 'xueqiu', name: '雪球', kind: 'pom', coat: 0xf4ede2, belly: 0xffffff, start: 'hall' },
];
const PET_PLACES = [
  { node: 'bar', p: [-5.2, 12.8], act: 'sleep' },
  { node: 'bar', p: [-3.6, 12.8], act: 'sleep' },
  { node: 'ws', p: [18.6, -1.2], act: 'sleep' },
  { node: 'bar', p: [-2.2, 12.5], act: 'eat' },
  { node: 'lounge', p: [3.6, 7.4], act: 'lie' },
  { node: 'gDoor', p: [6.4, 11.8], act: 'sit' },
  { node: 'tPool2', p: [-1.5, 25.5], act: 'lie' },
  { node: 'tDoor', p: [9.4, 16.6], act: 'sit' },
  { node: 'gMid', p: [5.5, 1.5], act: 'sniff' },
  { node: 'gBack', p: [4, -4.5], act: 'sniff' },
  { node: 'gamesE', p: [17, -6], act: 'lie' },
  { node: 'gWest', p: [-6, 0], act: 'sniff' },
  { node: 'hall', p: [9.5, 9], act: 'lie' },
  { node: 'hall', p: [6, 5], act: 'sniff' },
  { node: 'corr', p: [-8, -1], act: 'sniff' },
  { node: 'kit', p: [-7.5, 10], act: 'sit' },
];
const pets = [];

function makeDog(def) {
  const g = new THREE.Group(), body = new THREE.Group();
  g.add(body);
  const pom = def.kind === 'pom';
  const coat = mat(def.coat), belly = mat(def.belly), dark = mat(0x161210);
  const add = (geo, m, x, y, z, parent = body) => {
    const o = new THREE.Mesh(geo, m);
    o.position.set(x, y, z);
    o.castShadow = true;
    parent.add(o);
    return o;
  };
  const piv = (x, y, z, parent = body) => {
    const p = new THREE.Group();
    p.position.set(x, y, z);
    parent.add(p);
    return p;
  };
  const legs = [];
  let head, tail, hip;
  if (!pom) {
    // local dog: lean, short coat, pointy upright ears, tail curled over the back
    hip = 0.44;
    add(new THREE.BoxGeometry(0.3, 0.28, 0.66), coat, 0, 0.56, 0);
    add(new THREE.BoxGeometry(0.24, 0.2, 0.06), belly, 0, 0.52, 0.32);
    for (const [x, z] of [[-0.1, 0.24], [0.1, 0.24], [-0.1, -0.24], [0.1, -0.24]]) {
      const l = piv(x, hip, z);
      add(new THREE.BoxGeometry(0.08, 0.42, 0.08), coat, 0, -0.21, 0, l);
      add(new THREE.BoxGeometry(0.09, 0.06, 0.12), belly, 0, -0.41, 0.02, l);
      legs.push(l);
    }
    head = piv(0, 0.68, 0.33);
    add(new THREE.BoxGeometry(0.24, 0.22, 0.24), coat, 0, 0.1, 0.08, head);
    add(new THREE.BoxGeometry(0.13, 0.1, 0.16), belly, 0, 0.04, 0.27, head);
    add(new THREE.BoxGeometry(0.05, 0.04, 0.03), dark, 0, 0.09, 0.36, head);
    for (const s of [-1, 1]) {
      add(new THREE.BoxGeometry(0.035, 0.035, 0.02), dark, s * 0.06, 0.15, 0.2, head);
      const ear = add(new THREE.ConeGeometry(0.055, 0.15, 4), coat, s * 0.08, 0.27, 0.05, head);
      ear.rotation.z = -s * 0.15;
    }
    tail = piv(0, 0.66, -0.32);
    const t1 = add(new THREE.BoxGeometry(0.06, 0.3, 0.06), coat, 0, 0.13, -0.04, tail);
    t1.rotation.x = -0.5;
    const t2 = add(new THREE.BoxGeometry(0.055, 0.14, 0.055), belly, 0, 0.28, 0.02, tail);
    t2.rotation.x = 0.6;
    g.scale.setScalar(1.35);
  } else {
    // Pomeranian: a ball of fluff, ruff round the neck, tiny legs, plume tail on the back
    hip = 0.17;
    const fluff = (r, m, x, y, z, sx = 1, sy = 1, sz = 1, parent = body) => {
      const o = add(new THREE.IcosahedronGeometry(r, 1), m, x, y, z, parent);
      o.scale.set(sx, sy, sz);
      return o;
    };
    fluff(0.2, coat, 0, 0.33, -0.02, 1, 0.9, 1.15);
    fluff(0.17, belly, 0, 0.4, 0.13, 1.1, 1, 0.8);
    for (const [x, z] of [[-0.08, 0.1], [0.08, 0.1], [-0.08, -0.12], [0.08, -0.12]]) {
      const l = piv(x, hip, z);
      add(new THREE.BoxGeometry(0.06, 0.15, 0.06), coat, 0, -0.07, 0, l);
      legs.push(l);
    }
    head = piv(0, 0.47, 0.2);
    fluff(0.13, coat, 0, 0.06, 0.03, 1, 1, 1, head);
    add(new THREE.BoxGeometry(0.07, 0.06, 0.08), belly, 0, 0.02, 0.15, head);
    add(new THREE.BoxGeometry(0.035, 0.03, 0.02), dark, 0, 0.045, 0.2, head);
    for (const s of [-1, 1]) {
      add(new THREE.BoxGeometry(0.03, 0.03, 0.02), dark, s * 0.05, 0.09, 0.13, head);
      add(new THREE.ConeGeometry(0.035, 0.08, 4), coat, s * 0.065, 0.18, 0, head);
    }
    tail = piv(0, 0.42, -0.2);
    fluff(0.11, coat, 0, 0.08, 0.06, 1, 0.8, 1.2, tail);
    g.scale.setScalar(1.3);
  }
  scene.add(g);
  return { g, body, legs, head, tail, hip, top: pom ? 0.85 : 1.25 };
}

function addPet(def) {
  const d = makeDog(def), n = NODES[def.start];
  d.g.position.set(n[0], n[2], n[1]);
  const el = document.createElement('div');
  el.className = 'pet-label tap';
  el.textContent = def.name;
  el.addEventListener('click', () => onPet(def.id));
  labelsEl.appendChild(el);
  d.g.traverse((o) => (o.userData.pet = def.id));
  pets.push({ def, ...d, el, node: def.start, path: [], mode: 'stand', next: 'stand', timer: 1 + Math.random() * 3, phase: Math.random() * 10, with: null, tm: {}, speed: def.kind === 'pom' ? 2.3 : 2.7 });
}
function petGo(p, node, point) {
  p.path = [...route(p.node, node).map((n) => NODES[n]), [point[0], point[1], NODES[node][2]]];
  p.node = node;
}
function petBrain(p, dt) {
  if (p.path.length) return;
  p.timer -= dt;
  if (p.timer > 0) return;
  const free = Object.values(agents).filter((a) => !a.path.length && a.spot && a.act?.kind !== 'bath' && SPOTS[a.spot]);
  if (Math.random() < 0.35 && free.length) {
    // keep an agent company: beside them, a little in front
    const a = pick(free), gp = a.body.g.position, f = a.body.g.rotation.y, side = Math.random() < 0.5 ? -1 : 1;
    petGo(p, SPOTS[a.spot].node, [gp.x + Math.cos(f) * 0.9 * side + Math.sin(f) * 0.5, gp.z - Math.sin(f) * 0.9 * side + Math.cos(f) * 0.5]);
    p.next = a.state === 'working' ? 'lie' : 'beg';
    p.with = a;
    p.timer = 10 + Math.random() * 10;
  } else {
    const pl = pick(PET_PLACES);
    petGo(p, pl.node, [pl.p[0] + (Math.random() - 0.5) * 0.5, pl.p[1] + (Math.random() - 0.5) * 0.5]);
    p.next = pl.act;
    p.with = null;
    p.timer = pl.act === 'sleep' ? 15 + Math.random() * 15 : 6 + Math.random() * 8;
  }
  p.mode = 'walk';
}
function petEvery(p, key, sec, dt) {
  p.tm[key] = (p.tm[key] ?? Math.random() * sec) + dt;
  if (p.tm[key] < sec) return false;
  p.tm[key] -= sec;
  return true;
}
function petAnimate(p, dt, t) {
  const { g, body, legs, head, tail, hip } = p;
  let walking = false;
  if (p.path.length) {
    const [tx, tz, ty] = p.path[0];
    const dx = tx - g.position.x, dz = tz - g.position.z, d = Math.hypot(dx, dz);
    if (d < 0.06) {
      g.position.y = ty;
      p.path.shift();
      if (!p.path.length) p.mode = p.next;
    } else {
      const k = Math.min(d, p.speed * dt) / d;
      g.position.x += dx * k;
      g.position.z += dz * k;
      g.position.y += (ty - g.position.y) * k;
      g.rotation.y += angleDelta(g.rotation.y, Math.atan2(dx, dz)) * Math.min(1, dt * 10);
      walking = true;
    }
  }
  if (!walking && p.with && (p.mode === 'beg' || p.mode === 'lie')) {
    const ap = p.with.body.g.position; // look at the agent
    g.rotation.y += angleDelta(g.rotation.y, Math.atan2(ap.x - g.position.x, ap.z - g.position.z)) * Math.min(1, dt * 4);
  }
  const m = walking ? 'walk' : p.mode, rm = reduceMotion, pom = p.def.kind === 'pom';
  const sw = walking && !rm ? Math.sin(t * (pom ? 18 : 13) + p.phase) * 0.7 : 0;
  let by = walking && pom && !rm ? Math.abs(Math.sin(t * 18 + p.phase)) * 0.03 : 0, brx = 0, hx = 0;
  let lf = [sw, -sw], lb = [-sw, sw], wag = rm ? 0 : Math.sin(t * 14 + p.phase) * 0.5;
  if (m === 'sit' || m === 'beg') {
    by = -hip * 0.3;
    brx = -0.35;
    lb = [-1.3, -1.3];
    lf = [0.35, 0.35];
    hx = m === 'beg' ? -0.35 : 0;
    if (m === 'beg') wag *= 1.6;
  } else if (m === 'lie' || m === 'sleep') {
    by = -hip * 0.85;
    lf = [-1.45, -1.45];
    lb = [1.45, 1.45];
    hx = m === 'sleep' ? 0.35 : 0;
    wag *= m === 'sleep' ? 0 : 0.4;
    if (m === 'sleep' && !rm) by += Math.sin(t * 1.6 + p.phase) * 0.008; // breathing
  } else if (m === 'play') {
    by = rm ? 0 : Math.abs(Math.sin(t * 9 + p.phase)) * 0.2;
    if (!rm) g.rotation.y += dt * 3.2;
    wag *= 2;
    lf = [-0.6, -0.6];
  } else if (m === 'sniff' || m === 'eat') {
    hx = 0.6 + (rm ? 0 : Math.sin(t * (m === 'eat' ? 12 : 4)) * 0.12);
  }
  const e = Math.min(1, dt * 8);
  body.position.y += (by - body.position.y) * e;
  body.rotation.x += (brx - body.rotation.x) * e;
  head.rotation.x += (hx - head.rotation.x) * e;
  [lf[0], lf[1], lb[0], lb[1]].forEach((r, i) => (legs[i].rotation.x += (r - legs[i].rotation.x) * (walking ? 1 : e)));
  tail.rotation.z = wag;
  if (walking) return;
  const top = () => new THREE.Vector3(g.position.x, g.position.y + p.top, g.position.z);
  if (m === 'sleep' && petEvery(p, 'z', 2.2, dt)) puff(top(), '💤', { size: 0.24, vy: 0.25, vx: 0.08 });
  if (m === 'beg' && petEvery(p, 'b', 3.2, dt)) puff(top(), pick(['❤️', pom ? '汪汪!' : '汪!', '🥺', '🦴']), { size: 0.26, vy: 0.3 });
  if (m === 'lie' && p.with && petEvery(p, 'l', 6, dt)) puff(top(), '❤️', { size: 0.22, vy: 0.25 });
  if (m === 'eat' && petEvery(p, 'e', 2, dt)) puff(top(), pick(['😋', '🍖']), { size: 0.22, vy: 0.25 });
  if (m === 'sniff' && petEvery(p, 's', 4, dt)) puff(top(), '🐾', { size: 0.2, vy: 0.2 });
  if (m === 'play' && petEvery(p, 'p', 0.9, dt)) puff(top(), pick(['🎾', '汪!', '😆', '🦴']), { size: 0.26, vy: 0.35, vx: 0.15 });
  if (p.petted > 0 && (p.petted -= dt) > 0 && petEvery(p, 'h', 0.7, dt)) puff(top(), pick(['❤️', '💕', '🥰']), { size: 0.26, vy: 0.35 });
}

// ---------- labels ----------
const v3 = new THREE.Vector3();
function place(el, pos, maxDist = 60) {
  v3.copy(pos).project(camera);
  const far = camera.position.distanceTo(pos) > maxDist;
  if (v3.z > 1 || far || Math.abs(v3.x) > 1.2 || Math.abs(v3.y) > 1.2) {
    el.style.display = 'none';
    return;
  }
  el.style.display = '';
  const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight;
  el.style.transform = `translate(-50%,-100%) translate(${((v3.x + 1) / 2) * w}px,${((1 - v3.y) / 2) * h}px)`;
}

// ---------- big screen ----------
function drawScreen(s) {
  const c = screenCtx, t = s.totals;
  c.fillStyle = '#0d1420';
  c.fillRect(0, 0, 1024, 512);
  c.fillStyle = '#7c8bff';
  c.font = 'bold 40px -apple-system, sans-serif';
  c.fillText('SALES REPORT', 48, 76);
  c.fillStyle = '#5c6b80';
  c.font = '26px -apple-system, sans-serif';
  c.fillText(new Date().toLocaleString('zh', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }), 760, 76);
  const kp = [
    ['Sales', String(t.sales), '#e8edf5'],
    ['Converted', `${t.converted}/${t.sales}`, '#4cd28a'],
    ['Commission', 'RM ' + Math.round(t.commission).toLocaleString('en-MY'), '#f5c45a'],
    ['Pa 问题', String(s.issues.length), s.issues.length ? '#ff6b6b' : '#4cd28a'],
  ];
  kp.forEach(([l, v, col], i) => {
    const x = 48 + (i % 2) * 480, y = 150 + Math.floor(i / 2) * 170;
    c.fillStyle = '#16202f';
    c.fillRect(x, y, 450, 140);
    c.fillStyle = '#8796ab';
    c.font = '28px -apple-system, sans-serif';
    c.fillText(l, x + 24, y + 46);
    c.fillStyle = col;
    c.font = 'bold 60px -apple-system, sans-serif';
    c.fillText(v, x + 24, y + 112);
  });
  screenTex.needsUpdate = true;
}

// Remote mode has no sales totals: the big screen just names the room.
function drawIdleScreen() {
  const c = screenCtx;
  c.fillStyle = '#0d1420';
  c.fillRect(0, 0, 1024, 512);
  c.fillStyle = '#7c8bff';
  c.font = 'bold 72px -apple-system, sans-serif';
  c.textAlign = 'center';
  c.fillText('SALES', 512, 240);
  c.fillStyle = '#5c6b80';
  c.font = '36px -apple-system, sans-serif';
  c.fillText('📞 · 🤝 · 🏠', 512, 320);
  c.textAlign = 'left';
  screenTex.needsUpdate = true;
}

// ---------- walk mode ----------
const R = 0.3;
const onStairs = (x, z) => x > STAIR.x1 && x < STAIR.x2 && z > STAIR.zTop && z < STAIR.zBot;
const stairY = (z) => U * Math.min(1, Math.max(0, (STAIR.zBot - z) / (STAIR.zBot - STAIR.zTop)));
function blocked(x, z, f) {
  if (x < -19.7 || x > 19.7 || z < -13.7 || z > 45) return true;
  if (z > 13.7 && (f === 1 || (z < 14.3 && (x < 6.3 || x > 8.7)))) return true; // only downstairs has the front door
  return colliders.some((c) => c.floor === f && x > c.minX - R && x < c.maxX + R && z > c.minZ - R && z < c.maxZ + R);
}
function walkStep(dt) {
  const k = walk.keys, p = walk.pad;
  const turn = (k.has('arrowleft') || k.has('q') || p.has('left') ? 1 : 0) - (k.has('arrowright') || k.has('e') || p.has('right') ? 1 : 0);
  walk.yaw += turn * dt * 1.8;
  const fwd = (k.has('w') || k.has('arrowup') || p.has('up') ? 1 : 0) - (k.has('s') || k.has('arrowdown') || p.has('down') ? 1 : 0);
  const side = (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
  const sp = (k.has('shift') ? 5 : 3) * dt;
  const sx = Math.sin(walk.yaw), cz = Math.cos(walk.yaw);
  const dx = (sx * fwd - cz * side) * sp, dz = (cz * fwd + sx * side) * sp;
  const cam = camera.position;
  if (!blocked(cam.x + dx, cam.z, walk.floor)) cam.x += dx;
  if (!blocked(cam.x, cam.z + dz, walk.floor)) cam.z += dz;
  // on the stairs the floor height follows the steps; past the middle you are upstairs
  let y = walk.floor ? U : 0;
  if (onStairs(cam.x, cam.z)) {
    y = stairY(cam.z);
    walk.floor = y > U / 2 ? 1 : 0;
  }
  cam.y = y + 1.62;
  const look = new THREE.Vector3(Math.sin(walk.yaw) * Math.cos(walk.pitch), Math.sin(walk.pitch), Math.cos(walk.yaw) * Math.cos(walk.pitch));
  camera.lookAt(cam.clone().add(look));
}
// Show one floor: looking downstairs hides the upper floor (so you can see in) and its people; only the floor
// being looked at keeps its lamps on. Walking inside shows and lights both.
function setView(f) {
  view = f;
  const all = inside();
  FLOORS[1].visible = all || f !== 0; // daylight whole view: no lamps needed
  for (const l of LIGHTS[0]) l.visible = all || f === 0;
  for (const l of LIGHTS[1]) l.visible = all || f === 1;
}
const floorOf = (y) => (y > U / 2 ? 1 : 0);

// ---------- players (the RALLY sales room: people walking around with a joystick) ----------
// startPlayer() stands "me" up in the office as a person the page steers with playerStick(x, y) — a joystick,
// up = away from the camera — and the camera follows from behind (drag to turn it). Everyone else walking comes
// from setPlayers(): their last spot as sent over the network, and they glide there. playerSay / playerEmote /
// playerAct put a bubble or a move on anyone, me included. Needs no office server.
const players = new Map(); // id -> walker (see newWalker)
let me = null; // my walker, plus x / y / z / floor / yaw / stick
export const PLAYER_ACTS = { wave: 2.6, dance: 6, jump: 1.2, sit: Infinity }; // seconds a move lasts
// Two ways to watch me walk: 'follow' = just behind my back, 'top' = high above (the whole room around me, like the
// overview). The joystick works the same in both: up = away from the camera.
let pview = 'top';
let topDist = 16; // 'top': how far up the camera is (pinch / wheel / + − zoom it)
const TOP_MIN = 7, TOP_MAX = 34;
const inside = () => mode === 'walk' || mode === 'player';
function workerLook(key, start) {
  const h = nameHash(key), at = (arr, k) => arr[(h >>> k) % arr.length];
  return { shirt: at(WORKER.shirt, 0), pants: at(WORKER.pants, 5), boots: 0x1b1b1b, skin: at(WORKER.skin, 9), hair: at(WORKER.hair, 13), long: (h >>> 17) % 3 === 0, start };
}
function badge(body, mine) {
  const lanyard = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.3, 0.012), mat(mine ? 0x1f8a4c : 0x2f6fd6));
  lanyard.position.set(0, 1.35, 0.146);
  const card = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.14, 0.016), mat(0xf7f7f5));
  card.position.set(0, 1.15, 0.15);
  body.g.add(lanyard, card);
}
function newWalker(id, name, mine, at) {
  const body = makePerson(`player:${id}`, workerLook(name || id, [at.x, at.z]));
  badge(body, mine);
  body.g.position.set(at.x, at.y, at.z);
  body.g.rotation.y = at.yaw ?? Math.PI;
  const el = document.createElement('div');
  el.className = 'human-label walker' + (mine ? ' me' : '');
  el.textContent = name || '…';
  const bubble = document.createElement('div');
  bubble.className = 'walk-bubble';
  bubble.style.display = 'none';
  labelsEl.append(el, bubble);
  return { id, name, body, el, bubble, say: null, act: null, actT: 0, moving: false, phase: nameHash(id) % 7, to: { ...at }, baseY: at.y };
}
function dropWalker(w) {
  if (!w) return;
  w.el.remove();
  w.bubble.remove();
  scene?.remove(w.body.g);
  w.body.g.traverse((o) => o.geometry?.dispose());
}
const finite = (n, lo, hi) => typeof n === 'number' && Number.isFinite(n) && n >= lo && n <= hi;
/** Everyone else walking: [{ id, name, x, y, z, yaw, moving, act }]. Anyone left out is gone. Bad entries are skipped. */
export function setPlayers(list = []) {
  if (!scene) return;
  const want = new Set();
  for (const p of Array.isArray(list) ? list : []) {
    if (!p || typeof p.id !== 'string' || p.id === me?.id) continue;
    if (!finite(p.x, -60, 60) || !finite(p.z, -60, 80) || !finite(p.y, -1, U + 1) || !finite(p.yaw ?? 0, -100, 100)) continue;
    const name = String(p.name ?? '').slice(0, 24);
    want.add(p.id);
    let w = players.get(p.id);
    if (w && w.name !== name) {
      dropWalker(w);
      w = null;
    }
    if (!w) players.set(p.id, (w = newWalker(p.id, name, false, p)));
    // far away (just arrived, or came back from somewhere): jump there instead of sliding through walls
    if (Math.hypot(p.x - w.body.g.position.x, p.z - w.body.g.position.z) > 6) {
      w.body.g.position.set(p.x, p.y, p.z);
      w.baseY = p.y;
    }
    w.to = { x: p.x, y: p.y, z: p.z, yaw: p.yaw ?? w.to.yaw };
    w.moving = !!p.moving;
    const act = typeof p.act === 'string' && p.act in PLAYER_ACTS ? p.act : null;
    if (act !== w.act && (act === 'sit' || !act)) setWalkerAct(w, act); // a lasting move seen late still shows
  }
  for (const [id, w] of [...players]) if (!want.has(id)) {
    dropWalker(w);
    players.delete(id);
  }
}
const walkerOf = (id) => (me && me.id === id ? me : players.get(id));
function setWalkerAct(w, act) {
  w.act = act;
  w.actT = elapsed;
}
/** A short line over someone's head for a few seconds. */
export function playerSay(id, text) {
  const w = walkerOf(id);
  const s = String(text ?? '').trim().slice(0, 80);
  if (w && s) w.say = { text: s, big: false, until: elapsed + 6 };
}
/** An emoji over someone's head. */
export function playerEmote(id, emoji) {
  const w = walkerOf(id);
  const s = String(emoji ?? '').slice(0, 8);
  if (w && s) w.say = { text: s, big: true, until: elapsed + 4 };
}
/** A move: wave / dance / jump / sit (sit lasts until they walk). */
export function playerAct(id, act) {
  const w = walkerOf(id);
  if (w && act in PLAYER_ACTS) setWalkerAct(w, act);
}
function posePlayer(w, dt, t, baseY, moving) {
  const { g, legL, legR, armL, armR, head } = w.body;
  const sw = moving && !reduceMotion ? Math.sin(t * 9 + w.phase) * 0.55 : 0;
  legL.rotation.x = sw;
  legR.rotation.x = -sw;
  armL.rotation.x = -sw * 0.8;
  armR.rotation.x = sw * 0.8;
  armL.rotation.z = armR.rotation.z = head.rotation.x = 0;
  let y = baseY;
  if (moving && w.act) w.act = null;
  const k = t - w.actT, act = w.act;
  if (act && k > PLAYER_ACTS[act]) w.act = null;
  else if (act === 'wave') {
    armR.rotation.x = -2.9;
    armR.rotation.z = reduceMotion ? 0 : Math.sin(k * 10) * 0.35;
  } else if (act === 'dance') {
    const s = reduceMotion ? 0 : Math.sin(k * 6);
    armL.rotation.x = -2.6 + s * 0.4;
    armR.rotation.x = -2.6 - s * 0.4;
    legL.rotation.x = s * 0.3;
    legR.rotation.x = -s * 0.3;
    y += reduceMotion ? 0 : Math.abs(Math.sin(k * 6)) * 0.12;
    if (!reduceMotion) g.rotation.y += dt * 1.6;
  } else if (act === 'jump') {
    y += reduceMotion ? 0 : Math.max(0, Math.sin((k / PLAYER_ACTS.jump) * Math.PI)) * 0.6;
    armL.rotation.x = armR.rotation.x = -2.8;
  } else if (act === 'sit') {
    y -= 0.74; // on the floor, legs out in front
    legL.rotation.x = legR.rotation.x = -Math.PI / 2;
    armL.rotation.x = armR.rotation.x = -0.4;
  }
  g.position.y = y;
}
function showWalker(w, t) {
  const g = w.body.g;
  const shown = shownFloor(floorOf(w.to.y ?? g.position.y));
  g.visible = shown;
  if (!shown) {
    w.el.style.display = w.bubble.style.display = 'none';
    return;
  }
  const head = g.position.clone();
  head.y += (w.act === 'sit' ? 1.6 : 2.35);
  place(w.el, head, inside() ? 30 : 1000);
  const talking = w.say && w.say.until > t;
  if (!talking) {
    w.bubble.style.display = 'none';
    return;
  }
  if (w.bubble.textContent !== w.say.text) w.bubble.textContent = w.say.text;
  w.bubble.classList.toggle('big', w.say.big);
  head.y += 0.45;
  place(w.bubble, head, inside() ? 30 : 1000);
}
function stepOthers(dt, t) {
  for (const w of players.values()) {
    const g = w.body.g, to = w.to;
    const k = Math.min(1, dt * 6);
    const dx = to.x - g.position.x, dz = to.z - g.position.z;
    const gliding = Math.hypot(dx, dz) > 0.05;
    g.position.x += dx * k;
    g.position.z += dz * k;
    if (gliding || w.moving) g.rotation.y += angleDelta(g.rotation.y, to.yaw) * Math.min(1, dt * 10);
    w.baseY += (to.y - w.baseY) * k; // ground height (stairs); a move's lift goes on top in posePlayer
    posePlayer(w, dt, t, w.baseY, w.moving || gliding);
    showWalker(w, t);
  }
}
// The follow camera only stops at walls (and the building's edge upstairs): it looks over desks and chairs.
function camBlocked(x, z, f) {
  if (onStairs(x, z)) return false;
  if (x < -19.7 || x > 19.7 || z < -13.7 || z > 45) return true;
  if (z > 13.7 && (f === 1 || (z < 14.3 && (x < 6.3 || x > 8.7)))) return true;
  return colliders.some((c) => c.wall && c.floor === f && x > c.minX - 0.2 && x < c.maxX + 0.2 && z > c.minZ - 0.2 && z < c.maxZ + 0.2);
}
function playerStep(dt, t) {
  const k = walk.keys;
  let sx = me.stick.x + (k.has('d') || k.has('arrowright') ? 1 : 0) - (k.has('a') || k.has('arrowleft') ? 1 : 0);
  let sy = me.stick.y + (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
  const mag = Math.min(1, Math.hypot(sx, sy));
  me.moving = mag > 0.12;
  if (me.moving) {
    const n = Math.hypot(sx, sy);
    sx /= n;
    sy /= n;
    const fx = Math.sin(walk.yaw), fz = Math.cos(walk.yaw);
    const vx = fx * sy - fz * sx, vz = fz * sy + fx * sx;
    const sp = (k.has('shift') ? 5 : 3.2) * mag * dt;
    if (!blocked(me.x + vx * sp, me.z, me.floor)) me.x += vx * sp;
    if (!blocked(me.x, me.z + vz * sp, me.floor)) me.z += vz * sp;
    me.yaw += angleDelta(me.yaw, Math.atan2(vx, vz)) * Math.min(1, dt * 12);
  }
  let y = me.floor ? U : 0;
  if (onStairs(me.x, me.z)) {
    y = stairY(me.z);
    me.floor = y > U / 2 ? 1 : 0;
  }
  me.y = y;
  walk.floor = me.floor;
  const g = me.body.g;
  g.position.x = me.x;
  g.position.z = me.z;
  if (me.act !== 'dance') g.rotation.y = me.yaw;
  me.to = { x: me.x, y, z: me.z, yaw: me.yaw };
  posePlayer(me, dt, t, y, me.moving);
  const fx = Math.sin(walk.yaw), fz = Math.cos(walk.yaw);
  if (pview === 'top') {
    // camera: high above and a bit behind; downstairs the upper floor is lifted off so I stay in sight
    FLOORS[1].visible = me.floor === 1;
    walkOnly.visible = false;
    const tilt = 0.55 + (walk.pitch + 0.5) * 0.45; // drag up / down: steeper or flatter
    const want = new THREE.Vector3(me.x - fx * topDist * tilt, y + topDist, me.z - fz * topDist * tilt);
    if (me.snap) {
      camera.position.copy(want);
      me.snap = false;
    } else camera.position.lerp(want, Math.min(1, dt * 5));
    camera.lookAt(me.x, y + 0.6, me.z);
    showWalker(me, t);
    return;
  }
  FLOORS[1].visible = true;
  walkOnly.visible = true;
  // camera: behind and above me, pulled in when a wall is in the way
  let d = 4.4;
  for (let s = 0.4; s <= d; s += 0.2) {
    if (camBlocked(me.x - fx * s, me.z - fz * s, me.floor)) {
      d = Math.max(0.6, s - 0.35);
      break;
    }
  }
  const lift = Math.min(3.1, Math.max(0.9, 2.1 - walk.pitch * 2.2 + (4.4 - d) * 0.2));
  const want = new THREE.Vector3(me.x - fx * d, y + lift, me.z - fz * d);
  if (me.snap) {
    camera.position.copy(want);
    me.snap = false;
  } else camera.position.lerp(want, Math.min(1, dt * 8));
  camera.lookAt(me.x, y + 1.3, me.z);
  showWalker(me, t);
}
/** Stand "me" up in the office: at sales seat `seat` (just behind the chair), or at the top of the sales room. */
export function startPlayer({ id, name, seat } = {}) {
  if (!scene || typeof id !== 'string') return;
  stopPlayer(false);
  const s = SALES_SEATS.find((x) => x.seat === seat);
  const at = s ? { x: s.p[0], y: U, z: s.p[1] + 0.9 } : { x: NODES.ws[0], y: U, z: NODES.ws[1] };
  const yaw = s ? 0 : Math.PI; // up from a seat: turn round to the room (the camera goes between you and the desk)
  players.get(id) && (dropWalker(players.get(id)), players.delete(id));
  me = Object.assign(newWalker(id, String(name ?? '').slice(0, 24), true, { ...at, yaw }), { ...at, floor: 1, yaw, stick: { x: 0, y: 0 }, snap: true });
  mode = 'player';
  fly = null;
  controls.enabled = false;
  camera.fov = pview === 'top' ? 50 : 60;
  camera.updateProjectionMatrix();
  walkOnly.visible = pview !== 'top';
  Object.assign(walk, { yaw, pitch: 0, floor: 1 });
  setView(view);
}
/** Take "me" out of the office again and go back to looking from above. */
export function stopPlayer(overview = true) {
  if (me) {
    dropWalker(me);
    me = null;
  }
  if (overview && mode === 'player') setMode('overview');
  FLOORS[1].visible = true; // 'top' view downstairs had lifted it off
}
/** 'follow' (behind my back) or 'top' (high above); with no argument just says which. Works before startPlayer too. */
export function playerView(v) {
  if (v !== 'follow' && v !== 'top') return pview;
  if (v !== pview) {
    pview = v;
    walk.pitch = 0;
    if (camera) {
      camera.fov = v === 'top' ? 50 : 60;
      camera.updateProjectionMatrix();
    }
    if (me) me.snap = false; // glide to the new spot
  }
  return pview;
}
/** 'top' view: +1 closer, −1 further (one step); the mouse wheel and a pinch do the same. */
export function playerZoom(dir) {
  topDist = Math.max(TOP_MIN, Math.min(TOP_MAX, topDist * (Number(dir) > 0 ? 0.8 : 1.25)));
}
/** The joystick: x right, y up (away from the camera), each −1…1. */
export function playerStick(x, y) {
  if (!me) return;
  me.stick.x = Math.max(-1, Math.min(1, Number(x) || 0));
  me.stick.y = Math.max(-1, Math.min(1, Number(y) || 0));
}
const r2 = (n) => Math.round(n * 100) / 100;
/** Where I am, to send to the others; null when I'm not walking. */
export function playerState() {
  if (!me) return null;
  return { x: r2(me.x), y: r2(me.y), z: r2(me.z), yaw: r2(me.yaw), moving: me.moving, act: me.act };
}
/** The sales seat I'm standing next to (1–6), or null. */
export function nearSeat() {
  if (!me || me.floor !== 1) return null;
  return SALES_SEATS.find((s) => Math.hypot(me.x - s.p[0], me.z - s.p[1]) < 1.6)?.seat ?? null;
}

// ---------- public API ----------
export function init(container, labels, opts = {}) {
  const { onAgent } = opts;
  if (renderer) dispose();
  remote = !!opts.remote;
  full = !remote || !!opts.full;
  abort = new AbortController();
  const { signal } = abort;
  labelsEl = labels;
  onAgentClick = onAgent ?? onAgentClick;
  onFloor = opts.onFloor ?? onFloor;
  onMedia = opts.onMedia ?? onMedia;
  onRoom = opts.onRoom ?? onRoom;
  onPet = opts.onPet ?? onPet;
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, remote ? 1.5 : 2)); // remote: a small stage on a phone
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0xcfe3f1);
  scene.fog = new THREE.Fog(0xcfe3f1, 70, 170);
  camera = new THREE.PerspectiveCamera(42, 1, 0.1, 400);
  camera.position.set(...ROOMS.overview.pos);

  scene.add(new THREE.HemisphereLight(0xffffff, 0xcdbb9c, 1.05));
  scene.add(new THREE.AmbientLight(0xffffff, 0.2));
  const moon = new THREE.DirectionalLight(0xfff2dc, 1.6); // the sun
  moon.position.set(-20, 45, 25);
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  Object.assign(moon.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 100 });
  moon.shadow.bias = -0.0005;
  scene.add(moon);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(...ROOMS.overview.target);
  controls.enableDamping = true;
  controls.maxPolarAngle = 1.32;
  controls.minDistance = 6;
  controls.maxDistance = 90;

  build();
  setView(2);
  for (const id of Object.keys(AGENT_LOOK)) addAgent(id);
  if (full) for (const d of PETS) addPet(d);

  // click on a person
  const ray = new THREE.Raycaster();
  let down = null;
  const touches = new Map(); // pinch to zoom the 'top' walking view
  let pinch = null;
  renderer.domElement.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY, yaw: walk.yaw, pitch: walk.pitch };
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()];
      pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]), dist: topDist };
      down = null;
    }
  });
  const lift = (e) => {
    touches.delete(e.pointerId);
    if (touches.size < 2) pinch = null;
  };
  renderer.domElement.addEventListener('pointercancel', lift);
  renderer.domElement.addEventListener('pointerup', lift);
  renderer.domElement.addEventListener('wheel', (e) => {
    if (mode !== 'player' || pview !== 'top') return;
    e.preventDefault();
    topDist = Math.max(TOP_MIN, Math.min(TOP_MAX, topDist * Math.exp(e.deltaY * 0.0015)));
  }, { passive: false });
  renderer.domElement.addEventListener('pointermove', (e) => {
    if (touches.has(e.pointerId)) touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (pinch && touches.size === 2) {
      const [a, b] = [...touches.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      if (d > 10) topDist = Math.max(TOP_MIN, Math.min(TOP_MAX, (pinch.dist * pinch.d) / d));
      return;
    }
    if (!inside() || !down || !e.buttons) return;
    walk.yaw = down.yaw - (e.clientX - down.x) * 0.005;
    const lim = mode === 'player' ? 0.5 : 0.9; // following me: don't swing the camera into the floor or ceiling
    walk.pitch = Math.max(-lim, Math.min(lim, down.pitch - (e.clientY - down.y) * 0.004));
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return (down = null);
    down = null;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
    const hit = ray.intersectObjects(Object.values(agents).filter((a) => a.body.g.visible).map((a) => a.body.g), true).find((h) => h.object.userData.agent);
    const pic = ray.intersectObjects(MEDIA.filter((m) => shownFloor(m.userData.media.floor)), false)[0];
    const dog = ray.intersectObjects(pets.filter((q) => q.g.visible).map((q) => q.g), true)[0];
    const best = [hit, pic, dog].filter(Boolean).sort((a, b) => a.distance - b.distance)[0];
    if (!best) return;
    if (best === hit) onAgentClick(hit.object.userData.agent);
    else if (best === dog) onPet(dog.object.userData.pet);
    else onMedia(pic.object.userData.media.type, pic.object.userData.media.url);
  });
  addEventListener('keydown', (e) => {
    if (!inside() || e.target.closest?.('input,textarea')) return;
    walk.keys.add(e.key.toLowerCase());
    if (e.key.startsWith('Arrow')) e.preventDefault();
  }, { signal });
  addEventListener('keyup', (e) => walk.keys.delete(e.key.toLowerCase()), { signal });
  addEventListener('blur', () => walk.keys.clear(), { signal });

  const resize = () => {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return; // hidden for now: keep the last size (a 0 × 0 view would break the camera)
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const zoom = Math.max(1, 1.5 / camera.aspect); // portrait / narrow: step back so the whole office fits
    ROOMS.overview.pos = [22 * zoom, 25 * zoom + U, 54 * zoom];
    ROOMS.up.pos = [24 * zoom, 30 * zoom + U, 36 * zoom];
    ROOMS.down.pos = [24 * zoom, 30 * zoom, 36 * zoom];
  };
  resizeObs = new ResizeObserver(resize);
  resizeObs.observe(container);
  resize();
  camera.position.set(...ROOMS.overview.pos);
  if (remote) drawIdleScreen();

  clock = new THREE.Clock();
  renderer.setAnimationLoop(loop);
}

function loop() {
  const dt = Math.min(clock.getDelta(), 0.1), t = clock.elapsedTime;
  elapsed = t;
  for (const a of Object.values(agents)) {
    brain(a, dt);
    animate(a, dt, t);
    act(a, dt, t);
    if (a.hero) heroView(a, t, dt);
  }
  for (const p of pets) {
    petBrain(p, dt);
    petAnimate(p, dt, t);
  }
  stepPuffs(dt);
  stepScreens(t, dt);
  if (mode === 'walk') walkStep(dt);
  else if (mode === 'player') {
    if (me) playerStep(dt, t);
  } else if (viewHeld.size) {
    fly = null;
    viewStep(dt);
    controls.update();
  } else if (fly) {
    fly.k = Math.min(1, fly.k + dt / 1.1);
    const e = 1 - Math.pow(1 - fly.k, 3);
    camera.position.lerpVectors(fly.fromPos, fly.toPos, e);
    controls.target.lerpVectors(fly.fromTarget, fly.toTarget, e);
    if (fly.k >= 1) fly = null;
    controls.update();
  } else controls.update();

  for (const a of Object.values(agents)) {
    const shown = shownFloor(floorOf(a.body.g.position.y));
    a.body.g.visible = shown && (a.hero || (a.pose?.alpha ?? 1) > 0.02);
    if (!shown) {
      a.el.style.display = 'none';
      continue;
    }
    const head = a.body.g.position.clone();
    head.y += a.hero ? HERO_H + 0.25 : 2.35;
    place(a.el, head, inside() ? 22 : 1000);
    a.el.dataset.state = a.state;
    const speaking = a.bubble && a.bubble.until > t;
    const line = speaking ? '💬 ' + a.bubble.text : a.say;
    const max = speaking ? 70 : 34;
    a.el.classList.toggle('speaking', !!speaking);
    a.el.querySelector('span').textContent = line.length > max ? line.slice(0, max - 1) + '…' : line;
  }
  for (const hm of humans.values()) {
    const shown = shownFloor(1);
    hm.body.g.visible = shown;
    if (!shown) {
      hm.el.style.display = 'none';
      continue;
    }
    if (!reduceMotion) {
      hm.body.armL.rotation.x = -1.1 + Math.sin(t * 20 + hm.phase) * 0.06;
      hm.body.armR.rotation.x = -1.1 + Math.sin(t * 20 + hm.phase + 1.6) * 0.06;
    }
    const head = hm.body.g.position.clone();
    head.y += 2.35;
    place(hm.el, head, inside() ? 22 : 1000);
  }
  for (const r of roomLabels) {
    if (inside() || !(view === 2 ? r.floor === 1 || r.key === 'terrace' : r.floor === view)) r.el.style.display = 'none';
    else place(r.el, r.pos, 1000);
  }
  for (const p of pets) {
    const shown = shownFloor(floorOf(p.g.position.y));
    p.g.visible = shown;
    if (!shown) p.el.style.display = 'none';
    else place(p.el, new THREE.Vector3(p.g.position.x, p.g.position.y + p.top + 0.15, p.g.position.z), inside() ? 15 : 1000);
  }
  stepOthers(dt, t);
  if (me && mode !== 'player') showWalker(me, t);
  const nowFloor = inside() ? walk.floor : view;
  if (nowFloor !== toldFloor) onFloor((toldFloor = nowFloor));
  renderer.render(scene, camera);
}

// go and talk it over in the meeting room
function goTalk(a) {
  const busy = taken();
  const seat = ['talk:0', 'talk:1', 'talk:2', 'talk:3'].find((k) => !busy.has(k) || a.spot === k);
  if (!seat) return;
  goTo(a, seat);
  a.nextWander = 35;
}
let lastChat = null; // id of the newest chat message already shown
let elapsed = 0;
function hearChat(chat = []) {
  const newest = chat.at(-1)?.id ?? '';
  if (lastChat === null) return void (lastChat = newest); // first load: don't replay old messages
  if (newest === lastChat) return;
  const i = chat.findIndex((m) => m.id === lastChat);
  lastChat = newest;
  for (const m of chat.slice(i + 1)) {
    const a = agents[m.from];
    if (!a) continue;
    a.bubble = { text: (m.to ? `@${m.to === 'owner' ? '老板' : label(m.to)} ` : '') + m.text, until: elapsed + 20 };
    // the speaker and whoever they addressed meet in the meeting room (unless busy at their desk)
    for (const who of [a, agents[m.to]]) if (who && who.state !== 'working' && who.state !== 'error') goTalk(who);
  }
}

export function update(state) {
  for (const [id, a] of Object.entries(agents)) {
    const raw = state.agents?.[id];
    const st = typeof raw === 'string' ? { state: raw } : raw ?? {}; // the RALLY room sends just the state
    const next = ['working', 'done', 'error', 'idle'].includes(st.state) ? st.state : 'idle';
    const finished = next !== a.state && (next === 'done' || next === 'idle');
    a.state = next;
    a.task = st.task ?? '';
    if (finished) {
      // just posted in the chat while working → go discuss it; otherwise leave the desk for a break
      if (a.bubble && a.bubble.until > elapsed) goTalk(a);
      else a.nextWander = 0.5;
    }
  }
  hearChat(state.chat);
  if (state.totals) drawScreen(state); // the office server's state; the RALLY room has no sales totals
}

export function focusRoom(key) {
  if (mode === 'player') stopPlayer();
  if (mode === 'walk') setMode('overview');
  const r = ROOMS[key] ?? ROOMS.overview;
  setView(r.floor ?? 1);
  const pos = new THREE.Vector3(...r.pos);
  // a phone-sized stage (RALLY): step back so the whole room fits the narrow view
  if (remote && r.floor !== 2) pos.sub(new THREE.Vector3(...r.target)).multiplyScalar(Math.max(1, 1.45 / camera.aspect)).add(new THREE.Vector3(...r.target));
  fly = {
    k: 0,
    fromPos: camera.position.clone(),
    fromTarget: controls.target.clone(),
    toPos: pos,
    toTarget: new THREE.Vector3(...r.target),
  };
}

/** Call idle agents to these spots for a while. Returns the names that came (working agents keep working). */
export function gather(spots, { secs = 45, say } = {}) {
  const free = Object.values(agents).filter((a) => a.state !== 'working' && a.state !== 'error');
  const came = [];
  spots.forEach((spot, i) => {
    const a = free[i];
    if (!a || !SPOTS[spot]) return;
    for (const b of Object.values(agents)) if (b !== a && b.spot === spot && !b.called) b.nextWander = 0;
    a.called = { spot, left: secs, say };
    a.nextWander = secs;
    came.push(label(a.id));
  });
  return came;
}

/** Pets for the page: id + name. */
export const petList = () => PETS.map((d) => ({ id: d.id, name: d.name, kind: d.kind }));
/** Hunger / mood from the server: hungry or sad pets show it next to their name. */
export function setPetStats(stats) {
  for (const p of pets) {
    const st = stats?.[p.def.id];
    if (!st) continue;
    p.el.textContent = p.def.name + (st.full < 25 ? ' 🍖' : '') + (st.mood < 25 ? ' 💔' : '');
    p.el.classList.toggle('need', st.full < 25 || st.mood < 25);
  }
}
/** What happens in the office when the owner pets, feeds or plays with a pet. */
export function petAction(id, act) {
  const p = pets.find((q) => q.def.id === id);
  if (!p) return;
  p.with = null;
  if (act === 'feed') {
    const bowl = PET_PLACES.find((x) => x.act === 'eat');
    petGo(p, bowl.node, bowl.p);
    p.next = 'eat';
    p.mode = 'walk';
    p.timer = 14;
    puff(new THREE.Vector3(p.g.position.x, p.g.position.y + p.top, p.g.position.z), '🍖', { size: 0.3, vy: 0.35 });
  } else {
    p.path = [];
    p.mode = act === 'play' ? 'play' : 'beg';
    p.timer = act === 'play' ? 7 : 8;
    if (act === 'pet') p.petted = 4;
  }
}
/** Fly the camera to a pet. */
export function focusPet(id) {
  const p = pets.find((q) => q.def.id === id);
  if (!p || inside()) return;
  const q = p.g.position, f = floorOf(q.y), y0 = f ? U : 0;
  setView(f);
  fly = { k: 0, fromPos: camera.position.clone(), fromTarget: controls.target.clone(), toPos: new THREE.Vector3(q.x + 3, y0 + 4.5, q.z + 4.5), toTarget: new THREE.Vector3(q.x, y0 + 0.4, q.z) };
}

export function focusAgent(id) {
  const a = agents[id];
  if (!a || inside()) return;
  const p = a.body.g.position, f = floorOf(p.y), y0 = f ? U : 0;
  setView(f);
  fly = {
    k: 0,
    fromPos: camera.position.clone(),
    fromTarget: controls.target.clone(),
    toPos: new THREE.Vector3(p.x + 4, y0 + 7, p.z + 7),
    toTarget: new THREE.Vector3(p.x, y0 + 0.8, p.z),
  };
}

export function setMode(m) {
  if (m === mode) return;
  mode = m;
  fly = null;
  walkOnly.visible = m === 'walk';
  if (m === 'walk') {
    controls.enabled = false;
    camera.fov = 70;
    camera.position.set(7.5, 1.62, 12.6);
    walk.yaw = Math.PI;
    walk.pitch = 0;
    walk.floor = 0;
    setView(view);
  } else {
    controls.enabled = true;
    camera.fov = 42;
    camera.position.set(...ROOMS.overview.pos);
    controls.target.set(...ROOMS.overview.target);
    setView(2);
    walk.keys.clear();
    walk.pad.clear();
    viewHeld.clear();
  }
  camera.updateProjectionMatrix();
}

// Go upstairs (1) or downstairs (0): from above, look at that floor; walking inside, step off the stairs there.
export function setFloor(f) {
  if (mode !== 'walk') return focusRoom(f === 2 ? 'overview' : f ? 'up' : 'down');
  if (f === 2) return;
  walk.floor = f;
  if (f) camera.position.set(17.3, U + 1.62, 3.2); // top of the stairs, facing the work floor
  else camera.position.set(15.5, 1.62, 13);
  walk.yaw = Math.PI;
  walk.pitch = 0;
}

export const pad = (dir, on) => (on ? walk.pad.add(dir) : walk.pad.delete(dir));

// Arrow buttons for looking around from above (phone-friendly): ↑↓←→ slide the view, ↶↷ turn around, ＋－ zoom.
const viewHeld = new Set();
export const viewPad = (dir, on) => (on ? viewHeld.add(dir) : viewHeld.delete(dir));
export const resetView = () => focusRoom({ 2: 'overview', 1: 'up', 0: 'down' }[view] ?? 'overview');
const _fw = new THREE.Vector3(), _rt = new THREE.Vector3(), _off = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);
function viewStep(dt) {
  const tgt = controls.target;
  _off.subVectors(camera.position, tgt);
  const dist = _off.length();
  _fw.set(-_off.x, 0, -_off.z).normalize();
  _rt.crossVectors(_fw, _up).normalize();
  const sp = Math.max(4, dist * 0.55) * dt;
  const mv = new THREE.Vector3();
  if (viewHeld.has('up')) mv.addScaledVector(_fw, sp);
  if (viewHeld.has('down')) mv.addScaledVector(_fw, -sp);
  if (viewHeld.has('right')) mv.addScaledVector(_rt, sp);
  if (viewHeld.has('left')) mv.addScaledVector(_rt, -sp);
  if (mv.lengthSq()) {
    const nx = THREE.MathUtils.clamp(tgt.x + mv.x, -45, 45), nz = THREE.MathUtils.clamp(tgt.z + mv.z, -35, 45);
    mv.set(nx - tgt.x, 0, nz - tgt.z);
    tgt.add(mv);
    camera.position.add(mv);
  }
  const turn = (viewHeld.has('rotL') ? 1 : 0) - (viewHeld.has('rotR') ? 1 : 0);
  if (turn) _off.applyAxisAngle(_up, turn * 1.3 * dt);
  const zoom = (viewHeld.has('in') ? 1 : 0) - (viewHeld.has('out') ? 1 : 0);
  if (zoom) _off.setLength(THREE.MathUtils.clamp(dist * Math.exp(-zoom * 1.3 * dt), controls.minDistance, controls.maxDistance));
  if (turn || zoom) camera.position.copy(tgt).add(_off);
}

/** Stop the scene and free it: the render loop, the canvas, GPU memory, window listeners and the labels. Another
 *  init() may follow (the RALLY app mounts and unmounts the stage). */
export function dispose() {
  if (!renderer) return;
  renderer.setAnimationLoop(null);
  abort?.abort();
  resizeObs?.disconnect();
  abort = resizeObs = null;
  controls.dispose();
  for (const seat of [...humans.keys()]) dropHuman(seat);
  for (const w of players.values()) dropWalker(w);
  players.clear();
  dropWalker(me);
  me = null;
  for (const a of Object.values(agents)) a.el.remove();
  for (const id of Object.keys(agents)) delete agents[id];
  for (const x of [...pets, ...roomLabels]) x.el.remove();
  scene.traverse((o) => {
    o.geometry?.dispose();
    for (const m of [o.material ?? []].flat()) {
      m.map?.dispose();
      m.dispose();
    }
  });
  for (const g of [walkOnly, ...FLOORS]) g.clear();
  scene.clear();
  for (const arr of [colliders, MEDIA, roomLabels, pets, puffs, LIGHTS[0], LIGHTS[1]]) arr.length = 0;
  for (const k of Object.keys(FX)) delete FX[k];
  Object.assign(FX, { tv: null, tvNext: 0, arcade: [], arcadeAt: [] });
  renderer.dispose();
  renderer.domElement.remove();
  renderer = scene = camera = controls = clock = labelsEl = screenCtx = screenTex = null;
  mode = 'overview';
  view = 2;
  fly = toldFloor = lastChat = null;
  elapsed = 0;
  root = null;
  curFloor = 0;
  Object.assign(walk, { yaw: Math.PI, pitch: 0, floor: 0 });
  walk.keys.clear();
  walk.pad.clear();
  viewHeld.clear();
  walkOnly.visible = false;
  remote = false;
  full = true;
}
