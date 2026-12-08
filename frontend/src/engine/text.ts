// Ported from CausewaybayGolang/typescript/src/engine/text.ts (which in turn
// carries it over from that project's love2d Lua). Kept close to the original
// so a fix made there can still be read across; Causewaybay Hacker changes are
// marked where they occur.
/**
 * Type, measured and wrapped the way LÖVE does it.
 *
 * `love2d/src/assets.lua` builds twelve fonts across two families and rebuilds
 * them whenever the virtual canvas changes size. The same twelve are here at
 * the same sizes, so a panel measured against `font:getHeight()` in the Lua
 * comes out the same height in the browser.
 *
 * Two things the desktop build gets for free have to be done by hand:
 *
 *   - **Measuring is expensive.** `measureText` is a layout call and the game
 *     asks for the same handful of labels sixty times a second. Widths are
 *     cached on (font, string) and the cache is dropped when the fonts are
 *     rebuilt at a new scale.
 *   - **CJK does not wrap on spaces.** LÖVE breaks anywhere inside a run of
 *     ideographs; a canvas does not wrap at all, so the line breaker below
 *     treats every CJK character as a word of its own. Without it a Cantonese
 *     sentence is one very wide line.
 */

/**
 * Press Start 2P for the chrome, VT323 for body text — and behind both, a CJK
 * face, because neither of the two has a single Korean, Japanese or Chinese
 * glyph in it. Their `cmap` tables were read rather than assumed: Czech and
 * the rest of Latin are covered by both, in upper and lower case, diacritics
 * included; Hangul, kana and Han are covered by neither.
 *
 * There are two layers of fallback and the order is the whole design:
 *
 *   1. **Noto Sans CJK**, when it has been loaded for the active language
 *      (`setCjkFamily`, driven by `i18n/`). It is the subset the sibling LÖVE
 *      client ships, so both clients draw the same shapes, and it is fetched
 *      only when a language that needs it is chosen — never for English or
 *      Czech, which the two pixel faces already cover.
 *
 *      It is a vector face in a pixel-art game, and `image-rendering:
 *      pixelated` does not apply to canvas text, so there is no way to make it
 *      *be* a pixel font. The choice made here is to let it be smooth and to
 *      make it **bigger** instead (`CJK_FLOOR` below): a legible anti-aliased
 *      Hangul beside crisp pixel Latin reads as two typefaces, which is what
 *      it is, while a mangled 7-pixel Hangul reads as a broken game.
 *   2. **The system CJK stack**, which is what was here before and is still
 *      the floor. It works offline, costs nothing, and renders a smooth,
 *      anti-aliased, entirely wrong-looking Korean next to crisp pixel Latin.
 *      That is a far better failure than a row of tofu boxes, which is what a
 *      machine with no CJK system font shows instead.
 */
const CJK =
  '"Noto Sans CJK KR","Noto Sans CJK SC","Noto Sans KR","Noto Sans SC","Hiragino Sans",' +
  '"Yu Gothic","Microsoft YaHei","Malgun Gothic",sans-serif';

/** The pixel CJK family for the active language, or "" for none. */
let cjk = "";

/**
 * Name the CJK pixel family that is now resident, or clear it.
 *
 * Called by `i18n/` after the font has actually finished loading, never
 * before: a family named in a stack it cannot supply is a frame measured
 * against the fallback and then re-laid-out when it lands, which is the jump
 * `boot.ts` already goes out of its way to avoid for the two Latin faces.
 *
 * It drops every cached measurement, because every one of them was taken
 * against a different stack.
 */
export function setCjkFamily(family: string): void {
  if (family === cjk) return;
  cjk = family;
  remeasure();
}

export function cjkFamily(): string {
  return cjk;
}

const back = () => (cjk ? `"${cjk}",${CJK}` : CJK);
/**
 * Each pixel face backs the other, and that is not tidiness.
 *
 * `\u2605`, `\u2190` and `\u2192` are in Press Start 2P and **not** in VT323 —
 * they are the stars on the lands panel and the arrows that start every footer
 * hint. The moment the small chrome face moved from one to the other, every
 * one of them would have dropped through to whatever the system had, or to
 * nothing. Naming both faces in both stacks costs one word each and keeps a
 * missing glyph inside the game's own two typefaces before it reaches the
 * CJK face or the machine's.
 */
const PIXEL = () => `${lead()}"PressStart2P","VT323",ui-monospace,monospace,${back()}`;
const BODY = () => `${lead()}"VT323","PressStart2P",ui-monospace,monospace,${back()}`;

/**
 * The faces the whole interface can be set in, in the order F8 and the map's
 * FONT chip cycle them. `game` is Press Start 2P over VT323 and stays the
 * default. The others are one face for every role, and each is put at the
 * **front** of both stacks, so the two game faces still stand behind it for
 * a glyph it lacks — and NeoDunggeunmo and Galmuri, which carry Hangul, draw
 * Korean themselves before the CJK face is asked.
 *
 * The multipliers were measured, not guessed (cap height and advance of each
 * face at 100px in Chromium). Press Start 2P is a square face — cap height and
 * advance both a full em — so a face swapped into its roles is set larger to
 * keep a label's height, and ends up narrower; VT323 is a tall narrow one, so
 * a face swapped into the body roles is matched on cap height.
 */
export const UI_FACES = [
  "game",
  "dos",
  "dunggeunmo",
  "galmuri",
  "comic",
  "unifont",
  "nunito",
  "atkinson",
  "dmsans",
  "geist",
  "plexsans",
  "instrument",
  "grotesk",
  "lora",
  "fraunces",
  "newsreader",
] as const;
export type UiFace = (typeof UI_FACES)[number];

interface UiFaceSpec {
  /** The family put in front of both stacks, or null for the game's own pair. */
  family: string | null;
  /** Against Press Start 2P, for the chrome roles. */
  pixel: number;
  /** Against VT323, for the body roles. */
  body: number;
}

const UI_FACE_SPEC: Record<UiFace, UiFaceSpec> = {
  game: { family: null, pixel: 1, body: 1 },
  // IBM VGA 8x16: cap 0.625 em, advance 0.5 em.
  dos: { family: "DOSVGA", pixel: 1.25, body: 0.9 },
  // Neo둥근모: the same 8x16 cell, and Hangul in it.
  dunggeunmo: { family: "NeoDunggeunmo", pixel: 1.25, body: 0.9 },
  // Galmuri11: cap 0.917 em on a 12-pixel grid, proportional Latin. Set a
  // little over its cap-height match: its strokes are one pixel, and at the
  // matched size a brief in it read smaller than the same brief in VT323.
  galmuri: { family: "Galmuri11", pixel: 1, body: 0.75 },
  // Comic Mono: cap 0.715 em, advance 0.545 em.
  comic: { family: "ComicMono", pixel: 1.2, body: 0.78 },
  // The faces below came over from FruitNation Messenger. Each is matched
  // on cap height to VT323 for `body` (0.56 / cap) and set at the same
  // multiple of its cap as Comic Mono for `pixel` (0.86 / cap): the outline
  // faces are proportional, so a label in one ends up narrower, not taller.
  // GNU Unifont: the 8x16 cell of DOS VGA, and every script in it.
  unifont: { family: "Unifont", pixel: 1.25, body: 0.9 },
  // Nunito Sans: cap 0.705 em, advance 0.553 em.
  nunito: { family: "NunitoSans", pixel: 1.22, body: 0.79 },
  // Atkinson Hyperlegible Next: cap 0.668 em, advance 0.55 em.
  atkinson: { family: "AtkinsonNext", pixel: 1.29, body: 0.84 },
  // DM Sans: cap 0.70 em, advance 0.578 em.
  dmsans: { family: "DMSans", pixel: 1.23, body: 0.8 },
  // Geist: cap 0.71 em, advance 0.581 em.
  geist: { family: "Geist", pixel: 1.21, body: 0.79 },
  // IBM Plex Sans: cap 0.698 em, advance 0.568 em.
  plexsans: { family: "PlexSans", pixel: 1.23, body: 0.8 },
  // Instrument Sans: cap 0.72 em, advance 0.599 em.
  instrument: { family: "InstrumentSans", pixel: 1.19, body: 0.78 },
  // Space Grotesk: cap 0.70 em, advance 0.612 em.
  grotesk: { family: "SpaceGrotesk", pixel: 1.23, body: 0.8 },
  // Lora, a serif: cap 0.70 em, advance 0.607 em.
  lora: { family: "Lora", pixel: 1.23, body: 0.8 },
  // Fraunces, a soft serif: cap 0.70 em, advance 0.686 em.
  fraunces: { family: "Fraunces", pixel: 1.23, body: 0.8 },
  // Newsreader, a text serif: cap 0.67 em, advance 0.573 em.
  newsreader: { family: "Newsreader", pixel: 1.28, body: 0.84 },
};

/** What each is called on the chip and in the toast. Its own name. */
export const UI_FACE_NAME: Record<UiFace, string> = {
  game: "ARCADE",
  dos: "DOS",
  dunggeunmo: "DUNGGEUNMO",
  galmuri: "GALMURI",
  comic: "COMIC",
  unifont: "UNIFONT",
  nunito: "NUNITO",
  atkinson: "ATKINSON",
  dmsans: "DM SANS",
  geist: "GEIST",
  plexsans: "PLEX SANS",
  instrument: "INSTRUMENT",
  grotesk: "GROTESK",
  lora: "LORA",
  fraunces: "FRAUNCES",
  newsreader: "NEWSREADER",
};

export const UI_FACE_KEY = "ui.face";
let uiFace: UiFace = "game";
const lead = () => {
  const fam = UI_FACE_SPEC[uiFace].family;
  return fam ? `"${fam}",` : "";
};

/**
 * The downloadable faces that are not in `style.css`, by family. Fetched on
 * first use and never before: Galmuri is half a megabyte of Hangul, and a
 * player who never picks it should never pay for it.
 */
interface FaceSubset {
  file: string;
  /** A variable face's weight range, as `@font-face` would say it. */
  weight?: string;
  /** The code points this file covers, so only the subset a page uses is fetched. */
  range?: string;
}

/**
 * One file, or the Latin and Latin Extended subsets of a Google Fonts build
 * (Czech is in Latin Extended), each added under the same family.
 */
const FACE_FILES: Record<string, string | FaceSubset[]> = {
  DOSVGA: "/fonts/IBM-VGA-8x16.woff",
  NeoDunggeunmo: "/fonts/neodgm.woff2",
  NeoDunggeunmoCode: "/fonts/neodgm_code.woff2",
  Galmuri11: "/fonts/Galmuri11.woff2",
  GalmuriMono11: "/fonts/GalmuriMono11.woff2",
  ComicMono: "/fonts/ComicMono.ttf",
  AppleIIPR3: "/fonts/PRNumber3.ttf",
  MSX1Code: "/fonts/MSX1-Code.woff2",
  TopazUnicode: "/fonts/TopazUnicode.woff2",
  VictorMono: "/fonts/VictorMono-Regular.woff2",
  VictorMonoScript: "/fonts/VictorMono-Italic.woff2",
  FantasqueSansMono: "/fonts/FantasqueSansMono-Regular.woff2",
  MonaspaceRadon: "/fonts/MonaspaceRadon-Regular.woff2",
  PlexMono: [
    {
      file: "/fonts/ibm-plex-mono-400-latin.woff2",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/ibm-plex-mono-400-latin-ext.woff2",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  Unifont: "/fonts/unifont.woff2",
  // The Latin cut only (Basic Latin to Latin Extended-A, so Czech is in it):
  // code is ASCII, and the game's own faces stand behind it for the rest.
  OpenMono: "/fonts/OpenMono-Regular-Latin.woff2",
  NunitoSans: [
    {
      file: "/fonts/NunitoSans-Latin.woff2",
      weight: "200 1000",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
  ],
  AtkinsonNext: [
    {
      file: "/fonts/atkinson-hyperlegible-next-latin.woff2",
      weight: "400 700",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/atkinson-hyperlegible-next-latin-ext.woff2",
      weight: "400 700",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  DMSans: [
    {
      file: "/fonts/dm-sans-latin.woff2",
      weight: "100 1000",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/dm-sans-latin-ext.woff2",
      weight: "100 1000",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  Geist: [
    {
      file: "/fonts/geist-latin.woff2",
      weight: "100 900",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/geist-latin-ext.woff2",
      weight: "100 900",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  PlexSans: [
    {
      file: "/fonts/ibm-plex-sans-latin.woff2",
      weight: "100 700",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/ibm-plex-sans-latin-ext.woff2",
      weight: "100 700",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  InstrumentSans: [
    {
      file: "/fonts/instrument-sans-latin.woff2",
      weight: "400 700",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/instrument-sans-latin-ext.woff2",
      weight: "400 700",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  SpaceGrotesk: [
    {
      file: "/fonts/space-grotesk-var-latin.woff2",
      weight: "300 700",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/space-grotesk-var-latin-ext.woff2",
      weight: "300 700",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  Lora: [
    {
      file: "/fonts/lora-latin.woff2",
      weight: "400 700",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/lora-latin-ext.woff2",
      weight: "400 700",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  Fraunces: [
    {
      file: "/fonts/fraunces-latin.woff2",
      weight: "100 900",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/fraunces-latin-ext.woff2",
      weight: "100 900",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
  Newsreader: [
    {
      file: "/fonts/newsreader-var-latin.woff2",
      weight: "200 800",
      range: "U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD",
    },
    {
      file: "/fonts/newsreader-var-latin-ext.woff2",
      weight: "200 800",
      range: "U+0100-02BA, U+02BD-02C5, U+02C7-02CC, U+02CE-02D7, U+02DD-02FF, U+0304, U+0308, U+0329, U+1D00-1DBF, U+1E00-1E9F, U+1EF2-1EFF, U+2020, U+20A0-20AB, U+20AD-20C0, U+2113, U+2C60-2C7F, U+A720-A7FF",
    },
  ],
};
const faceLoads = new Map<string, Promise<boolean>>();
/** How long a face may take to download before it counts as not coming. */
const FACE_LOAD_LIMIT_MS = 6000;

/**
 * One font file as a `FontFace`, its bytes fetched by `fetch` and parsed from
 * memory — **not** `new FontFace(family, "url(...)")`.
 *
 * On an iPad, opened from the home screen, WebKit's own font loader never
 * answers a `url()` source: `load()` neither resolves nor rejects, in the
 * same app where Safari's tab loads it at once. Every face then waited out
 * its time limit and was switched to without ever being added, so the face
 * button took six seconds and changed nothing. `fetch` is the request every
 * other byte of the game rides in on, and a face built from an
 * `ArrayBuffer` has nothing left to download.
 *
 * Resolves null rather than throwing — a missing face is cosmetic — and gives
 * up after `limitMs`, so nothing that waits on it waits for ever.
 */
export async function faceFromFile(
  family: string,
  file: string,
  descriptors: FontFaceDescriptors = {},
  limitMs = FACE_LOAD_LIMIT_MS,
): Promise<FontFace | null> {
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) {
    return null;
  }
  const ctl = typeof AbortController === "undefined" ? null : new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<null>((r) => {
    timer = setTimeout(() => {
      ctl?.abort();
      r(null);
    }, limitMs);
  });
  const work = (async (): Promise<FontFace | null> => {
    try {
      const res = await fetch(file, ctl ? { signal: ctl.signal } : undefined);
      if (!res.ok) return null;
      const face = new FontFace(family, await res.arrayBuffer(), descriptors);
      await face.load();
      return face;
    } catch {
      return null;
    }
  })();
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch one family and add it to the document, once. Resolves false rather
 * than throwing: a face that will not download is a cosmetic failure, and the
 * stack behind it still draws every word.
 */
function loadFamily(family: string): Promise<boolean> {
  const file = FACE_FILES[family];
  if (!file) return Promise.resolve(true);
  let p = faceLoads.get(family);
  if (!p) {
    p = (async () => {
      const parts: FaceSubset[] = typeof file === "string" ? [{ file }] : file;
      // Every subset, not only the one the first word needs: the screen is
      // measured once, and a Czech word later must not re-lay it out.
      const faces = await Promise.all(
        parts.map((part) =>
          faceFromFile(family, part.file, {
            display: "block",
            ...(part.weight ? { weight: part.weight } : {}),
            ...(part.range ? { unicodeRange: part.range } : {}),
          }),
        ),
      );
      if (faces.some((f) => !f)) {
        // Not remembered as failed for good: the next ask tries again.
        faceLoads.delete(family);
        return false;
      }
      for (const f of faces) document.fonts.add(f!);
      return true;
    })();
    faceLoads.set(family, p);
  }
  return p;
}

/**
 * Whatever the chosen interface and code faces need, loaded. `boot` waits on
 * this with the two game faces, for the same reason it waits on those: a
 * screen measured against the fallback is a screen that jumps when the real
 * face lands.
 */
export async function facesReady(): Promise<void> {
  const want = [UI_FACE_SPEC[uiFace].family, CODE_FACE_FAMILY[codeFace]].filter(
    (f): f is string => !!f,
  );
  await Promise.all(want.map(loadFamily));
}

/**
 * Name the interface face without waiting for it: the saved choice, at
 * startup, before `boot` loads it (`facesReady`) and measures.
 */
export function restoreUiFace(face: UiFace): void {
  uiFace = face;
  remeasure();
  try {
    document.documentElement.style.setProperty("--cwb-body", BODY());
  } catch {
    /* no document in a unit test */
  }
}

/** Set the interface face. Loads it first, so nothing is measured without it. */
export async function setUiFace(face: UiFace): Promise<void> {
  const fam = UI_FACE_SPEC[face].family;
  if (fam) await loadFamily(fam);
  restoreUiFace(face);
}

export function getUiFace(): UiFace {
  return uiFace;
}

/**
 * The faces a code pane can be set in, in the order the button cycles them.
 *
 * `game` is the one the rest of the screen is drawn in and stays the default:
 * changing what somebody already knows is not an improvement. The other two
 * are code faces proper — where VT323's `0` and `O` are the same shape and
 * `1`, `l` and `I` nearly so, both of these separate all five, and both fit
 * half again as much on a line. Measured at a 402px phone pane: VT323 gives
 * 28 columns, JetBrains Mono 42, Iosevka 50.
 *
 * Each names the next face in the stack, so a glyph one subset lacks is
 * drawn by the game's own face before it reaches the machine's.
 */
export const CODE_FACES = [
  "game",
  "iosevka",
  "jetbrains",
  "dos",
  "dunggeunmo",
  "galmuri",
  "comic",
  "courier",
  "apple2",
  "msx",
  "amiga",
  "victor",
  "victorscript",
  "fantasque",
  "radon",
  "plexmono",
  "unifont",
  "openmono",
] as const;
export type CodeFace = (typeof CODE_FACES)[number];

/**
 * How big to draw each face, against the size the game asks for.
 *
 * **Not every face is the same size at the same size.** VT323 is a terminal
 * face with a small cap height on a narrow em: at 22px it is both smaller to
 * the eye and narrower per character than Iosevka at 22px. Drawn at the same
 * nominal size the swap *loses* columns — 90 to 72 to 60, measured — which is
 * the opposite of the reason to offer it.
 *
 * So each face is drawn at the size that matches VT323's *apparent* size, and
 * then the comparison is the one worth making: at a 402px pane VT323 gives 28
 * columns, JetBrains Mono 42 and Iosevka 50.
 */
export const CODE_FACE_SCALE: Record<CodeFace, number> = {
  game: 1,
  iosevka: 0.68,
  jetbrains: 0.68,
  // The four below are matched on cap height to VT323 (0.56 em), from the
  // same measurement as `UI_FACE_SPEC`.
  dos: 0.85,
  dunggeunmo: 0.85,
  galmuri: 0.62,
  comic: 0.78,
  // Courier New: cap 0.571 em, advance 0.6 em.
  courier: 0.98,
  // The three home computers are pixel faces with a 0.875 em cap height.
  // Apple II is Kreative's PR Number 3, the //e's 80-column text; MSX is the
  // 8x8 cell of an MSX1's SCREEN 1; Amiga is the A500's Topaz.
  apple2: 0.64,
  msx: 0.64,
  amiga: 0.64,
  // Victor Mono: cap 0.727 em, advance 0.545 em. Its italic is the cursive.
  victor: 0.77,
  victorscript: 0.77,
  // Fantasque Sans Mono: cap 0.625 em, advance 0.518 em.
  fantasque: 0.9,
  // Monaspace Radon, the handwritten one: cap 0.73 em, advance 0.62 em.
  radon: 0.77,
  // IBM Plex Mono: cap 0.698 em, advance 0.6 em.
  plexmono: 0.8,
  // GNU Unifont: the 8x16 cell of DOS VGA, cap 0.625 em.
  unifont: 0.85,
  // OpenMono (opencode.ai's face, cut from Iosevka): cap 0.69 em, advance 0.6 em.
  openmono: 0.8,
};

/** What to call each on the button. Its own name, not a description. */
export const CODE_FACE_NAME: Record<CodeFace, string> = {
  game: "VT323",
  iosevka: "IOSEVKA",
  jetbrains: "JETBRAINS",
  dos: "DOS",
  dunggeunmo: "DUNGGEUNMO",
  galmuri: "GALMURI",
  comic: "COMIC",
  courier: "COURIER NEW BOLD",
  apple2: "APPLE II",
  msx: "MSX",
  amiga: "AMIGA TOPAZ",
  victor: "VICTOR MONO",
  victorscript: "VICTOR MONO ITALIC",
  fantasque: "FANTASQUE",
  radon: "RADON HANDWRITING",
  plexmono: "PLEX MONO",
  unifont: "UNIFONT",
  openmono: "OPENMONO",
};

/**
 * The weight each code face is drawn at, as a CSS `font-weight`. Courier New
 * at its regular weight is a hairline beside the pixel faces round it; the
 * bold cut is the one that holds up on the dark pane.
 */
const CODE_FACE_WEIGHT: Record<CodeFace, string> = {
  game: "normal",
  iosevka: "normal",
  jetbrains: "normal",
  dos: "normal",
  dunggeunmo: "normal",
  galmuri: "normal",
  comic: "normal",
  courier: "bold",
  apple2: "normal",
  msx: "normal",
  amiga: "normal",
  victor: "normal",
  victorscript: "normal",
  fantasque: "normal",
  radon: "normal",
  plexmono: "normal",
  unifont: "normal",
  openmono: "normal",
};

/** The family each code face is fetched as, for the ones `style.css` lacks. */
const CODE_FACE_FAMILY: Record<CodeFace, string | null> = {
  game: null,
  iosevka: null,
  jetbrains: null,
  dos: "DOSVGA",
  dunggeunmo: "NeoDunggeunmoCode",
  galmuri: "GalmuriMono11",
  comic: "ComicMono",
  // A system face, never fetched: Courier behind it for a machine without it.
  courier: null,
  apple2: "AppleIIPR3",
  msx: "MSX1Code",
  amiga: "TopazUnicode",
  victor: "VictorMono",
  // The italic file under a family of its own, so no `font-style` has to
  // follow it into the canvas and the editor.
  victorscript: "VictorMonoScript",
  fantasque: "FantasqueSansMono",
  radon: "MonaspaceRadon",
  plexmono: "PlexMono",
  unifont: "Unifont",
  openmono: "OpenMono",
};

let codeFace: CodeFace = "game";

const CODE_STACK = (): string => {
  if (codeFace === "iosevka") {
    return `"IosevkaCode","VT323",ui-monospace,monospace,${back()}`;
  }
  if (codeFace === "jetbrains") {
    return `"JetBrainsMonoCode","VT323",ui-monospace,monospace,${back()}`;
  }
  if (codeFace === "courier") {
    return `"Courier New",Courier,"VT323",ui-monospace,monospace,${back()}`;
  }
  const fam = CODE_FACE_FAMILY[codeFace];
  if (fam) return `"${fam}","VT323",ui-monospace,monospace,${back()}`;
  // The game face is VT323 *whatever the interface is set in*: the code
  // button and the interface chip are two choices, and the first one's
  // default must not move because somebody made the second.
  return `"VT323","PressStart2P",ui-monospace,monospace,${back()}`;
};

/**
 * Load a code face's file, for a caller that wants to wait for it before
 * switching (the face button), so the pane is not measured without it.
 */
export function loadCodeFace(face: CodeFace): Promise<boolean> {
  const fam = CODE_FACE_FAMILY[face];
  return fam ? loadFamily(fam) : Promise.resolve(true);
}

/** Which face code is drawn in. */
export function setCodeFace(face: CodeFace): void {
  if (face === codeFace) return;
  codeFace = face;
  scaleKey = "";
  widths = new Map();
  inks.clear();
  // The editor is a DOM element and nothing here paints it, so it is told
  // separately — through one custom property `style.css` reads, rather than
  // a second copy of the stack that could drift from this one.
  try {
    const root = document.documentElement.style;
    root.setProperty("--cwb-code", CODE_STACK());
    root.setProperty("--cwb-code-weight", CODE_FACE_WEIGHT[codeFace]);
  } catch {
    /* no document in a unit test; the canvas half is what those measure */
  }
}

export function getCodeFace(): CodeFace {
  return codeFace;
}

/**
 * How big the player wants *all* the type, as a multiple of the designed size.
 *
 * One number for every screen and every face — chrome, buttons, prose and
 * code alike — because "I can read it at this size" is a fact about the
 * person, not about which screen they are on. It lives here rather than in
 * `Layout.uiScale` on purpose: the scale also sets margins and gaps, and
 * bigger text should mean more room for text, not more room around it.
 */
export const TEXT_SCALE_KEY = "ui.text";
export const TEXT_SCALE_MIN = 0.7;
export const TEXT_SCALE_MAX = 2;
export const TEXT_SCALE_STEP = 0.1;
let textMul = 1;

export function setTextScale(mul: number): void {
  const next = Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, Math.round(mul * 100) / 100));
  if (next === textMul) return;
  textMul = next;
  remeasure();
}

export function getTextScale(): number {
  return textMul;
}

/** The stacks, for the font-coverage and face tests. */
export function fontStacks(): { pixel: string; body: string; code: string } {
  return { pixel: PIXEL(), body: BODY(), code: CODE_STACK() };
}

/** Every downloadable face's file, for the test that they are all shipped. */
export function faceFiles(): string[] {
  return Object.values(FACE_FILES).flatMap((f) =>
    typeof f === "string" ? [f] : f.map((p) => p.file),
  );
}

export type FontName =
  | "title"
  | "subtitle"
  | "ui"
  | "small"
  | "code"
  | "codeSm"
  | "bubble"
  | "station"
  | "stationSm"
  | "button"
  | "stamp"
  | "help"
  | "tool";

export interface Font {
  css: string;
  size: number;
  height: number;
  /** Where the baseline sits below the top, for `textBaseline: "top"`. */
  asc: number;
}

/** Press Start 2P only looks right on multiples of eight. */
function snap8(n: number): number {
  return Math.max(8, Math.round(n / 8) * 8);
}

/**
 * The smallest type a CJK language is allowed to be drawn at, in virtual px.
 *
 * A Hangul syllable packs three or four strokes into the em box that Latin
 * spends on one letterform, so the same nominal size is not the same
 * legibility: at 8 virtual px a capital H is small and `과` has lost the
 * strokes that tell it from `관`. The floor is applied here rather than at the
 * hundred-odd call sites, and it is lifted only while a CJK language is
 * active — Czech and English would just look bulky.
 *
 * 24 is a multiple of eight, so the Latin words inside a Korean sentence still
 * land on Press Start 2P's grid. It costs less width than it looks: CJK says
 * in two or three glyphs what English says in eight characters, so a 24px
 * Korean button label is still narrower than its 16px English original.
 */
// The redesign's smaller interface took the Latin roles to 16–19; at 24 the
// floor then made every Korean label half again the size of its English one
// and the screen read as shouting. 18 is the body face's own new size.
const CJK_FLOOR = 18;

/** Virtual px of the floor, or 0 when the active language is a Latin one. */
let floorPx = 0;

/**
 * Raise (or drop) the CJK legibility floor. Driven by `i18n/`, alongside
 * `setCjkFamily` — a language that needs the CJK face is exactly a language
 * that needs the floor.
 */
export function setCjkFloor(on: boolean): void {
  cjkOn = on;
  applyFloor();
}

/** Whether a CJK language is on; the floor's size also depends on `roomy`. */
let cjkOn = false;

/**
 * Whether the screen is roomy: a virtual pixel is at least 0.7 of a CSS
 * pixel, a desktop or a tablet. On a phone the whole 720-wide canvas is
 * squeezed into four hundred CSS pixels and the redesign's compact sizes
 * came out at eight or nine real pixels, unreadable — so there the interface
 * keeps the larger sizes it had, and CJK its floor of 24. Set by `Layout`.
 */
let roomy = true;
export function setRoomy(on: boolean): void {
  if (on === roomy) return;
  roomy = on;
  applyFloor();
  remeasure();
}

/** How much larger the chrome roles are drawn on a cramped screen. */
function crampedK(): number {
  return roomy ? 1 : 1.25;
}

function applyFloor(): void {
  const px = cjkOn ? (roomy ? CJK_FLOOR : 24) : 0;
  if (px === floorPx) return;
  floorPx = px;
  remeasure();
}

export function cjkFloor(): number {
  return floorPx;
}

let scaleKey = "";
let fonts: Record<FontName, Font> | null = null;
let widths = new Map<string, number>();
let measurer: CanvasRenderingContext2D | null = null;

function ctx2d(): CanvasRenderingContext2D {
  if (!measurer) {
    const c = document.createElement("canvas");
    c.width = 8;
    c.height = 8;
    const g = c.getContext("2d");
    if (!g) throw new Error("no 2d context for measuring text");
    measurer = g;
  }
  return measurer;
}

function make(size: number, family: string, weight = "normal"): Font {
  const px = Math.max(8, Math.round(size));
  const css = `${weight === "normal" ? "" : `${weight} `}${px}px ${family}`;
  const g = ctx2d();
  g.font = css;
  const m = g.measureText("Hg");
  // fontBoundingBox is the whole line box, which is what getHeight() returns.
  // Where an engine leaves it undefined, the em size plus a fifth is close for
  // both families and only affects how tall a panel comes out.
  const asc = m.fontBoundingBoxAscent ?? px;
  const desc = m.fontBoundingBoxDescent ?? px * 0.2;
  return { css, size: px, height: Math.max(px, Math.round(asc + desc)), asc };
}

/**
 * One font at an exact pixel size, outside the twelve the screen is drawn in.
 *
 * For the things that are not the screen: the poster is a 2048px square
 * rendered once, and its type is chosen to fill *that* canvas rather than the
 * window — a 64px title, a 22px code face, whatever fits — so it needs a font
 * at a size `ensureFonts` was never asked for, in the same families (with the
 * same CJK fallback) so it still looks like the game.
 */
export function fontAt(px: number, family: "pixel" | "body" | "mono"): Font {
  const stack =
    family === "pixel"
      ? PIXEL()
      : family === "mono"
        ? // The clear one. JetBrains Mono is the face for anything a machine
          // might read back off the picture — the code, an address, a
          // signature — where VT323's shapes are the point on screen and a
          // liability under OCR (its `0`/`O` and `1`/`l`/`I` are near twins).
          `"JetBrainsMonoCode","IosevkaCode",ui-monospace,monospace,${back()}`
        : BODY();
  return make(px, stack);
}

/**
 * Build the twelve fonts for a UI scale. Cheap to call every frame: it does
 * nothing unless the scale actually moved.
 */
export function ensureFonts(scale: number): Record<FontName, Font> {
  // The layout's scale never goes under the design size; the player's own
  // multiplier can, which is the whole point of an A- button.
  const s = Math.max(1, scale) * textMul;
  // The active CJK family is part of the key. Without it, switching language
  // hands back the record built for the previous one and every Korean string
  // on screen is measured — and drawn — in a stack that cannot render it.
  const key = `${Math.round(s * 100)}\n${cjk}\n${floorPx}\n${codeFace}\n${uiFace}\n${roomy}`;
  if (key === scaleKey && fonts) return fonts;
  scaleKey = key;
  widths = new Map();
  const pixel = PIXEL();
  const body = BODY();
  const code = CODE_STACK();
  const faceScale = CODE_FACE_SCALE[codeFace];
  const faceWeight = CODE_FACE_WEIGHT[codeFace];
  /**
   * No smaller than the floor, whatever the role asked for — except for the
   * two code faces. What is in the editor and in a sample well is Rust or Go,
   * in Latin, in every language; raising it because the *interface* is Korean
   * would push the player's own work around for no reading benefit. The
   * player's own size (`setTextScale`: A- / A+, F9 / F10) is already in `s`,
   * so it moves the code with everything else.
   */
  const at = (n: number) => Math.max(n, floorPx * s);
  // The chrome roles and the body roles, in the chosen interface face. The
  // game's own pair keeps Press Start 2P's eight-pixel grid; the others are
  // set at their measured multiple of it (`UI_FACE_SPEC`), whole pixels.
  const spec = UI_FACE_SPEC[uiFace];
  const P = (n: number) => {
    const m = n * crampedK();
    return spec.family ? Math.round(at(m) * spec.pixel) : at(snap8(m));
  };
  // A Hangul, kana or hanzi glyph at a given size fills its em box; VT323's
  // Latin capitals fill about half of theirs. So a CJK label at the Latin
  // size reads as half again bigger — the body face's roles come down by a
  // fifth while a CJK language is on (never below the floor).
  const cj = (floorPx > 0 ? 0.82 : 1) * crampedK();
  const B = (n: number) => (spec.family ? Math.round(at(n * cj) * spec.body) : at(n * cj));
  // The redesign's sizes: every chrome role a step smaller than it was, so
  // the interface stops crowding the content — the pixel face at 16 where
  // it snapped to 24, the body face at 18, the toolbars at 19. The code
  // roles are unchanged: the editor has its own A- / A+.
  fonts = {
    title: make(P(32 * s), pixel),
    subtitle: make(B(32 * s), body),
    ui: make(P(16 * s), pixel),
    small: make(B(24 * s), body),
    code: make(28 * s * faceScale, code, faceWeight),
    codeSm: make(22 * s * faceScale, code, faceWeight),
    bubble: make(B(24 * s), body),
    station: make(P(16 * s), pixel),
    // The small chrome face — panel titles, the footer key bar, captions, the
    // quest toolbar — is VT323 at 20 rather than Press Start 2P at 8, and the
    // swap is free: the two have the *same advance width* (8 virtual px), so
    // nothing reflows, while the cap height goes 7 -> 11.2 and a Hangul
    // syllable goes 7.2 -> 18.1. Eight-pixel Press Start 2P was the least
    // readable thing in the game and the labels of the controls were written
    // in it.
    stationSm: make(B(18 * s), body),
    // 20 rather than 16: a control whose label you cannot read at arm's
    // length is not a control. Press Start 2P is on an eight-pixel grid, so
    // this lands on 16 or 24 depending on the scale rather than anywhere in
    // between, and the rows that hold these buttons wrap by measurement
    // (`Buttons.row`, `rowsIn`) rather than by a fixed count.
    // Buttons in the body face, as the redesign draws them: Press Start 2P at
    // 20 made every button a headline and cut labels to "CHEATSHE…".
    button: make(B(18 * s), body),
    stamp: make(P(24 * s), pixel),
    help: make(B(26 * s), body),
    // The toolbars over the two code screens, at the code's own size and in
    // the interface's body face. **Not through the CJK floor**: the floor is
    // what put a Korean label at twice the height of the code under it, and
    // a band of twenty such labels was eating the screen it is the tools for.
    // Hangul at 22 is what the code pane already shows in its comments.
    tool: make(19 * s * cj * (spec.family ? spec.body : 1), body),
  };
  return fonts;
}

/**
 * Where a particular string actually puts ink, relative to its baseline.
 *
 * `Font.height` is measured once from `Hg`, which is the right box to lay
 * *lines* out on and the wrong one to centre a label in. The faces this game
 * draws buttons with are Latin-only, so a Korean or Japanese label is served
 * by whatever the browser falls back to, and that face's ink does not sit
 * where the measured one's does: at 20px VT323 the box is 20 tall, `RUN` inks
 * from 4.8 to 16.0 inside it, and `실행` inks from -0.1 to 17.4 — over the top
 * edge, with two and a half pixels of slack underneath. Centred on the box
 * they are two different vertical positions; centred on their own ink they
 * are one.
 *
 * Cached against font and string, because it is asked for every button every
 * frame and `measureText` is not free.
 */
const inks = new Map<string, { asc: number; desc: number }>();
export function inkBox(f: Font, text: string): { asc: number; desc: number } {
  const key = `${f.css}\u0000${text}`;
  const hit = inks.get(key);
  if (hit) return hit;
  const g = ctx2d();
  g.font = f.css;
  const m = g.measureText(text);
  // Undefined on an engine that does not report it: fall back to the font's
  // own box, which is what every caller did before this existed.
  const box =
    m.actualBoundingBoxAscent === undefined || m.actualBoundingBoxDescent === undefined
      ? { asc: f.asc, desc: f.height - f.asc }
      : { asc: m.actualBoundingBoxAscent, desc: m.actualBoundingBoxDescent };
  inks.set(key, box);
  return box;
}

/**
 * The `y` to hand `printf` so one line of `text` is centred **by its ink**
 * inside a box, rather than by the font's nominal line height.
 */
export function inkCentreY(f: Font, text: string, boxY: number, boxH: number): number {
  const { asc, desc } = inkBox(f, text);
  return Math.round(boxY + (boxH - (asc + desc)) * 0.5 - f.asc + asc);
}

/** Forget every measurement. Called once the real fonts finish downloading:
 *  anything measured against the fallback is the wrong width. */
export function remeasure(): void {
  scaleKey = "";
  widths = new Map();
  inks.clear();
  sized.clear();
}

/**
 * One body-face font at an arbitrary size, cached.
 *
 * For the one job that genuinely needs a size nobody picked in advance: the
 * footer key bar, which must hold every hint on **one line** in six languages
 * and at any window width. Shrinking it to fit is better than wrapping it (the
 * bar has a fixed height that half the screens reserve room against) and much
 * better than dropping hints off the end, which is how a player stops learning
 * the keyboard.
 */
const sized = new Map<string, Font>();
export function bodyFontAt(px: number): Font {
  const n = Math.max(8, Math.round(px));
  const key = `${n}\n${cjk}\n${uiFace}`;
  let f = sized.get(key);
  if (!f) {
    f = make(n, BODY());
    if (sized.size > 64) sized.clear();
    sized.set(key, f);
  }
  return f;
}

export function font(name: FontName): Font {
  return (fonts ?? ensureFonts(1))[name];
}

export function width(f: Font, text: string): number {
  // A separator that cannot appear in either half: a font string is full of
  // spaces and commas, so "16px VT323, x" and "16px VT323" + ", x" would
  // otherwise share a cache entry.
  const key = `${f.css}\n${text}`;
  const hit = widths.get(key);
  if (hit !== undefined) return hit;
  const g = ctx2d();
  g.font = f.css;
  const w = g.measureText(text).width;
  // Labels are a fixed set, but typed answers and code lines are not, so the
  // cache is bounded. Twenty thousand entries is well past any one screen.
  if (widths.size > 20000) widths.clear();
  widths.set(key, w);
  return w;
}

/**
 * May a line start with this character, with no space in front of it?
 *
 * Chinese and Japanese are written without spaces, so every ideograph is a
 * break opportunity and a line can be broken between any two of them.
 *
 * **Korean is not.** It is written with spaces between words, and breaking it
 * per syllable the way the ideographs are broken produces `\ubcf4\ub2c8 / \ub2e4.`
 * — a word split down the middle for no reason, which is what the Korean login
 * note did. Hangul is therefore *not* listed here: it wraps on spaces like
 * Latin, and `wrap()` falls back to breaking inside a word only when one word
 * is wider than the whole line.
 */
function isBreakable(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (
    (c >= 0x2e80 && c <= 0x9fff) || // radicals through the unified ideographs
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xff00 && c <= 0xff60) // fullwidth forms
  );
}

/**
 * Characters that may not begin a line.
 *
 * Kinsoku sh\u014dri, the one rule of CJK line breaking that a reader notices
 * immediately: because every ideograph is its own break opportunity, a line can
 * otherwise end on a word and the next one start with the full stop that closed
 * it. A Korean paragraph on the coaching panel did exactly that — a line
 * beginning `. \uc2e4\ud328\ud55c` — which reads as a typesetting fault rather
 * than as a language.
 */
const NO_START = new Set([
  ...".,:;?!)]}%\u2019\u201d",
  ..."\u3002\u3001\uff0c\uff0e\u30fb\uff1a\uff1b\uff1f\uff01",
  ..."\u300d\u300f\uff09\uff3d\uff5d\u3009\u300b\u00bb\u2026",
]);

/** Split into the smallest pieces a line may be broken between. */
function tokens(text: string): string[] {
  const out: string[] = [];
  let run = "";
  for (const ch of text) {
    if (isBreakable(ch)) {
      if (run) out.push(run);
      run = "";
      out.push(ch);
    } else if (ch === " ") {
      out.push(run + ch);
      run = "";
    } else {
      run += ch;
    }
  }
  if (run) out.push(run);
  // Closing punctuation goes back onto the piece it closes, so it can never be
  // pushed onto the next line on its own.
  const joined: string[] = [];
  for (const tok of out) {
    if (joined.length > 0 && tok.length > 0 && NO_START.has(tok[0])) joined[joined.length - 1] += tok;
    else joined.push(tok);
  }
  return joined;
}

/** `font:getWrap(text, limit)`: the lines the text breaks into. */
export function wrap(f: Font, text: string, limit: number): string[] {
  const lines: string[] = [];
  for (const para of String(text ?? "").split("\n")) {
    if (para === "") {
      lines.push("");
      continue;
    }
    let line = "";
    for (const tok of tokens(para)) {
      const next = line + tok;
      if (line !== "" && width(f, next.trimEnd()) > limit) {
        lines.push(line.trimEnd());
        line = tok.trimStart() === "" ? "" : tok;
      } else {
        line = next;
      }
      // One word wider than the line it is on — a Korean compound in a narrow
      // panel, or a URL. Space-breaking cannot help, so this is where it is
      // allowed to break inside the word rather than run off the edge.
      while (width(f, line.trimEnd()) > limit && [...line.trimEnd()].length > 1) {
        const chars = [...line];
        let cut = chars.length - 1;
        while (cut > 1 && width(f, chars.slice(0, cut).join("").trimEnd()) > limit) cut--;
        lines.push(chars.slice(0, cut).join("").trimEnd());
        line = chars.slice(cut).join("");
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export type Align = "left" | "center" | "right";

/** `love.graphics.print`: `y` is the top of the line, not a baseline. */
export function print(
  g: CanvasRenderingContext2D,
  f: Font,
  text: string,
  x: number,
  y: number,
): void {
  g.font = f.css;
  g.textAlign = "left";
  g.textBaseline = "top";
  g.fillText(text, x, y);
}

/** `love.graphics.printf`: wrapped to `limit` and aligned inside it. */
/**
 * `text` cut to one line of `limit`, with an ellipsis where it was cut.
 *
 * For the places a string is a *label* and not a paragraph: a pad's name in
 * a list row, a status line under a toolbar. `printf` wraps, and a wrapped
 * label walks over whatever is drawn beneath it — a file name in the status
 * note of the playground once ran four lines up over the pad list.
 */
export function elide(f: Font, text: string, limit: number): string {
  if (width(f, text) <= limit) return text;
  let cut = text;
  while (cut.length > 1 && width(f, cut + "…") > limit) cut = cut.slice(0, -1);
  return cut + "…";
}

export function printf(
  g: CanvasRenderingContext2D,
  f: Font,
  text: string,
  x: number,
  y: number,
  limit: number,
  align: Align = "left",
): number {
  g.font = f.css;
  g.textBaseline = "top";
  g.textAlign = "left";
  const lines = wrap(f, text, limit);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let lx = x;
    if (align === "center") lx = x + (limit - width(f, line)) * 0.5;
    else if (align === "right") lx = x + limit - width(f, line);
    g.fillText(line, lx, y + i * f.height);
  }
  return lines.length;
}
