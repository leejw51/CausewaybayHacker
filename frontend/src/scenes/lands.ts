/**
 * Land and category, one screen with two steps.
 *
 * `world.lands` carries the totals and the cleared counts, so the only thing
 * this screen knows is what the server just told it. Categories with no
 * content are drawn dim rather than hidden — the map is supposed to feel like
 * a place with streets you have not been down yet, and a category that appears
 * later would otherwise read as the game growing a new limb.
 */
import type { App, Scene } from "../app";
import { cjkFloor, elide, ensureFonts, printf, width, wrap } from "../engine/text";
import { css, Theme } from "../engine/theme";
import {
  btnBox,
  btnPad,
  clipped,
  fill,
  inRect,
  pixBtn,
  roundRect,
  type Ctx,
  type Rect,
} from "../engine/ui";
import {
  arriving,
  Buttons,
  footer,
  frame,
  header,
  landColour,
  landName,
  titledPanel,
} from "../ui/chrome";
import { seconds, Tween } from "../engine/motion";
import {
  LANDS,
  isSheet,
  roadsOf,
  type Category,
  type CategorySummary,
  type Land,
  type Responses,
} from "../net/protocol";
import { MapScene } from "./map";
import { PlaygroundScene } from "./playground";
import { LOCALES, locale, setLocale, t } from "../i18n";
import { CODE_THEME_KEY, getCodeTheme, nextCodeTheme, setCodeTheme } from "../ui/codetheme";
import { writePref } from "../ui/prefs";

type Lands = Responses["world.lands"]["lands"];

const NPC: Record<Land, string> = {
  rust: "sprite_ferris",
  go: "sprite_gogo",
  cpp: "sprite_cpp",
  python: "sprite_python",
  pytorch: "sprite_pytorch",
  typescript: "sprite_typescript",
  zig: "sprite_zig",
  lua: "sprite_lua",
  remix: "sprite_remix",
};
const BLURB: Record<Land, () => string> = {
  rust: () => t("lands.rustBlurb"),
  go: () => t("lands.goBlurb"),
  cpp: () => t("lands.cppBlurb"),
  python: () => t("lands.pythonBlurb"),
  pytorch: () => t("lands.pytorchBlurb"),
  typescript: () => t("lands.typescriptBlurb"),
  zig: () => t("lands.zigBlurb"),
  lua: () => t("lands.luaBlurb"),
  remix: () => t("lands.remixBlurb"),
};

/**
 * How much wider than its own column an emblem band may be drawn before it
 * stops growing: 1 would never crop, and 1.3 hides just under a quarter.
 *
 * It is a bound on the *crop*, never on the proportions — the aspect ratio
 * drawn is always the art's. A 3.37:1 band and a row column that is nearer
 * 1.3:1 cannot both be honoured, and the only question is which way to give:
 * the full row height with most of the picture cropped away, or the whole
 * picture at a third of the row's height. Neither extreme is right. A quarter
 * of the width behind a fade is where a market stall still reads as a market
 * stall and the band is still as tall as the row can nearly make it.
 */
const EMBLEM_OVERHANG = 1.3;

/**
 * What each road *is*, from `docs/story.md` §4, in one line.
 *
 * The rows used to be a word, a count and a hundred and thirty pixels of empty
 * blue — three of them stacked, which read as a settings menu rather than as
 * three places you could go. A road that says what it is is both more useful
 * and more alive than a slab with a label on it.
 */
/**
 * How many rows of a land's sentence the plate will show.
 *
 * Both the measuring (`plateHeight`) and the drawing (`drawLandPlate`) read
 * this one constant, so the space budgeted and the space used cannot drift.
 */
const BLURB_LINES = 2;

/**
 * Up to this many rows more than `BLURB_LINES`, when the plate is taller than
 * the budget: in a roomy window the plates take their fair share of the
 * column and the sentence was still cut at two lines — "The craft you…" —
 * with room to spare. Where the rows come from is decided in `drawLandPlate`:
 * first from height the mascot cannot use, then one row from the mascot
 * himself, never more.
 */
const BLURB_EXTRA = 2;

/**
 * The mascot's comfortable height in design pixels: what `plateHeight`
 * budgets for by default, and the least a longer sentence may leave him.
 */
const MASCOT_COMFY = 76;

/** The most of the plate's width the mascot is drawn at. */
const MASCOT_WIDE = 0.62;

/**
 * The right-hand column, top to bottom: **the CODE PLAYGROUND tile first**,
 * then the land's record strip, then the three roads, and at the foot the
 * AUTO SELECT / language row.
 *
 * The tile used to sit at the bottom, under the roads and under a row of
 * buttons, at a fifth of the column. The playground is one of the main things
 * this game is (docs/agent.md) — the scratchpad with a compiler and the Rust
 * coder behind it, the screen a player opens between every quest — and the
 * last slot in a column is where a screen puts the thing it expects nobody to
 * want. So it leads: the first thing in the column, and the tallest single
 * thing in it.
 *
 * Pure, and font-free — every height comes in already measured — so the
 * order and the fit are checkable without a canvas (`lands.test.ts`). The
 * roads give way before the tile does, down to `floorH`; when even that does
 * not fit, the tile drops to a button's height (`tight`) and *stays on top*.
 * A road behind a tile is a road nobody can reach, and a tile at the bottom
 * is the old screen back again.
 */
export interface RoadColumn {
  /** The playground tile: the top of the column. */
  tile: Rect;
  /** The cleared/stars strip, under the tile. */
  record: Rect;
  /** One per road, in the order given, under the record. */
  rows: Rect[];
  /** The AUTO SELECT + language row: the foot of the column. */
  buttons: Rect;
  /** True when the tile had to shrink to a button's height to fit the roads. */
  tight: boolean;
}

/** How much of a tight column's spare height the playground tile takes. */
const TILE_SHARE = 0.6;

export function roadColumn(
  panel: Rect,
  roads: number,
  gap: number,
  recH: number,
  floorH: number,
  minRowH: number,
  playH: number,
  tileFull: number,
  textH = floorH,
): RoadColumn {
  const [x, y, w, h] = panel;
  // What the column needs with the tile at full height and every road at
  // its floor: if even that overflows, the tile gives.
  const fixed = recH + playH + gap * 4 + roads * (floorH + gap);
  const tight = fixed + Math.max(playH, tileFull) > h;
  const buttons: Rect = [x, y + h - playH, w, playH];
  const lay = (tileH: number, cells: number) => {
    // The record sits under the roads, not between them and the tile: the
    // first road is CHEATSHEET, and it reads straight after the playground —
    // the two main things on this screen, one under the other.
    const rowsTop = y + tileH + (tileH > 0 ? gap * 2 : 0);
    const perLine = (rec: number, lines: number): number =>
      Math.floor((buttons[1] - gap * 2 - rec - gap - rowsTop) / Math.max(1, lines));
    // `floorH` is the height a road would like; `textH`, the least it can be
    // and still hold its name. Seven roads on a phone do not get the first in
    // one column, and a road drawn over AUTO SELECT is a road nobody can
    // press: so the roads go two abreast, then three, then the record line
    // gives up its place, then the gaps between the roads close, and a road
    // is never given more than the column has.
    let cols = 1;
    if (cells > 3 && perLine(recH, cells) - gap < floorH) cols = 2;
    if (cols === 2 && cells > 4 && perLine(0, Math.ceil(cells / 2)) - gap < textH) cols = 3;
    const lines = Math.ceil(cells / cols);
    const rec = perLine(recH, lines) - gap >= textH ? recH : 0;
    const record: Rect = [x, buttons[1] - gap * 2 - rec, w, rec];
    const per = perLine(rec, lines);
    const rowGap = per - gap >= textH ? gap : Math.max(1, Math.min(gap, per - textH));
    const share = per - rowGap;
    const rowH = Math.max(1, share >= floorH ? Math.min(minRowH, share) : share);
    const colW = Math.floor((w - gap * (cols - 1)) / cols);
    const rows: Rect[] = [];
    for (let i = 0; i < cells; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      rows.push([x + c * (colW + gap), rowsTop + r * (rowH + rowGap), colW, rowH]);
    }
    return { record, rows, cols, rowH };
  };
  // Tight is not all-or-nothing: of what the roads at their floor would
  // leave over, the tile takes the larger share and the roads keep the rest
  // (their emblems need more than the floor). It only comes down to a
  // button's height when there is nothing to share. A lead the size of a
  // road reads as one more road.
  const spare = Math.max(0, h - fixed - gap - playH);
  const tileH = tight
    ? Math.min(Math.max(playH, tileFull), playH + Math.floor(spare * TILE_SHARE))
    : Math.max(playH, tileFull);
  const laid = lay(tileH, roads);
  // A phone held sideways: even three abreast the roads come out shorter
  // than their names. The tile gives up its band and takes the first cell
  // of the grid instead — a playground the size of a road is still a door.
  if (tight && laid.cols === 3 && laid.rowH < textH) {
    const folded = lay(0, roads + 1);
    return {
      tile: folded.rows[0],
      record: folded.record,
      rows: folded.rows.slice(1),
      buttons,
      tight,
    };
  }
  const tile: Rect = [x, y, w, tileH];
  const { record, rows } = laid;
  return { tile, record, rows, buttons, tight };
}

/**
 * Cut already-wrapped lines to at most `max`, marking the cut.
 *
 * The ellipsis goes on the **last line kept**, not on a line of its own, so a
 * capped sentence costs exactly `max` lines and the plate height budgeted for
 * it in `plateHeight` is the height it actually takes. Getting that wrong is
 * how the sentence ended up printed over the title bar in the first place.
 */
export function capLines(
  lines: readonly string[],
  max: number,
  fits: (line: string) => boolean = () => true,
): string[] {
  if (max <= 0) return [];
  if (lines.length <= max) return [...lines];
  // The last kept line came out of `wrap`, so it already fills the column to
  // the pixel — and appending an ellipsis to a full line makes it *wider than
  // the column*. The caller draws with `printf`, which wraps, so that one
  // character silently became a third line printed across the record
  // underneath it. Give back a word at a time until the ellipsis fits.
  let last = lines[max - 1].trimEnd();
  while (last.length > 0 && !fits(`${last}…`)) {
    const cut = last.replace(/\s*\S+$/, "").trimEnd();
    // A single word longer than the column would loop forever; drop a
    // character instead and let it end mid-word, which is still readable.
    last = cut.length > 0 ? cut : last.slice(0, -1).trimEnd();
  }
  return [...lines.slice(0, max - 1), `${last}…`];
}

/** Where every land plate goes, and whether the column has to scroll. */
export interface LandGrid {
  cols: number;
  rows: number;
  /** Plate width and height; every plate is the same size. */
  pw: number;
  ph: number;
  /** Height of the whole grid, gaps included. */
  total: number;
  /** How much of it does not fit the column. 0 when it all fits. */
  overflow: number;
  /** The scroll to actually use, clamped and nudged to show the selection. */
  scroll: number;
  /** Top-left of each plate, in order, already scrolled. */
  origins: { x: number; y: number }[];
}

/**
 * The land column's geometry, with no canvas and no fonts in sight.
 *
 * Pulled out of the draw call because every hard decision on this screen lives
 * here — one column or two, share the height or take the floor, scroll or not,
 * and where the selection drags the scroll to — and none of it was reachable
 * by a test while it sat inside a closure that needed a 2D context to run.
 * The two heights arrive measured (`viableH`, `comfortableH`) precisely so
 * that this function never has to touch a font.
 *
 * @param col       the column to fill: `[x, y, w, h]`
 * @param count     how many lands there are
 * @param gap       pixels between plates, both ways
 * @param minCol    narrowest a plate may be before another column stops being worth it
 * @param viableH   plate height with the smallest mascot still worth drawing
 * @param comfortableH plate height with the mascot at the size it wants
 * @param selected  index of the chosen land
 * @param follow    whether to drag the window onto `selected`. True when the
 *                  selection has just moved — an arrow key walking off the
 *                  bottom row brings the grid with it — and **false on every
 *                  other frame**, or the wheel is pointless: see below.
 * @param scroll    the scroll as it stands, before clamping
 */
export function landGrid(
  col: Rect,
  count: number,
  gap: number,
  minCol: number,
  viableH: number,
  comfortableH: number,
  selected: number,
  follow: boolean,
  scroll: number,
): LandGrid {
  const [lx, ly, lw, lh] = col;
  const n = Math.max(1, count);
  // **As many across as it takes to need the fewest rows.**
  //
  // This used to read "two across, or one" — which was right for four lands
  // and wrong the moment there were five. Five in two columns is three rows,
  // the third of them below the bottom of the column, and PYTORCH was a land
  // you could only find by scrolling a column most people never learn
  // scrolls. That is the same bug the four-land screen shipped with, one land
  // further along, and hardcoding `3` would only move it again at six.
  //
  // So: the widest the column can hold at `minCol`, and then the fewest rows
  // that fit the lands into it — preferring a balanced grid, because four in
  // a three-wide column is 2x2 and not 3+1. Two lands stay stacked; one
  // beside the other was never the problem two lands had.
  const fitCols = Math.max(1, Math.floor((lw + gap) / (minCol + gap)));
  let cols = 1;
  if (n > 2) {
    let r = 1;
    while (Math.ceil(n / r) > fitCols) r++;
    cols = Math.ceil(n / r);
  }
  const rows = Math.ceil(n / cols);
  const pw = Math.floor((lw - gap * (cols - 1)) / cols);
  const fair = Math.floor((lh - gap * (rows - 1)) / rows);
  // Take the fair share whenever it still leaves a mascot worth drawing, and
  // fall back to the comfortable floor — which means scrolling — only when it
  // does not. Twenty pixels of extra mascot is not worth hiding a land behind
  // a scroll nobody knows is there.
  //
  // **The mascot is never traded away for a row.** There was a version of
  // this that let the plates shrink below `viableH`, down to a plate with no
  // mascot in it at all, so that five lands always fitted the column. It
  // fitted them, and it drew five cards of text: `drawLandPlate` skips the
  // sprite when there is no room for one, and the crab, the gopher, the
  // platypus, the snake and the flame all went at once. That is most of what
  // tells the lands apart at a glance — on the one screen whose whole job is
  // telling them apart. A column that scrolls is a smaller cost than a
  // screen with nothing on it, now that the wheel works without a click.
  const ph = fair >= viableH ? fair : Math.max(fair, comfortableH);
  const total = ph * rows + gap * (rows - 1);
  const overflow = Math.max(0, total - lh);
  // Clamp to the column, always.
  let next = Math.max(0, Math.min(overflow, scroll));
  // Then, **only when the selection has just moved**, drag the window onto
  // it, so an arrow key that walks off the bottom row brings the grid with
  // it. Doing this on every frame instead is what made the wheel look
  // broken: the chosen land is usually RUST, RUST is the first plate, its
  // row is `top = 0` — so the clamp below pinned the scroll back to 0 on the
  // very next draw and the column sprang back under the cursor. It only
  // appeared to scroll once you had clicked a land in a lower row, which is
  // not a discoverable rule; it is a bug with a workaround.
  //
  // A scroll the player asked for outranks a scroll the layout would like.
  // The selection is still never *left* off screen: the next time it moves,
  // this runs again.
  if (follow) {
    const top = Math.floor(Math.max(0, Math.min(n - 1, selected)) / cols) * (ph + gap);
    next = Math.max(Math.min(next, top), Math.min(overflow, top + ph - lh));
  }
  const origins = [];
  for (let i = 0; i < n; i++) {
    origins.push({
      x: lx + (i % cols) * (pw + gap),
      y: ly - next + Math.floor(i / cols) * (ph + gap),
    });
  }
  return { cols, rows, pw, ph, total, overflow, scroll: next, origins };
}

const CAT_LINE: Record<Category, () => string> = {
  cheatsheet: () => t("lands.cheatsheetBlurb"),
  cheatsheet_advanced: () => t("lands.cheatsheetAdvancedBlurb"),
  verybasic: () => t("lands.verybasicBlurb"),
  basic: () => t("lands.basicBlurb"),
  advanced: () => t("lands.advancedBlurb"),
  hacker: () => t("lands.hackerBlurb"),
  frameworks: () => t("lands.frameworksBlurb"),
};

/**
 * A caption beside a button: one line when it fits, two when the button is
 * tall enough, and cut with an ellipsis rather than left to run into the
 * caption under it — which is what "the stage beating you most" did to
 * "nothing here is scored" in a landscape window.
 */
function noteBeside(
  g: Ctx,
  font: ReturnType<typeof ensureFonts>["small"],
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  if (w < font.height * 3) return;
  const lines = wrap(font, text, w);
  // Two lines at most beside a button, however tall the button: three
  // lines of caption beside a one-line label reads as a paragraph.
  const fit = Math.max(1, Math.min(lines.length, 2, Math.floor(h / font.height)));
  const use = lines.slice(0, fit);
  if (lines.length > fit) use[fit - 1] = use[fit - 1].replace(/.{0,2}$/u, "…");
  g.fillStyle = css(Theme.cream, 0.55);
  let ly = y + Math.round((h - use.length * font.height) / 2);
  for (const line of use) {
    printf(g, font, line, x, ly, w, "left");
    ly += font.height;
  }
}

/** Each level's Grok icon (art/cat_*.png), for the level tiles. */
export const CAT_ICON: Partial<Record<string, string>> = {
  cheatsheet: "cat_cheatsheet",
  cheatsheet_advanced: "cat_cheatsheet",
  verybasic: "cat_verybasic",
  basic: "cat_basic",
  advanced: "cat_advanced",
  hacker: "cat_hacker",
  frameworks: "cat_frameworks",
};

export class LandsScene implements Scene {
  readonly name = "lands";
  readonly mood = "lands" as const;
  private lands: Lands = [];
  /** Read by `App` to tint the city behind the screen. */
  // Seeded from the app, which was seeded from the server. This used to be a
  // literal "rust", which is why walking out of a quest lost the land.
  land: Land = "rust";
  /** Two lists: the land buttons are painted by the shared pixel-button
   *  painter, the category rows paint themselves and only need a hit box. */
  private readonly landBtns = new Buttons();
  private readonly catBtns = new Buttons();
  private t = 0;
  private error = "";
  /** Replaces the AUTO SELECT hint while it is working, or when there is
   *  nothing to send them to. Cleared on the next click. */
  private autoNote: string | null = null;
  /** The language list, dropped open above the settings row. */
  private langOpen = false;
  private autoBusy = false;
  /**
   * How lit each row is, 0..1, eased per frame rather than switched.
   *
   * Frame-driven like everything else on this screen — nothing here reads the
   * wall clock, so the capture hook still gets the same picture for the same
   * number of steps.
   */
  private readonly glow = new Map<string, number>();
  private readonly leftIn = new Tween(seconds("panel"));
  private readonly rightIn = new Tween(seconds("panel"), seconds("stagger"));
  /**
   * The land column scrolls, and this is why.
   *
   * It used to divide the column's height by the number of lands, which was
   * right while there were two of them and wrong the moment there were four:
   * each plate got half the room, the mascot no longer fitted so it was
   * skipped entirely, and the sentence — measured up from the bottom — ran off
   * the top of its own panel and printed across the title bar. A land you
   * cannot see the mascot of is the one thing this screen exists to show.
   *
   * So the plate has a floor now (`plateHeight`), tall enough for the whole
   * arrangement, and when the plates no longer fit the column the column
   * scrolls instead of squashing them. Four lands, or ten, look the same as
   * two did.
   */
  private scroll = 0;
  private overflow = 0;
  /** Where the land column was last drawn, for a finger on it. */
  private colRect: Rect = [0, 0, 0, 0];
  /**
   * A finger on the column: where it went down, the scroll it found there,
   * and whether it has moved far enough to be a scroll rather than a tap.
   */
  private colDrag: { y: number; scroll: number; moved: boolean } | null = null;
  /**
   * The land the scroll was last dragged onto, so the drag happens once per
   * change of selection rather than once per frame. `null` until the first
   * draw, which is how the chosen land is brought into view on arrival.
   */
  private followed: Land | null = null;

  constructor(private readonly app: App) {}

  /**
   * One land, as a plate. **One rule for both of them.**
   *
   * The two plates are the same size and hold the same things in the same
   * places: name, mascot, sentence, record. The difference between the chosen
   * land and the other one is carried entirely in *weight* — the title bar
   * takes the land's colour instead of grey, the mascot is at full strength
   * instead of half, the sentence is cream instead of dim.
   *
   * It was two rules before, and it looked like a fault rather than a choice:
   * a 430px RUST plate with Ferris floating in a field of empty purple next to
   * a 145px GO strip with a gopher crammed into it. Two plates that trade
   * emphasis read as deliberate; one large and one squashed reads as a bug,
   * and it was read as one.
   */
  /**
   * The shortest a plate may be and still hold everything `drawLandPlate`
   * draws: the title bar, a mascot big enough to read as an animal, the
   * sentence, and the record line.
   *
   * Measured from the same fonts and the same chrome the plate itself uses, so
   * it cannot drift out of agreement with the drawing code the way a magic
   * number would. The mascot allowance is the one judgement call, and it comes
   * in two sizes because the honest answer differs by a few pixels and those
   * few pixels decide whether a whole row of lands is on the screen:
   *
   * * `COMFORTABLE` is the size the sprite wants — what a plate takes when
   *   the screen can afford it.
   * * `VIABLE` is the smallest at which it still reads as an animal rather
   *   than a smudge. Dropping to it is worth doing when it is the difference
   *   between seeing every land and having to scroll for one, because a land
   *   you must go looking for is a land nobody picks.
   *
   * The caller picks: fit the grid at `VIABLE` if it can, and only scroll when
   * even that will not fit.
   */
  /**
   * CODE PLAYGROUND, as a plate: the desk emblem on the right at its own
   * proportions, the Rust coder hovering over it, the name and the one
   * sentence on the left. Lit on hover like the roads, and drawn in the
   * playground's own warm colour rather than a land's.
   */
  private drawPlaygroundTile(g: Ctx, rect: Rect, s: number, tight: boolean): void {
    const fonts = ensureFonts(s);
    const [x, y, w, h] = rect;
    const hover = this.landBtns.hovered === "playground";
    const lit = hover ? 1 : 0;
    // A rounded plate with a gold rim, like the roads under it: the square
    // frame was the one hard-cornered box left on a screen of rounded ones.
    const rad = Math.round(Math.min(14 * s, h * 0.28));
    const rim = Math.max(2, Math.round(2 * s));
    roundRect(g, x, y, w, h, rad);
    g.fillStyle = css(Theme.navy, 0.97);
    g.fill();
    g.save();
    g.shadowColor = css(Theme.coin, 0.35 + 0.45 * lit);
    g.shadowBlur = Math.round((6 + 10 * lit) * s);
    roundRect(g, x + rim / 2, y + rim / 2, w - rim, h - rim, rad - rim / 2);
    g.lineWidth = rim;
    g.strokeStyle = css(Theme.coin, 0.55 + 0.45 * lit);
    g.stroke();
    g.restore();
    const inset = Math.round(6 * s);
    const art = this.app.assets?.picture("emblem_playground");
    const abox = this.app.assets?.box.get("emblem_playground");
    // The words own the left three fifths; the desk and the coder the rest.
    const gutter = Math.round(w * 0.66);
    let textW = w - inset * 2;
    if (art) {
      const bandH = h - inset * 2;
      const inkW = abox ? abox.maxx - abox.minx : art.naturalWidth;
      const inkH = abox ? abox.maxy - abox.miny : art.naturalHeight;
      const winX = x + gutter;
      const winW = w - gutter - inset;
      const k = Math.min(bandH / Math.max(1, inkH), (winW * EMBLEM_OVERHANG) / Math.max(1, inkW));
      const bw = inkW * k;
      const bh = inkH * k;
      const bx = x + w - bw - inset;
      const by = y + inset + (bandH - bh);
      if (winW > Math.round(24 * s)) {
        g.save();
        // Inside the rim's curve, so the desk does not poke out of a corner.
        roundRect(g, x + rim, y + rim, w - rim * 2, h - rim * 2, Math.max(0, rad - rim));
        g.clip();
        clipped(g, winX, y + inset, winW, bandH, () => {
          g.save();
          g.globalAlpha = 0.7 + 0.3 * lit;
          if (abox) g.drawImage(art, abox.minx, abox.miny, inkW, inkH, bx, by, bw, bh);
          else g.drawImage(art, bx, by, bw, bh);
          g.restore();
          const fx = Math.max(bx, winX);
          const fw = Math.min(Math.round(52 * s), Math.max(1, Math.round(bw * 0.35)));
          const grad = g.createLinearGradient(fx, 0, fx + fw, 0);
          grad.addColorStop(0, css(Theme.navy, 0.95));
          grad.addColorStop(1, css(Theme.navy, 0));
          g.fillStyle = grad;
          g.fillRect(fx, by, fw, bh);
          // The coder, hovering over the desk, engine on, at any tile height:
          // it is sized from the band, so a short tile has a smaller coder
          // rather than none (a short browser window used to lose it).
          const ship = this.app.assets?.picture("agent_coder");
          if (ship) {
            const size = Math.round(bandH * 0.62);
            const bob = Math.sin(this.t * 2.4) * Math.max(1, size * 0.05);
            const sx = Math.max(winX, bx) + Math.round(size * 0.35);
            const sy = y + inset + bob;
            g.drawImage(ship, sx, sy, size, size);
          }
        });
        g.restore();
      }
      textW = gutter - inset * 2;
    }
    const tx = x + Math.round(14 * s);
    const tw = Math.max(Math.round(100 * s), textW - Math.round(14 * s));
    const title = t("lands.codePlayground");
    // The name at the road's size when it fits, a step down when it does
    // not: a title elided to "CODE PLAYGR…" is a tile that cannot say what
    // it is, and the languages' names for it are longer than the English.
    // A step *up* when the tile is tall enough to carry it: this is the
    // column's lead, and a lead set in the roads' face reads as a fourth road.
    const roomy = !tight && h >= Math.round(84 * s);
    const titleFont =
      roomy && width(fonts.stamp, title) <= tw
        ? fonts.stamp
        : width(fonts.button, title) <= tw
          ? fonts.button
          : width(fonts.station, title) <= tw
            ? fonts.station
            : fonts.small;
    if (tight) {
      g.fillStyle = css(Theme.coin, 0.85 + 0.15 * lit);
      printf(
        g,
        titleFont,
        elide(titleFont, title, tw),
        tx,
        y + Math.round((h - titleFont.height) / 2),
        tw,
        "left",
      );
      return;
    }
    const titleY = y + Math.round(10 * s);
    g.fillStyle = css(Theme.coin, 0.85 + 0.15 * lit);
    printf(g, titleFont, elide(titleFont, title, tw), tx, titleY, tw, "left");
    const note = fonts.stationSm;
    const lineY = titleY + titleFont.height + Math.round(6 * s);
    const lineH = note.height;
    const fits = Math.floor((y + h - Math.round(8 * s) - lineY) / lineH);
    if (fits >= 1) {
      const all = wrap(note, t("lands.codePlaygroundNote"), tw);
      const use = all.slice(0, fits);
      if (all.length > use.length && use.length > 0) {
        use[use.length - 1] = use[use.length - 1].replace(/.{0,2}$/u, "…");
      }
      g.fillStyle = css(Theme.cream, 0.6 + 0.3 * lit);
      let ly = lineY;
      for (const line of use) {
        printf(g, note, line, tx, ly, tw, "left");
        ly += lineH;
      }
    }
  }

  private plateHeight(s: number, colW: number, mascot = MASCOT_COMFY): number {
    const fonts = ensureFonts(s);
    const MASCOT_MIN = Math.round(mascot * s);
    // The same font object `titledPanel` measures its bar with — `font()` and
    // `ensureFonts()` hand back one registry — so the two cannot disagree.
    const bar = fonts.stationSm;
    // Both numbers come straight off `titledPanel`: it insets by 6 a side plus
    // 8 again, and spends 8 above the bar and 6 below the body.
    const chrome = 30 + bar.height + Math.round(bar.size * 0.9);
    const innerW = Math.max(1, colW - 28);
    // The tallest sentence of any land, so every plate is the same height and
    // the one with the longest blurb is not the one that gets clipped — but
    // capped, because the sentence is flavour and the mascot is the point.
    //
    // Uncapped it decides the layout, and badly: in Korean at half width the
    // Python line wraps to six rows, which alone made the plate taller than
    // half the column and pushed two of the four lands off the screen. Three
    // rows says what the land is; a fourth is the plate spending the mascot's
    // room on prose nobody is reading twice.
    const lines = Math.min(
      BLURB_LINES,
      Math.max(...LANDS.map((l) => wrap(fonts.small, BLURB[l](), innerW).length)),
    );
    const recH = fonts.stationSm.height + Math.round(6 * s);
    return chrome + MASCOT_MIN + Math.round(8 * s) + lines * fonts.small.height + recH;
  }

  /**
   * One land's plate.
   *
   * `chosen` is the land whose roads fill the right-hand column — a state, and
   * it does not move. `lit` is the cursor, from 0 to 1, chased in `update` so
   * that arriving on a plate is a thing being picked up rather than a
   * stylesheet changing: the plate rises a few pixels, its border takes the
   * land's own colour, and the face behind it warms by a whisper. The roads
   * on the right have answered the cursor since they were written; the plates
   * did not, which made the most important row of controls on the screen the
   * only dead one.
   */
  private drawLandPlate(g: Ctx, rect: Rect, land: Land, chosen: boolean, lit = 0): void {
    const s = this.app.layout.uiScale();
    const fonts = ensureFonts(s);
    const accent = landColour(land);
    // Up to three pixels, off the top: the same distance the roads slide
    // sideways, so the two halves of the screen answer in one language.
    const rise = Math.round(lit * 3 * s);
    rect = [rect[0], rect[1] - rise, rect[2], rect[3]];
    // A chosen plate is already at the accent; an unchosen one walks to it.
    const border = chosen ? accent : lit > 0.01 ? accent : Theme.dim;
    const inner = titledPanel(g, rect, t(`map.${land}` as "map.rust"), border);
    if (lit > 0.01 && !chosen) {
      // The face, at a whisper of the land's own colour — so hovering GO and
      // hovering RUST do not feel like the same screen, which is the rule the
      // category rows already follow.
      fill(g, accent, inner[0], inner[1], inner[2], inner[3], 0.1 * lit);
    }
    const rec = this.record(land);

    // Bottom up: the record on the last line, the sentence above it, and the
    // mascot standing on whatever is left. Everything is measured inside
    // `inner`, so nothing can land on the plate's own border — which is where
    // `0/58 ★0` was being cut in half.
    const recH = fonts.stationSm.height + Math.round(6 * s);
    // Capped to the same number of rows `plateHeight` budgeted for, with the
    // last one ended in an ellipsis so a cut sentence reads as cut rather than
    // as one that simply stops mid-thought.
    // **Only the lines the plate actually has room for.** The cap used to be
    // `BLURB_LINES` whatever the height, which is fine while every plate is
    // tall enough for two — and on a phone, where all four lands share the
    // column so that all four can be reached, it is not: the sentence ran
    // past the plate's bottom edge and printed through the record. The
    // record is the information and the sentence is flavour, so the sentence
    // is what gives way.
    const lineH = fonts.small.height;
    const fits = Math.max(0, Math.floor((inner[3] - recH) / lineH));
    // **And more than budgeted, when the plate has more than budgeted.** The
    // rows past `BLURB_LINES` come first out of height the mascot cannot use
    // — he is drawn no taller than `MASCOT_WIDE` of the plate's width, and in
    // a wide window the plate is taller than that — and then, once, out of
    // the mascot himself, as long as he keeps his comfortable height. One
    // row of the sentence for a tenth of him is a fair trade; two is not.
    const mascotCap = Math.round(inner[2] * MASCOT_WIDE);
    const roomAtBudget = inner[3] - recH - Math.round(8 * s) - BLURB_LINES * lineH;
    const fromFree = Math.floor(Math.max(0, roomAtBudget - mascotCap) / lineH);
    const fromMascot =
      roomAtBudget - fromFree * lineH - lineH >= Math.round(MASCOT_COMFY * s) ? 1 : 0;
    const extra = Math.min(BLURB_EXTRA, fromFree + fromMascot);
    // **The mascot before the sentence.** In the landscape grid nine plates
    // share the column and each is short: two lines of sentence left the crab
    // no room at all, and a land card without its mascot is the one thing
    // this screen must not draw. So lines come off the sentence until the
    // mascot has a sprite's worth of height.
    let lines = Math.min(BLURB_LINES + extra, fits);
    while (lines > 0 && inner[3] - recH - lines * lineH - Math.round(8 * s) < Math.round(52 * s))
      lines--;
    const blurb = capLines(
      wrap(fonts.small, BLURB[land](), inner[2]),
      lines,
      (l) => width(fonts.small, l) <= inner[2],
    );
    const blurbH = blurb.length * fonts.small.height;
    // Measured up from the bottom, then floored at the top of the panel. The
    // floor is not defensive decoration: without it a plate shorter than its
    // own contents puts the sentence *above* `inner`, which is the title bar,
    // and the two print on top of each other. `plateHeight` is what stops the
    // column ever asking for that, and this is what stops it looking broken if
    // some future layout does anyway.
    const blurbY = Math.max(inner[1], inner[1] + inner[3] - recH - blurbH);
    const room = blurbY - Math.round(8 * s) - inner[1];

    // Which sprite: the land's mascot at rest, or — while a road is under the
    // cursor and this is the land it belongs to — that road's mascot doing the
    // thing the road is about. Ferris works two tills when you hover ADVANCED.
    const hovering = chosen ? this.catBtns.hovered : null;
    const act = hovering?.startsWith("cat:") ? `mascot_${land}_${hovering.slice(4)}` : null;
    const name = (act && this.app.assets?.picture(act) ? act : null) ?? NPC[land];
    const sprite = this.app.assets?.picture(name);
    if (sprite && room > 20) {
      // The `box` metadata from the art manifest is what lets a sprite stand on
      // its feet instead of on the bottom of its transparent margin.
      const box = this.app.assets?.box.get(name);
      const hh = Math.min(room, mascotCap);
      const scale = hh / sprite.naturalHeight;
      const ww = sprite.naturalWidth * scale;
      const feet = box ? box.feet * scale : hh;
      // The chosen land's mascot is awake: a two-beat idle with a hop every
      // few seconds, a shadow that tightens as he leaves the ground, and a
      // little squash on the landing. The other land's mascot is asleep, and
      // that is the difference between "not selected" and "not drawn yet".
      const beat = this.t * 2.2;
      const cycle = (this.t % 3.4) / 3.4;
      const hop = chosen && cycle < 0.18 ? Math.sin((cycle / 0.18) * Math.PI) : 0;
      const bob = chosen ? Math.sin(beat) * 2 * s + hop * -10 * s : 0;
      const squash = chosen ? 1 - hop * 0.06 + Math.sin(beat) * 0.01 : 1;
      const air = Math.min(1, Math.abs(bob) / (10 * s));
      const fx = inner[0] + inner[2] / 2;
      const fy = inner[1] + room;
      g.save();
      if (!chosen) g.globalAlpha = 0.5;
      // The shadow is what makes a hop a hop rather than a drift.
      g.fillStyle = css(Theme.ink, (chosen ? 0.45 : 0.3) * (1 - air * 0.6));
      g.beginPath();
      g.ellipse(fx, fy - 2, ww * 0.34 * (1 - air * 0.25), Math.max(2, 4 * s), 0, 0, Math.PI * 2);
      g.fill();
      const dh = hh * squash;
      const dw = ww / squash;
      g.drawImage(sprite, fx - dw / 2, inner[1] + (room - feet) + bob + (hh - dh), dw, dh);
      g.restore();
    }

    g.fillStyle = css(chosen ? Theme.cream : Theme.dim);
    // Line by line, because the text was already wrapped and capped above and
    // handing the whole string back to `printf` would re-wrap it uncapped.
    blurb.forEach((line, i) => {
      printf(g, fonts.small, line, inner[0], blurbY + i * fonts.small.height, inner[2], "center");
    });

    g.fillStyle = css(chosen ? accent : Theme.dim);
    // One line, always: on a phone "270 중 0 클리어 ★0" wrapped and its
    // second line was drawn under the plate. Too wide, it says the numbers
    // alone.
    const full =
      rec.total > 0
        ? t("lands.record", { cleared: rec.cleared, total: rec.total, stars: rec.stars })
        : "—";
    const recText =
      width(fonts.stationSm, full) <= inner[2]
        ? full
        : elide(fonts.stationSm, `${rec.cleared}/${rec.total} ★${rec.stars}`, inner[2]);
    printf(
      g,
      fonts.stationSm,
      recText,
      inner[0],
      inner[1] + inner[3] - fonts.stationSm.height,
      inner[2],
      "center",
    );
  }

  /** One land's totals, added up off the server's own category rows. */
  private record(land: Land): { cleared: number; total: number; stars: number } {
    const row = this.lands.find((l) => l.land === land);
    const out = { cleared: 0, total: 0, stars: 0 };
    for (const c of row?.categories ?? []) {
      out.cleared += c.cleared;
      out.total += c.total;
      out.stars += c.stars;
    }
    return out;
  }

  async enter(): Promise<void> {
    // Every route into this screen goes through here, which is why the land is
    // taken now rather than in the constructor: `new LandsScene(app)` is
    // written in nine places and none of them should have to know about this.
    this.land = this.app.land;
    try {
      const res = await this.app.client.request("world.lands", {});
      this.lands = res.lands;
    } catch {
      this.error = t("lands.noWorld");
    }
  }

  leave(): void {
    // Nothing to stop: the opening is the last thing that sings. Left here as
    // a stop rather than nothing at all, so a screen reached mid-tune — the
    // title card, on the way back — is quiet by the time it is drawn.
    this.app.chip.music("stop");
  }

  update(dt: number): void {
    this.t += dt;
    this.leftIn.update(dt);
    this.rightIn.update(dt);
    // Chase the hover, do not snap to it: a row that lifts over three frames
    // reads as a thing being picked up, and a row that changes colour in one
    // reads as a stylesheet.
    const k = 1 - Math.exp(-dt * 16);
    for (const [id, v] of this.glow) {
      // One map, two sets of ids: `cat:<road>` from the right-hand column and
      // `land:<land>` from the plates. Which collection owns an id is decided
      // by its prefix, so a plate and a road can be lit at the same time —
      // which is exactly what happens when the cursor crosses from one to the
      // other, and the old value has to keep decaying while the new one rises.
      const hovered = id.startsWith("land:") ? this.landBtns.hovered : this.catBtns.hovered;
      const want = hovered === id ? 1 : 0;
      this.glow.set(id, v + (want - v) * k);
    }
    // The overworld is a megabyte of JPEG and the player is one click from it.
    this.app.assets?.prefetch(`map_${this.land}`, this.app.layout.isPortrait());
  }

  controls(): Buttons[] {
    return [this.landBtns, this.catBtns];
  }

  pointer(x: number, y: number, phase: "down" | "move" | "up"): void {
    // A finger on the land column: drag to scroll it. The wheel was the only
    // way down it, and an iPad without its trackpad has no wheel — the lands
    // below the fold could not be reached. A press on a plate is still a pick
    // if it comes back up without having moved.
    const drag = this.colDrag;
    if (drag) {
      if (phase === "move") {
        const dy = y - drag.y;
        if (Math.abs(dy) > 8) drag.moved = true;
        if (drag.moved) {
          this.scroll = Math.max(0, Math.min(this.overflow, drag.scroll - dy));
        }
        return;
      }
      if (phase === "up") {
        this.colDrag = null;
        const hit = drag.moved ? null : this.landBtns.hit(x, y);
        if (hit) this.press(hit.id);
        return;
      }
    }
    if (phase === "down" && this.overflow > 0 && inRect(x, y, this.colRect)) {
      this.colDrag = { y, scroll: this.scroll, moved: false };
      return;
    }
    if (phase === "move") {
      const wasLand = this.landBtns.hovered;
      this.landBtns.hovered = this.landBtns.hit(x, y)?.id ?? null;
      const was = this.catBtns.hovered;
      this.catBtns.hovered = this.catBtns.hit(x, y)?.id ?? null;
      // One note when the cursor arrives on a row or a plate, and none while
      // it sits there: a blip per mouse-move event is a rattle, not feedback.
      if (this.catBtns.hovered && this.catBtns.hovered !== was) this.app.chip.blip();
      else if (this.landBtns.hovered?.startsWith("land:") && this.landBtns.hovered !== wasLand) {
        this.app.chip.blip();
      }
      return;
    }
    if (phase !== "down") return;
    const hit = this.landBtns.hit(x, y) ?? this.catBtns.hit(x, y);
    if (!hit || (hit.id !== "lang" && !hit.id.startsWith("locale:"))) this.langOpen = false;
    if (hit) this.press(hit.id);
  }

  private press(id: string): void {
    this.app.chip.select();
    if (id.startsWith("land:")) {
      this.land = id.slice(5) as Land;
      this.app.land = this.land;
      return;
    }
    if (id === "auto") {
      void this.autoSelect();
      return;
    }
    if (id === "playground") {
      void this.app.go(new PlaygroundScene(this.app), "forward");
      return;
    }
    // The settings row: each of these used to be a function key only (F7,
    // F1) or not on this screen at all, and a key is not a control.
    if (id === "lang") {
      this.langOpen = !this.langOpen;
      this.app.chip.blip();
      return;
    }
    if (id.startsWith("locale:")) {
      this.langOpen = false;
      void setLocale(id.slice(7) as ReturnType<typeof locale>);
      this.app.chip.select();
      return;
    }
    if (id === "orient") {
      this.app.cycleOrientation();
      this.app.chip.blip();
      return;
    }
    if (id === "theme") {
      const next = nextCodeTheme();
      setCodeTheme(next);
      writePref(CODE_THEME_KEY, next);
      this.app.remeasure();
      this.app.chip.blip();
      return;
    }
    if (id.startsWith("cat:")) {
      const category = id.slice(4) as Category;
      void this.app.go(new MapScene(this.app, this.land, category), "forward");
    }
  }

  /**
   * Go straight to what this land has next for this player (§4.14d): the
   * first street not cleared, then the ones they failed and still owe, then
   * round the land evenly. The rule is the server's, so the LÖVE client's
   * button sends the same player to the same street.
   */
  private async autoSelect(): Promise<void> {
    if (this.autoBusy) return;
    this.autoBusy = true;
    this.autoNote = t("lands.autoWorking");
    try {
      const { next } = await this.app.client.request("stats.next", { land: this.land });
      if (!next) {
        this.autoNote = t("lands.autoNone");
        return;
      }
      this.autoNote = null;
      // Imported here rather than at the top: `quest.ts` constructs this scene
      // on its way back to the lobby, so a static import would make the two
      // modules a cycle. `app.ts` reaches for the same `await import` on every
      // screen it opens by key, and this method was already async.
      const { QuestScene } = await import("./quest");
      await this.app.go(
        new QuestScene(this.app, next.land, next.category, next.quest_id),
        "forward",
      );
    } catch {
      this.autoNote = t("lands.autoNone");
    } finally {
      this.autoBusy = false;
    }
  }

  wheel(dy: number): void {
    this.scroll = Math.max(0, Math.min(this.overflow, this.scroll + dy));
  }

  key(name: string): void {
    if (name === "left" || name === "right" || name === "a" || name === "d") {
      // A cycle over every land, in the order the plates are drawn, so the
      // keys walk the column the way the eye does.
      const step = name === "left" || name === "a" ? -1 : 1;
      const i = LANDS.indexOf(this.land);
      this.land = LANDS[(i + step + LANDS.length) % LANDS.length];
      this.app.land = this.land;
      this.app.chip.blip();
    }
  }

  draw(g: Ctx): void {
    const { layout } = this.app;
    this.app.clear(g, Theme.void);
    if (!this.app.backdrop) {
      // The flat path's own ground. `bg_night` went away with the old art set;
      // this is the same job done by a picture that still exists.
      //
      // **Cover, not stretch.** It was `drawImage(bg, 0, 0, vw, vh)`, and in a
      // window 1080 wide and 1750 tall that pulls a 3:2 street to 0.6:1 — a
      // 2.3x vertical stretch, which is why the screen was reported as three
      // unrelated rooms tiled down the page. It is one room now, cropped, and
      // clipped to the playfield so it cannot spill into the bands.
      const bg = this.app.assets?.picture("bg_times", layout.isPortrait());
      if (bg) {
        const k = Math.max(layout.vw / bg.naturalWidth, layout.vh / bg.naturalHeight);
        const aw = bg.naturalWidth * k;
        const ah = bg.naturalHeight * k;
        g.save();
        g.globalAlpha = 0.5;
        clipped(g, 0, 0, layout.vw, layout.vh, () =>
          g.drawImage(bg, (layout.vw - aw) / 2, (layout.vh - ah) / 2, aw, ah),
        );
        g.restore();
        fill(g, Theme.void, 0, 0, layout.vw, layout.vh, 0.5);
      }
    }
    header(g, this.app, t("lands.title"));
    // A third of the width was right for two tall plates side by side with the
    // category panel. It is wrong for four: at 1280×720 it leaves a column
    // 379px across, which is under twice `MIN_COL`, so the grid falls back to
    // one column, the plates keep their full height, and **Python ends up
    // entirely below the bottom of the screen** — the same "I only see rust
    // and go" this screen was supposed to have stopped having. Half the width
    // fits two plates of ~285 and still leaves the three category rows more
    // room than they use.
    // Landscape, the redesign's grid: every land on screen at once, four
    // across and two down, in three fifths of the width; the level panel
    // keeps the rest.
    const wide = layout.isPortrait() ? 0.46 : LANDS.length > 2 ? 0.6 : 0.34;
    const f = frame(layout, wide, 0.07);
    const s = f.scale;
    const fonts = ensureFonts(s);
    this.landBtns.reset();
    this.catBtns.reset();

    // --- the two lands -----------------------------------------------------
    // The choice *is* the panel. It used to be two small buttons in the corner
    // of a box with three hundred pixels of nothing under them, which made the
    // single most important decision in the game look like an afterthought.
    // Now the chosen land opens to hold its mascot and its sentence, and the
    // other stays a closed plate — on the house curve, so the swap reads as
    // one thing making room for another.
    arriving(g, f, "left", this.leftIn, () => {
      const gap = Math.round(10 * s);
      const [lx, ly, lw, lh] = f.left;
      this.colRect = f.left;
      // Equal. The chosen land is not a *bigger* plate, it is a *brighter* one
      // — see `drawLandPlate`. A column that resizes its plates as you switch
      // between them draws the eye to the movement rather than to the choice,
      // and at the extremes it looked like a collapsed panel.
      //
      // Equal, and never below the height the contents actually need: share
      // the column out when there is room, and take the floor when there is
      // not, which is what turns the surplus into scroll instead of into
      // four squashed plates.
      // **Two across, when two across fit.** One plate per row is right for two
      // lands and wasteful for four: the plate is the full width of the column
      // and its contents are a 76px mascot and a centred sentence, so a second
      // land fits beside the first without either of them giving up anything
      // that matters. Four lands then occupy the vertical room two used to,
      // and every land is on screen at once — which is the point of this
      // screen. A land you have to go looking for is a land nobody picks.
      //
      // `MIN_COL` is where a plate stops being able to hold its own sentence
      // in a sane number of lines; below it, one column and scroll instead.
      //
      // **Lower on a phone, because there the alternative is worse.** One
      // column of four on a phone is four plates so short that none of them
      // has room for a mascot — and the mascot is most of what tells the
      // lands apart at a glance. Two of two gives each plate half the height
      // and half the width, which is a plate you can actually see somebody
      // standing on. The sentence wraps narrower and is cut to fit, which it
      // is built to do.
      const phone = layout.isPhone();
      const MIN_COL = Math.round((phone ? 150 : layout.isPortrait() ? 260 : 165) * s);
      // The width the heights have to be measured against is decided by the
      // same rule `landGrid` uses, so ask it once for the shape, measure, then
      // ask again for the final geometry. The first call's heights are only
      // ever used to pick a column count, which does not depend on them.
      const shape = landGrid(f.left, LANDS.length, gap, MIN_COL, 0, 0, 0, false, 0);
      // **On a phone every land is on screen, mascot or no mascot.**
      // The floors below are "a plate tall enough to be worth looking at",
      // and on a phone insisting on them made the column taller than the
      // screen: two of the four lands were scrolled out of it, and — with
      // no wheel and no arrow keys — a player had no way to bring them
      // back. C++ and PYTHON had no hit box at all. A land you cannot
      // reach is worse than a land drawn small, so here the plates take
      // the fair share of the column and the mascot goes if it must.
      const grid = landGrid(
        f.left,
        LANDS.length,
        gap,
        MIN_COL,
        // Landscape takes the fair share too: nine lands are three rows of
        // three, and every one of them on screen beats a mascot a few pixels
        // taller with ZIG, LUA and REMIX scrolled out of sight.
        phone || !layout.isPortrait() ? 0 : this.plateHeight(s, shape.pw, 52),
        phone || !layout.isPortrait() ? 0 : this.plateHeight(s, shape.pw),
        LANDS.indexOf(this.land),
        // Follow the selection only on the frame it changed on (and on the
        // first frame, when `followed` is still null), never afterwards.
        this.followed !== this.land,
        this.scroll,
      );
      this.followed = this.land;
      this.overflow = grid.overflow;
      this.scroll = grid.scroll;
      const h = grid.ph;
      const total = grid.total;

      g.save();
      // Clipped, because a plate that is half past the end of the column must
      // stop at the column and not paint over the screen below it.
      g.beginPath();
      g.rect(lx, ly, lw, lh);
      g.clip();
      LANDS.forEach((land, i) => {
        // `update` only chases ids the map already holds, and the plates are
        // the thing that knows which lands exist.
        if (!this.glow.has(`land:${land}`)) this.glow.set(`land:${land}`, 0);
        const { x: px, y: py } = grid.origins[i];
        this.drawLandPlate(
          g,
          [px, py, grid.pw, h],
          land,
          land === this.land,
          this.glow.get(`land:${land}`) ?? 0,
        );
        // The hit box is where the plate *is*, which is the scrolled position
        // — **cut to the column**, as the paint is. A plate scrolled past the
        // column's end is invisible, and on a phone it lies under the
        // category panel; `pointer` tests the plates first, so an uncut box
        // there took the tap meant for BASIC and switched the land instead.
        const top = Math.max(py, ly);
        const bottom = Math.min(py + h, ly + lh);
        if (bottom > top) {
          this.landBtns.add({
            id: `land:${land}`,
            rect: [px, top, grid.pw, bottom - top],
            label: "",
          });
        }
      });
      g.restore();

      if (this.overflow > 0) {
        // A column that scrolls and does not say so is a column nobody
        // scrolls — the same rule the quest brief and the console follow.
        // Three pixels at 35% is a scrollbar you can miss in a lit room, and
        // it was missed: the report that brought us here was "it only scrolls
        // if I click first", from a player who never saw there was more
        // column. Six, and brighter, on a screen whose every other edge is a
        // hard outline.
        const trackW = Math.max(3, Math.round(6 * s));
        const tx = lx + lw - trackW;
        fill(g, Theme.dim, tx, ly, trackW, lh, 0.55);
        const frac = lh / total;
        const barH = Math.max(Math.round(16 * s), Math.floor(lh * frac));
        const by = ly + Math.round((lh - barH) * (this.scroll / this.overflow));
        fill(g, landColour(this.land), tx, by, trackW, barH, 1);
      }
    });

    // --- the three categories ---------------------------------------------
    arriving(g, f, "right", this.rightIn, () => {
      const row = this.lands.find((l) => l.land === this.land);
      // A fixed order, not the server's. `world.lands` does not promise one, and
      // a map whose rows move between sessions is a map you cannot learn. The
      // rows are the roads this land has (SPEC §0): a fifth one on RUST, two
      // on REMIX, four everywhere else.
      const ORDER = roadsOf(this.land);
      const cats: CategorySummary[] = row
        ? ORDER.map((c) => row.categories.find((x) => x.category === c)).filter(
            (c): c is CategorySummary => c !== undefined,
          )
        : ORDER.map((category) => ({
            category,
            total: 0,
            cleared: 0,
            stars: 0,
            open: false,
          }));

      const gap = Math.round(8 * s);
      // One panel, filling the column. There is no decorative band any more:
      // the row of neon signs that used to live above this was six blank
      // coloured slabs, and it read as a debug draw that had escaped rather
      // than as a street — which is exactly what it was reported as. A screen
      // that asks the game's one real question should not be decorated by
      // something nobody can name.
      const right = titledPanel(
        g,
        f.right,
        t("lands.category", { land: landName(this.land) }),
        Theme.coin,
      );

      // The record, inside the panel and above the rows, with room round it.
      // It used to be a thin strip wedged between two panels with no breathing
      // space on either side.
      const rec = this.record(this.land);
      const recH = fonts.stationSm.height + Math.round(14 * s);
      const minRowH = Math.max(layout.minTouchH(), Math.round(fonts.button.height + 52 * s));
      // The AUTO SELECT / language row's height, and the least the tile may be.
      const playH = Math.max(
        layout.minTouchH(),
        fonts.button.height + 20,
        fonts.small.height * 2 + Math.round(4 * s),
      );
      // **The CODE PLAYGROUND tile leads the column.** It is the main feature
      // of this screen after the land itself (docs/agent.md): a scratchpad
      // with a compiler and the Rust coder behind it. It used to be a strip
      // at the foot of the column at a fifth of the height, under the roads
      // and under a row of buttons — the slot a screen gives to the thing it
      // expects nobody to want. Now it is first and the tallest single thing
      // in the column: three tenths of the panel, with its emblem and the
      // coder hovering over it. See `roadColumn` for the order and the fit.
      const tileFull = Math.max(playH, Math.round(Math.min(150 * s, right[3] * 0.3)));
      const floorH = fonts.button.height + Math.round(14 * s);
      // The least a road may be: its name in the small face, padded.
      const textH = fonts.stationSm.height + Math.round(6 * s);
      const col = roadColumn(
        right,
        cats.length,
        gap,
        recH,
        floorH,
        minRowH,
        playH,
        tileFull,
        textH,
      );
      const rowH = col.rows[0]?.[3] ?? floorH;

      // The tile, first.
      // Title only when the tile is down to a button; anything taller has
      // room for the coder and, if it fits, the sentence.
      this.drawPlaygroundTile(g, col.tile, s, col.tile[3] < Math.round(playH * 1.35));
      this.landBtns.add({
        id: "playground",
        rect: col.tile,
        label: t("lands.codePlayground"),
      });

      const [recX, recY, , recShown] = col.record;
      // Given up to the roads when the column is short (see `roadColumn`).
      if (recShown > 0) {
        fill(g, Theme.navy, recX, recY, right[2], recH, 0.9);
        fill(g, landColour(this.land), recX, recY, Math.round(3 * s), recH);
        g.fillStyle = css(Theme.cream);
        printf(
          g,
          fonts.stationSm,
          rec.total > 0
            ? t("lands.clearedOf", { cleared: rec.cleared, total: rec.total })
            : t("lands.nothingYet"),
          right[0] + Math.round(12 * s),
          recY + Math.round(7 * s),
          right[2] - Math.round(24 * s),
          "left",
        );
        g.fillStyle = css(Theme.coin);
        printf(
          g,
          fonts.stationSm,
          `★ ${rec.stars}`,
          right[0],
          recY + Math.round(7 * s),
          right[2] - Math.round(12 * s),
          "right",
        );
        if (rec.total > 0) {
          fill(
            g,
            Theme.admit,
            right[0],
            recY + recH - 2,
            Math.round((right[2] * rec.cleared) / rec.total),
            2,
          );
        }
      }

      // The rows share what the column has, under the tile and the record
      // and above the buttons. Both heights are preferences, not floors —
      // including the finger floor: in a phone's browser, with its own chrome
      // taking a fifth of the screen, three rows at `minTouchH` ran under the
      // two buttons below them and HACKER was a road nobody could see. A row
      // shorter than a fingertip can still be read and still be tapped; a row
      // behind a button cannot. `roadColumn` did the arithmetic above.

      // **One column for the counts, decided once for every row.** Each row
      // used to decide alone whether its count fitted beside its name, and
      // ADVANCED — the widest name — dropped its count under itself while
      // BASIC and HACKER kept theirs inline, so the three numbers sat at
      // three different places. The column is measured against the text
      // width a row with an emblem has, which is the narrowest, and the
      // count's right edge is the same for every row that keeps it inline.
      const countText = (c: CategorySummary) => {
        const missing = c.total > 0 && !c.open;
        return missing
          ? t("lands.notInstalled")
          : c.total === 0
            ? t("lands.empty")
            : `${c.cleared}/${c.total}  ★${c.stars}`;
      };

      cats.forEach((c, ci) => {
        // Where this road goes: one column, or two abreast on a short one.
        const [rowX, y, barW] = col.rows[ci];
        // Nothing is *locked* (PROTOCOL §4.7): a road with streets in it is a
        // road you may walk down today, whatever you have cleared. `open` is
        // still read, but it no longer means "not yet" — it means the pack did
        // not import, which is a fault and not a rule, and the row says which
        // of the two kinds of nothing it is rather than just going grey.
        const missing = c.total > 0 && !c.open;
        const empty = c.total === 0 || missing;
        const id = `cat:${c.category}`;
        if (!this.glow.has(id)) this.glow.set(id, 0);
        const lit = this.glow.get(id) ?? 0;
        const slide = Math.round(lit * 8 * s);
        const rx = rowX + slide;
        const accent = landColour(this.land);

        // A level tile, as the redesign draws it: rounded glass, the level's
        // Grok icon on the left, its name in the land's light, the count on
        // the right and a progress bar along the foot. The sheet roads lead
        // in gold; the one under the cursor lifts in the land's colour.
        const lead = isSheet(c.category) && !empty;
        const r = Math.round(9 * s);
        g.save();
        roundRect(g, rx, y + 1, barW, rowH - 2, r);
        g.fillStyle = css([0.04, 0.06, 0.18, 1], empty ? 0.45 : 0.82);
        g.fill();
        if (lit > 0.01) {
          g.fillStyle = css(accent, 0.14 * lit);
          g.fill();
        }
        g.strokeStyle = css(
          lead ? Theme.coin : lit > 0.01 ? accent : Theme.cream,
          lead ? 0.55 + 0.4 * lit : lit > 0.01 ? 0.4 + 0.5 * lit : 0.1,
        );
        g.lineWidth = lit > 0.01 ? 1.5 : 1;
        roundRect(g, rx + 0.5, y + 1.5, barW - 1, rowH - 3, r);
        g.stroke();
        g.restore();

        const pad = Math.round(8 * s);
        const bw0 = (from: number) => Math.max(0, rx + barW - pad - from);
        const icon = this.app.assets?.picture(CAT_ICON[c.category] ?? "cat_basic") ?? null;
        const iconS = Math.max(0, Math.min(rowH - pad * 2, Math.round(40 * s)));
        let tx = rx + pad;
        if (icon && iconS >= Math.round(16 * s)) {
          g.save();
          g.imageSmoothingEnabled = false;
          g.globalAlpha = empty ? 0.4 : 1;
          g.drawImage(icon, tx, y + (rowH - iconS) / 2, iconS, iconS);
          g.restore();
          tx += iconS + pad;
        }
        const catName = t(`map.${c.category}` as "map.basic");
        const count = countText(c);
        const cw = width(fonts.stationSm, count);
        const nameFont = fonts.stationSm;
        const tw = Math.max(0, rx + barW - pad - tx);
        const barH = Math.max(3, Math.round(5 * s));
        // What the level is, in a line, when the tile is tall enough for it.
        // A CJK line inks taller than its nominal height (the fallback face's
        // ascent), so the room it needs is measured with a margin, and the
        // whole block is never set above the tile's own top edge.
        const lineRoom = (h: number) => Math.round(h * (cjkFloor() > 0 ? 1.35 : 1.1));
        const blurb =
          rowH >=
          lineRoom(nameFont.height) + lineRoom(fonts.small.height) + barH + Math.round(16 * s);
        const blockH =
          nameFont.height +
          (blurb ? fonts.small.height : 0) +
          Math.max(barH, fonts.stationSm.height) +
          Math.round(5 * s);
        const midY = Math.max(y + Math.round(4 * s), y + (rowH - blockH) / 2);
        g.fillStyle = css(empty ? Theme.dim : lead ? Theme.coin : Theme.cream);
        printf(g, nameFont, elide(nameFont, catName.toUpperCase(), tw), tx, midY, tw, "left");
        if (blurb) {
          const line = CAT_LINE[c.category]();
          g.fillStyle = css(Theme.cream, empty ? 0.3 : 0.6);
          printf(
            g,
            fonts.small,
            elide(fonts.small, line, bw0(tx)),
            tx,
            midY + nameFont.height,
            bw0(tx),
            "left",
          );
        }
        const by = midY + nameFont.height + (blurb ? fonts.small.height : 0) + Math.round(4 * s);
        // The count at the right of the bar's line; the bar takes the rest.
        g.fillStyle = css(empty ? Theme.dim : Theme.coin, 0.9);
        printf(
          g,
          fonts.stationSm,
          count,
          rx,
          by + barH / 2 - fonts.stationSm.height / 2,
          barW - pad,
          "right",
        );
        const bw = Math.max(0, rx + barW - pad - tx - cw - pad);
        g.save();
        roundRect(g, tx, by, bw, barH, barH / 2);
        g.fillStyle = css([0.02, 0.03, 0.1, 1], 0.9);
        g.fill();
        if (c.total > 0 && c.cleared > 0) {
          roundRect(g, tx, by, Math.max(barH, (bw * c.cleared) / c.total), barH, barH / 2);
          g.fillStyle = css(c.cleared >= c.total ? Theme.admit : accent);
          g.fill();
        }
        g.restore();
        // The chevron that says a row is a door. It only exists while the row
        // is lit, and it nudges with the same value the row slides on.
        if (lit > 0.02 && !empty) {
          const cxx = rx + barW - Math.round(16 * s) + lit * Math.round(4 * s);
          const cy = y + rowH / 2;
          const r = Math.round(7 * s);
          g.fillStyle = css(Theme.coin, lit);
          g.beginPath();
          g.moveTo(cxx - r, cy - r);
          g.lineTo(cxx, cy);
          g.lineTo(cxx - r, cy + r);
          g.closePath();
          g.fill();
        }

        // The padlock is for this and only this: a road whose pack is not on
        // the server. It is never drawn on the map, where nothing is locked.
        const badge = missing ? this.app.assets?.picture("badge_locked") : null;
        if (badge) {
          const bh2 = Math.min(rowH - Math.round(16 * s), Math.round(34 * s));
          g.save();
          g.globalAlpha = 0.75;
          g.drawImage(badge, rx + barW - bh2 - Math.round(12 * s), y + (rowH - bh2) / 2, bh2, bh2);
          g.restore();
        }
        this.catBtns.add({
          id,
          rect: [rowX, y, barW, rowH],
          label: "",
          dim: empty,
        });
      });

      // The one button on this screen that answers "I do not know what to
      // practise". It asks the server rather than guessing, because the
      // ranking is SPEC §1.2's and both clients must agree on it.
      // The language, named in itself, at the right end of the same row —
      // the login card's button, on the screen a player comes back to
      // between every map. Sized to the widest language name so it does not
      // change width as it cycles, and capped so AUTO SELECT keeps its own.
      // AUTO SELECT, then the settings row: the language (a list, not a
      // cycle), the screen's orientation and the code theme, each saying the
      // state it is in.
      const langLabel = `${LOCALES.find((l) => l.id === locale())?.label ?? "ENGLISH"} ${this.langOpen ? "▴" : "▾"}`;
      const choice = layout.choice;
      const orientLabel =
        choice === null
          ? t("pg.orientAuto")
          : choice === "portrait"
            ? t("pg.orientPort")
            : t("pg.orientLand");
      const themeLabel = t(getCodeTheme() === "light" ? "code.themeLight" : "code.themeDark");
      const sgap = Math.round(6 * s);
      const settings = [
        { id: "lang", label: langLabel },
        { id: "orient", label: orientLabel },
        { id: "theme", label: themeLabel },
      ];
      const sw = settings.map(
        (b) => btnBox(fonts.button, [b.label], 0, btnPad(fonts.button), layout.minTouchH())[0],
      );
      const lw = sw.reduce((a, b) => a + b + sgap, 0);
      const [aw] = btnBox(
        fonts.button,
        [t("lands.autoSelect")],
        0,
        btnPad(fonts.button),
        layout.minTouchH(),
      );
      const abw = Math.min(Math.max(aw, Math.round(right[2] * 0.3)), right[2] - lw);
      const aby = col.buttons[1];
      const ahov = this.landBtns.hovered === "auto";
      pixBtn(g, fonts.button, right[0], aby, abw, playH, t("lands.autoSelect"), {
        hover: ahov,
        quiet: !ahov,
      });
      // Only where it has room to be a sentence: squeezed between the two
      // buttons it was "next / uncle…", which said nothing.
      const noteW = right[2] - abw - lw - gap - Math.round(24 * s);
      if (noteW >= Math.round(260 * s))
        noteBeside(
          g,
          fonts.small,
          this.autoNote ?? t("lands.autoNote"),
          right[0] + abw + Math.round(12 * s),
          aby,
          noteW,
          playH,
        );
      this.landBtns.add({
        id: "auto",
        rect: [right[0], aby, abw, playH],
        label: t("lands.autoSelect"),
      });
      let sx = right[0] + right[2] - lw + sgap;
      settings.forEach((b, i) => {
        const hov = this.landBtns.hovered === b.id;
        const lit = b.id === "lang" && this.langOpen;
        pixBtn(g, fonts.button, sx, aby, sw[i], playH, b.label, {
          hover: hov,
          quiet: !hov && !lit,
          lit,
        });
        this.landBtns.add({ id: b.id, rect: [sx, aby, sw[i], playH], label: b.label });
        sx += sw[i] + sgap;
      });
      // The language list, open: six names in their own scripts, dropped up
      // over the panel, the one in use lit. Ahead of the level tiles in the
      // hit order (landBtns is asked first), so it takes the press.
      if (this.langOpen) {
        const lbx = right[0] + right[2] - lw + sgap;
        const iw = Math.max(
          sw[0],
          ...LOCALES.map(
            (l) => btnBox(fonts.button, [l.label], 0, btnPad(fonts.button), layout.minTouchH())[0],
          ),
        );
        const step = playH + sgap;
        const pad = Math.round(6 * s);
        const ph = LOCALES.length * step - sgap + pad * 2;
        const py = aby - sgap - ph;
        g.save();
        g.shadowColor = "rgba(0,0,0,0.6)";
        g.shadowBlur = Math.round(16 * s);
        g.fillStyle = css(Theme.void, 0.97);
        roundRect(g, lbx, py, iw + pad * 2, ph, Math.round(8 * s));
        g.fill();
        g.restore();
        LOCALES.forEach((l, i) => {
          const id = `locale:${l.id}`;
          const by = py + pad + i * step;
          const on = l.id === locale();
          const hov = this.landBtns.hovered === id;
          pixBtn(g, fonts.button, lbx + pad, by, iw, playH, l.label, {
            lit: on || hov,
            quiet: !on && !hov,
          });
          this.landBtns.add({ id, rect: [lbx + pad, by, iw, playH], label: l.label });
        });
      }

      if (this.error) {
        g.fillStyle = css(Theme.red);
        printf(
          g,
          fonts.small,
          this.error,
          right[0],
          right[1] + right[3] - fonts.small.height,
          right[2],
          "center",
        );
      }
    });

    footer(g, layout, t("lands.footer"));
  }
}
