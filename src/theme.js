// Themes: every colour the game draws, in one place. The board (canvas) reads the current
// palette from T; the page (CSS) gets the same palette as custom properties: --name for the
// colour and --name-rgb ("r g b") for translucent uses, e.g. rgb(var(--accent-rgb) / 0.2).
// Adding a theme = adding a palette below with the same keys.

const NIGHT = {
  label: "Night",
  // page
  bg: "#0d1117",
  panel: "rgba(22, 27, 34, 0.88)",
  toastBase: "transparent", // under the tinted toasts (light themes need a solid one)
  border: "#30363d",
  dock: "#171c24",
  text: "#e6edf3",
  muted: "#8b949e",
  accent: "#38bdf8",
  accentSoft: "#7dd3fc",
  onAccent: "#0d1117", // text on an accent-coloured button
  danger: "#f85149",
  badText: "#ffa198",
  good: "#3fb950",
  goodText: "#7ee787",
  warn: "#d29922",
  warnText: "#e3b341",
  gold: "#ffd75a",
  ping: "#f2cc60",
  surface1: "#161b22",
  surface2: "#21262d",
  surface3: "#30363d",
  surface4: "#484f58",
  scrim: "#0d1117", // behind modals
  shadow: "#000000",
  // board
  halo: "#0d1117", // outline behind text drawn on the board
  ink: "#ffffff", // strongest contrast with the board (selection, faint grid)
  highlight: "#58a6ff", // hovered cell
  select: "#a5d6ff", // selected town and its roads
  echo: "#dfe8ff", // an echo that stirs: pale moonlight glow
  echoInk: "#eef3ff", // its ☾ and ring
  lair: "#ff7b72",
  exploded: "#da3633",
  openBase: "#161b22",
  densityTint: ["#21262d", "#2c2650", "#4a1f35"], // closed cells, origin density -> 30%
  pockets: ["#58a6ff", "#3fb950", "#bc8cff", "#ffa657", "#39c5cf", "#f778ba"],
  numbers: { 1: "#58a6ff", 2: "#3fb950", 3: "#f85149", 4: "#bc8cff", 5: "#ffa657", 6: "#39c5cf", 7: "#f778ba", 8: "#8b949e" },
  road: "#e3b341",
  owner: { player: "#2ea043", enemy: "#d29922", neutral: "#8b949e" },
  mapCell: "#30363d",
  mapOpen: "#58a6ff"
};

const DESERT = {
  label: "Desert",
  bg: "#e6d8bd",
  panel: "rgba(247, 240, 225, 0.94)",
  toastBase: "rgba(247, 240, 225, 0.94)",
  border: "#c6b08a",
  dock: "#efe3c9",
  text: "#3a2c1e",
  muted: "#7d6b55",
  accent: "#0f7a72",
  accentSoft: "#1f8f84",
  onAccent: "#fbf6ec",
  danger: "#b42318",
  badText: "#a3261b",
  good: "#2f7d32",
  goodText: "#2b6e2e",
  warn: "#b7791f",
  warnText: "#93600f",
  gold: "#b8860b",
  ping: "#9a6b0c",
  surface1: "#f6eedc",
  surface2: "#ecdfc4",
  surface3: "#dccaa6",
  surface4: "#bfa983",
  scrim: "#3a2c1e",
  shadow: "#5a4126",
  halo: "#f7f0e1",
  ink: "#2a1d10",
  highlight: "#2563a8",
  select: "#1f5f9e",
  echo: "#ffffff", // an echo that stirs: pale moonlight glow
  echoInk: "#474b8f", // its ☾ and ring
  lair: "#b42318",
  exploded: "#c0392b",
  openBase: "#f2e8d2",
  densityTint: ["#d6c09a", "#c3a479", "#9e7c5a"], // beige -> taupe as the sand deepens
  pockets: ["#2563a8", "#2f7d32", "#7b4fa8", "#c06a1d", "#0f7a72", "#b0457b"],
  numbers: { 1: "#1d5fa8", 2: "#2f7d32", 3: "#b42318", 4: "#6b3fa0", 5: "#a85a00", 6: "#0f7a72", 7: "#a0306a", 8: "#4a4038" },
  road: "#8a5a2b",
  owner: { player: "#2f7d32", enemy: "#c47f12", neutral: "#8a7a66" },
  mapCell: "#d6c09a",
  mapOpen: "#2563a8"
};

const STORM = {
  label: "Storm",
  bg: "#353b43",
  panel: "rgba(52, 58, 66, 0.92)",
  toastBase: "transparent",
  border: "#69717b",
  dock: "#40464f",
  text: "#f1f3f5",
  muted: "#b0b8c1",
  accent: "#7cc4ff",
  accentSoft: "#a9d8ff",
  onAccent: "#1b1f24",
  danger: "#ff6b6b",
  badText: "#ffb3ad",
  good: "#5ccf6a",
  goodText: "#9be8a4",
  warn: "#e0a83a",
  warnText: "#f2c46b",
  gold: "#ffd75a",
  ping: "#f2cc60",
  surface1: "#3d434b",
  surface2: "#474e57",
  surface3: "#59606a",
  surface4: "#6c737c",
  scrim: "#15181c",
  shadow: "#000000",
  halo: "#262b31",
  ink: "#ffffff",
  highlight: "#8cc8ff",
  select: "#c4e2ff",
  echo: "#e8efff", // an echo that stirs: pale moonlight glow
  echoInk: "#f6f8ff", // its ☾ and ring
  lair: "#ff8a80",
  exploded: "#e5484d",
  openBase: "#434951",
  densityTint: ["#68707a", "#5b6170", "#4b4e63"], // grey clouds darkening as the storm thickens
  pockets: ["#8cc8ff", "#7ee787", "#d2b3ff", "#ffc078", "#7fe3ea", "#ff9ccf"],
  numbers: { 1: "#9ccfff", 2: "#8ee89a", 3: "#ff8f86", 4: "#d7bcff", 5: "#ffc47f", 6: "#86e6ec", 7: "#ffa3d3", 8: "#dde1e5" },
  road: "#f2c46b",
  owner: { player: "#46b95a", enemy: "#e0a83a", neutral: "#a3abb4" },
  mapCell: "#5b6270",
  mapOpen: "#8cc8ff"
};

export const THEMES = { night: NIGHT, desert: DESERT, storm: STORM };
export const THEME_NAMES = Object.keys(THEMES);

/** The current palette. Read it at draw time; T.version changes on every switch. */
export const T = { name: "night", version: 0, ...NIGHT };

const hexRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const rgbaCache = new Map();

/** "rgba(r, g, b, a)" for a palette colour, e.g. rgba("halo", 0.9). */
export function rgba(key, a) {
  const id = `${T.version}|${key}|${a}`;
  let v = rgbaCache.get(id);
  if (v === undefined) {
    if (rgbaCache.size > 4000) rgbaCache.clear();
    v = `rgba(${hexRgb(T[key]).join(", ")}, ${a})`;
    rgbaCache.set(id, v);
  }
  return v;
}

const kebab = (k) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

/** Switch theme: the board picks it up on the next frame, the page at once. */
export function setTheme(name) {
  const p = THEMES[name] || NIGHT;
  Object.assign(T, p, { name: THEMES[name] ? name : "night", version: T.version + 1 });
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  for (const [k, v] of Object.entries(p)) {
    if (typeof v !== "string" || k === "label") continue;
    root.style.setProperty(`--${kebab(k)}`, v);
    if (v.startsWith("#")) root.style.setProperty(`--${kebab(k)}-rgb`, hexRgb(v).join(" "));
  }
  root.dataset.theme = T.name;
  root.style.colorScheme = name === "desert" ? "light" : "dark";
}
