/**
 * The playground: a scratchpad with a compiler behind it.
 *
 * No quest, no tests, no verdict (PROTOCOL §4.9c). You write Rust or Go, you
 * press RUN, and it prints what it prints. The one rule that separates this
 * screen from every other screen in the game is that **a playground run is not
 * part of your record** — it is not an attempt, it does not feed the drills and
 * it cannot cost a star. That is the opposite of the quest RUN rule and it is
 * deliberate: this is where somebody writes something broken on purpose to see
 * what the compiler says about it, and counting that against them would make
 * the scratchpad the most expensive screen in the game.
 *
 * The other rule is that **the text is the whole point**. There is no starter
 * to fall back on and nothing on the server to re-derive it from, so it is
 * saved three times over: on a debounce while typing, when the window loses
 * focus, and when the screen is left — and it is mirrored into this browser's
 * `localStorage` on every keystroke, so a reload, a closed tab or a dropped
 * socket cannot cost work either.
 *
 * And **nothing is overwritten without asking**. A save from another of this
 * player's devices arrives as `playground.updated` (§4.22); a clean pad takes
 * it, and a pad with unsaved typing stops and asks — the other device's text,
 * or this one's over the top of it (`remoteSaveAction`, `resolveConflict`).
 */
import type { App, Scene } from "../app";
import { elide, ensureFonts, inkCentreY, printf, width, wrap, type Font } from "../engine/text";
import { css, Theme, type RGBA } from "../engine/theme";
import { burstPlan } from "../engine/burst";
import { remoteSaveAction } from "../net/remote";
// The playground's buttons are the compact rounded ones, under the names the
// rest of the game uses for its pixel ones.
import {
  roundBox as btnBox,
  roundPad as btnPad,
  clipped,
  fill,
  inRect,
  roundBtn as pixBtn,
  roundGap,
  roundRect,
  roundRowsIn as rowsIn,
  well,
  type Ctx,
  type Rect,
} from "../engine/ui";
import {
  Buttons,
  footer,
  frame,
  header,
  landColour,
  titledPanel,
  landName,
  withFx,
} from "../ui/chrome";
import { sourceSeed, waveDots, waveLine } from "../ui/wave";
import { ScorePop, veiled } from "../ui/scorepop";
import { MenuFx, Rise, staggered } from "../ui/menufx";
import { seconds, Tween } from "../engine/motion";
import { CODE_FACE_KEY, Editor, MAIN_FILE } from "../ui/editor";
import { CodeFx } from "../ui/codefx";
import { PlayFx } from "../gfx/playfx";
import { CompileFx } from "../gfx/compilefx";
import { Popups } from "../ui/popups";
import { Combo } from "../ui/combo";
import {
  GOAL_FIXES,
  GOAL_LANGS,
  GOAL_RUNS,
  localStore,
  readToday,
  recordRun,
  streak,
  type Today,
} from "../ui/today";
import { clearPlan, comboPlan, shockPlan } from "../engine/burst";
import type { EditEvent } from "../ui/editor";
import {
  CODE_THEME_KEY,
  codeWellFace,
  getCodeTheme,
  nextCodeTheme,
  setCodeTheme,
} from "../ui/codetheme";
import {
  COMPUTERS,
  type Computer,
  COMPUTER_FACE,
  COMPUTER_KEY,
  COMPUTER_NAME,
  TUBE,
  runMessage,
  getComputer,
  nextComputer,
  setComputer,
  showComputer,
} from "../ui/computer";
import { RetroScreen } from "../gfx/retroscreen";
import { drawMonitor } from "../ui/monitor";
import { Coder } from "../ui/agent/coder";
import { HintPop } from "../ui/hint";
import { askHint } from "../ai/hint";
import { needsKey, PROVIDER_NAME, readKey, readModel, readProvider } from "../ai/prefs";
import {
  CODE_FACE_NAME,
  CODE_FACES,
  type CodeFace,
  getCodeFace,
  loadCodeFace,
  setCodeFace,
} from "../engine/text";
import {
  AUTO_RUN_KEY,
  CODE_SIZE_KEY,
  FX_KEY,
  FX_LEVELS,
  type FxLevel,
  CODE_SIZE_MAX,
  CODE_SIZE_MIN,
  CODE_SIZE_STEP,
  STDERR_KEY,
  readNumberPref,
  readPref,
  writePref,
} from "../ui/prefs";
import { Overlay } from "../ui/overlay";
import { ToolFilter } from "../ui/toolfilter";
import { clipMessage, copyText, readText } from "../ui/clip";
import { LogBuffer } from "../net/logbuf";
import { WireError } from "../net/client";
import { isLang, LANGS, playerText } from "../net/protocol";
import { localeInfo, onLocale, t, tEn } from "../i18n";
import type { Lang, PlaygroundRun, RunStage, SnippetBrief, Snippet } from "../net/protocol";
import { LandsScene } from "./lands";
import {
  isUnlocked,
  keep,
  MAX_ACCOUNT_INDEX,
  recall,
  signMessage,
  unlock,
  wipe,
} from "../wallet/wallet";
import { INDEX_PREF } from "./login";
import { deterministicUsername } from "../wallet/username";

/**
 * Where the local mirror of the open pad lives: **in this browser, under this
 * account**.
 *
 * `localStorage`, so the draft outlives the tab: a reload, a tab closed by
 * accident, a browser restarted, an iPad that evicted the page in the
 * background. It was `sessionStorage` for a while, which survives a reload
 * and nothing else — and a tablet that throws a background tab away does not
 * reload it, it opens it again, fresh, with the session store empty.
 *
 * The address is in the key, and that is what keeps it safe to share across
 * tabs. With one origin-wide key, two tabs signed in as two accounts handed
 * one account's unsaved draft to the other, carrying a snippet id that was not
 * theirs into the next autosave (the server refused it — `snippets::get`
 * scopes by address — so it showed the wrong text and then failed). Keyed by
 * address, another account never sees the draft, and one tab signing out and
 * back in as somebody else does not carry it across.
 *
 * What sharing does mean: two tabs open as the *same* account keep one mirror
 * between them, and the last keystroke anywhere is what it holds. That is
 * only the fallback, though — see `TAB_KEY` for what a reload reads first.
 */
const LOCAL_KEY = (address: string) => `cwbhacker.playground.${address.toLowerCase()}`;

/**
 * The same mirror again, in `sessionStorage`: **this tab's own pad**.
 *
 * With only the shared key, two tabs on one account — Rust in one, Go in the
 * other — each wrote it on every keystroke, and whichever reloaded came back
 * on the *other* tab's pad, id and all. The session store is per tab and
 * survives a reload, so a tab reads its own copy first and never picks up
 * another's. Only a tab that has none — new, or thrown away by an iPad and
 * opened fresh — falls back to `LOCAL_KEY`, the last pad typed in anywhere.
 *
 * Not the same string as `LOCAL_KEY`: that one, in `sessionStorage`, is a draft
 * from before the mirror moved to `localStorage`, and is moved over and removed.
 */
const TAB_KEY = (address: string) => `cwbhacker.playground.tab.${address.toLowerCase()}`;

/**
 * The single shared key the mirror used before it was keyed by account.
 *
 * Removed rather than migrated. Whose draft it is cannot be known from the
 * outside, and handing it to whichever account opens the playground first
 * would be the bug the per-account key fixed, with a coin toss in front of it.
 */
const LEGACY_LOCAL_KEY = "cwbhacker.playground";
/** The monitor CONSOLE borrows when the computer is NORMAL: green phosphor. */
const CONSOLE_MACHINE = "apple2" as const;
/** The machine CONSOLE lends when the pad's own computer is NORMAL. */
const CONSOLE_MACHINE_KEY = "pg.consoleMachine";
/** The machines' names as short as a key cap. */
const MACHINE_SHORT: Record<"apple2" | "msx" | "amiga", string> = {
  apple2: "APPLE ][",
  msx: "MSX",
  amiga: "AMIGA",
};
type Machine = Exclude<Computer, "normal">;
const MACHINES = COMPUTERS.filter((c): c is Machine => c !== "normal");
function consoleMachine(): Machine {
  const v = readPref(CONSOLE_MACHINE_KEY);
  return MACHINES.includes(v as Machine) ? (v as Machine) : CONSOLE_MACHINE;
}
/** How long after the last keystroke the autosave fires. */
const AUTOSAVE_AFTER = 2.5;

const STARTER: Record<Lang, string> = {
  // A Rust scratchpad has the crate shelf (PROTOCOL §4.9c), and the starter
  // uses every crate on it once — a line or two each, no unused import, so
  // the pad opens on a working reference for all of them rather than a list.
  rust: [
    "// Every crate on the shelf, used once. Keep what you need, delete the rest.",
    "use std::sync::Arc;",
    "",
    "use anyhow::{Context, Result};",
    "use bytes::Bytes;",
    "use chrono::NaiveDate;",
    "use clap::Parser;",
    "use indexmap::IndexMap;",
    "use itertools::Itertools;",
    "use parking_lot::Mutex;",
    "use rand::{rngs::StdRng, RngExt, SeedableRng};",
    "use rayon::prelude::*;",
    "use regex::Regex;",
    "use serde::{Deserialize, Serialize};",
    "use thiserror::Error;",
    "use tokio::sync::mpsc;",
    "use uuid::Uuid;",
    "",
    "#[derive(Debug, Serialize, Deserialize)]",
    "struct Receipt {",
    "    merchant: String,",
    "    cents: i64,",
    "}",
    "",
    "#[derive(Debug, Error)]",
    "enum TillError {",
    '    #[error("insufficient funds: need {need}, have {have}")]',
    "    Insufficient { need: i64, have: i64 },",
    "}",
    "",
    "#[derive(Parser, Debug)]",
    "struct Cli {",
    "    #[arg(long, default_value_t = 3)]",
    "    workers: usize,",
    "}",
    "",
    "#[tokio::main]",
    "async fn main() -> Result<()> {",
    "    // tracing + tracing-subscriber; `log` records are picked up too",
    "    tracing_subscriber::fmt().with_ansi(false).without_time().with_target(false).init();",
    '    tracing::info!("hello, causewaybay");',
    '    log::info!("the till is open");',
    "",
    "    // clap: a command line, here handed in rather than read from argv",
    '    let cli = Cli::try_parse_from(["pad", "--workers", "2"])?;',
    "",
    "    // serde + serde_json + bincode + bytes + hex",
    '    let receipt = Receipt { merchant: "Lucky Mac".into(), cents: 3800 };',
    "    let json = serde_json::to_string(&receipt)?;",
    "    let packed = Bytes::from(bincode::serde::encode_to_vec(&receipt, bincode::config::standard())?);",
    '    println!("{json}");',
    '    println!("{} bytes: {}", packed.len(), hex::encode(&packed));',
    "",
    "    // toml",
    '    let config: toml::Table = toml::from_str("[till]\\nfloat = 500\\n")?;',
    '    println!("float = {}", config["till"]["float"]);',
    "",
    "    // thiserror + anyhow",
    '    let refused: Result<()> = Err(TillError::Insufficient { need: 300, have: 100 }).context("transfer 1");',
    '    println!("{:#}", refused.unwrap_err());',
    "",
    "    // regex + itertools + indexmap",
    '    let re = Regex::new(r"HK\\$(\\d+)")?;',
    '    let amounts: Vec<i64> = re.captures_iter("HK$30 and HK$12").map(|c| c[1].parse().unwrap()).collect();',
    '    println!("{} = {}", amounts.iter().join(" + "), amounts.iter().sum::<i64>());',
    "    let mut seen = IndexMap::new();",
    '    for merchant in ["SOGO", "Lucky Mac", "SOGO"] {',
    "        *seen.entry(merchant).or_insert(0) += 1;",
    "    }",
    '    println!("{seen:?}");',
    "",
    "    // chrono + rand (seeded) + uuid (v5, so it is the same every run)",
    '    let date = NaiveDate::parse_from_str("2026-10-06", "%Y-%m-%d")?;',
    "    let draw: u32 = StdRng::seed_from_u64(7).random_range(1..=100);",
    '    let id = Uuid::new_v5(&Uuid::NAMESPACE_DNS, b"causewaybay");',
    '    println!("{}  draw {draw}  {id}", date.format("%a %d %b %Y"));',
    "",
    "    // rayon + parking_lot + crossbeam",
    "    let total: i64 = (1..=100i64).into_par_iter().sum();",
    "    let ledger = Arc::new(Mutex::new(0i64));",
    "    crossbeam::scope(|s| {",
    "        for _ in 0..cli.workers {",
    "            let ledger = Arc::clone(&ledger);",
    "            s.spawn(move |_| *ledger.lock() += total);",
    "        }",
    "    })",
    "    .unwrap();",
    '    println!("ledger {}", ledger.lock());',
    "",
    "    // tokio mpsc + futures",
    "    let (tx, mut rx) = mpsc::channel(8);",
    "    for i in 1..=3 {",
    "        let tx = tx.clone();",
    "        tokio::spawn(async move { tx.send(i * 10).await.unwrap() });",
    "    }",
    "    drop(tx);",
    "    let mut got = Vec::new();",
    "    while let Some(v) = rx.recv().await {",
    "        got.push(v);",
    "    }",
    "    got.sort();",
    "    let doubled = futures::future::join_all(got.iter().map(|v| async move { v * 2 })).await;",
    '    println!("{got:?} -> {doubled:?}");',
    "",
    "    // rusqlite, in memory",
    "    let db = rusqlite::Connection::open_in_memory()?;",
    '    db.execute_batch("CREATE TABLE t(cents INTEGER); INSERT INTO t VALUES (3800), (12500);")?;',
    '    let sum: i64 = db.query_row("SELECT sum(cents) FROM t", [], |r| r.get(0))?;',
    '    println!("sqlite sum {sum}");',
    "",
    "    // reqwest: a client, and no request — the pad may have no network",
    "    let _client = reqwest::Client::new();",
    "    Ok(())",
    "}",
    "",
    "",
  ].join("\n"),
  go: 'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hello, causewaybay")\n}\n',
  cpp: '#include <iostream>\n\nint main() {\n    std::cout << "hello, causewaybay\\n";\n}\n',
  python: 'print("hello, causewaybay")\n',
  // The scratchpad opens on the import, because a PyTorch Lang scratchpad
  // without it is four keystrokes from being a Python Lang scratchpad.
  pytorch: 'import torch\n\nprint("hello, causewaybay", torch.tensor([1, 2, 3]).tolist())\n',
  // Standard input the one way every TypeScript Lang quest reads it: the
  // runner has no @types/node, only the few declarations `node.d.ts` gives,
  // and `require("fs").readFileSync(0, "utf8")` is the idiom it declares.
  typescript:
    'const input: string = require("fs").readFileSync(0, "utf8");\n\nconsole.log("hello, causewaybay");\n',
  // Zig 0.16's whole hello: the writer is buffered and has to be flushed,
  // and `main` takes the `Init` that carries the io and the allocator, so a
  // scratchpad that opens on this has the two things every Zig Land quest
  // needs and would otherwise have to be looked up.
  zig: 'const std = @import("std");\n\npub fn main(init: std.process.Init) !void {\n    var buf: [256]u8 = undefined;\n    var out = std.Io.File.stdout().writerStreaming(init.io, &buf);\n    const w = &out.interface;\n    try w.print("hello, causewaybay\\n", .{});\n    try w.flush();\n}\n',
  lua: 'print("hello, causewaybay")\n',
};

/** The outcomes as the poster prints them: English, whatever the screen is in. */
const EN_OUTCOME: Record<PlaygroundRun["outcome"], string> = {
  ok: tEn("pg.ran"),
  compile_error: tEn("pg.didNotCompile"),
  runtime_error: tEn("pg.stopped"),
  timeout: tEn("pg.timedOut"),
  output_limit: tEn("pg.tooMuch"),
  cancelled: tEn("pg.cancelled"),
};

const OUTCOME: Record<PlaygroundRun["outcome"], () => string> = {
  ok: () => t("pg.ran"),
  compile_error: () => t("pg.didNotCompile"),
  runtime_error: () => t("pg.stopped"),
  timeout: () => t("pg.timedOut"),
  output_limit: () => t("pg.tooMuch"),
  cancelled: () => t("pg.cancelled"),
};

/**
 * What a reconnect has to ask for again (PROTOCOL §6.5), in order.
 *
 * The list always; the pad and its room only when the pad has a server id —
 * an unsaved pad has nothing on the server that could have changed, and a
 * room only exists once the pad does.
 */
export function resyncSteps(heldId: string | null): Array<"list" | "pad" | "room"> {
  return heldId === null ? ["list"] : ["list", "pad", "room"];
}

/**
 * Whether the server's copy of the open pad is not the one this screen last
 * saved or loaded — that is, whether something happened to it elsewhere.
 *
 * Against the saved baseline, deliberately, and not against the editor: a
 * live `playground.updated` only ever arrives because somebody saved, but a
 * reconnect fetches the pad whether or not anybody did, and comparing that
 * with a buffer full of unsaved typing says "changed" about one's own edits
 * — a chime, a burst and "updated on another device" for nothing.
 */
export function snippetDiffers(
  snippet: { source: string; lang: Lang; name: string; stdin?: string },
  saved: { source: string; lang: Lang; name: string; stdin: string },
): boolean {
  return (
    snippet.source !== saved.source ||
    snippet.lang !== saved.lang ||
    snippet.name !== saved.name ||
    (snippet.stdin ?? "") !== saved.stdin
  );
}

/**
 * CONSOLE's one line: what the last run came to, the way an old machine says
 * it — `OK`, or the first error and the line it is on, and nothing more.
 *
 * The compiler's own diagnostics first, the first *error* among them, since
 * warnings come before it as often as not. Without any, the first stderr line
 * that says `error`, with the line number taken from the `file:line:col`
 * rustc puts under it and Go puts in front of it.
 */
export function consoleLine(run: PlaygroundRun | null, stage: RunStage | "idle"): string {
  if (stage !== "idle") return t("pg.consoleBusy");
  if (!run) return t("pg.consoleReady");
  const lines = run.stderr
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const first = (re: RegExp) => lines.find((l) => re.test(l)) ?? lines[0] ?? "";
  switch (run.outcome) {
    case "ok":
      return t("pg.consoleOk", { compile: run.compile_ms, run: run.run_ms });
    case "timeout":
      return t("pg.consoleTimeout");
    case "cancelled":
      return t("pg.consoleStopped");
    case "output_limit":
      return t("pg.consoleLimit");
    case "runtime_error":
      return t("pg.consoleCrash", {
        code: run.exit_code ?? "?",
        msg: first(/panic|error|fatal/i),
      });
    case "compile_error": {
      const d = run.diagnostics.find((x) => x.kind === "error") ?? run.diagnostics[0];
      if (d) {
        const msg = `${d.code ? d.code + " " : ""}${d.message}`;
        return d.line === null
          ? t("pg.consoleErr", { msg })
          : t("pg.consoleErrAt", { line: d.line, msg });
      }
      // Go's lines do not say `error`; they start with the place instead.
      const at = lines.findIndex((l) => /error|^[\w./-]+\.\w+:\d+:\d+:/i.test(l));
      const head = lines[Math.max(at, 0)] ?? "";
      const place = lines
        .slice(Math.max(at, 0))
        .map((l) => /[\w./-]+\.\w+:(\d+):\d+/.exec(l))
        .find((m) => m !== null);
      // Go's `./main.go:5:2: undefined: x` carries its place in front.
      const msg = head.replace(/^[\w./-]+\.\w+:\d+:\d+:\s*/, "");
      return place
        ? t("pg.consoleErrAt", { line: place[1], msg })
        : t("pg.consoleErr", { msg: msg || t("pg.didNotCompile") });
    }
  }
}

/**
 * CONSOLE's other line: what the program printed, in one line — the last
 * non-empty line of stdout, as a terminal leaves it on screen. Empty when
 * nothing has run, or the run never got as far as running.
 */
export function consoleOutput(run: PlaygroundRun | null, stage: RunStage | "idle"): string {
  if (stage !== "idle" || !run || run.outcome === "compile_error") return "";
  const lines = run.stdout
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  return lines.length ? lines[lines.length - 1] : t("pg.consoleNoOutput");
}

/**
 * The box a toolbar item is laid out in: its own label's, or the widest of
 * the labels it can wear (`fit`), so a button that changes its word in
 * place keeps one size and the row after it does not move.
 */
function fitBox(
  box: (label: string) => [number, number],
  item: { label: string; fit?: string[] },
): [number, number] {
  return fitLabels(item)
    .map(box)
    .reduce((a, b) => (b[0] > a[0] ? b : a));
}

/** The labels an item is measured by: `fit` when it has one. */
function fitLabels(item: { label: string; fit?: string[] }): string[] {
  return item.fit ?? [item.label];
}

/** The output banner's word for an outcome: short, loud, a game's. */
function bannerTitle(o: PlaygroundRun["outcome"]): string {
  switch (o) {
    case "ok":
      return t("pg.fxClear");
    case "compile_error":
      return t("pg.fxBuild");
    case "runtime_error":
      return t("pg.fxCrash");
    case "timeout":
      return t("pg.fxTimeout");
    case "output_limit":
      return t("pg.fxFlood");
    case "cancelled":
      return t("pg.fxStopped");
  }
}

/** Everything a program printed, on one line: its lines joined by " · ". */
function oneLine(text: string): string {
  return text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "")
    .join("  ·  ");
}

/** The save slots' two-letter badges, one per land. */
const LANG_BADGE: Partial<Record<string, string>> = {
  rust: "RS",
  go: "GO",
  cpp: "C+",
  python: "PY",
  pytorch: "PT",
  typescript: "TS",
  zig: "ZG",
  lua: "LU",
};

/** How many runs the strip under the output remembers. */
const RECENT_RUNS = 16;

/**
 * Where a failed run went wrong, for the hit on the line: the line (1-based)
 * and the compiler's code, from the diagnostics first and the stderr's
 * `file:line:col` after — the same reading `consoleLine` does.
 */
export function errorAt(run: PlaygroundRun): { line: number | null; code: string } {
  const d = run.diagnostics.find((x) => x.kind === "error") ?? run.diagnostics[0];
  if (d) return { line: d.line, code: d.code ?? "" };
  const text = run.stderr.replace(/\x1b\[[0-9;]*m/g, "");
  const place = /[\w./-]+\.\w+:(\d+):\d+/.exec(text);
  const code = /error\[(E\d+)\]/.exec(text);
  return { line: place ? Number(place[1]) : null, code: code ? code[1] : "" };
}

/**
 * The open scratchpad. `dirty` is mirrored with it: text that never reached the
 * server must be able to say so after a reload, or the next visit would fetch
 * the older server copy over the top of it and the loss would be silent.
 */
type Held = {
  id: string | null;
  name: string;
  lang: Lang;
  source: string;
  /** What the program reads. Part of the pad, not of the session. */
  stdin: string;
  dirty?: boolean;
};

/** The four things a save carries, as the server last confirmed them. */
type SavedCopy = { source: string; lang: Lang; name: string; stdin: string };

/**
 * The name an unsaved pad wears until somebody gives it one.
 *
 * A sentinel rather than a name: the screen shows it translated, the server
 * is never told it, and RENAME treats a pad still wearing it as unnamed.
 */
const SCRATCH = "SCRATCH";

/** The shortest a pressed RUN's compile animation is on screen. */
const MIN_SHOW_MS = 1000;
/** A press on the RUN button this soon after RUN is a double tap, not STOP. */
const STOP_GUARD_MS = 400;

export class PlaygroundScene implements Scene {
  readonly name = "playground";
  readonly mood = "lands" as const;
  /** Read by `App` to tint the city: the language you are writing in. */
  land: Lang = "rust";

  private editor: Editor | null = null;
  private overlay: Overlay | null = null;
  private readonly stdinEl: HTMLTextAreaElement;
  private stdinOverlay: Overlay | null = null;
  /**
   * RENAME: the pad's own name, edited in place.
   *
   * A one-line field rather than a dialogue, because the name is already
   * drawn at the top of this panel and the honest way to change a thing you
   * can see is to type over it. Null when nobody is renaming.
   */
  private readonly nameEl: HTMLInputElement;
  private nameOverlay: Overlay | null = null;
  private renaming = false;
  /**
   * Narrowing the list by name.
   *
   * The pads are a flat list in most-recently-touched order, which is the
   * right order to have and the wrong one to hunt through: by the time
   * somebody has a dozen named scratchpads, the one they want is the one they
   * remember the name of. Shown once there are enough of them to be worth it.
   */
  private readonly searchEl: HTMLInputElement;
  private searchOverlay: Overlay | null = null;
  private query = "";

  private snippets: SnippetBrief[] = [];
  /**
   * How many pads the shelf holds, as the server says in `playground.list`.
   * The bar under the list is drawn against it; null until an answer says.
   */
  private shelfLimit: number | null = null;
  /** BACKUP is packing a zip; a second press while it does is dropped. */
  private backingUp = false;
  /** CLEAR ALL is deleting; nothing else touches the shelf meanwhile. */
  private clearing = false;
  /**
   * CLEAR ALL asks twice: the first press arms it until this moment (from
   * `this.t`), and only a second press before then deletes anything.
   */
  private clearArmedUntil = 0;
  private held: Held = { id: null, name: SCRATCH, lang: "rust", source: STARTER.rust, stdin: "" };
  /** The unsaved pad's name, translated. The stored `name` stays as it is. */
  private heldName(): string {
    // A pad renamed before it was ever saved keeps the name it was given:
    // `SCRATCH` is the placeholder, not a name somebody chose.
    if (this.held.id === null && this.held.name === SCRATCH) return t("pg.scratch");
    return this.held.name;
  }
  /** What the server last confirmed, so an identical save is not sent at all. */
  /**
   * Bumped whenever `held` becomes a different pad — NEW, a pad opened from
   * the list, the tab's mirror restored, the held pad deleted. A save is the
   * same pad and does not bump it. The coder's room follows this, since two
   * unsaved pads both have `id: null` and are otherwise indistinguishable.
   */
  private padSerial = 0;
  /** The save on the wire, if any, so NEW can wait for it to land. */
  private inflight: Promise<void> = Promise.resolve();
  private savedSource = "";
  private savedLang: Lang = "rust";
  /**
   * The name the server last confirmed.
   *
   * Kept beside the source and the language for the same reason they are: a
   * save that cannot tell what changed either sends everything every time or
   * — as this one did — decides nothing changed and sends nothing at all.
   */
  private savedName = "";
  /** The input the server last confirmed, beside the source and the name. */
  private savedStdin = "";
  /**
   * Whether the `saved*` fields describe the server's copy of the held pad.
   * Only then are they mirrored, because a reload compares the server with
   * them, and a made-up baseline would ask "which one?" about nothing.
   */
  private baselineKnown = false;
  /**
   * A save of this pad from another device that arrived while this one had
   * unsaved typing, waiting for the player to choose (`resolveConflict`).
   * While it waits nothing is saved from here: an autosave would be the
   * choice made for them.
   */
  private conflict: Snippet | null = null;
  private dirtyFor = 0;
  private dirty = false;
  private saving = false;
  private formatting = false;
  /** POSTER is a render and a file write; a second press mid-way is ignored. */
  private postering = false;
  /** A POSTER or READER press waiting for its `pointerup`; see `pointer`. */
  private armed: "poster" | "reader" | "backup" | null = null;
  /** The bench showed only the live land's button, which cycles. */
  private langsFolded = false;
  /** DISK READER's file picker. Made once; the browser owns the dialogue. */
  private readonly diskEl: HTMLInputElement;
  /**
   * POSTER's key field, for the tab that has no key.
   *
   * A session resumed from its token — a reload, a second tab, tomorrow —
   * knows who you are and cannot sign as you: the key was only ever in the
   * tab that logged in (SPEC §3.1). So the stamp asks for the phrase or the
   * private key here, in place, checks it derives the address that is signed
   * in, and holds it for the rest of the tab, the way login does. Masked,
   * emptied on every exit, never stored.
   */
  private readonly keyEl: HTMLInputElement;
  private keyOverlay: Overlay | null = null;
  private stamping = false;

  /**
   * CODE: the editor and nothing else.
   *
   * The bench is a list, an editor, a stdin box, a band of buttons and an
   * output panel, and on a phone held upright that is five things sharing
   * 700 pixels — the editor ends up a few lines tall and the screen is, in
   * the words of the report, very hard to use. This is the quest screen's
   * answer to the same problem, on the screen that needs it more: the one
   * place in the game where a person sits down to *write*.
   */
  private focus = false;

  /**
   * CONSOLE: CODE with even the toolbar put away — the pad on an old
   * computer's monitor, and one line under it for what the last run came to
   * (`consoleLine`). For writing and nothing else. Not `console`: that name is
   * the output probe the e2e harness reads.
   */
  private zen = false;
  /**
   * The face to give back when CONSOLE lent the pad a monitor. Set only when
   * the computer was NORMAL on the way in: the Apple ][ is put on for the
   * mode and taken off after it, and neither preference is written.
   */
  private lentFace: CodeFace | null = null;
  /** Was CODE on when CONSOLE was entered? Leaving CONSOLE goes back there. */
  private zenFromCode = false;

  private stage: RunStage | "idle" = "idle";
  /** Today's runs, fixes and languages on this device: TODAY'S GOALS. */
  private today: Today = readToday(localStore, new Date());
  /** Days in a row with a run, for the HUD. */
  private dayStreak = streak(localStore, new Date());
  /** Drawing the full-screen landscape look this frame. */
  private wideLook = false;
  /** What MORE holds this frame: pressing one of these leaves it open. */
  private menuIds: string[] = [];
  /** CODE's output-and-input panel, open over the strip. */
  private codeLog = false;
  /** The combo is drawn in CODE's rail this frame, not as a badge on the editor. */
  private comboInRail = false;
  /** Characters typed this visit, and when (scene time), for KEYS and WPM. */
  private keysTyped = 0;
  private typedAt: number[] = [];
  /** This visit's run record, for CONSOLE's SESSION panel. */
  private runsN = 0;
  private clearsN = 0;
  private bestMs: number | null = null;
  /** The wide bench's MORE menu, open. */
  private moreOpen = false;
  /** Which screen the last frame drew (CODE or the bench). */
  private shownFocus = false;
  /** MORE's tween in and out (motion.dev), in CODE and on the bench. */
  private readonly codeMenu = new MenuFx();
  private readonly benchMenu = new MenuFx();
  /** The agent's panel in CODE, sliding in from the right and out again. */
  private readonly agentFx = new MenuFx();
  /** The wide bench's language menu, open (when the lands are folded to one). */
  private langOpen = false;
  /** This frame's folded language button opens a menu (the wide bench) rather than stepping. */
  private langMenu = false;
  /** See `AUTO_RUN_KEY`. */
  private autoRun = readPref(AUTO_RUN_KEY) !== "off";
  /** The editor's own size: see `CODE_SIZE_KEY`. */
  private codeMul = readNumberPref(CODE_SIZE_KEY, 1, CODE_SIZE_MIN, CODE_SIZE_MAX);
  /** See `STDERR_KEY`. */
  private showStderr = readPref(STDERR_KEY) === "on";
  /**
   * An ENTER landed while a run was out: run once more when it is back, so
   * the answer on screen is for the code on screen and not for a line ago.
   */
  private runAgain = false;
  /**
   * STOP was pressed and the run has not answered yet (`run.cancel`): the
   * server is killing it, and the slot is free only when `playground.run`
   * comes back, so RUN is not offered again until then.
   */
  private stopping = false;
  /** How the run that is out was started: only a pressed one offers STOP. */
  private runHow: "auto" | "press" = "press";
  /** When RUN was last pressed: a double tap lands on the same rect, and the
   *  second tap is not a STOP. */
  private runPressedAt = 0;
  private attemptId: string | null = null;
  private log = new LogBuffer("");
  private result: PlaygroundRun | null = null;
  /** The text `result` is the answer to, so HINT can say if it has moved on. */
  private resultFor = "";
  /** HINT's popover while it is up, the ask behind it, and the pad it is about. */
  private hintPop: HintPop | null = null;
  private hintAbort: AbortController | null = null;
  private hintPad = -1;
  /** What the *run* said. The output panel is its and nothing else's. */
  private status = "";
  /**
   * Lines back from the tail, not an absolute index — so the window keeps
   * showing the same *moment* as more output arrives, the way `quest.ts`'s
   * console scrollback does. 0 is "live", at the bottom.
   */
  private outputScroll = 0;
  private outputOverflow = 0;
  /**
   * A run just finished: open its answer at the first line, not the last.
   * Taken by the next draw, the first that knows how far back the top is.
   */
  private outputToTop = false;
  private outputRect: Rect = [0, 0, 0, 0];
  /** A finger down on the output: where, and how far back it was then. */
  private outputDrag: { y: number; scroll: number } | null = null;
  /** Wheel travel not yet a whole line: a trackpad's steps, kept to add up. */
  private outputWheel = 0;
  /**
   * The pad list, scrolled: pixels from the top, how far it can go, and
   * where it was last drawn. Sixty-odd pads do not fit a column, and rows
   * past the bottom used to be simply not drawn.
   */
  private listScroll = 0;
  private listOverflow = 0;
  private listRect: Rect = [0, 0, 0, 0];
  /**
   * A finger down on the list. It scrolls once it has moved past a few
   * pixels; until then it may still be a tap, which opens the row on the up.
   */
  private listDrag: { y: number; scroll: number; moved: boolean; row: string | null } | null = null;
  /** Where the editor was last drawn, for an effect over it. */
  private editorRect: Rect = [0, 0, 0, 0];
  /**
   * What *saving* said, kept apart from `status` on purpose: an autosave that
   * fires two seconds after a keystroke must never overwrite the reason a run
   * did not work, which is exactly what it did the first time these shared a
   * line.
   */
  private saveNote = "";
  /**
   * Whether the socket has been anything but `authed` since this screen was
   * entered: the difference between a connection and a *re*connection. §6.5
   * is about the second; the first has missed nothing.
   */
  private dropped = false;
  private t = 0;
  /** The typing effects, over the editor. See `ui/codefx.ts`. */
  private fx: CodeFx | null = null;
  /** Light over the whole screen: ripples, flashes, glitches. `gfx/playfx.ts`. */
  private playfx: PlayFx | null = null;
  /** CONSOLE's compile and run in particles (three.js). `gfx/compilefx.ts`. */
  private compilefx: CompileFx | null = null;
  /** The CONSOLE monitor's glass this frame, or null when CONSOLE is not up. */
  private zenScreen: Rect | null = null;
  /** The last frame's glass, for a score that lands between frames. */
  private lastZen: Rect | null = null;
  /** CONSOLE's two lines rising in when they change (motion.dev). */
  private readonly outRise = new Rise();
  private readonly sayRise = new Rise();
  /** Words over the editor, and the combo badge. `ui/popups.ts`. */
  private pops: Popups | null = null;
  /** CONSOLE's "+1 HP" / "-1 HP" (motion.dev). */
  private score: ScorePop | null = null;
  /** The typing combo. `ui/combo.ts`. */
  private readonly combo = new Combo();
  /** The outcomes of this visit's runs, oldest first, for the strip under the output. */
  private runs: PlaygroundRun["outcome"][] = [];
  /** When the last run's answer arrived (scene time), for the banner's flash. */
  private answeredAt = -10;
  /** Whether the run before this one failed: a fix is worth a bigger party. */
  private lastBad = false;
  /** How much the effects do: see `FX_KEY`. Calm unless somebody chose otherwise. */
  private fxLevel: FxLevel = FX_LEVELS.includes(readPref(FX_KEY) as FxLevel)
    ? (readPref(FX_KEY) as FxLevel)
    : "calm";
  /** The old computer's tube over the editor (`gfx/retroscreen.ts`). */
  private retro: RetroScreen | null = null;
  /** The Rust coder: the AI agent that flies over the code (`ui/agent/coder.ts`). */
  private coder: Coder | null = null;
  private readonly benchIn = new Tween(seconds("panel"));
  private readonly listIn = new Tween(seconds("panel"), seconds("stagger"));
  private readonly buttons = new Buttons(true);
  private readonly rows = new Buttons(true);
  /** The box at the head of the button band, on the bench and in CODE. */
  private readonly tools = new ToolFilter();
  private offs: Array<() => void> = [];
  private offLocale?: () => void;
  private readonly onBlur = () => void this.save();

  constructor(private readonly app: App) {
    const el = document.createElement("textarea");
    el.className = "cwb-field";
    el.spellcheck = false;
    el.placeholder = t("pg.stdinHint");
    this.offLocale = onLocale(() => {
      el.placeholder = t("pg.stdinHint");
    });
    el.addEventListener("input", () => {
      // The pad's input is part of the pad, so touching it is an edit like
      // any other: without this the autosave never carries what was typed.
      if (this.held.stdin === el.value) return;
      this.dirty = true;
      this.dirtyFor = 0;
    });
    this.stdinEl = el;

    const name = document.createElement("input");
    name.type = "text";
    name.className = "cwb-field";
    name.spellcheck = false;
    name.maxLength = 48;
    // Enter commits, Escape puts it back — the two keys anybody renaming a
    // file already has in their hands. Handled here rather than through the
    // canvas key path because this element has the focus while it is open.
    name.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.commitRename();
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.renaming = false;
        this.nameOverlay?.hide();
      }
    });
    name.addEventListener("blur", () => {
      // Clicking away is not a cancel: it is the same as pressing Enter on a
      // field you have finished typing into.
      if (this.renaming) this.commitRename();
    });
    this.nameEl = name;

    const find = document.createElement("input");
    find.type = "text";
    find.className = "cwb-field";
    find.spellcheck = false;
    find.maxLength = 48;
    find.placeholder = t("pg.search");
    find.addEventListener("input", () => {
      this.query = find.value;
    });
    find.addEventListener("keydown", (ev) => {
      // Escape empties it rather than leaving a filter nobody can see the
      // bottom of. Enter opens the only match, which is what a search box
      // that found one thing should do.
      if (ev.key === "Escape") {
        ev.preventDefault();
        find.value = "";
        this.query = "";
        find.blur();
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        const hits = this.visibleSnippets();
        if (hits.length > 0) void this.load(hits[0].id);
        find.blur();
      }
    });
    this.offs.push(
      onLocale(() => {
        find.placeholder = t("pg.search");
      }),
    );
    this.searchEl = find;

    const disk = document.createElement("input");
    disk.type = "file";
    disk.accept = "image/*";
    disk.style.display = "none";
    disk.addEventListener("change", () => {
      const f = disk.files?.[0];
      disk.value = "";
      if (f) void this.readDisk(f);
    });
    document.body.appendChild(disk);
    this.diskEl = disk;

    const key = document.createElement("input");
    key.type = "password";
    key.className = "cwb-field";
    key.spellcheck = false;
    key.autocomplete = "off";
    key.placeholder = t("pg.stampKey");
    this.offs.push(
      onLocale(() => {
        key.placeholder = t("pg.stampKey");
      }),
    );
    key.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        this.stampWith(key.value);
      } else if (ev.key === "Escape") {
        ev.preventDefault();
        this.stopStamp();
      }
    });
    key.addEventListener("blur", () => {
      // Clicking away is a cancel here, unlike RENAME: nothing typed into a
      // key field should sit on screen unattended.
      if (this.stamping) this.stopStamp();
    });
    this.keyEl = key;
  }

  /** Ask for the key, in the slot the pad's name is edited in. */
  private startStamp(): void {
    this.stamping = true;
    this.keyEl.value = "";
    this.saveNote = t("pg.stampAsk");
    setTimeout(() => this.keyEl.focus(), 0);
  }

  /** Put the field away, and whatever was typed into it with it. */
  private stopStamp(): void {
    this.stamping = false;
    this.keyEl.value = "";
    this.keyOverlay?.hide();
  }

  /**
   * Take what was typed as the key: derive it at the account index login
   * used, and go on to the poster only if it is the account that is signed
   * in. Anything else is wiped again at once — a stranger's key must not be
   * left unlocked in a tab that is logged in as somebody else.
   */
  private stampWith(text: string): void {
    const typed = text.trim();
    this.stopStamp();
    if (!typed) return;
    const index = readNumberPref(INDEX_PREF, 0, 0, MAX_ACCOUNT_INDEX);
    let who;
    try {
      who = unlock(typed, index);
    } catch {
      this.saveNote = t("pg.stampBadKey");
      this.app.chip.fail();
      return;
    }
    const me = this.app.addressLabel;
    if (who.lower !== me.toLowerCase()) {
      wipe();
      this.saveNote = t("pg.stampWrongKey", { address: `${me.slice(0, 6)}…${me.slice(-4)}` });
      this.app.chip.fail();
      return;
    }
    // The right key, kept: the next poster, tab or reload signs without asking.
    keep();
    this.app.chip.select();
    void this.poster();
  }

  /** The pads the list is showing: all of them, or those the query matches. */
  private visibleSnippets(): SnippetBrief[] {
    const q = this.query.trim().toLowerCase();
    if (!q) return this.snippets;
    return this.snippets.filter((s) => s.name.toLowerCase().includes(q));
  }

  /** Take what is in the field, if it is anything. */
  private commitRename(): void {
    if (!this.renaming) return;
    this.renaming = false;
    this.nameOverlay?.hide();
    const want = this.nameEl.value.trim().slice(0, 48);
    if (!want || want === this.held.name) return;
    this.held.name = want;
    this.dirty = true;
    this.dirtyFor = 0;
    this.app.chip.select();
    // A pad the server knows about has to be told; an unsaved one carries the
    // name into its first save.
    if (this.held.id !== null) void this.save();
  }

  /**
   * What the run said, as text.
   *
   * Canvas output is pixels: there is nothing in this panel to select with a
   * mouse, so this is the only way a compiler error leaves the screen — which
   * is the thing somebody wants to hand to an assistant and ask about.
   */
  private outputText(): string {
    const out: string[] = [];
    if (this.result) {
      out.push(OUTCOME[this.result.outcome]?.() ?? this.result.outcome);
      out.push("");
    }
    for (const line of this.log.lines) out.push(line.text);
    return out.join("\n").trim();
  }

  /** Say what the clipboard did, on the line that says what saving did. */
  private clipSaid(
    what: string,
    res: Awaited<ReturnType<typeof copyText>>,
    verb: "copy" | "paste",
  ) {
    this.saveNote = clipMessage(what, res, verb).text;
    if (res.ok) this.app.chip.blip();
    else this.app.chip.fail();
  }

  /** Copy, paste — the two halves of working with something else. */
  private async clip(which: "code" | "out" | "copyin" | "in" | "paste"): Promise<void> {
    if (which === "code") {
      return this.clipSaid(t("clip.yourCode"), await copyText(this.editor?.source ?? ""), "copy");
    }
    if (which === "out") {
      return this.clipSaid(t("clip.theOutput"), await copyText(this.outputText()), "copy");
    }
    if (which === "copyin") {
      return this.clipSaid(t("clip.theInput"), await copyText(this.stdinEl.value), "copy");
    }
    if (which === "in") {
      const res = await readText();
      if (res.ok) {
        this.stdinEl.value = res.text ?? "";
        this.held.stdin = this.stdinEl.value;
        this.dirty = true;
        this.dirtyFor = 0;
        return this.clipSaid(t("clip.theInput"), res, "paste");
      }
      // The shared "press Cmd+V instead" line is the editor's advice, and
      // following it here would put the program's *input* into its *source*.
      if (res.why === "unsupported") {
        this.saveNote = t("clip.pasteInputByKey");
        this.app.chip.fail();
        return;
      }
      return this.clipSaid(t("clip.theInput"), res, "paste");
    }
    const res = await readText();
    if (!res.ok || !this.editor) return this.clipSaid(t("clip.yourCode"), res, "paste");
    if (res.text === this.editor.source) {
      this.saveNote = t("clip.sameAlready");
      return;
    }
    this.editor.replaceAll(res.text ?? "");
    this.touched();
    this.clipSaid(t("clip.yourCode"), res, "paste");
  }

  /**
   * The filter box, unless the name or key field is up: those are placed over
   * the toolbar, often on the very spot the box is, and the box's input sits
   * above them — RENAME on an iPad opened a field with FILTER over its first
   * letters, and a tap there typed into the filter instead.
   */
  private drawTools(g: Ctx, rect: Rect, f: Font): void {
    if (this.renaming || this.stamping) this.tools.hide();
    else this.tools.draw(g, rect, f);
  }

  /**
   * One step of the editor's type size — the editor's alone. The menus keep
   * the app-wide size (F9 / F10), so a bigger editor is not a smaller one
   * squeezed between bigger buttons.
   */
  private sizeFont(dir: 1 | -1): void {
    const before = this.codeMul;
    const next =
      Math.round(
        Math.min(CODE_SIZE_MAX, Math.max(CODE_SIZE_MIN, before + dir * CODE_SIZE_STEP)) * 100,
      ) / 100;
    this.app.say(t("quest.fontSize", { percent: Math.round(next * 100) }));
    if (next === before) return;
    this.codeMul = next;
    writePref(CODE_SIZE_KEY, String(next));
    this.app.chip.blip();
  }

  /**
   * The face the code is set in, cycled by one button that says which it is.
   *
   * A preference, kept beside the size one and shared with the quest screen
   * for the same reason: this is a fact about the person, not about which
   * screen they are on.
   */
  private async cycleFace(): Promise<void> {
    const from = getCodeFace();
    const next = CODE_FACES[(CODE_FACES.indexOf(from) + 1) % CODE_FACES.length];
    // Fetched before it is named, so the pane is never measured without it.
    // A second press while the first is still downloading is dropped rather
    // than skipping a face.
    await loadCodeFace(next);
    if (getCodeFace() !== from) return;
    setCodeFace(next);
    writePref(CODE_FACE_KEY, next);
    this.app.remeasure();
    this.saveNote = t("pg.codeFace", { name: CODE_FACE_NAME[next] });
    this.app.chip.blip();
  }

  /** Light or dark paper under the code: the quest screen's preference too. */
  private flipTheme(): void {
    const next = nextCodeTheme();
    setCodeTheme(next);
    writePref(CODE_THEME_KEY, next);
    this.app.remeasure();
    this.app.chip.blip();
  }

  /**
   * CONSOLE on or off, behind a veil that comes up on an exponential ease-in
   * and lifts on an exponential ease-out (motion.dev): the editor moving and
   * the tube changing happen while nobody can see them, so nothing blinks.
   */
  private toggleZen(): Promise<void> {
    return veiled(this.app.overlay, () => this.switchZen());
  }

  /** CONSOLE on or off; on from the bench goes through CODE. */
  private async switchZen(): Promise<void> {
    if (this.zen) {
      this.zen = false;
      this.focus = this.zenFromCode;
      this.giveBackMonitor();
      this.app.chip.blip();
      return;
    }
    this.zenFromCode = this.focus;
    this.focus = true;
    this.zen = true;
    if (this.coder?.open) this.coder.toggle();
    this.app.chip.start();
    setTimeout(() => this.editor?.focus(), 0);
    if (getComputer() !== "normal") return;
    // A monitor for the mode, lent: the user's own choice is NORMAL and stays
    // so in the preferences, and comes back with their face when it ends.
    const face = getCodeFace();
    const lend = consoleMachine();
    await loadCodeFace(COMPUTER_FACE[lend]);
    if (!this.zen || getComputer() !== "normal") return;
    this.lentFace = face;
    setCodeFace(COMPUTER_FACE[lend]);
    setComputer(lend);
    this.app.remeasure();
    // Warmed up, not booted: the banner is for picking a machine, and this
    // is a mode somebody toggles while they write.
    this.retro?.power(lend, false, true);
  }

  /**
   * CONSOLE's own machine picker: APPLE ][, MSX, AMIGA, changed behind the
   * veil. On a lent monitor (the pad's computer is NORMAL) it is CONSOLE's
   * choice, remembered for next time; on the pad's own machine it is the
   * pad's computer, as MORE's COMPUTER sets it.
   */
  private pickZenMachine(m: Machine): Promise<void> {
    if (getComputer() === m) return Promise.resolve();
    return veiled(this.app.overlay, async () => {
      const face = COMPUTER_FACE[m];
      await loadCodeFace(face);
      if (!this.zen) return;
      setCodeFace(face);
      if (this.lentFace !== null) writePref(CONSOLE_MACHINE_KEY, m);
      else {
        writePref(CODE_FACE_KEY, face);
        writePref(COMPUTER_KEY, m);
      }
      setComputer(m);
      this.app.remeasure();
      this.retro?.power(m, false, true);
      this.app.chip.blip();
    });
  }

  /** Undo what `toggleZen` lent, if it lent anything. */
  private giveBackMonitor(): void {
    if (this.lentFace === null) return;
    setCodeFace(this.lentFace);
    setComputer("normal");
    this.lentFace = null;
    this.app.remeasure();
    this.retro?.power("normal", false, true);
  }

  /**
   * Which old computer the pad is on (`ui/computer.ts`): its paper, its face,
   * its tube and its room, all at once, with the power-on to show it.
   *
   * The face goes with the machine because a green-phosphor Apple in VT323 is
   * a costume, not a computer — and it stays a face the person can change
   * after, on the button beside this one. "Normal" leaves the face alone.
   */
  private async cycleComputer(): Promise<void> {
    const from = getComputer();
    const next = nextComputer();
    if (next !== "normal") {
      const face = COMPUTER_FACE[next];
      // Fetched first, as `cycleFace` does, and a press while it downloads
      // is dropped rather than skipping a machine.
      await loadCodeFace(face);
      if (getComputer() !== from) return;
      setCodeFace(face);
      writePref(CODE_FACE_KEY, face);
    }
    setComputer(next);
    writePref(COMPUTER_KEY, next);
    this.app.remeasure();
    this.retro?.power(next, true);
    this.saveNote = t("pg.computer", { name: this.computerName() });
    if (next === "normal") this.app.chip.blip();
    else this.app.chip.start();
  }

  private computerName(): string {
    const c = getComputer();
    return c === "normal" ? t("pg.computerNormal") : COMPUTER_NAME[c];
  }

  /**
   * POSTER: the pad as one square PNG, signed by the wallet, saved to disk.
   *
   * The signature is EIP-191 over **the source and only the source**, made
   * here because the key is here — `wallet.ts` hands out signatures and
   * nothing else, and the server is never asked. After a reload the key is
   * recalled from this browser's localStorage; only when nothing is kept
   * there (storage blocked, or a browser this account never typed its
   * phrase into) is the person asked for it, once, and it is kept from then.
   *
   * The rest is in `ui/poster.ts`, loaded on the press: it pulls in the four
   * grammars' parsers for the colouring and nobody pays for that on the way
   * into the room.
   */
  private async poster(): Promise<void> {
    if (this.postering) return;
    if (!isUnlocked() && !recall(this.app.addressLabel)) {
      // Nothing kept for this account: ask for it, and come back here from
      // `stampWith`, which keeps it.
      this.startStamp();
      return;
    }
    this.postering = true;
    try {
      const source = this.editor?.source ?? this.held.source;
      const address = this.app.addressLabel;
      const name = this.app.client.user?.name || deterministicUsername(address);
      const signature: string | null = signMessage(source);
      const r = this.result;
      const run = r
        ? {
            // English on the picture, whatever the screen is in: see `tEn`.
            outcome: EN_OUTCOME[r.outcome] ?? r.outcome,
            ok: r.outcome === "ok",
            compileError: r.outcome === "compile_error",
            timings: tEn("pg.timings", {
              compile: r.compile_ms,
              run: r.run_ms,
              exit: r.exit_code === null ? "" : tEn("pg.exit", { code: r.exit_code }),
            }),
            lines: this.log.lines,
          }
        : null;
      const at = new Date();
      const { makePoster, packSource, posterBytes, posterFileName, savePoster } =
        await import("../ui/poster");
      const packed = await packSource(source);
      const { canvas } = await makePoster({
        lang: this.held.lang,
        packed,
        name: this.heldName(),
        file: MAIN_FILE[this.held.lang],
        source,
        run,
        user: { name, address },
        signature,
        at,
        words: {
          sideA: tEn("poster.sideA"),
          sideB: tEn("poster.sideB"),
          nothingRun: tEn("pg.nothingRun"),
          more: (n) => tEn("poster.more", { n }),
          by: tEn("poster.by"),
          unsigned: tEn("poster.unsigned"),
          how: tEn("poster.how"),
          hashed: tEn("poster.hashed"),
        },
        assets: this.app.assets,
      });
      const file = posterFileName(this.heldName(), at);
      // The proof, in the file: what was signed, by whom, and how — so the
      // picture can be checked without retyping 130 hex digits off it.
      const meta: Record<string, string> = {
        Title: this.heldName(),
        Author: name,
        Software: "Causewaybay Hacker",
        Source: source,
        Lang: this.held.lang,
        Signer: address,
        Comment: signature
          ? "Signature is EIP-191 personal_sign over Source, by Signer (Cronos EVM / Ethereum address)."
          : "Unsigned: no key was unlocked when this poster was made.",
      };
      if (signature) meta.Signature = signature;
      // Checked before it is written: the signature against the address, the
      // chunks against the program, and the label decoded off the very pixels
      // that will be saved. A failure is said and nothing is saved.
      const png = await posterBytes(canvas, meta);
      const { proveDisk, decodeLabelFrom } = await import("../ui/diskreader");
      const failed = proveDisk(png, decodeLabelFrom(canvas), source, address, signature, packed);
      if (failed) {
        this.saveNote = t("pg.posterCheckFailed", { what: failed });
        this.app.chip.fail();
        return;
      }
      // The PNG only: it is the one with the proof in the file and the whole
      // program in its chunks whatever the length. A JPEG beside it kept
      // only what the label held, and was the one people sent.
      const how = await savePoster(
        [{ bytes: png, name: file, type: "image/png" }],
        this.app.layout.touch,
      );
      this.saveNote = how === "shared" ? t("pg.posterShared") : t("pg.posterSaved", { file });
      this.app.chip.blip();
    } catch (e) {
      console.warn("poster:", e);
      this.saveNote = t("pg.posterFailed");
      this.app.chip.fail();
    } finally {
      this.postering = false;
    }
  }

  /**
   * DISK READER: a poster back into a pad, with a verdict.
   *
   * The picker is the browser's; what comes back goes through
   * `ui/diskreader.ts` — the file's own text chunks if it is our PNG, the QR
   * label off its pixels if not — and the signature is checked against the
   * address the picture names. The program is opened as a **new, unsaved
   * pad** in its own language, named after the poster, so reading a disk
   * never overwrites what was being written; the status line says whose it
   * is and whether that holds.
   */
  private async readDisk(file: File): Promise<void> {
    try {
      const { readDisk, labelOf } = await import("../ui/diskreader");
      const bytes = new Uint8Array(await file.arrayBuffer());
      const disk = await readDisk(bytes, () => labelOf(file));
      if (!disk) {
        this.saveNote = t("pg.diskNone");
        this.app.chip.fail();
        return;
      }
      const short = `${disk.address.slice(0, 6)}…${disk.address.slice(-4)}`;
      if (disk.verdict === "hashed") {
        this.saveNote = t("pg.diskHashed", { address: short });
        this.app.chip.fail();
        return;
      }
      // A new pad, so nothing of the open one is lost under the disk.
      if (!(await this.fresh())) return;
      // The poster's own title when the file kept one; else the file's name
      // with what `posterFileName` added taken off again, so a JPEG of
      // `scratch` comes back as `scratch`, not `cwbhacker-scratch-20260916-1055`.
      this.held.name =
        disk.title?.trim().slice(0, 48) ||
        file.name
          .replace(/\.[^.]+$/, "")
          .replace(/^cwbhacker-/, "")
          .replace(/-\d{8}-\d{4}$/, "")
          .slice(0, 48) ||
        SCRATCH;
      this.held.lang = disk.lang;
      this.land = disk.lang;
      this.held.source = disk.source;
      this.editor?.load(disk.lang, disk.source);
      this.dirty = true;
      this.dirtyFor = 0;
      this.writeLocal();
      this.saveNote =
        disk.verdict === "verified"
          ? t("pg.diskVerified", { address: short })
          : disk.verdict === "forged"
            ? t("pg.diskForged", { address: short })
            : t("pg.diskUnsigned", { address: short });
      if (disk.verdict === "forged") this.app.chip.fail();
      else this.app.chip.blip();
    } catch (e) {
      console.warn("disk reader:", e);
      this.saveNote = t("pg.diskFailed");
      this.app.chip.fail();
    }
  }

  /**
   * ENTER in the editor, with AUTO-RUN on. A run already out is not
   * interrupted; one more follows it, for the code as it is by then.
   */
  /** Where a button is on screen this frame, by id: its centre, virtual. */
  private buttonAt(id: string): [number, number] | null {
    const b = this.buttons.list().find((x) => x.id === id);
    return b ? [b.rect[0] + b.rect[2] / 2, b.rect[1] + b.rect[3] / 2] : null;
  }

  /** RUN was pressed: a ripple and a shockwave from the button. */
  private launched(): void {
    const at = this.buttonAt("run");
    // Not in CONSOLE: its compile has its own quiet particles, and a ring
    // of light across the whole screen there was a big bang.
    if (!at || this.fxLevel !== "full" || this.zen) return;
    this.playfx?.launch(at[0], at[1], Theme.coin);
    this.fx?.play(shockPlan(at[0], at[1], 70, Theme.coin));
  }

  /**
   * The answer is in: the screen says it the way a game would. A clean run
   * flashes green from the output and sweeps gold down the code — and when
   * it was pressed for, or it fixes the run before it, fireworks go up over
   * the editor. A failure glitches the editor, shakes it, and puts the hit
   * on the line that took it. AUTO-RUN, which runs on every ENTER, gets the
   * light and not the fireworks.
   */
  private answered(run: PlaygroundRun, how: "auto" | "press"): void {
    this.answeredAt = this.t;
    // STOP is the player's own hand, not the code's verdict: it is not a
    // run on today's count, not a failure to fix, not -1 HP, and nothing
    // glitches or shakes for it. The banner and the line say STOPPED.
    if (run.outcome === "cancelled") return;
    this.runs = [...this.runs, run.outcome].slice(-RECENT_RUNS);
    const ed = this.editorRect[2] > 0 ? this.editorRect : null;
    const out = this.outputRect[2] > 0 ? this.outputRect : ed;
    const ok = run.outcome === "ok";
    const fixed = ok && this.lastBad;
    this.lastBad = !ok;
    this.today = recordRun(localStore, new Date(), this.held.lang, fixed);
    this.runsN++;
    if (ok) {
      this.clearsN++;
      this.bestMs = this.bestMs === null ? run.run_ms : Math.min(this.bestMs, run.run_ms);
    }
    this.dayStreak = streak(localStore, new Date());
    if (this.fxLevel === "off") return;
    // CONSOLE keeps it to a game's score over the core: "+1 HP" (+2 for a
    // fix) with the time it took, or "-1 HP" with the error's code. No
    // flash, no sparks over the editor, no shake: the particles settling is
    // the rest of it.
    if (this.zen) {
      const z = this.zenScreen ?? this.lastZen;
      if (z) {
        const [cx, cy] = this.app.layout.toClient(z[0] + z[2] / 2, z[1] + z[3] * 0.4);
        const r = this.app.overlay.getBoundingClientRect();
        const note = ok ? `${run.run_ms} ms` : (errorAt(run).code ?? "");
        this.score?.pop(cx - r.left, cy - r.top, ok, fixed ? 2 : 1, note);
      }
      return;
    }
    if (this.fxLevel === "calm") {
      // Calm: a soft glow for a clean run, a faint red edge and the marker on
      // the failing line for a failure. Nothing that moves for its own sake.
      if (ok) {
        if (out) this.playfx?.clear(out[0] + out[2] / 2, out[1], Theme.admit, 0.3);
        return;
      }
      this.playfx?.hurt(how === "press" ? 0.3 : 0.12);
      this.markError(run, ed);
      return;
    }
    if (ok) {
      if (out) this.playfx?.clear(out[0] + out[2] / 2, out[1], Theme.admit);
      if (ed && (how === "press" || fixed)) {
        this.fx?.play(clearPlan({ x: ed[0], y: ed[1], w: ed[2], h: ed[3] }, fixed));
        this.pops?.pop(
          ed[0] + ed[2] / 2,
          ed[1] + ed[3] * 0.35,
          fixed ? t("pg.fxFixed") : t("pg.fxClear"),
          "clear",
        );
      }
      if (out && how === "press")
        this.pops?.pop(out[0] + out[2] / 2, out[1] + out[3] * 0.45, `${run.run_ms} ms`, "info");
      return;
    }
    // A failure is information, not a punishment: a short tear on a press,
    // a flicker on AUTO-RUN, where half-written code fails every ENTER.
    this.playfx?.hurt(how === "press" ? 0.7 : 0.3);
    if (how === "press") this.editor?.shake();
    this.markError(run, ed);
  }

  /** "-1 HP" on the line a failed run points at, or the editor's middle. */
  private markError(run: PlaygroundRun, ed: Rect | null): void {
    const where = errorAt(run);
    const label = `-1 HP${where.code ? `  ${where.code}` : ""}`;
    const at = where.line !== null ? this.editor?.lineClient(where.line) : null;
    // Only on the line if the line is on screen; scrolled away, the middle.
    const v = at ? this.app.layout.toVirtual(at[0], at[1]) : null;
    const seen =
      v && ed && v[1] >= ed[1] && v[1] <= ed[1] + ed[3] && v[0] >= ed[0] && v[0] <= ed[0] + ed[2];
    if (at && seen) this.pops?.popClient(at[0], at[1], label, "hurt");
    else if (ed) this.pops?.pop(ed[0] + ed[2] / 2, ed[1] + ed[3] / 2, label, "hurt");
  }

  /** The next FX level: calm, full, off. */
  private cycleFx(): void {
    this.fxLevel = FX_LEVELS[(FX_LEVELS.indexOf(this.fxLevel) + 1) % FX_LEVELS.length];
    writePref(FX_KEY, this.fxLevel);
    if (this.fx) this.fx.level = this.fxLevel;
    this.app.chip.blip();
  }

  /** FX, saying the level it is at, like every toggle on this screen. */
  private fxItem(): { id: string; label: string; strong?: boolean } {
    const key =
      this.fxLevel === "full" ? "pg.fxFull" : this.fxLevel === "off" ? "pg.fxOff" : "pg.fxCalm";
    return { id: "fx", label: t(key), strong: this.fxLevel === "full" };
  }

  /** Every edit: the combo counts keys, and a milestone throws a fountain. */
  private edited(e: EditEvent): void {
    if (e.kind !== "type" && e.kind !== "enter") return;
    const n = e.kind === "type" ? e.text.length : 1;
    this.keysTyped += n;
    for (let i = 0; i < n && i < 50; i++) this.typedAt.push(this.t);
    while (this.typedAt.length > 0 && this.t - this.typedAt[0] > 60) this.typedAt.shift();
    const m = this.combo.hit(this.t);
    if (!m || this.fxLevel !== "full") return;
    const c = this.editor?.caretClient();
    const v = c ? this.app.layout.toVirtual(c[0], c[1]) : null;
    if (!v) return;
    this.fx?.play(comboPlan(v[0], v[1], this.combo.tier() * 2));
    this.pops?.pop(v[0], v[1] - 24, t("pg.fxCombo", { n: m }), "combo");
    this.app.chip.blip();
  }

  /**
   * RUN, or STOP while a run is out — one button in one place, so the thumb
   * that started it can end it. Every toolbar takes this one item.
   */
  private runItem(): {
    id: string;
    label: string;
    dim?: boolean;
    primary?: boolean;
    fit: string[];
  } {
    const idle = this.stage === "idle";
    // STOP is offered only for a run somebody pressed for. An AUTO-RUN goes
    // out on every ENTER (and AUTO-RUN is on by default), so a STOP in its
    // place would turn the RUN press that follows an ENTER into a kill of the
    // run it meant to start; during one, RUN stays RUN and queues.
    const stoppable = !idle && this.runHow === "press";
    return {
      id: "run",
      label: !stoppable ? t("pg.run") : this.stopping ? t("pg.stopping") : t("pg.stop"),
      dim: this.stopping || (!idle && !stoppable),
      primary: idle,
      // One box for all three, or every press would move the ten buttons
      // after it — the reflow v0.1.8 took the "…" label away to stop.
      fit: [t("pg.run"), t("pg.stop"), t("pg.stopping")],
    };
  }

  /**
   * The RUN button: run when idle; STOP while a pressed run is out; during
   * an AUTO-RUN, run again once it is back (as ENTER does).
   */
  private runOrStop(): void {
    if (this.stage === "idle") {
      this.runPressedAt = performance.now();
      void this.run();
    } else if (this.runHow === "press") this.stop();
    else if (!this.stopping) this.runAgain = true;
  }

  /**
   * STOP (PROTOCOL `run.cancel`). The run then answers its own request with
   * `outcome: "cancelled"`, and that answer — not this one — ends the wait.
   */
  private stop(): void {
    if (this.stage === "idle" || this.stopping || this.runHow !== "press") return;
    if (performance.now() - this.runPressedAt < STOP_GUARD_MS) return;
    this.stopping = true;
    // An ENTER queued behind the run would start it again the moment it
    // stopped, which is the opposite of what STOP asked for.
    this.runAgain = false;
    this.app.chip.blip();
    this.app.client.request("run.cancel", {}).catch(() => {
      // Nothing to undo: if the ask never arrived the run ends on its own
      // clock, as it would have without a STOP.
    });
  }

  private autoEnter(): void {
    // Not while a STOP is on its way: a queued re-run would undo it.
    if (!this.autoRun || this.conflict || this.stopping) return;
    if (this.stage === "idle") void this.run("auto");
    else this.runAgain = true;
  }

  /** AUTO-RUN, saying the state it is in, beside RUN on the bench and in CODE. */
  private autoItem(): { id: string; label: string; strong?: boolean } {
    return {
      id: "autorun",
      label: this.autoRun ? t("code.autoOn") : t("code.autoOff"),
      strong: this.autoRun,
    };
  }

  /** STDERR, saying the state it is in, beside AUTO-RUN. */
  private stderrItem(): { id: string; label: string; strong?: boolean } {
    return {
      id: "stderr",
      label: this.showStderr ? t("code.stderrOn") : t("code.stderrOff"),
      strong: this.showStderr,
    };
  }

  /** The two size buttons, for the bench and for CODE alike. */
  private fontItems(): Array<{ id: string; label: string; dim?: boolean }> {
    return [
      { id: "fontdown", label: t("quest.fontDown"), dim: this.codeMul <= CODE_SIZE_MIN + 0.001 },
      { id: "fontup", label: t("quest.fontUp"), dim: this.codeMul >= CODE_SIZE_MAX - 0.001 },
      // Says the face it is **in**, like every other toggle on this screen.
      { id: "face", label: CODE_FACE_NAME[getCodeFace()] },
      // The paper under the code, saying which it is on, like the face.
      // Dim on an old computer: the machine brings its own paper.
      {
        id: "theme",
        label: t(getCodeTheme() === "light" ? "code.themeLight" : "code.themeDark"),
        dim: getComputer() !== "normal",
      },
      // The machine, saying which it is.
      { id: "computer", label: this.computerName() },
    ];
  }

  /** Open the field over the name, with the current one selected. */
  private startRename(): void {
    this.renaming = true;
    this.nameEl.value = this.held.id === null && this.held.name === SCRATCH ? "" : this.held.name;
    this.nameEl.placeholder = this.heldName();
    setTimeout(() => {
      this.nameEl.focus();
      // Selected whole, with the caret at the **start** rather than the end.
      // Typing replaces the lot, which is the common case; one press of Left
      // or Home collapses to the front to edit what is there, where `select()`
      // leaves the caret at the end and makes the front the far side of the
      // word. `"backward"` is what puts it there.
      this.nameEl.setSelectionRange(0, this.nameEl.value.length, "backward");
    }, 0);
  }

  async enter(): Promise<void> {
    this.offs.push(
      // §4.22, §4.23: the same pad open on the tablet and the laptop. A save
      // or a room change on the other one arrives here.
      this.app.client.on("playground.updated", (p) => this.remoteSaved(p.snippet)),
      this.app.client.on("playground.chat.updated", (p) =>
        this.coder?.roomUpdated(p.id, p.message ?? null, p.cleared === true),
      ),
      this.app.client.on("run.stage", (p) => {
        if (this.attemptId && p.attempt_id !== this.attemptId) return;
        this.attemptId = p.attempt_id;
        this.stage = p.stage;
      }),
      this.app.client.on("run.log", (p) => {
        if (this.attemptId && p.attempt_id !== this.attemptId) return;
        if (!this.attemptId) {
          this.attemptId = p.attempt_id;
          this.log = new LogBuffer(p.attempt_id);
        }
        this.log.push(p.stream, p.chunk, p.seq);
      }),
      // PROTOCOL §6.5: a `playground.updated` or `chat.updated` sent while
      // the socket was down is not replayed, so a reconnect re-reads what the
      // events would have carried. Only a *re*connect: the first `authed`
      // after arriving has missed nothing, and re-listing the room on it
      // would throw away what was said before the pad was saved. Registered
      // here, with the events, because `leave` drains this list and a watcher
      // that outlived the screen would load a pad into an editor that no
      // longer exists.
      this.app.client.onState((state) => {
        if (state !== "authed") {
          this.dropped = true;
          return;
        }
        if (!this.dropped) return;
        this.dropped = false;
        void this.resync();
      }),
    );
    this.dropped = false;
    addEventListener("blur", this.onBlur);

    // The local mirror first, because it is instant and it is the copy that
    // survives a server that is not answering.
    this.restoreLocal();
    showComputer(true);
    this.mount();
    void this.refreshList();
    // Only when there is nothing local worth keeping. Loading the server's
    // snapshot over text that never got saved is exactly the loss this screen
    // is not allowed to have.
    if (this.held.id && !this.dirty) void this.load(this.held.id, true);
    // And when there is: the pad may have been saved on another device while
    // this one was closed or reloading, and that is the same question a live
    // `playground.updated` asks — never an autosave over the top of it.
    else if (this.held.id && this.baselineKnown) void this.checkServerCopy();
  }

  leave(): void {
    void this.save();
    removeEventListener("blur", this.onBlur);
    for (const off of this.offs) off();
    this.offs = [];
    this.offLocale?.();
    this.offLocale = undefined;
    this.diskEl.remove();
    this.stopStamp();
    this.keyOverlay?.destroy();
    this.overlay?.destroy();
    this.fx?.destroy();
    this.fx = null;
    this.playfx?.destroy();
    this.playfx = null;
    this.compilefx?.destroy();
    this.compilefx = null;
    this.pops?.destroy();
    this.pops = null;
    this.score?.destroy();
    this.score = null;
    this.giveBackMonitor();
    this.zen = false;
    this.retro?.destroy();
    this.retro = null;
    showComputer(false);
    this.coder?.leave();
    this.coder = null;
    this.hintPop?.destroy();
    this.stdinOverlay?.destroy();
    this.nameOverlay?.destroy();
    this.searchOverlay?.destroy();
    this.tools.destroy();
    this.editor?.destroy();
    this.app.chip.music("stop");
  }

  // -- the text ------------------------------------------------------------

  private mount(): void {
    this.land = this.held.lang;
    this.editor = new Editor(this.held.lang, this.held.source, () => this.touched());
    this.editor.onEnter = () => this.autoEnter();
    // The app keeps ESC away from the scene while the caret is in the editor,
    // so typing never leaves the screen by accident — and CONSOLE is all
    // editor. Heard here instead, after CodeMirror (a completion it closed
    // is `defaultPrevented`), and only for the way out of CONSOLE.
    this.editor.dom.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || !this.zen || ev.defaultPrevented) return;
      ev.preventDefault();
      void this.toggleZen();
    });
    this.overlay = new Overlay(this.app.overlay, this.app.layout, this.editor.dom);
    // The tube straight over the code, under the sparks and the fields.
    this.retro?.destroy();
    this.retro = new RetroScreen(this.app.overlay, this.app.layout, this.editor.dom);
    this.retro.power(getComputer(), false);
    // After the editor, so it is painted over it; before the other overlays,
    // which are fields a person clicks into and must stay on top of it.
    this.fx?.destroy();
    this.fx = new CodeFx(this.app.overlay, this.app.layout, this.app.assets, this.app.chip);
    this.fx.attach(this.editor);
    this.fx.onEdit = (e) => this.edited(e);
    this.fx.level = this.fxLevel;
    this.playfx?.destroy();
    this.playfx = new PlayFx(this.app.overlay, this.app.layout);
    this.compilefx?.destroy();
    this.compilefx = new CompileFx(this.app.overlay, this.app.layout);
    this.pops?.destroy();
    this.pops = new Popups(this.app.overlay, this.app.layout);
    this.score?.destroy();
    this.score = new ScorePop(this.app.overlay);
    // The agent's layer goes over the effects, and its fields over that;
    // the bench's own fields come after and stay on top of everything.
    this.coder?.leave();
    this.coder = new Coder(this.app, {
      lang: () => this.held.lang,
      roomId: () => this.held.id,
      roomKey: () => String(this.padSerial),
      roomName: () => this.heldName(),
      ensureRoom: async () => {
        if (this.held.id) return this.held.id;
        // An untouched starter has nothing to autosave; the room is a reason.
        this.dirty = true;
        await this.save();
        return this.held.id;
      },
      run: async (_source, stdin) => {
        if (stdin !== undefined) {
          this.stdinEl.value = stdin;
          this.held.stdin = stdin;
        }
        const r = await this.run();
        if (!r) throw new Error(this.status || "the run did not come back");
        return r;
      },
      format: async () => {
        if (!this.editor) return { changed: false, problem: "no editor" };
        const res = await this.app.client.request("code.format", {
          lang: this.held.lang,
          source: this.editor.source,
        });
        if (res.problem) return { changed: false, problem: res.problem };
        if (res.changed) {
          this.editor.replaceAll(res.source);
          this.touched();
        }
        return { changed: res.changed };
      },
      touched: () => this.touched(),
      chip: this.app.chip,
      fx: () => this.fx,
    });
    this.coder.mount(this.editor);
    this.stdinOverlay = new Overlay(this.app.overlay, this.app.layout, this.stdinEl);
    this.nameOverlay = new Overlay(this.app.overlay, this.app.layout, this.nameEl);
    this.nameOverlay.hide();
    this.searchOverlay = new Overlay(this.app.overlay, this.app.layout, this.searchEl);
    this.searchOverlay.hide();
    this.keyOverlay = new Overlay(this.app.overlay, this.app.layout, this.keyEl);
    this.keyOverlay.hide();
    this.tools.mount(this.app.overlay, this.app.layout);
    queueMicrotask(() => this.editor?.focus());
  }

  /** A keystroke: mirror it locally now, and start the autosave clock. */
  private touched(): void {
    this.held.source = this.editor?.source ?? this.held.source;
    this.dirty = true;
    this.dirtyFor = 0;
    this.writeLocal();
  }

  /**
   * Whose mirror this is. Empty until login, and a draft with no owner is one
   * that cannot be handed back safely — so the mirror simply does not run.
   */
  private localKey(): string | null {
    const address = this.app.addressLabel;
    return address ? LOCAL_KEY(address) : null;
  }

  /** This tab's copy of the mirror; see `TAB_KEY`. */
  private tabKey(): string | null {
    const address = this.app.addressLabel;
    return address ? TAB_KEY(address) : null;
  }

  private writeLocal(): void {
    const key = this.localKey();
    const tab = this.tabKey();
    if (!key || !tab) return;
    const value = JSON.stringify({
      ...this.held,
      dirty: this.dirty,
      ...(this.held.id && this.baselineKnown ? { saved: this.savedCopy() } : {}),
    });
    try {
      localStorage.setItem(key, value);
    } catch {
      /* private browsing, or the store is full: the server copy is still the real one */
    }
    try {
      sessionStorage.setItem(tab, value);
    } catch {
      /* private browsing, or the store is full: the server copy is still the real one */
    }
  }

  private restoreLocal(): void {
    const key = this.localKey();
    const tab = this.tabKey();
    if (!key || !tab) return;
    try {
      // The unowned, origin-wide key from before this, on the way past.
      localStorage.removeItem(LEGACY_LOCAL_KEY);
      // This tab's own pad first, so another tab's typing cannot replace it.
      let raw = sessionStorage.getItem(tab) ?? localStorage.getItem(key);
      if (!raw) {
        // A draft this tab mirrored while the mirror was `sessionStorage`,
        // moved over once rather than dropped on the upgrade.
        raw = sessionStorage.getItem(key);
        sessionStorage.removeItem(key);
        if (raw) localStorage.setItem(key, raw);
      }
      if (!raw) return;
      const v = JSON.parse(raw) as Partial<Held> & { saved?: Partial<SavedCopy> };
      if (typeof v.source !== "string") return;
      this.padSerial++;
      this.held = {
        id: typeof v.id === "string" ? v.id : null,
        name: typeof v.name === "string" ? v.name : SCRATCH,
        lang: isLang(v.lang) ? v.lang : "rust",
        source: v.source,
        stdin: typeof v.stdin === "string" ? v.stdin : "",
        dirty: v.dirty === true,
      };
      // Unsaved text from last time is still unsaved: it stays on screen, it is
      // not fetched over, and the first autosave pushes it up.
      this.dirty = this.held.dirty === true;
      // What the server held when this draft was last in step with it. It is
      // what tells a reload whether the pad moved on another device while
      // this one was away (`checkServerCopy`); a mirror written before it was
      // kept simply has none, and is pushed up as it always was.
      const saved = v.saved;
      if (
        saved &&
        typeof saved.source === "string" &&
        isLang(saved.lang) &&
        typeof saved.name === "string"
      ) {
        this.savedSource = saved.source;
        this.savedLang = saved.lang;
        this.savedName = saved.name;
        this.savedStdin = typeof saved.stdin === "string" ? saved.stdin : "";
        this.baselineKnown = true;
      }
    } catch {
      /* a corrupt mirror is not worth a screen full of error */
    }
  }

  /** What the server last confirmed, as one value. */
  private savedCopy(): SavedCopy {
    return {
      source: this.savedSource,
      lang: this.savedLang,
      name: this.savedName,
      stdin: this.savedStdin,
    };
  }

  // -- the server ----------------------------------------------------------

  private async refreshList(): Promise<void> {
    try {
      const res = await this.app.client.request("playground.list", {});
      this.snippets = res.snippets;
      this.shelfLimit = res.limit ?? null;
    } catch (e) {
      // A server without §4.9c yet: the scratchpad still works, it is just
      // this tab's until the calls land. Say so rather than showing nothing.
      this.snippets = [];
      if (e instanceof WireError && e.payload.code === "not_found") {
        this.saveNote = t("pg.noList");
      }
    }
  }

  /**
   * After a reconnect: what the missed events would have said, asked for.
   *
   * The list first, because a pad saved or deleted elsewhere changes it. Then
   * the open pad, if it has a server id: fetched and, when it is not the copy
   * this screen last saved (`snippetDiffers`), handed to the same path a live
   * `playground.updated` takes, so a clean buffer takes the saved text and a
   * dirty one is told and left alone — `remoteSaved` already knows both.
   * Last the room: a new pad key makes `syncRoom` (called every frame)
   * treat it as a switch and list the conversation again from the start,
   * which is the only way to learn what was said while the socket was down.
   * `load` is not used for this: it replaces the editor and moves the caret.
   */
  private async resync(): Promise<void> {
    for (const step of resyncSteps(this.held.id)) {
      if (step === "list") await this.refreshList();
      if (step === "pad") await this.checkServerCopy();
      if (step === "room" && this.held.id) this.padSerial++;
    }
  }

  /**
   * Ask the server for the open pad and, when it is not the copy this screen
   * last saved (`snippetDiffers`), hand it to `remoteSaved` — the same path
   * a live `playground.updated` takes, so a clean buffer takes the saved text
   * and a dirty one is asked which to keep.
   */
  private async checkServerCopy(): Promise<void> {
    if (!this.held.id) return;
    try {
      const res = await this.app.client.request("playground.load", { id: this.held.id });
      if (snippetDiffers(res.snippet, this.savedCopy())) this.remoteSaved(res.snippet);
    } catch (e) {
      // Deleted on another device while this one was away, or a server that
      // has not got §4.9c: the pad on screen is still the pad on screen.
      if (e instanceof WireError) {
        console.warn("playground resync:", e.payload.code, e.payload.message);
      }
    }
  }

  private async load(id: string, quiet = false): Promise<void> {
    try {
      const res = await this.app.client.request("playground.load", { id });
      this.padSerial++;
      this.held = {
        id: res.snippet.id,
        name: res.snippet.name,
        lang: res.snippet.lang,
        source: res.snippet.source,
        stdin: res.snippet.stdin ?? "",
      };
      this.stdinEl.value = this.held.stdin;
      this.savedStdin = this.held.stdin;
      this.savedSource = res.snippet.source;
      this.savedLang = res.snippet.lang;
      this.savedName = res.snippet.name;
      this.savedStdin = res.snippet.stdin ?? this.held.stdin;
      this.baselineKnown = true;
      this.dirty = false;
      this.land = res.snippet.lang;
      this.editor?.load(res.snippet.lang, res.snippet.source);
      this.writeLocal();
      this.result = null;
      this.log = new LogBuffer("");
      if (!quiet) this.app.chip.select();
    } catch (e) {
      if (!quiet)
        this.status = e instanceof WireError ? playerText(e.payload.code) : t("pg.openFailed");
    }
  }

  /**
   * Autosave. Cheap and idempotent by design (§4.9c), and skipped entirely
   * when nothing has changed — an autosave timer that posts the same bytes
   * every two seconds is a denial of service with good intentions.
   */
  private async save(): Promise<void> {
    // Not while another device's save is waiting on a choice: this would be
    // "keep mine", chosen by a timer.
    if (this.saving || this.conflict) return;
    const source = this.editor?.source ?? this.held.source;
    this.held.source = source;
    this.writeLocal();
    // A rename is a change even when not one character of the program moved.
    // Without this, RENAME on a saved pad went no further than the screen it
    // was typed on: the early return took it for an autosave with nothing to
    // do, and the list — which is the server's answer — never heard about it.
    // Stdin belongs to the pad: a scratchpad has no test cases, so this is
    // the only input its program will ever get, and reopening the pad without
    // it hands back a program that cannot be run.
    this.held.stdin = this.stdinEl.value;
    const named = this.held.name !== SCRATCH;
    const renamed = named && this.held.name !== this.savedName;
    const refed = this.held.stdin !== this.savedStdin;
    if (
      (!this.dirty && !renamed && !refed) ||
      (source === this.savedSource && this.held.lang === this.savedLang && !renamed && !refed)
    ) {
      this.dirty = false;
      return;
    }
    this.saving = true;
    // The pad this save is for. NEW swaps `held` for a fresh object, and an
    // answer landing after that belongs to the old pad, not the new one:
    // written into the new one it took the old id, and the next autosave
    // overwrote the saved program with the starter.
    const pad = this.held;
    let landed!: () => void;
    this.inflight = new Promise((r) => (landed = r));
    try {
      const res = await this.app.client.request("playground.save", {
        ...(this.held.id ? { id: this.held.id } : {}),
        // Only when it is a name somebody chose. `SCRATCH` is the placeholder
        // an unsaved pad wears, and sending it would make the server call the
        // first save SCRATCH instead of naming it after the day.
        ...(named ? { name: this.held.name } : {}),
        lang: this.held.lang,
        source,
        stdin: this.held.stdin,
      });
      if (this.held !== pad) {
        void this.refreshList();
        return;
      }
      this.held.id = res.snippet.id;
      this.held.name = res.snippet.name;
      this.savedSource = source;
      this.savedLang = this.held.lang;
      this.savedName = res.snippet.name;
      this.savedStdin = res.snippet.stdin ?? this.held.stdin;
      this.baselineKnown = true;
      this.dirty = false;
      this.saveNote = t("pg.saved");
      this.writeLocal();
      void this.refreshList();
    } catch (e) {
      // Not a disaster: the local mirror holds the text and the next timer
      // will try again. It is still said out loud, because "saved" and "not
      // saved" must never look the same.
      // A refusal names its reason (a full shelf, an oversized file), and
      // the player can only act on it if they are told which one it was.
      this.saveNote =
        e instanceof WireError && e.payload.code === "not_found"
          ? t("pg.localOnly")
          : e instanceof WireError && e.payload.code === "bad_request"
            ? t("pg.saveRefused", { why: e.payload.message })
            : t("pg.saveFailed");
    } finally {
      this.saving = false;
      landed();
    }
  }

  private async run(how: "auto" | "press" = "press"): Promise<PlaygroundRun | null> {
    if (this.stage !== "idle") return null;
    this.runHow = how;
    if (how === "press") this.launched();
    const source = this.editor?.source ?? this.held.source;
    this.held.source = source;
    this.status = "";
    this.result = null;
    this.attemptId = null;
    this.log = new LogBuffer("");
    this.stage = "queued";
    this.app.chip.select();
    const startedAt = performance.now();
    try {
      const res = await this.app.client.request("playground.run", {
        lang: this.held.lang,
        source,
        ...(this.stdinEl.value ? { stdin: this.stdinEl.value } : {}),
      });
      // A pressed RUN shows its compile for at least one second: a build
      // that is back in 100 ms would otherwise flash the waiting curve and
      // the particles and be gone before they could be seen. AUTO-RUN (every
      // ENTER) does not wait — it is the quick look — and FX OFF never does.
      const stopped = res.run.outcome === "cancelled";
      const held = MIN_SHOW_MS - (performance.now() - startedAt);
      if (how === "press" && !stopped && this.fxLevel !== "off" && held > 0) {
        await new Promise((r) => setTimeout(r, held));
      }
      this.result = res.run;
      this.resultFor = source;
      // The log streamed in pinned to its tail; the answer is read from the
      // top, and scrolling back up after every RUN was the chore.
      this.outputToTop = true;
      const machine = getComputer();
      // CONSOLE says it in one line of its own, under the glass.
      if (res.run.outcome !== "ok" && machine !== "normal" && !this.zen)
        this.retro?.say(runMessage(machine, res.run));
      this.answered(res.run, how);
      if (res.run.outcome === "ok") this.app.chip.coin();
      // Stopped on purpose: not a failure, so not the failure sound.
      else if (stopped) this.app.chip.select();
      // No screen shake here, on purpose *and* because it could not land:
      // `App.shake` refuses while the overlay has children, and this screen
      // always has two. A failed compile in a scratchpad is also not a failure
      // — it is the thing you came here to read.
      else this.app.chip.fail();
    } catch (e) {
      this.status =
        e instanceof WireError && e.payload.code === "not_found"
          ? t("pg.noPlayground")
          : e instanceof WireError
            ? playerText(e.payload.code)
            : t("pg.runSilent");
      this.app.chip.fail();
    } finally {
      this.stage = "idle";
      this.stopping = false;
    }
    if (this.runAgain) {
      this.runAgain = false;
      void this.run();
    }
    return this.result;
  }

  /**
   * §4.9d, the same three outcomes as the quest screen: formatted (the caret
   * stays put), already tidy (nothing is touched), or it does not parse — in
   * which case the formatter's own line is shown quietly and the buffer is
   * left exactly as it is. Half-written code is the normal state of a
   * scratchpad, not a fault.
   */
  private async format(): Promise<void> {
    if (!this.editor || this.formatting) return;
    this.formatting = true;
    try {
      const res = await this.app.client.request("code.format", {
        lang: this.held.lang,
        source: this.editor.source,
      });
      if (res.problem) this.status = res.problem;
      else if (res.changed) {
        this.editor.replaceAll(res.source);
        this.touched();
        this.status = "";
        this.app.chip.blip();
      } else this.status = t("quest.alreadyTidy");
    } catch (e) {
      this.status =
        e instanceof WireError && e.payload.code === "not_found"
          ? t("quest.noFormat")
          : e instanceof WireError
            ? playerText(e.payload.code)
            : t("quest.formatSilent");
    } finally {
      this.formatting = false;
    }
  }

  /**
   * HINT: ask the coder how to fix what is in the editor, and show the answer
   * in a popover that goes at a touch (`ui/hint.ts`).
   *
   * **It does not change the file.** The ask goes out with no tools
   * (`ai/hint.ts`) and outside the room, so there is no edit for it to make
   * and no comment for it to leave — the person reads it and does the fixing.
   * The answer is in the language the screen is in. One round trip, and only
   * because the button was pressed (docs/agent.md §1).
   */
  private async hint(): Promise<void> {
    // A press while one is up is the touch that closes it.
    if (this.hintPop) return this.hintPop.close();
    const source = this.editor?.source ?? this.held.source;
    const provider = readProvider();
    const key = readKey(provider);
    const model = readModel(provider);
    const from = this.buttonAt("hint");
    // The show follows FX, but not the way typing's does: this is one press
    // a person made on purpose, so CALM gets it too, smaller. OFF gets none.
    const show = this.fxLevel !== "off" && !this.zen;
    const loud = show && this.fxLevel === "full";
    this.moreOpen = false;
    const pop = new HintPop(
      this.app.overlay,
      this.app.layout,
      {
        title: t("pg.hintTitle"),
        by: t("agent.provider", { name: PROVIDER_NAME[provider], model }),
        thinking: t("pg.hintThinking"),
        close: t("pg.hintClose"),
      },
      from,
      (at) => {
        // Closed, by a touch or by the screen: the ask goes with it.
        if (this.hintPop !== pop) return;
        this.hintPop = null;
        this.hintAbort?.abort();
        this.hintAbort = null;
        if (at) {
          this.app.chip.blip();
          if (show) this.fx?.play(burstPlan(at[0], at[1], loud ? 30 : 16));
        }
      },
    );
    this.hintPop = pop;
    this.hintPad = this.padSerial;
    if (!source.trim()) {
      pop.fail(t("pg.hintEmpty"));
      this.app.chip.fail();
      return;
    }
    if (!key && needsKey(provider)) {
      pop.fail(t("pg.hintNoKey", { provider: PROVIDER_NAME[provider] }));
      this.app.chip.fail();
      return;
    }
    this.app.chip.select();
    if (from && show) {
      this.playfx?.launch(from[0], from[1], Theme.cyan);
      this.fx?.play(shockPlan(from[0], from[1], loud ? 80 : 56, Theme.cyan));
    }
    const abort = new AbortController();
    this.hintAbort = abort;
    const run = this.result && this.result.outcome !== "cancelled" ? this.result : null;
    try {
      const text = await askHint({
        provider,
        key,
        model,
        lang: this.held.lang,
        source,
        stdin: this.stdinEl.value,
        run: run && {
          outcome: run.outcome,
          stdout: run.stdout,
          stderr: run.stderr,
          exit_code: run.exit_code,
          stale: this.resultFor !== source,
        },
        answerIn: localeInfo().english,
        signal: abort.signal,
        onText: (soFar) => pop.stream(soFar),
      });
      if (!pop.open) return;
      if (!text) {
        pop.fail(t("pg.hintNothing"));
        this.app.chip.fail();
        return;
      }
      pop.done(text);
      this.app.chip.coin();
      const at = pop.centre();
      if (at && show) this.fx?.play(burstPlan(at[0], at[1], loud ? 44 : 24));
    } catch (e) {
      // Closed mid-answer: the abort is ours and there is nobody to tell.
      if (!pop.open) return;
      const why = e instanceof Error ? e.message : String(e);
      pop.fail(t("agent.failed", { why: why.slice(0, 160) }));
      this.app.chip.fail();
    } finally {
      if (this.hintAbort === abort) this.hintAbort = null;
    }
  }

  /**
   * This pad was saved on another of this user's devices (§4.22).
   *
   * Taken when nothing here is unsaved: the text, the input, the name and
   * the language, exactly as a `playground.load` would set them, with the
   * caret kept where it was (`replaceAll` narrows the change). When there
   * is unsaved typing here, the screen stops and asks which one to keep —
   * see `remoteSaveAction` and `resolveConflict`.
   */
  private remoteSaved(snippet: Snippet): void {
    const action = remoteSaveAction(this.held.id, snippet.id, this.dirty);
    if (action === "ignore") {
      void this.refreshList();
      return;
    }
    const changed =
      snippet.source !== (this.editor?.source ?? this.held.source) ||
      (snippet.stdin ?? "") !== this.stdinEl.value ||
      snippet.name !== this.held.name ||
      snippet.lang !== this.held.lang;
    if (!changed) {
      // The other device saved exactly what is on screen here: nothing to
      // choose between, and this pad is as saved as that one.
      this.takeSnippet(snippet);
      this.conflict = null;
      return;
    }
    if (action === "apply") {
      this.takeSnippet(snippet);
      this.saveNote = t("pg.updatedElsewhere");
    } else {
      // A second save from over there while the question is open replaces
      // the first: "theirs" is always their latest.
      this.conflict = snippet;
      this.saveNote = t("pg.conflictNote");
      // Out of CODE mode's keyboard: the question is the only thing on screen
      // until it is answered.
      const active = document.activeElement;
      if (active instanceof HTMLElement) active.blur();
    }
    void this.refreshList();
    // The effect: a burst over the editor and a chime, so a change that
    // arrived from nowhere visible is seen to arrive.
    const [x, y, w, h] = this.editorRect;
    if (w > 0) this.fx?.play(burstPlan(x + w / 2, y + Math.min(h / 2, 80), 36));
    this.app.chip.coin();
  }

  /** Make `snippet` the pad on screen and the server's copy of it, clean. */
  private takeSnippet(snippet: Snippet): void {
    if (snippet.lang !== this.held.lang) {
      this.held.lang = snippet.lang;
      this.land = snippet.lang;
      this.editor?.load(snippet.lang, snippet.source);
    } else if ((this.editor?.source ?? this.held.source) !== snippet.source) {
      this.editor?.replaceAll(snippet.source);
    }
    this.held.source = snippet.source;
    this.held.name = snippet.name;
    this.held.stdin = snippet.stdin ?? "";
    this.stdinEl.value = this.held.stdin;
    this.savedSource = snippet.source;
    this.savedLang = snippet.lang;
    this.savedName = snippet.name;
    this.savedStdin = this.held.stdin;
    this.baselineKnown = true;
    this.dirty = false;
    this.dirtyFor = 0;
    this.writeLocal();
  }

  /**
   * The answer to "saved on another device — which one?".
   *
   *   * `theirs`: the other device's pad replaces what is here, unsaved
   *     typing and all. It was asked for, so it is not a loss.
   *   * `mine`: what is here is saved over the server's copy, and from there
   *     reaches the other device like any save. The baseline moves to what
   *     the server now holds first, so the save cannot mistake this text for
   *     the copy it already has and skip itself.
   */
  private resolveConflict(choice: "theirs" | "mine"): void {
    const snippet = this.conflict;
    if (!snippet) return;
    this.conflict = null;
    if (choice === "theirs") {
      this.takeSnippet(snippet);
      this.saveNote = t("pg.tookTheirs");
    } else {
      this.savedSource = snippet.source;
      this.savedLang = snippet.lang;
      this.savedName = snippet.name;
      this.savedStdin = snippet.stdin ?? "";
      this.dirty = true;
      this.dirtyFor = 0;
      void this.save();
    }
    this.app.chip.select();
  }

  /** NEW: save the pad on screen, then open a fresh one. False if it would not. */
  private async fresh(): Promise<boolean> {
    // Another device's save waiting on a choice: NEW would throw away
    // whichever side lost, without asking.
    if (this.conflict) {
      this.app.chip.fail();
      return false;
    }
    // A save already on the wire carries the text as it was; wait for it,
    // then save whatever was typed since, before the pad is let go.
    await this.inflight;
    await this.save();
    this.padSerial++;
    this.held = {
      id: null,
      name: SCRATCH,
      lang: this.held.lang,
      source: STARTER[this.held.lang],
      stdin: "",
    };
    this.stdinEl.value = "";
    this.savedStdin = "";
    this.savedSource = "";
    this.savedName = "";
    this.dirty = true;
    this.result = null;
    this.log = new LogBuffer("");
    this.editor?.load(this.held.lang, this.held.source);
    this.writeLocal();
    this.app.chip.select();
    return true;
  }

  private setLang(lang: Lang): void {
    if (lang === this.held.lang) return;
    const source = this.editor?.source ?? this.held.source;
    // Only the untouched starter is swapped. Somebody who has written Go and
    // presses RUST wants their text in a Rust file, not their text deleted.
    const pristine = source.trim() === STARTER[this.held.lang].trim();
    this.held.lang = lang;
    this.land = lang;
    if (pristine) this.held.source = STARTER[lang];
    this.editor?.load(lang, this.held.source);
    // The last run described a file that no longer exists. Leaving it up put
    // `main.rs:1:9 — expected one of `!` or `::`` under a panel titled
    // `main.go`, which reads as the wrong compiler having been used rather
    // than as an old answer nobody cleared away.
    this.result = null;
    this.log = new LogBuffer("");
    this.status = "";
    this.outputScroll = 0;
    this.dirty = true;
    this.dirtyFor = 0;
    this.writeLocal();
    this.app.chip.blip();
  }

  private async remove(): Promise<void> {
    const id = this.held.id;
    if (!id) return;
    try {
      await this.app.client.request("playground.delete", { id });
      // The room went with the pad; what is held is a new unsaved pad now.
      this.padSerial++;
      this.held.id = null;
      this.saveNote = t("pg.deleted");
      void this.refreshList();
    } catch (e) {
      this.saveNote = e instanceof WireError ? playerText(e.payload.code) : t("pg.deleteFailed");
    }
  }

  /**
   * BACKUP: every pad on the shelf, fetched whole and packed into one zip —
   * JSONL, CSV and Markdown of the lot, and each pad as its own file
   * (`ui/padbackup.ts`). One file rather than three or a thousand, because a
   * browser asks before the second download and a share sheet takes a list
   * badly. Fired on the `pointerup`, like POSTER, for the same activation.
   */
  private async backup(): Promise<void> {
    if (this.backingUp || this.clearing) return;
    this.backingUp = true;
    this.saveNote = t("pg.backingUp");
    try {
      // What is being typed belongs in the backup too.
      await this.inflight;
      await this.save();
      const list = (await this.app.client.request("playground.list", {})).snippets;
      const pads: Snippet[] = [];
      // A few at a time: one at a time is a round trip per pad, and all at
      // once is a thousand frames on the socket in the same instant.
      for (let i = 0; i < list.length; i += 8) {
        const got = await Promise.all(
          list.slice(i, i + 8).map((b) => this.app.client.request("playground.load", { id: b.id })),
        );
        pads.push(...got.map((r) => r.snippet));
      }
      const at = new Date();
      const { backupZip, backupFileName } = await import("../ui/padbackup");
      const { saveFiles } = await import("../ui/savefile");
      const file = backupFileName(at);
      const how = await saveFiles(
        [{ bytes: backupZip(pads, at), name: file, type: "application/zip" }],
        this.app.layout.touch,
      );
      this.saveNote =
        how === "shared"
          ? t("pg.backupShared", { n: pads.length })
          : t("pg.backupSaved", { n: pads.length, file });
      this.app.chip.blip();
    } catch (e) {
      console.warn("backup:", e);
      this.saveNote = e instanceof WireError ? playerText(e.payload.code) : t("pg.backupFailed");
      this.app.chip.fail();
    } finally {
      this.backingUp = false;
    }
  }

  /** Whether CLEAR ALL has been pressed once and is waiting for the second. */
  private clearArmed(): boolean {
    return this.t < this.clearArmedUntil;
  }

  /**
   * CLEAR ALL: every pad on the shelf, deleted. The first press only arms
   * it — the label turns into the question — and a second within a few
   * seconds does it. What is on the screen stays on the screen, as a new
   * unsaved pad, the same as DELETE leaves it.
   */
  private async clearAll(): Promise<void> {
    if (this.clearing || this.backingUp || this.conflict) return;
    if (!this.clearArmed()) {
      this.clearArmedUntil = this.t + 4;
      this.saveNote = t("pg.clearAsk");
      this.app.chip.select();
      return;
    }
    this.clearArmedUntil = 0;
    this.clearing = true;
    let gone = 0;
    try {
      await this.inflight;
      const list = (await this.app.client.request("playground.list", {})).snippets;
      for (const b of list) {
        await this.app.client.request("playground.delete", { id: b.id });
        gone++;
      }
      this.padSerial++;
      this.held.id = null;
      this.saveNote = t("pg.cleared", { n: gone });
      this.app.chip.blip();
    } catch (e) {
      // Some may have gone before the one that failed: the list says which.
      this.saveNote = e instanceof WireError ? playerText(e.payload.code) : t("pg.deleteFailed");
      this.app.chip.fail();
    } finally {
      this.clearing = false;
      void this.refreshList();
    }
  }

  // -- input ---------------------------------------------------------------

  key(name: string, ev: KeyboardEvent): void {
    // The question is modal: no shortcut may save, run or leave around it.
    // The browser's own keys (reload, zoom) are left alone; only the save
    // chord is swallowed, or it would open the browser's "save page".
    if (this.conflict) {
      if (name === "s" && (ev.ctrlKey || ev.metaKey)) ev.preventDefault();
      return;
    }
    // Ctrl/Cmd+Shift+A: the agent, from anywhere on the screen — CODE mode
    // with the panel up and the caret in its field.
    if (name === "a" && (ev.ctrlKey || ev.metaKey) && ev.shiftKey && this.coder) {
      this.focus = true;
      this.coder.panel.open = true;
      this.coder.key(name, ev);
      return;
    }
    if (this.coder?.key(name, ev)) return;
    if (name === "escape") {
      if (this.focus && this.coder?.open) {
        this.coder.panel.open = false;
        this.coder.panel.hideFields();
        return;
      }
      if (this.zen) return void this.toggleZen();
      return void this.app.go(new LandsScene(this.app), "back");
    }
    if ((name === "return" || name === "kpenter") && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      // Run only. A chord typed out of habit while a run is out must not end
      // it; STOP is the button.
      void this.run();
    }
    if (name === "s" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      void this.save();
    }
    if (name === "f" && (ev.ctrlKey || ev.metaKey) && ev.shiftKey) {
      ev.preventDefault();
      void this.format();
    }
  }

  agent() {
    return this.coder?.probe() ?? null;
  }

  console() {
    if (this.outputRect[2] === 0) return null;
    return { rect: this.outputRect, overflow: this.outputOverflow, scroll: this.outputScroll };
  }

  controls(): Buttons[] {
    return this.coder
      ? [this.buttons, this.rows, this.coder.controls()]
      : [this.buttons, this.rows];
  }

  pointer(x: number, y: number, phase: "down" | "move" | "up"): void {
    if (this.conflict) {
      // Only the two answers are registered while the question is open.
      const id = this.buttons.hit(x, y)?.id ?? null;
      if (phase === "move") this.buttons.hovered = id;
      else if (phase === "down" && id === "conflict-theirs") this.resolveConflict("theirs");
      else if (phase === "down" && id === "conflict-mine") this.resolveConflict("mine");
      return;
    }
    // The agent's panel first: it is drawn over the bench and its buttons
    // are its own.
    if (this.focus && this.coder?.pointer(x, y, phase)) return;
    // A finger on the output: drag to scroll it. There is no wheel on a
    // tablet, and a panel that can scroll and cannot be scrolled shows the
    // first screen of a compiler's answer and nothing after it.
    if (phase === "move" && this.listDrag !== null) {
      const d = this.listDrag;
      if (!d.moved && Math.abs(y - d.y) > 8) d.moved = true;
      if (d.moved) {
        this.listScroll = Math.max(0, Math.min(this.listOverflow, d.scroll - (y - d.y)));
        this.rows.hovered = null;
      }
      return;
    }
    if (phase === "move" && this.outputDrag !== null) {
      const lineH = ensureFonts(this.app.layout.uiScale()).codeSm.height;
      const moved = Math.round((y - this.outputDrag.y) / lineH);
      if (moved !== 0) {
        this.outputScroll = Math.max(
          0,
          Math.min(this.outputOverflow, this.outputDrag.scroll + moved),
        );
      }
      return;
    }
    if (phase === "up") {
      this.outputDrag = null;
      // A finger that never moved was a tap on the row it went down on.
      const list = this.listDrag;
      this.listDrag = null;
      if (list && !list.moved && list.row && this.rows.hit(x, y)?.id === list.row) {
        void this.load(list.row.slice(5));
      }
      // The two buttons that open something of the browser's fire here, on
      // the way *up*, not on the way down like the rest. A finger's
      // `pointerdown` grants no user activation — only its `pointerup` does
      // (a mouse's does both, which is why this was never seen on a desk) —
      // and the file picker, the share sheet and a download are all refused
      // without one. On an iPad the tap was landing and nothing was opening.
      const armed = this.armed;
      this.armed = null;
      if (armed && (this.buttons.hit(x, y) ?? this.rows.hit(x, y))?.id === armed) {
        if (armed === "poster") void this.poster();
        else if (armed === "backup") void this.backup();
        else this.diskEl.click();
      }
      return;
    }
    if (phase === "move") {
      this.buttons.hovered = this.buttons.hit(x, y)?.id ?? null;
      this.rows.hovered = this.rows.hit(x, y)?.id ?? null;
      return;
    }
    if (phase !== "down") return;
    if (this.outputOverflow > 0 && inRect(x, y, this.outputRect)) {
      this.outputDrag = { y, scroll: this.outputScroll };
      return;
    }
    // On the pad list: maybe a drag, maybe a tap. Decided on the move or up.
    if (inRect(x, y, this.listRect)) {
      const row = this.rows.hit(x, y)?.id ?? null;
      this.listDrag = { y, scroll: this.listScroll, moved: false, row };
      return;
    }
    const hit = this.buttons.hit(x, y) ?? this.rows.hit(x, y);
    // MORE stays open while its own buttons are pressed (A+ three times is
    // three presses), and closes on anything else.
    if (hit?.id === "more") {
      this.moreOpen = !this.moreOpen;
      this.langOpen = false;
      this.app.chip.blip();
      return;
    }
    if (!hit || !this.menuIds.includes(hit.id)) this.moreOpen = false;
    if (!hit || !isLang(hit.id)) this.langOpen = false;
    if (!hit) return;
    if (this.display(hit.id)) return;
    if (hit.id === "agent") {
      // From the bench: into CODE with the panel up. In CODE: a toggle.
      if (!this.focus) {
        this.focus = true;
        if (this.coder) this.coder.panel.open = true;
        this.app.chip.select();
      } else this.coder?.toggle();
      return;
    }
    if (hit.id === "console") return void this.toggleZen();
    if (hit.id === "fx") return this.cycleFx();
    if (hit.id === "codelog") {
      this.codeLog = !this.codeLog;
      this.app.chip.blip();
      return;
    }
    if (hit.id === "code") {
      this.focus = true;
      this.app.chip.select();
      // Same race the quest screen has: a `focus()` inside a pointer handler
      // is undone by the browser's own blur on the way out of it.
      setTimeout(() => this.editor?.focus(), 0);
      return;
    }
    if (hit.id === "unfocus") {
      this.focus = false;
      if (this.zen) void this.toggleZen();
      // The room goes with the page it is drawn on, as on the quest bench:
      // left open behind the framed page it would be a lit AGENT button over
      // a panel nobody can see, and the next press would "open" it again.
      if (this.coder?.open) this.coder.toggle();
      else this.app.chip.select();
      return;
    }
    if (hit.id === "poster" || hit.id === "reader" || hit.id === "backup") {
      // Fired on the up, above, where the browser will let it open anything.
      this.armed = hit.id;
      return;
    }
    if (hit.id === "undo" || hit.id === "redo") {
      // A button press takes the focus off the editor; give it back so the
      // next keystroke goes on typing where the step left the caret.
      const stepped = hit.id === "undo" ? this.editor?.undo() : this.editor?.redo();
      if (stepped) this.app.chip.blip();
      this.editor?.focus();
      return;
    }
    if (hit.id === "copycode") return void this.clip("code");
    if (hit.id === "pastecode") return void this.clip("paste");
    if (hit.id === "copyout") return void this.clip("out");
    if (hit.id === "copyin") return void this.clip("copyin");
    if (hit.id === "pastein") return void this.clip("in");
    if (hit.id === "face") {
      void this.cycleFace();
      return;
    }
    if (hit.id === "theme") {
      this.flipTheme();
      return;
    }
    if (hit.id === "computer") {
      void this.cycleComputer();
      return;
    }
    if (hit.id.startsWith("machine:")) {
      void this.pickZenMachine(hit.id.slice(8) as Machine);
      return;
    }
    if (hit.id === "zenMachine") {
      const now = getComputer();
      const at = MACHINES.indexOf(now as Machine);
      void this.pickZenMachine(MACHINES[(at + 1) % MACHINES.length]);
      return;
    }
    if (hit.id === "fontdown" || hit.id === "fontup") {
      this.sizeFont(hit.id === "fontup" ? 1 : -1);
      return;
    }
    if (hit.id === "rename") {
      this.startRename();
      return;
    }
    if (hit.id === "autorun") {
      this.autoRun = !this.autoRun;
      writePref(AUTO_RUN_KEY, this.autoRun ? "on" : "off");
      this.app.chip.blip();
      return;
    }
    if (hit.id === "tabout" || hit.id === "taberr") {
      this.showStderr = hit.id === "taberr";
      writePref(STDERR_KEY, this.showStderr ? "on" : "off");
      this.app.chip.blip();
      return;
    }
    if (hit.id === "stderr") {
      this.showStderr = !this.showStderr;
      writePref(STDERR_KEY, this.showStderr ? "on" : "off");
      this.app.chip.blip();
      return;
    }
    if (hit.id === "run") this.runOrStop();
    else if (hit.id === "format") void this.format();
    else if (hit.id === "hint") void this.hint();
    else if (hit.id === "save") void this.save();
    else if (hit.id === "new") void this.fresh();
    else if (hit.id === "delete") void this.remove();
    else if (hit.id === "clearall") void this.clearAll();
    else if (hit.id === "back") void this.app.go(new LandsScene(this.app), "back");
    else if (isLang(hit.id)) {
      // Folded to the live land, the one button steps through them.
      if (this.langMenu && hit.id === this.held.lang && !this.langOpen) {
        this.langOpen = true;
        this.app.chip.blip();
        return;
      }
      this.langOpen = false;
      if (this.langsFolded && !this.langMenu && hit.id === this.held.lang) {
        this.setLang(LANGS[(LANGS.indexOf(hit.id) + 1) % LANGS.length]);
      } else this.setLang(hit.id);
    } else if (hit.id.startsWith("snip:")) void this.load(hit.id.slice(5));
  }

  update(dt: number): void {
    this.t += dt;
    this.fx?.frame(dt);
    this.combo.tick(this.t);
    const shown = this.editorRect[2] > 0 ? this.editorRect : null;
    if (shown) this.playfx?.editor(shown);
    const loud = this.fxLevel === "full";
    this.playfx?.setFever(loud ? this.combo.fever() : 0);
    this.playfx?.frame(dt);
    this.compilefx?.frame(
      dt,
      this.fxLevel === "off" ? null : this.zenScreen,
      this.stage !== "idle",
      this.stage === "running" || this.stage === "judging",
      // A STOP settles quietly: no burst either way.
      this.result && this.result.outcome !== "cancelled"
        ? this.result.outcome === "ok"
          ? "ok"
          : "bad"
        : null,
    );
    this.pops?.combo(
      loud && !this.comboInRail ? shown : null,
      this.combo.count,
      this.combo.left(this.t),
      this.combo.tier(),
    );
    this.retro?.frame(dt);
    this.coder?.syncRoom();
    this.coder?.update(dt);
    // A hint is about the pad it was asked on, and must not sit over the
    // question another device's save asks, or over CONSOLE.
    if (this.hintPop && (this.hintPad !== this.padSerial || this.conflict || this.zen))
      this.hintPop.destroy();
    this.benchIn.update(dt);
    this.listIn.update(dt);
    // Clamped here rather than in the wheel handler, for the same reason
    // quest.ts clamps briefScroll here: the overflow is only known after a
    // frame has laid the lines out, and it changes as output streams in.
    this.outputScroll = Math.max(0, Math.min(this.outputScroll, this.outputOverflow));
    if (this.dirty) {
      this.dirtyFor += dt;
      if (this.dirtyFor >= AUTOSAVE_AFTER) {
        this.dirtyFor = 0;
        void this.save();
      }
    }
  }

  wheel(dy: number, x: number, y: number): void {
    if (this.focus && this.coder?.wheel(dy, x, y)) return;
    if (!this.focus && inRect(x, y, this.listRect)) {
      this.listScroll = Math.max(0, Math.min(this.listOverflow, this.listScroll + dy));
      return;
    }
    if (inRect(x, y, this.outputRect)) {
      // Same convention as the quest console: positive dy is "further into
      // the past", so it *increases* how far back from the live tail we are.
      // Whole lines from the kept travel: rounded one event at a time, a
      // trackpad's two-pixel steps were each zero and nothing moved.
      const lineH = ensureFonts(this.app.layout.uiScale()).codeSm.height;
      this.outputWheel -= dy;
      const lines = Math.trunc(this.outputWheel / lineH);
      this.outputWheel -= lines * lineH;
      this.outputScroll = Math.max(0, Math.min(this.outputOverflow, this.outputScroll + lines));
    }
  }

  resized(): void {
    /* both overlays are placed from the current layout every frame */
  }

  // -- drawing -------------------------------------------------------------

  draw(g: Ctx): void {
    const { layout } = this.app;
    this.app.clear(g, Theme.void);
    // Bench to CODE or back: a MORE menu left open on the screen before is
    // not the one on this screen. (It was carried over — a press on one of
    // its items keeps it open — and the first tap on CODE's MORE closed a
    // menu nobody could see.)
    this.zenScreen = null;
    if (this.focus !== this.shownFocus) {
      this.shownFocus = this.focus;
      this.moreOpen = false;
      this.codeMenu.reset();
      this.benchMenu.reset();
      this.agentFx.reset();
    }
    // Set again by `drawRows` when the list is on screen; in CODE it is not,
    // and a press where it used to be must not be taken for the list.
    this.listRect = [0, 0, 0, 0];
    this.drawRoom(g);
    if (this.focus) {
      this.buttons.reset();
      this.rows.reset();
      this.drawFocus(g, layout.uiScale());
      this.buttons.draw(g, ensureFonts(layout.uiScale()).tool);
      this.coder?.draw();
      if (this.conflict) this.drawConflict(g);
      return;
    }
    // The panel is CODE mode's; its fields must not linger over the bench.
    this.coder?.panel.hideFields();
    this.wideLook = !layout.isPortrait();
    if (this.wideLook) {
      this.buttons.reset();
      this.rows.reset();
      this.drawWide(g);
      this.buttons.draw(g, ensureFonts(layout.uiScale()).tool);
      this.coder?.draw();
      if (this.conflict) this.drawConflict(g);
      return;
    }
    header(g, this.app, t("pg.title", { name: this.heldName().toUpperCase() }));
    // Full-bleed, like the map and the quest screen and for their reason:
    // this is a screen somebody works on, and room to read beats room to
    // look. The 7 % inset was spending a twentieth of the window on either
    // side of a bench whose editor was already the thing running out of room.
    // The list is short names and two buttons; a quarter of the screen was
    // mostly empty panel, in either orientation.
    let f = frame(layout, layout.isPortrait() ? 0.22 : 0.2, 0);
    if (f.portrait) {
      // Stacked, a fixed share of the window is a guess about what the side
      // pane holds, and a phone lost it: at a fingertip's height NEW / RENAME
      // / BACKUP / CLEAR ALL wrap to three rows, and BACKUP was drawn over
      // the bench below. The panel takes what that pane measures, then.
      const need = this.stackedListH(f.left[2], f.scale);
      const room = f.body[3] - f.pad;
      if (need > f.left[3]) f = frame(layout, Math.min(0.5, need / room), 0);
    } else {
      // Side by side on a short window the column is a fifth of the width and
      // its five buttons wrap to three rows under a fingertip's floor, which
      // ran them off the panel's foot. Wider, a little at a time, until
      // they and one row of pads fit.
      for (const split of [0.24, 0.28, 0.32]) {
        if (this.columnListH(f.left[2], f.scale) <= f.left[3]) break;
        f = frame(layout, split, 0);
      }
    }
    const s = f.scale;
    this.buttons.reset();
    this.rows.reset();
    this.drawList(g, f.left, s, f.portrait);
    this.drawBench(g, f.right, s);
    this.buttons.draw(g, ensureFonts(s).tool);
    footer(g, layout, t("pg.footer"));
    this.coder?.draw();
    if (this.conflict) this.drawConflict(g);
  }

  /**
   * "Saved on another device — which one?", over everything, until answered.
   *
   * Modal on purpose. The fields are DOM laid over the canvas, so a question
   * drawn on the canvas beside a live editor would be under it — and an
   * editor that can still be typed into while the question is open makes the
   * answer out of date as it is given. So every field is put away for the
   * frame, and the only buttons registered are the two answers: nothing else
   * on the screen can be hit until one of them is.
   */
  private drawConflict(g: Ctx): void {
    const { layout } = this.app;
    for (const o of [
      this.overlay,
      this.stdinOverlay,
      this.nameOverlay,
      this.searchOverlay,
      this.keyOverlay,
    ]) {
      o?.hide();
    }
    this.tools.hide();
    this.coder?.panel.hideFields();
    this.buttons.reset();
    this.rows.reset();
    fill(g, Theme.void, 0, 0, layout.vw, layout.vh, 0.72);

    const s = layout.uiScale();
    const fonts = ensureFonts(s);
    const body = fonts.small;
    const minH = layout.minTouchH();
    const w = Math.min(layout.vw - Math.round(32 * s), Math.round(760 * s));
    const pad = Math.round(12 * s);
    const lines = wrap(body, t("pg.conflictBody"), w - 2 * pad - 28);
    const choices = [
      { id: "conflict-theirs", label: t("pg.conflictTheirs"), primary: true },
      { id: "conflict-mine", label: t("pg.conflictMine"), strong: true },
    ];
    const inner = w - 2 * pad - 28;
    const [, bh] = btnBox(fonts.button, [choices[0].label], 0, btnPad(fonts.button), minH);
    const rowsN = rowsIn(
      fonts.button,
      choices.map((c) => c.label),
      inner,
      minH,
    );
    const buttonsH = rowsN * bh + (rowsN - 1) * roundGap(fonts.button);
    const titleH = fonts.stationSm.height + Math.round(fonts.stationSm.size * 0.9);
    const h = 14 + titleH + 16 + lines.length * body.height + pad + buttonsH + 16 + pad;
    const x = Math.round((layout.vw - w) / 2);
    const y = Math.round((layout.vh - h) / 2);
    const box = titledPanel(g, [x, y, w, h], t("pg.conflictTitle"), Theme.coin);
    g.fillStyle = css(Theme.cream);
    let ly = box[1];
    for (const line of lines) {
      printf(g, body, line, box[0], ly, box[2], "left");
      ly += body.height;
    }
    this.buttons.row(fonts.button, [box[0], ly + pad, box[2], buttonsH], choices, minH);
    this.buttons.draw(g, fonts.button);
  }

  /**
   * Mei's own desk.
   *
   * `bg_playground` was made for this screen and this screen only — the room
   * the game opens in, deliberately the one room in the pack with no problem
   * in it — and nothing referenced it, so the scratchpad drew the generic
   * night city like every other screen. An asset made for one screen and not
   * wired to it is the same fault as a screen with no art, arrived at by a
   * longer road.
   *
   * Cover, never stretch: a 3:2 room pulled to a 0.6:1 window is the "three
   * unrelated rooms tiled down the page" the lands screen was reported for.
   * And the scrim is **lighter than every other screen's** — 0.5 against the
   * quest screen's 0.55 and the lands screen's effective 0.75 — because the
   * one asset this screen has is the room, and dimming it to the point where
   * it could be any dark blue would be drawing it and then covering it up.
   * (The LÖVE client settled on 0.52 for the same reason; this is the same
   * decision, taken against this client's own panels.)
   *
   * It is drawn on both paths, WebGL or not. The city behind is generic and
   * this is not, so there is nothing here for the parallax to add.
   */
  private drawRoom(g: Ctx): void {
    const { layout } = this.app;
    // Each old computer has its own room; until it has arrived, the usual one.
    const machine = getComputer();
    const room =
      (machine !== "normal"
        ? this.app.assets?.picture(`bg_playground_${machine}`, layout.isPortrait())
        : null) ?? this.app.assets?.picture("bg_playground", layout.isPortrait());
    if (!room) return;
    const k = Math.max(layout.vw / room.naturalWidth, layout.vh / room.naturalHeight);
    const aw = room.naturalWidth * k;
    const ah = room.naturalHeight * k;
    g.save();
    g.globalAlpha = 0.9;
    clipped(g, 0, 0, layout.vw, layout.vh, () =>
      g.drawImage(room, (layout.vw - aw) / 2, (layout.vh - ah) / 2, aw, ah),
    );
    g.restore();
    // An old computer's room is lit by its screen, and is the point of it:
    // less of the night pulled over it.
    fill(g, Theme.void, 0, 0, layout.vw, layout.vh, machine === "normal" ? 0.5 : 0.25);
  }

  /**
   * The saved snippets, and the one line that says what this screen is.
   *
   * `stacked` is the frame's own decision rather than the window's: side by
   * side this is a full-height column, stacked it is a quarter of the window
   * and splits into two panes. Either way the panel reads in `tool`, the
   * code's own size: `small` there drew the rule larger than the panel's
   * title bar, and even `stationSm` at the CJK floor left a Korean rule
   * taking half the column above four names.
   */
  /** NEW, RENAME, DELETE when a pad is held, and the shelf's two. */
  private listItems(): { id: string; label: string; dim?: boolean; strong?: boolean }[] {
    return [
      { id: "new", label: t("pg.new") },
      { id: "rename", label: t("pg.rename") },
      ...(this.held.id ? [{ id: "delete", label: t("pg.delete") }] : []),
      ...this.shelfItems(),
    ];
  }

  /** What the list's buttons take, wrapped into a column `w` wide. */
  private listButtonsH(s: number, w: number): number {
    const fonts = ensureFonts(s);
    const minH = this.app.layout.minTouchH();
    const labels = this.listItems().map((b) => b.label);
    const [, bh] = btnBox(fonts.tool, labels, 0, btnPad(fonts.tool), minH);
    const n = rowsIn(fonts.tool, labels, w, minH);
    return n * bh + (n - 1) * Math.round(6 * s);
  }

  /**
   * How tall the stacked list panel must be, `w` wide, for its side pane —
   * search, buttons, shelf bar — to fit inside it. `drawList`'s stacked
   * arithmetic, measured before anything is drawn.
   */
  private stackedListH(w: number, s: number): number {
    const fonts = ensureFonts(s);
    const body = fonts.tool;
    const pad = Math.round(8 * s);
    const minH = this.app.layout.minTouchH();
    const findH = Math.max(minH, body.height + Math.round(14 * s));
    const rowH = Math.max(minH, body.height + Math.round(14 * s));
    const barH = fonts.stationSm.height + Math.round(fonts.stationSm.size * 0.9);
    // `titledPanel`'s chrome, then the search line, a row of pads, and the
    // buttons across the whole width.
    const innerW = w - 12 - 16;
    const pane = findH + pad + rowH + pad + this.listButtonsH(s, innerW);
    return pane + 14 + barH + 16;
  }

  /** The side-by-side list's least height, `w` wide: `drawList`'s column. */
  private columnListH(w: number, s: number): number {
    const fonts = ensureFonts(s);
    const body = fonts.tool;
    const pad = Math.round(8 * s);
    const minH = this.app.layout.minTouchH();
    const findH = Math.max(minH, body.height + Math.round(14 * s));
    const rowH = Math.max(minH, body.height + Math.round(14 * s));
    const barH = fonts.stationSm.height + Math.round(fonts.stationSm.size * 0.9);
    const innerW = w - 12 - 16;
    const pane =
      findH + pad + rowH + pad + this.shelfH(body, s) + pad + this.listButtonsH(s, innerW);
    return pane + 14 + barH + 16;
  }

  private drawList(g: Ctx, rect: Rect, s: number, stacked: boolean): void {
    const fonts = ensureFonts(s);
    // The code's size, like the bench's buttons: the list holds names, and
    // at the chrome's CJK floor the rule above it took half the panel.
    const body = fonts.tool;
    const inner = this.panelFor(
      g,
      rect,
      this.wideLook ? t("pg.saveSlots") : t("pg.scratchpads"),
      Theme.coin,
    );
    const pad = Math.round(8 * s);
    const minH = this.app.layout.minTouchH();
    const findH = Math.max(minH, body.height + Math.round(14 * s));

    const listItems = this.listItems();
    // What the NEW / RENAME / DELETE rows take in a column `w` wide.
    const buttonsH = (w: number): number => this.listButtonsH(s, w);
    // NEW, RENAME and whichever of DELETE applies, laid by the row helper so
    // three of them wrap in a narrow column instead of the third being
    // painted over the second's last letter.
    const placeButtons = (x: number, y: number, w: number, h: number): void =>
      this.buttons.row(fonts.tool, [x, y, w, h], listItems, minH);
    const placeSearch = (x: number, y: number, w: number): void => {
      well(g, x, y, w, findH, [0.06, 0.05, 0.14, 0.98]);
      this.searchOverlay?.place([x + 4, y + 3, w - 8, findH - 6], body.size);
    };

    if (stacked) {
      // Stacked, the panel is a band across the window. The search box and
      // how full the shelf is share its first line, the pads take the
      // middle, and the buttons run along its foot at the panel's full
      // width — in a side column of their own they wrapped to three rows on
      // a phone, and BACKUP was drawn over the bench below.
      const gap = pad;
      const findW = Math.round((inner[2] - gap) * 0.56);
      const bh = buttonsH(inner[2]);
      const bottom = inner[1] + inner[3];
      placeSearch(inner[0], inner[1], findW);
      // The note, when there is one, says itself where the shelf's bar is:
      // under the rows it covered the only one a phone has room for.
      if (this.saveNote) {
        this.drawSaveNote(
          g,
          body,
          s,
          inner[0] + findW + gap,
          inner[1] + findH,
          inner[2] - findW - gap,
        );
      } else {
        this.drawShelf(
          g,
          body,
          s,
          inner[0] + findW + gap,
          inner[1] + Math.round((findH - body.height) / 2),
          inner[2] - findW - gap,
          true,
        );
      }
      const rowsTop = inner[1] + findH + pad;
      const room = Math.max(0, bottom - bh - pad - rowsTop);
      this.drawRows(g, body, s, inner[0], rowsTop, inner[2], room);
      placeButtons(inner[0], bottom - bh, inner[2], bh);
      return;
    }

    // What the buttons at the foot of this panel will take, measured before
    // anything above them is drawn.
    const listH = buttonsH(inner[2]);
    const listTop = inner[1] + inner[3] - listH;
    // The shelf's bar sits on the buttons, so how full it is is read beside
    // the two buttons that empty it.
    const shelfTop = listTop - pad - this.shelfH(body, s);

    // The search box first, always offered however few pads there are: it
    // once hid itself under five, and then it was gone exactly when somebody
    // looked for it. The "not part of your record" note that sat above it is
    // gone; it took half the column on an iPad.
    let y = inner[1];

    placeSearch(inner[0], y, inner[2]);
    y += findH + pad;

    const room = Math.max(0, shelfTop - pad - y);
    this.drawRows(g, body, s, inner[0], y, inner[2], room);
    this.drawShelf(g, body, s, inner[0], shelfTop, inner[2]);
    if (this.saveNote) this.drawSaveNote(g, body, s, inner[0], y + room, inner[2]);

    placeButtons(inner[0], listTop, inner[2], listH);
  }

  /** The saved pads, one row each, clipped to the room they are given. */
  private drawRows(
    g: Ctx,
    body: Font,
    s: number,
    x: number,
    y: number,
    w: number,
    room: number,
  ): void {
    const fonts = ensureFonts(s);
    const pad = Math.round(8 * s);
    const wide = this.wideLook;
    const meta = fonts.stationSm;
    const rowH = wide
      ? Math.max(this.app.layout.minTouchH(), body.height + meta.height + Math.round(6 * s))
      : Math.max(this.app.layout.minTouchH(), body.height + Math.round(14 * s));
    const shown = this.visibleSnippets();
    this.listRect = [x, y, w, Math.max(0, room)];
    this.listOverflow = Math.max(0, shown.length * rowH - room);
    this.listScroll = Math.max(0, Math.min(this.listScroll, this.listOverflow));
    clipped(g, x, y, w, Math.max(0, room), () => {
      let ry = y - this.listScroll;
      for (const snip of shown) {
        // Off the top or off the bottom: not drawn, and not a target either.
        if (ry + rowH <= y) {
          ry += rowH;
          continue;
        }
        if (ry >= y + room) break;
        const id = `snip:${snip.id}`;
        const open = snip.id === this.held.id;
        const hover = this.rows.hovered === id;
        if (wide) {
          // A save slot: a badge in the land's colour, the name, when it was
          // last touched; the open one outlined in gold.
          const rr = Math.round(7 * s);
          if (open || hover) {
            g.fillStyle = css(open ? Theme.coin : Theme.cream, open ? 0.14 : 0.06);
            roundRect(g, x, ry + 1, w, rowH - 3, rr);
            g.fill();
          }
          if (open) {
            g.strokeStyle = css(Theme.coin, 0.55);
            roundRect(g, x + 0.5, ry + 1.5, w - 1, rowH - 4, rr);
            g.stroke();
          }
          const bs = Math.round(26 * s);
          const bx = x + Math.round(5 * s);
          const by = ry + (rowH - bs) / 2;
          g.fillStyle = css(landColour(snip.lang));
          roundRect(g, bx, by, bs, bs, Math.round(6 * s));
          g.fill();
          const tag = LANG_BADGE[snip.lang] ?? snip.lang.slice(0, 2).toUpperCase();
          g.fillStyle = css(Theme.ink);
          printf(g, meta, tag, bx, inkCentreY(meta, tag, by, bs), bs, "center");
          const tx = bx + bs + Math.round(8 * s);
          const tw = x + w - tx - Math.round(4 * s);
          const ny = ry + (rowH - body.height - meta.height) / 2;
          g.fillStyle = css(open ? Theme.cream : [0.73, 0.7, 0.84, 1]);
          printf(g, body, elide(body, snip.name, tw), tx, ny, tw, "left");
          g.fillStyle = css([0.49, 0.47, 0.66, 1]);
          const when = this.ago(snip.updated_at);
          printf(g, meta, elide(meta, when, tw), tx, ny + body.height, tw, "left");
          const top = Math.max(ry, y);
          const bottom = Math.min(ry + rowH - 2, y + room);
          if (bottom > top)
            this.rows.add({ id, rect: [x, top, w, bottom - top], label: snip.name });
          ry += rowH;
          continue;
        }
        fill(g, open ? Theme.navy : Theme.ink, x, ry, w, rowH - 2, open ? 0.95 : 0.5);
        fill(g, landColour(snip.lang), x, ry, Math.round(4 * s), rowH - 2, open || hover ? 1 : 0.5);
        // The language tag owns the right of the row, so the name is measured
        // against what is left of it. A server-assigned name is a date and it
        // is long enough to run straight under the tag otherwise.
        const tagW = Math.round(46 * s);
        g.fillStyle = css(open ? Theme.coin : Theme.cream, hover ? 1 : 0.85);
        // One line, elided: a name that wraps is a row drawn over the next one.
        const nameW = w - Math.round(20 * s) - tagW;
        printf(
          g,
          body,
          elide(body, snip.name, nameW),
          x + Math.round(10 * s),
          ry + Math.round((rowH - body.height) / 2),
          nameW,
          "left",
        );
        g.fillStyle = css(Theme.dim);
        printf(
          g,
          fonts.tool,
          landName(snip.lang),
          x,
          ry + Math.round((rowH - fonts.tool.height) / 2),
          w - Math.round(8 * s),
          "right",
        );
        // Only the part of the row inside the list takes a tap: a row half
        // under the search box must not open when the box is pressed.
        const top = Math.max(ry, y);
        const bottom = Math.min(ry + rowH - 2, y + room);
        if (bottom > top) this.rows.add({ id, rect: [x, top, w, bottom - top], label: snip.name });
        ry += rowH;
      }
      if (this.listOverflow > 0) {
        // A thumb on the right edge, sized and placed by how much is hidden:
        // without it nothing says the list goes on.
        const trackW = Math.max(3, Math.round(4 * s));
        const thumbH = Math.max(rowH / 2, (room * room) / (room + this.listOverflow));
        const thumbY = y + ((room - thumbH) * this.listScroll) / this.listOverflow;
        fill(g, Theme.coin, x + w - trackW, thumbY, trackW, thumbH, 0.7);
      }
      if (shown.length === 0) {
        g.fillStyle = css(Theme.dim);
        printf(
          g,
          body,
          this.snippets.length === 0 ? t("pg.nothingSaved") : t("pg.noMatch"),
          x,
          y + pad,
          w,
          "center",
        );
      }
    });
  }

  /** BACKUP and CLEAR ALL, the two buttons that act on the whole shelf. */
  private shelfItems(): { id: string; label: string; dim?: boolean; strong?: boolean }[] {
    const empty = this.snippets.length === 0;
    return [
      { id: "backup", label: t("pg.backup"), dim: this.backingUp || empty },
      {
        id: "clearall",
        label: this.clearArmed() ? t("pg.clearSure") : t("pg.clearAll"),
        dim: this.clearing || (empty && !this.clearArmed()),
        strong: this.clearArmed(),
      },
    ];
  }

  /** "PADS 64 / 1000", for the bar and the status line alike. */
  private shelfLabel(): string {
    return t("pg.shelf", { n: this.snippets.length, max: this.shelfLimit ?? "?" });
  }

  /**
   * How full the shelf is: a label and a bar, `w` wide from `x, y` — the bar
   * under the label, or beside it on one line when `inline` (the CODE status
   * strip has the height of one line and no more). Gold while there is room,
   * red from nine-tenths, so a full shelf is seen before the autosave it
   * refuses. Returns the height it took.
   */
  private drawShelf(
    g: Ctx,
    body: Font,
    s: number,
    x: number,
    y: number,
    w: number,
    inline = false,
  ): number {
    const barH = Math.max(4, Math.round(6 * s));
    const gap = Math.round(3 * s);
    const n = this.snippets.length;
    const max = this.shelfLimit;
    const frac = max ? Math.min(1, n / max) : 0;
    const hot = max !== null && n >= max * 0.9;
    const label = this.shelfLabel();
    g.fillStyle = css(hot ? Theme.red : Theme.cream, 0.8);
    let bx = x;
    let by = y + body.height + gap;
    let bw = w;
    if (inline) {
      const lw = Math.min(Math.ceil(width(body, label)), Math.round(w * 0.6));
      printf(g, body, elide(body, label, lw), x, y, lw, "left");
      bx = x + lw + gap * 2;
      bw = Math.max(0, w - lw - gap * 2);
      by = y + Math.round((body.height - barH) / 2);
    } else {
      printf(g, body, elide(body, label, w), x, y, w, "left");
    }
    if (bw > 2) {
      well(g, bx, by, bw, barH);
      const fw = Math.max(2, (bw - 2) * frac);
      if (frac > 0) fill(g, hot ? Theme.red : Theme.coin, bx + 1, by + 1, fw, barH - 2);
    }
    return inline ? body.height : body.height + gap + barH;
  }

  /** What `drawShelf` will take, for a layout that measures before drawing. */
  private shelfH(body: Font, s: number): number {
    return body.height + Math.round(3 * s) + Math.max(4, Math.round(6 * s));
  }

  /**
   * One line, on its own band, sitting on `bottom`: the note used to wrap
   * upward over the rows, and a saved poster's file name made four lines of it.
   */
  private drawSaveNote(g: Ctx, body: Font, s: number, x: number, bottom: number, w: number): void {
    const ny = bottom - body.height - Math.round(4 * s);
    fill(g, Theme.ink, x, ny - Math.round(2 * s), w, body.height + Math.round(6 * s), 0.9);
    g.fillStyle = css(Theme.coin, 0.85);
    printf(
      g,
      body,
      elide(body, this.saveNote, w - Math.round(8 * s)),
      x + Math.round(4 * s),
      ny,
      w,
      "left",
    );
  }

  /**
   * The display toggles, and SOUND, as buttons rather than only as keys.
   *
   * F1 and F11 have always done this on every screen; a key is not a control
   * on a phone, and this is the screen people reach for on a phone. Each says
   * the state it is **in**, not the state it would move to — a toggle whose
   * value is invisible gets pressed twice, once to find out and once to put
   * it back.
   *
   * Translated, where the LÖVE client's are not. That client draws a glyph
   * on each chip — a screen, a rotating rectangle — so `AUTO` on it is a
   * state next to a picture of what the state is about. Here the word is on
   * its own, and a button reading `AUTO` over a code editor says nothing
   * about orientation to anybody: it was reported as a missing control on a
   * screen that already had it.
   */
  private displayItems(): Array<{ id: string; label: string; strong?: boolean }> {
    const choice = this.app.layout.choice;
    return [
      { id: "fullscreen", label: this.app.isFullscreen() ? t("pg.full") : t("pg.window") },
      // The chip's sfx and music. Like the others, says the state it is in.
      {
        id: "sound",
        label: this.app.chip.muted ? t("pg.soundOff") : t("pg.soundOn"),
        strong: !this.app.chip.muted,
      },
      {
        id: "orient",
        label:
          choice === null
            ? t("pg.orientAuto")
            : choice === "portrait"
              ? t("pg.orientPort")
              : t("pg.orientLand"),
        strong: choice !== null,
      },
    ];
  }

  /** Press one of them. Shared by the bench and by CODE. */
  private display(id: string): boolean {
    if (id === "fullscreen") {
      void this.app.toggleFullscreen().then((on) => {
        this.app.say(on ? t("app.fullscreenOn") : t("app.fullscreenOff"));
      });
      return true;
    }
    if (id === "orient") {
      this.app.cycleOrientation();
      return true;
    }
    if (id === "sound") {
      const off = this.app.chip.toggleMute();
      // Turned on, it says so in its own voice; turned off, it cannot.
      if (!off) this.app.chip.blip();
      this.app.say(off ? t("pg.soundOffSay") : t("pg.soundOnSay"));
      return true;
    }
    return false;
  }

  /**
   * CODE: the editor, the few controls a writing hand uses, and nothing else.
   *
   * Modelled on the quest screen's mode of the same name, down to the DONE in
   * the corner — and with the same trap in it. `header()` is what clears and
   * re-sets `App.logoutRect`, this mode does not draw a header, and a stale
   * rect sits exactly where DONE does. Left alone, the button that ends a
   * writing session logs the player out.
   */
  private drawFocus(g: Ctx, s: number): void {
    const { layout } = this.app;
    this.app.logoutRect = null;
    this.app.logoutHover = false;
    // The bench's other DOM overlay is not drawn here and must not be left
    // floating over the editor: an element nobody placed this frame keeps the
    // rectangle it had in the framed layout.
    this.searchOverlay?.hide();
    if (this.zen) return this.drawZen(g, s);
    this.comboInRail = false;
    if (!layout.isPortrait()) return this.drawCodeWide(g, s);
    this.menuIds = [];
    const fonts = ensureFonts(s);
    const f = fonts.tool;
    const pad = Math.round(6 * s);
    const done = t("pg.codeDone");
    const [dw, dh] = btnBox(f, [done], 0, btnPad(f), layout.minTouchH());
    const bx = layout.vw - pad - dw;

    const items = this.tools.filter([
      this.runItem(),
      this.autoItem(),
      this.stderrItem(),
      ...(this.app.client.canFormat(this.land)
        ? [{ id: "format", label: t("pg.format"), dim: this.formatting }]
        : []),
      { id: "hint", label: t("pg.hint"), strong: this.hintPop !== null },
      { id: "agent", label: t("agent.button"), strong: this.coder?.open ?? false },
      { id: "console", label: t("pg.console") },
      // The editor's own history, as buttons — for a phone, where there is
      // no Ctrl+Z. Client-side only (see `Editor.canUndo`).
      { id: "undo", label: t("quest.undo"), dim: !this.editor?.canUndo },
      { id: "redo", label: t("quest.redo"), dim: !this.editor?.canRedo },
      { id: "save", label: this.dirty ? t("pg.saveDirty") : t("pg.save") },
      { id: "new", label: t("pg.new"), dim: this.conflict !== null },
      { id: "rename", label: t("pg.rename") },
      ...this.shelfItems(),
      // In and out of the screen. Nothing on a canvas can be selected with a
      // mouse, so without these the code and the compiler's answer cannot
      // leave it at all — which is what somebody pasting into an assistant
      // and pasting the reply back needs.
      { id: "copycode", label: t("quest.copyCode") },
      { id: "pastecode", label: t("quest.paste") },
      {
        id: "copyout",
        label: t("quest.copyOutput"),
        dim: !this.result && this.log.lines.length === 0,
      },
      { id: "copyin", label: t("pg.copyIn"), dim: this.stdinEl.value === "" },
      { id: "pastein", label: t("pg.pasteIn") },
      // Out of the screen as a picture: the pad, its output and a signature,
      // for showing off. Dimmed while one is being made.
      { id: "poster", label: t("pg.poster"), dim: this.postering },
      // And back in: a poster's program, with its signature checked.
      { id: "reader", label: t("pg.reader") },
      ...this.fontItems(),
      ...this.displayItems(),
    ]);
    // The filter box heads the first row and the buttons flow on after it.
    const filterW = this.tools.width(f);
    const lead = filterW + roundGap(f);
    const rowW = Math.max(lead + f.size * 4, bx - pad * 2);
    const rows = rowsIn(
      f,
      items.map((i) => i.label),
      rowW,
      layout.minTouchH(),
      lead,
    );
    const rowGap = roundGap(f);
    const bandH = rows * dh + (rows - 1) * rowGap;
    const strip = pad + Math.max(bandH, dh) + Math.round(3 * s) + f.height + Math.round(4 * s);
    fill(g, Theme.ink, 0, 0, layout.vw, strip, 0.82);
    fill(g, Theme.dim, 0, strip, layout.vw, 1, 0.5);
    this.buttons.row(f, [pad, pad, rowW, bandH], items, layout.minTouchH(), lead);
    this.buttons.add({ id: "unfocus", rect: [bx, pad, dw, dh], label: done });
    this.drawTools(g, [pad, pad, filterW, dh], f);

    // Which pad, in which language, and whether it is safe on the server —
    // the three things the framed screen says in its title that a person
    // writing still needs to know.
    const statusY = pad + Math.max(bandH, dh) + Math.round(3 * s);
    const note = this.saveNote || this.status;
    const status = `${MAIN_FILE[this.held.lang]}   ${this.heldName().toUpperCase()}${
      this.dirty ? `   ${t("pg.unsaved")}` : ""
    }${note ? `   ${note}` : ""}`;
    // **One line, elided.** `printf` wraps, the strip reserves the height of a
    // single line, and a long note — `이 서버에는 아직 저장되지 않습니다…` — put
    // its second line over the top of the editor.
    // The shelf's bar at the right end of the line, so how full it is shows
    // in CODE as well as beside the list.
    const shelfW = Math.round(260 * s);
    this.drawShelf(g, f, s, layout.vw - pad - shelfW, statusY, shelfW, true);
    const statusW = layout.vw - pad * 3 - shelfW - Math.round(8 * s);
    const shown = elide(f, status, statusW);
    g.fillStyle = css(this.dirty ? Theme.coin : Theme.dim);
    printf(g, f, shown, pad + Math.round(8 * s), statusY, statusW, "left");
    if (this.renaming) {
      const h = Math.max(layout.minTouchH(), f.height + 12);
      this.nameOverlay?.place(
        [pad, statusY - Math.round(2 * s), Math.min(layout.vw - pad * 2, Math.round(260 * s)), h],
        f.size,
      );
    } else {
      this.nameOverlay?.hide();
    }
    // The key field takes the same slot: wider, because a phrase is twelve
    // words, and never at the same time as the name.
    if (this.stamping) {
      const h = Math.max(layout.minTouchH(), f.height + 12);
      this.keyOverlay?.place(
        [pad, statusY - Math.round(2 * s), Math.min(layout.vw - pad * 2, Math.round(520 * s)), h],
        f.size,
      );
    } else {
      this.keyOverlay?.hide();
    }

    // Output only once there is any: a scratchpad whose whole purpose is to
    // run things must not hide what they printed, and an empty panel would
    // be spending the room this mode exists to hand to the editor.
    // **Beside the code when the window is wide, under it when it is tall.**
    //
    // A landscape window has width to spare and height to spare nothing: an
    // output pane stacked under the editor there takes a quarter of the few
    // lines the screen has, to show four lines of its own. Held upright it is
    // the other way round — the width is the scarce half, and a column of
    // output beside the code would be too narrow to read a compiler error in.
    // **Input and output keep each other company, across the short axis.**
    //
    // Wide window: the output is a column beside the code, and stdin sits at
    // the top of that same column — stacked with it, so the editor keeps its
    // width. Tall window: the output is a band under the code, and stdin
    // takes the left of that band — beside it, so the editor keeps its
    // height. Either way the pair costs the editor one dimension, not two.
    //
    // With nothing run yet there is no column or band to join, so stdin is a
    // line of its own above the editor: it is never hidden, because it is the
    // only way a program that reads is fed at all.
    const fedH = Math.max(layout.minTouchH(), fonts.codeSm.height + Math.round(10 * s));
    // **A run in flight counts as output.** RUN clears the last result and
    // log before the first byte of the new one arrives, and without this the
    // column vanished for that gap — the editor went full width while it
    // compiled and shrank back when the answer came.
    const hasOut = this.log.lines.length > 0 || this.result !== null || this.stage !== "idle";
    const wide = !layout.isPortrait();
    const gap = Math.round(5 * s);
    const bodyW = layout.vw - pad * 2;

    const fedLabel = t("pg.stdin");
    const labelW = Math.round(width(f, fedLabel) + 12 * s);
    // `h` because the box is not always one line: set beside the output it
    // matches the output's height, so the pair reads as one band rather than
    // as a full panel with a sliver next to it. The label sits on the first
    // line either way.
    const fed = (x: number, y: number, w: number, h = fedH) => {
      well(g, x, y, w, h, [0.06, 0.05, 0.14, 0.98]);
      g.fillStyle = css(Theme.dim);
      // **The label goes over the field when there is a field to go over.**
      // Beside it, `표준 입력` is two thirds of a narrow box's width and the
      // input is typed into the third that is left. On a single line there is
      // no room above, so there it stays alongside.
      const stacked = h >= fedH * 1.6;
      if (stacked) {
        printf(g, f, fedLabel, x + Math.round(6 * s), y + Math.round(3 * s), w, "left");
        const lh = f.height + Math.round(5 * s);
        this.stdinOverlay?.place([x + 4, y + lh, w - 8, h - lh - 4], fonts.codeSm.size);
      } else {
        // Two rects that do not touch: the label's, then a gap, then the
        // field's. The field used to start where the label's box ended, so
        // the two shared an edge and the label read as printed on the field.
        const fieldX = x + labelW + Math.round(4 * s);
        printf(
          g,
          f,
          fedLabel,
          x + Math.round(6 * s),
          inkCentreY(f, fedLabel, y, fedH),
          labelW - Math.round(8 * s),
          "left",
        );
        this.stdinOverlay?.place([fieldX, y + 3, x + w - fieldX - 6, h - 6], fonts.codeSm.size);
      }
    };
    // Tall enough for the label to sit above the field, as it does on the
    // framed bench: the stacked form `fed` switches to at 1.6x a line.
    const fedStacked = Math.max(Math.ceil(fedH * 1.6), fedH + f.height + Math.round(9 * s));

    let top = strip + Math.round(6 * s);
    const agentOpen = this.coder?.open ?? false;
    if (!hasOut && !agentOpen) {
      fed(pad, top, bodyW);
      top += fedH + gap;
    }
    const bodyH = layout.vh - top - pad;
    let editorW = bodyW;
    let editorH = bodyH;
    let panel: Rect | null = null;
    // **The editor keeps the larger part, whatever else is up.** Three
    // things can share the window with it: the agent's panel, the input, and
    // the output. Wide, the editor is the left column and the other three
    // share the right one, the panel above the run. Tall, the editor is the
    // top and the others share the band under it, the panel to the left
    // of the run. Either way the editor gives up one dimension, once, and
    // the input travels with the output rather than taking a row of its own.
    if (agentOpen && wide) {
      const colW = Math.max(Math.round(260 * s), Math.round(bodyW * 0.42));
      editorW = bodyW - colW - pad;
      const x = pad + editorW + pad;
      if (hasOut) {
        const runH = Math.max(fedH * 2 + gap, Math.round(bodyH * 0.38));
        panel = [x, top, colW, bodyH - runH - gap];
        const y = top + bodyH - runH;
        const inH = Math.max(fedH, Math.round(runH * 0.3));
        fed(x, y, colW, inH);
        this.drawOutput(g, [x, y + inH + gap, colW, runH - inH - gap], s);
      } else {
        // Stacked, not a single line: on one line the label and the field
        // sat edge to edge over the coder's title bar and read as one box
        // printed over another. The panel gives up one row of type for it.
        const inH = fedStacked;
        fed(x, top, colW, inH);
        panel = [x, top + inH + gap, colW, bodyH - inH - gap];
        this.outputRect = [0, 0, 0, 0];
      }
    } else if (agentOpen) {
      const bandH = Math.round(bodyH * (hasOut ? 0.5 : 0.44));
      editorH = bodyH - bandH - pad;
      const y = top + editorH + pad;
      if (hasOut) {
        const panelW = Math.round(bodyW * 0.55);
        panel = [pad, y, panelW, bandH];
        const rx = pad + panelW + pad;
        const rw = bodyW - panelW - pad;
        const inH = Math.max(fedH, Math.round(bandH * 0.3));
        fed(rx, y, rw, inH);
        this.drawOutput(g, [rx, y + inH + gap, rw, bandH - inH - gap], s);
      } else {
        fed(pad, y, bodyW);
        panel = [pad, y + fedH + gap, bodyW, bandH - fedH - gap];
        this.outputRect = [0, 0, 0, 0];
      }
    } else if (hasOut && wide) {
      const outW = Math.round(bodyW * 0.38);
      editorW = bodyW - outW - pad;
      const x = pad + editorW + pad;
      // A share of the column rather than a single line: input is usually
      // several lines — a count and then the numbers — and a box that shows
      // one of them is a box you cannot check what you typed in.
      const inH = Math.max(fedH, Math.round(bodyH * 0.26));
      fed(x, top, outW, inH);
      this.drawOutput(g, [x, top + inH + gap, outW, bodyH - inH - gap], s);
    } else if (hasOut) {
      const bandH = Math.max(fedH, Math.round(bodyH * 0.28));
      editorH = bodyH - bandH - pad;
      const y = top + editorH + pad;
      const inW = Math.round(bodyW * 0.4);
      fed(pad, y, inW, bandH);
      this.drawOutput(g, [pad + inW + pad, y, bodyW - inW - pad, bandH], s);
    } else {
      this.outputRect = [0, 0, 0, 0];
    }
    const editorRect = this.screen(g, [pad, top, editorW, editorH]);
    this.editorRect = editorRect;
    if (this.editor) {
      this.overlay?.place(editorRect, fonts.codeSm.size * this.codeMul);
      this.retro?.place(editorRect);
    } else this.overlay?.hide();
    this.coder?.fly([0, 0, layout.vw, layout.vh]);
    if (panel) this.coder?.drawPanel(g, panel, s);
    else this.coder?.panel.hideFields();
  }

  /**
   * CODE, wide, as the design draws it: one slim bar — back to the bench,
   * the file and its land, the work, the level, the size, MORE — the editor
   * across the window with a rail beside it (the combo, the code's map, keys
   * and words a minute), and one line along the foot for the last run, with
   * LOG ▴ opening its output and STDIN above it.
   */
  private drawCodeWide(g: Ctx, s: number): void {
    const { layout } = this.app;
    const fonts = ensureFonts(s);
    const f = fonts.tool;
    const sm = fonts.stationSm;
    const { vw, vh } = layout;
    const minH = layout.minTouchH();
    const box = (l: string) => btnBox(f, [l], 0, btnPad(f), minH);
    const rowH = box("M")[1];
    const fg = roundGap(f);
    const pad = Math.round(6 * s);
    this.coder?.panel.hideFields();
    // The bench's drag areas are not on this screen: left set, a press on
    // MORE (where the bench's output sat on a narrow window) was taken as a
    // drag of an output nobody could see, and MORE never opened.
    this.outputRect = [0, 0, 0, 0];
    this.listRect = [0, 0, 0, 0];

    fill(g, [0.04, 0.06, 0.17, 1], 0, 0, vw, vh, 0.94);
    const barH = rowH + pad * 2;
    fill(g, [0.06, 0.09, 0.24, 1], 0, 0, vw, barH, 0.97);
    fill(g, Theme.cyan, 0, barH - 1, vw, 1, 0.22);

    const back = { id: "unfocus", label: t("pg.bench") };
    const work = [
      this.runItem(),
      ...(this.app.client.canFormat(this.land)
        ? [{ id: "format", label: t("pg.format"), dim: this.formatting }]
        : []),
      { id: "save", label: this.dirty ? t("pg.saveDirty") : t("pg.save") },
      // Words, not ↶ ↷: those glyphs are in no face on an iPad and the
      // buttons came out blank.
      { id: "undo", label: t("quest.undo"), dim: !this.editor?.canUndo },
      { id: "redo", label: t("quest.redo"), dim: !this.editor?.canRedo },
      { id: "console", label: t("pg.console") },
      { id: "hint", label: t("pg.hint"), strong: this.hintPop !== null },
      { id: "agent", label: `✦ ${t("agent.button")}`, strong: this.coder?.open ?? false },
    ];
    const more = [
      this.autoItem(),
      this.stderrItem(),
      this.fxItem(),
      { id: "new", label: t("pg.new"), dim: this.conflict !== null },
      { id: "rename", label: t("pg.rename") },
      ...this.shelfItems(),
      { id: "copycode", label: t("quest.copyCode") },
      { id: "pastecode", label: t("quest.paste") },
      {
        id: "copyout",
        label: t("quest.copyOutput"),
        dim: !this.result && this.log.lines.length === 0,
      },
      { id: "copyin", label: t("pg.copyIn"), dim: this.stdinEl.value === "" },
      { id: "pastein", label: t("pg.pasteIn") },
      { id: "poster", label: t("pg.poster"), dim: this.postering },
      { id: "reader", label: t("pg.reader") },
      ...this.fontItems().slice(2),
      ...this.displayItems(),
    ];
    const sizes = this.fontItems().slice(0, 2);
    const moreItem = {
      id: "more",
      label: `${t("pg.more")} ${this.moreOpen ? "▴" : "▾"}`,
      strong: this.moreOpen,
    };
    const filtering = this.tools.query.trim() !== "";
    const filterW = this.tools.width(f);
    let x = pad;
    const by = pad;
    const put = (item: {
      id: string;
      label: string;
      dim?: boolean;
      primary?: boolean;
      strong?: boolean;
    }) => {
      const [bw, bh] = fitBox(box, item);
      this.buttons.add({ ...item, rect: [x, by, bw, bh] });
      x += bw + fg;
    };
    put(back);
    this.drawTools(g, [x, by, filterW, rowH], f);
    x += filterW + fg;
    let barBottom = barH;
    if (filtering) {
      // Every button a candidate, wrapping under the bar while the box is typed.
      this.moreOpen = false;
      this.menuIds = [];
      const items = this.tools.filter([...work, ...sizes, ...more]);
      const rows = rowsIn(
        f,
        items.map((i) => i.label),
        vw - x - pad,
        minH,
        0,
      );
      const h = rows * rowH + (rows - 1) * fg;
      fill(g, [0.06, 0.09, 0.24, 1], 0, barH, vw, h + pad, 0.97);
      this.buttons.row(f, [x, by, vw - x - pad, h], items, minH);
      barBottom = Math.max(barH, by + h + pad);
    } else {
      // The file and its land.
      const file = `${MAIN_FILE[this.held.lang]}${this.dirty ? " ●" : ""}`;
      g.fillStyle = css(this.dirty ? Theme.coin : Theme.cream);
      printf(g, sm, file, x, inkCentreY(sm, file, by, rowH), vw, "left");
      x += width(sm, file) + Math.round(8 * s);
      const land = t(`pg.${this.held.lang}` as "pg.rust");
      const lw = width(sm, land) + Math.round(10 * s);
      const lh = sm.height + Math.round(2 * s);
      g.fillStyle = css(landColour(this.held.lang));
      roundRect(g, x, by + (rowH - lh) / 2, lw, lh, Math.round(5 * s));
      g.fill();
      g.fillStyle = css(Theme.ink);
      printf(g, sm, land, x, inkCentreY(sm, land, by + (rowH - lh) / 2, lh), lw, "center");
      x += lw + Math.round(10 * s);
      // From the right: MORE, A+, A-, and the level.
      let rx = vw - pad;
      const right = [...sizes, moreItem];
      const rw = right.reduce((a, i) => a + box(i.label)[0] + fg, 0);
      // The work buttons while they fit before A- (on a zoomed Safari the
      // bar is narrow and AGENT ran into A-); the rest lead MORE's list.
      const stop = vw - pad - rw - fg;
      const spill: typeof work = [];
      for (const item of work) {
        if (spill.length === 0 && x + fitBox(box, item)[0] <= stop) put(item);
        else spill.push(item);
      }
      more.unshift(...spill);
      rx -= rw;
      let ix = rx;
      for (const item of right) {
        const [bw, bh] = fitBox(box, item);
        this.buttons.add({ ...item, rect: [ix, by, bw, bh] });
        ix += bw + fg;
      }
      const u = this.app.client.user;
      const xpW = Math.round(150 * s);
      if (u && rx - x > xpW + Math.round(60 * s)) {
        const lv = t("pg.hudLevel", { n: u.level });
        const bw = width(sm, lv) + Math.round(10 * s);
        const bh = sm.height + Math.round(2 * s);
        const lx = rx - Math.round(10 * s) - xpW - bw - Math.round(6 * s);
        const mid = by + rowH / 2;
        g.fillStyle = css(Theme.coin);
        roundRect(g, lx, mid - bh / 2, bw, bh, Math.round(4 * s));
        g.fill();
        g.fillStyle = css(Theme.ink);
        printf(g, sm, lv, lx, inkCentreY(sm, lv, mid - bh / 2, bh), bw, "center");
        const base = PlaygroundScene.xpFor(u.level);
        const next = PlaygroundScene.xpFor(u.level + 1);
        const frac = Math.max(0, Math.min(1, (u.xp - base) / Math.max(1, next - base)));
        const bx = lx + bw + Math.round(6 * s);
        const h8 = Math.round(8 * s);
        g.fillStyle = css([0.04, 0.06, 0.18, 1]);
        roundRect(g, bx, mid - h8 / 2, xpW, h8, h8 / 2);
        g.fill();
        if (frac > 0) {
          g.fillStyle = css(Theme.coin);
          roundRect(g, bx, mid - h8 / 2, Math.max(h8, xpW * frac), h8, h8 / 2);
          g.fill();
        }
      }
    }
    if (this.renaming)
      this.nameOverlay?.place([pad, by, Math.min(vw - pad * 2, Math.round(300 * s)), rowH], f.size);
    else this.nameOverlay?.hide();
    if (this.stamping)
      this.keyOverlay?.place([pad, by, Math.min(vw - pad * 2, Math.round(560 * s)), rowH], f.size);
    else this.keyOverlay?.hide();

    // The strip along the foot: the last run in one line.
    const stripH = Math.max(minH, sm.height + Math.round(14 * s));
    const sy = vh - stripH;
    fill(g, [0.06, 0.09, 0.24, 1], 0, sy, vw, stripH, 0.97);
    fill(g, Theme.cyan, 0, sy, vw, 1, 0.22);
    const r = this.result;
    let sx = pad * 2;
    const chip = r
      ? r.outcome === "ok"
        ? t("pg.fxClear")
        : bannerTitle(r.outcome)
      : this.stage !== "idle"
        ? this.stageLabel().toUpperCase()
        : t("pg.ready");
    const chipCol: RGBA =
      !r || r.outcome === "cancelled" ? Theme.cyan : r.outcome === "ok" ? Theme.admit : Theme.red;
    const cw = width(sm, chip) + Math.round(12 * s);
    const ch = sm.height + Math.round(2 * s);
    g.fillStyle = css(chipCol, 0.25);
    roundRect(g, sx, sy + (stripH - ch) / 2, cw, ch, Math.round(5 * s));
    g.fill();
    g.fillStyle = css(
      chipCol === Theme.red
        ? [1, 0.55, 0.45, 1]
        : chipCol === Theme.admit
          ? [0.5, 0.88, 0.63, 1]
          : Theme.cyan,
    );
    printf(g, sm, chip, sx, inkCentreY(sm, chip, sy + (stripH - ch) / 2, ch), cw, "center");
    sx += cw + Math.round(10 * s);
    // Compiling or running: a cosine wave along a row of dots while it waits.
    if (!r && this.stage !== "idle") {
      sx += waveDots(g, sx, sy + stripH / 2, this.t, Theme.cyan, s) + Math.round(10 * s);
    }
    const logLabel = `${t("pg.logPanel")} ${this.codeLog ? "▾" : "▴"}`;
    const [lbw, lbh] = box(logLabel);
    const lbx = vw - pad - lbw;
    this.buttons.add({
      id: "codelog",
      label: logLabel,
      rect: [lbx, sy + (stripH - lbh) / 2, lbw, lbh],
      strong: this.codeLog,
    });
    const where = this.caretWhere() ?? "";
    const timing = r
      ? `${t("pg.statBuild").toLowerCase()} ${r.compile_ms}ms · ${t("pg.statRun").toLowerCase()} ${r.run_ms}ms · ${where}`
      : where;
    const tw = width(sm, timing);
    g.fillStyle = css(Theme.dim);
    printf(
      g,
      sm,
      timing,
      lbx - Math.round(10 * s) - tw,
      inkCentreY(sm, timing, sy, stripH),
      tw + 4,
      "left",
    );
    const say = r
      ? r.outcome === "ok"
        ? oneLine(r.stdout) || consoleOutput(r, "idle")
        : consoleLine(r, "idle")
      : t("pg.consoleReady");
    const sayW = lbx - Math.round(20 * s) - tw - sx;
    g.fillStyle = css(
      r && r.outcome !== "ok" && r.outcome !== "cancelled" ? [1, 0.6, 0.5, 1] : Theme.cream,
    );
    printf(
      g,
      fonts.codeSm,
      elide(fonts.codeSm, say, Math.max(0, sayW)),
      sx,
      inkCentreY(fonts.codeSm, say, sy, stripH),
      Math.max(0, sayW),
      "left",
    );

    // The rail.
    const railW = Math.round(150 * s);
    const top = barBottom + pad;
    let bottom = sy - pad;
    const rx0 = vw - pad - railW;
    // LOG open: output and STDIN in a band above the strip, under editor and rail.
    if (this.codeLog) {
      const logH = Math.round((bottom - top) * 0.42);
      const ly = bottom - logH;
      const inW = Math.round((vw - pad * 3) * 0.32);
      this.glass(g, [pad, ly, inW, logH], s);
      const lab = t("pg.stdin");
      g.fillStyle = css(Theme.cyan);
      printf(g, sm, lab, pad + Math.round(8 * s), ly + Math.round(5 * s), inW, "left");
      const lh2 = sm.height + Math.round(10 * s);
      this.stdinOverlay?.place([pad + 6, ly + lh2, inW - 12, logH - lh2 - 6], fonts.codeSm.size);
      this.drawOutput(g, [pad * 2 + inW, ly, vw - pad * 3 - inW, logH], s);
      bottom = ly - pad;
    } else {
      this.stdinOverlay?.hide();
      this.outputRect = [0, 0, 0, 0];
    }
    // The agent open: its panel takes the right of the window in place of
    // the rail, and the editor keeps the rest. (It used to drop CODE back
    // to the old toolbar, every button of the bench in one long band.)
    this.codeMenu.follow(this.moreOpen && !filtering);
    // In and out like an iOS sheet (motion.dev): the panel slides from the
    // right edge and fades in, the editor narrows with it; on the way out
    // the reverse, quicker. Its text fields wait until it has settled.
    this.agentFx.follow(this.coder?.open ?? false);
    if (this.agentFx.shown) {
      const p = this.agentFx.value;
      const panelW = Math.max(Math.round(320 * s), Math.round(vw * 0.36));
      const px = vw - pad - panelW;
      const menuOpen = this.codeMenu.shown && !filtering;
      const along = rx0 - pad + (px - rx0) * p;
      const edRight = menuOpen
        ? Math.min(along, this.codeMoreBox(s, more, rowH, fg, barH, sy, pad).px - pad)
        : along;
      const er = this.screen(g, [pad, top, edRight - pad, bottom - top]);
      this.editorRect = er;
      if (this.editor) {
        this.overlay?.place(er, fonts.codeSm.size * this.codeMul);
        this.retro?.place(er);
      } else this.overlay?.hide();
      this.coder?.fly([0, 0, vw, vh]);
      withFx(g, { alpha: p, k: 1, ox: px, oy: top, dy: 0, dx: Math.max(0, along + pad - px) }, () =>
        this.coder?.drawPanel(g, [px, top, panelW, bottom - top], s),
      );
      // The panel's DOM fields would sit over the open menu too, and they
      // cannot fade: they show once the panel is in place.
      if (menuOpen || p < 0.98 || !(this.coder?.open ?? false)) this.coder?.panel.hideFields();
      this.comboInRail = true;
      this.menuIds = more.map((m) => m.id);
      if (menuOpen) this.drawCodeMore(g, s, more, rowH, fg, barH, sy, pad);
      return;
    }
    this.coder?.panel.hideFields();
    // The editor is a DOM field over the canvas: with MORE open it ends
    // before the menu, or it covers the menu's left column.
    const menuOpen = this.codeMenu.shown && !filtering;
    const edRight = menuOpen
      ? Math.min(rx0 - pad, this.codeMoreBox(s, more, rowH, fg, barH, sy, pad).px - pad)
      : rx0 - pad;
    const editorRect = this.screen(g, [pad, top, edRight - pad, bottom - top]);
    this.editorRect = editorRect;
    if (this.editor) {
      this.overlay?.place(editorRect, fonts.codeSm.size * this.codeMul);
      this.retro?.place(editorRect);
    } else this.overlay?.hide();
    this.coder?.fly([0, 0, vw, vh]);

    // Combo.
    this.comboInRail = true;
    const comboH = Math.round(84 * s);
    this.glass(g, [rx0, top, railW, comboH], s, Theme.pink, 0.4);
    const n = this.combo.count;
    const big = `x${n}`;
    g.save();
    if (this.fxLevel === "full" && n > 0) {
      g.shadowColor = css(Theme.pink);
      g.shadowBlur = Math.round(12 * s);
    }
    g.fillStyle = css(n > 0 ? Theme.pink : Theme.dim);
    printf(g, fonts.station, big, rx0, top + Math.round(12 * s), railW, "center");
    g.restore();
    let cy = top + Math.round(12 * s) + fonts.station.height + Math.round(4 * s);
    g.fillStyle = css(Theme.cream);
    printf(g, sm, t("pg.combo"), rx0, cy, railW, "center");
    cy += sm.height + Math.round(4 * s);
    const bw2 = railW - Math.round(24 * s);
    const bh2 = Math.round(5 * s);
    g.fillStyle = css([0.04, 0.06, 0.18, 1]);
    roundRect(g, rx0 + Math.round(12 * s), cy, bw2, bh2, bh2 / 2);
    g.fill();
    const left = this.combo.left(this.t);
    if (left > 0) {
      const gr = g.createLinearGradient(rx0, 0, rx0 + railW, 0);
      gr.addColorStop(0, "#F878A8");
      gr.addColorStop(1, "#F8D030");
      g.fillStyle = gr;
      roundRect(g, rx0 + Math.round(12 * s), cy, Math.max(bh2, bw2 * left), bh2, bh2 / 2);
      g.fill();
    }
    cy += bh2 + Math.round(4 * s);
    const nextM = [10, 25, 50, 100, 200].find((m) => m > n) ?? 200;
    const goal = t("pg.comboNext", { n: nextM });
    g.fillStyle = css(Theme.dim);
    printf(g, sm, goal, rx0, cy, railW, "center");

    // Keys and words a minute, at the foot of the rail.
    const tileH = sm.height * 2 + Math.round(8 * s);
    const ty = bottom - tileH;
    const half = (railW - Math.round(4 * s)) / 2;
    const wpm = Math.round(this.typedAt.length / 5);
    const tiles: Array<[string, string, RGBA]> = [
      [t("pg.keys"), String(this.keysTyped), Theme.cyan],
      [t("pg.wpm"), String(wpm), Theme.coin],
    ];
    tiles.forEach(([k, v, col], i) => {
      const tx = rx0 + i * (half + Math.round(4 * s));
      this.glass(g, [tx, ty, half, tileH], s, Theme.cyan, 0.12);
      g.fillStyle = css(Theme.dim);
      printf(g, sm, k, tx + Math.round(6 * s), ty + Math.round(3 * s), half, "left");
      g.fillStyle = css(col);
      printf(g, sm, v, tx + Math.round(6 * s), ty + Math.round(3 * s) + sm.height, half, "left");
    });

    // The map, between.
    const my = top + comboH + pad;
    g.fillStyle = css(Theme.cyan);
    printf(g, sm, t("pg.map"), rx0 + Math.round(2 * s), my, railW, "left");
    const mapTop = my + sm.height + Math.round(3 * s);
    this.drawMinimap(g, [rx0, mapTop, railW, Math.max(20, ty - pad - mapTop)], s);

    // MORE, open: down the rail and over it, on the canvas.
    this.menuIds = more.map((m) => m.id);
    if (menuOpen) this.drawCodeMore(g, s, more, rowH, fg, barH, sy, pad);
  }
  /** CODE's MORE, open: a column of its buttons down the right, over the rail. */
  /** Where CODE's MORE column sits: the editor stops short of its left edge. */
  private codeMoreBox(
    s: number,
    more: Array<{ label: string }>,
    rowH: number,
    fg: number,
    barH: number,
    sy: number,
    pad: number,
  ) {
    const { vw } = this.app.layout;
    const f = ensureFonts(s).tool;
    const box = (l: string) => btnBox(f, [l], 0, btnPad(f), this.app.layout.minTouchH());
    const mp = Math.round(6 * s);
    const step = rowH + fg;
    const itemW = Math.max(...more.map((m) => box(m.label)[0]));
    const room = Math.max(1, Math.floor((sy - barH - mp * 3) / step));
    const cols = Math.ceil(more.length / room);
    const perCol = Math.ceil(more.length / cols);
    const pw = cols * itemW + (cols - 1) * fg + mp * 2;
    const ph = perCol * step - fg + mp * 2;
    return { px: vw - pad - pw, py: barH + Math.round(2 * s), pw, ph, mp, step, itemW, perCol };
  }

  private drawCodeMore(
    g: Ctx,
    s: number,
    more: Array<{ id: string; label: string; dim?: boolean; strong?: boolean }>,
    rowH: number,
    fg: number,
    barH: number,
    sy: number,
    pad: number,
  ): void {
    const { px, py, pw, ph, mp, step, itemW, perCol } = this.codeMoreBox(
      s,
      more,
      rowH,
      fg,
      barH,
      sy,
      pad,
    );
    // From the MORE button's corner, the way iOS opens a menu: the plate
    // fades in and grows from 92%, the items follow it one after another.
    const p = this.codeMenu.value;
    const ox = px + pw;
    const oy = py;
    const inert = !this.moreOpen;
    const k = 0.92 + 0.08 * p;
    const drop = -8 * s * (1 - p);
    withFx(g, { alpha: p, k, ox, oy, dy: drop }, () => {
      g.save();
      g.shadowColor = "rgba(0,0,0,0.6)";
      g.shadowBlur = Math.round(16 * s);
      g.fillStyle = css(Theme.void, 0.97);
      roundRect(g, px, py, pw, ph, Math.round(8 * s));
      g.fill();
      g.restore();
      g.strokeStyle = css(Theme.cyan, 0.35);
      roundRect(g, px + 0.5, py + 0.5, pw - 1, ph - 1, Math.round(8 * s));
      g.stroke();
    });
    more.forEach((item, i) => {
      const c = Math.floor(i / perCol);
      const rr = i % perCol;
      const a = staggered(p, rr + c);
      this.buttons.add({
        ...item,
        rect: [px + mp + c * (itemW + fg), py + mp + rr * step, itemW, rowH],
        inert,
        fx: { alpha: a, k, ox, oy, dy: drop - 6 * s * (1 - a) },
      });
    });
  }

  /**
   * CONSOLE: the monitor, the code on it, and one line.
   *
   * RUN and CONSOLE in the corner and nothing else: RUN because a tablet has
   * no Ctrl+Enter, CONSOLE because it is the way back (as ESC is). Every other
   * DOM field the bench or CODE places is put away here, or it would stay
   * floating where it was last placed. The monitor keeps a monitor's shape on
   * a wide window, with the room showing either side of it.
   */
  private drawZen(g: Ctx, s: number): void {
    const { layout } = this.app;
    this.tools.hide();
    this.stdinOverlay?.hide();
    this.nameOverlay?.hide();
    this.keyOverlay?.hide();
    this.coder?.panel.hideFields();
    this.outputRect = [0, 0, 0, 0];
    const fonts = ensureFonts(s);
    const f = fonts.tool;
    const pad = Math.round(6 * s);
    const items = [
      this.runItem(),
      { id: "console", label: t("pg.console"), strong: true },
      ...(layout.isPortrait()
        ? [
            {
              id: "zenMachine",
              label:
                MACHINE_SHORT[
                  (getComputer() === "normal" ? consoleMachine() : getComputer()) as Machine
                ],
            },
          ]
        : []),
    ];
    // Wide: the monitor takes the window but a column at the right, where a
    // disk drive holds RUN and EXIT and a SESSION card keeps score. Tall:
    // RUN and CONSOLE in a strip along the top, the monitor under them.
    const side = !layout.isPortrait();
    let gx: number, gy: number, gw: number, gh: number;
    if (side) {
      const panelW = Math.round(168 * s);
      const px = layout.vw - pad - panelW;
      [gx, gy, gw, gh] = this.screen(g, [pad, pad, px - pad * 2, layout.vh - pad * 2]);
      this.drawDrive(g, [px, pad, panelW, layout.vh - pad * 2], s, items);
    } else {
      const gapB = roundGap(f);
      const boxes = items.map((i) => btnBox(f, fitLabels(i), 0, btnPad(f), layout.minTouchH()));
      const rowW = boxes.reduce((a, [w]) => a + w + gapB, 0);
      const dh = boxes[0][1];
      this.buttons.row(
        f,
        [layout.vw - pad - rowW, pad, rowW + gapB, dh],
        items,
        layout.minTouchH(),
      );

      // The pad's name on the left of the same strip, quiet.
      const name = `${MAIN_FILE[this.held.lang]}   ${this.heldName().toUpperCase()}${
        this.dirty ? `   ${t("pg.unsaved")}` : ""
      }`;
      g.fillStyle = css(this.dirty ? Theme.coin : Theme.dim);
      const nameW = layout.vw - pad * 4 - rowW;
      printf(g, f, elide(f, name, nameW), pad * 2, inkCentreY(f, name, pad, dh), nameW, "left");

      const top = pad * 2 + dh;
      const bodyW = layout.vw - pad * 2;
      const bodyH = layout.vh - top - pad;
      const w = Math.min(bodyW, Math.round(bodyH * 1.45));
      [gx, gy, gw, gh] = this.screen(g, [Math.round((layout.vw - w) / 2), top, w, bodyH]);
    }

    // The line, along the bottom of the glass, in the tube's own ink: plain
    // for good news, inverse video for an error, as the machines did it.
    const code = fonts.codeSm;
    const say = fonts.code;
    const lineH = say.height + Math.round(12 * s);
    const out = consoleOutput(this.result, this.stage);
    const outH = out ? say.height + Math.round(6 * s) : 0;
    const machine = getComputer();
    const [ir, ig, ib] = machine === "normal" ? [0.8, 0.85, 1] : TUBE[machine].ink;
    const ink = `rgb(${Math.round(ir * 255)},${Math.round(ig * 255)},${Math.round(ib * 255)})`;
    const ly = gy + gh - lineH;
    const oy = ly - outH;
    const text = consoleLine(this.result, this.stage);
    // A STOP is not drawn as an error: the player's own hand, not the code.
    const bad =
      this.stage === "idle" &&
      this.result !== null &&
      this.result.outcome !== "ok" &&
      this.result.outcome !== "cancelled";
    const lx = gx + Math.round(8 * s);
    const lw = gw - Math.round(16 * s);
    g.save();
    g.fillStyle = ink;
    g.globalAlpha = 0.35;
    g.fillRect(gx + 4, oy, gw - 8, 1);
    g.globalAlpha = 1;
    const shown = elide(say, `> ${text}`, lw);
    this.zenScreen = [gx, gy, gw, gh];
    this.lastZen = this.zenScreen;
    // The phosphor's bleed, which the tube's shader gives the code above.
    g.shadowColor = ink;
    g.shadowBlur = Math.round(6 * s);
    if (out) {
      // What the program printed, above the verdict, in the tube's ink —
      // rising into place when it changes (motion.dev, exponential out).
      const o = elide(say, out, lw);
      const k = this.outRise.follow(o);
      g.save();
      g.globalAlpha *= k;
      printf(g, say, o, lx, inkCentreY(say, o, oy, outH) + (1 - k) * 14 * s, lw, "left");
      g.restore();
    }
    if (bad) {
      g.fillRect(lx - 4, ly + 4, Math.min(lw, width(say, shown)) + 8, lineH - 8);
      g.shadowBlur = 0;
      g.fillStyle = "#000";
    }
    const k2 = this.sayRise.follow(shown);
    g.globalAlpha *= 0.25 + 0.75 * k2;
    printf(g, say, shown, lx, inkCentreY(say, shown, ly, lineH) + (1 - k2) * 10 * s, lw, "left");
    g.restore();

    // A line across the top of the glass, as the machine would print it:
    // what is loaded and how big it is.
    let headH = 0;
    if (side) {
      headH = say.height + Math.round(8 * s);
      const cat = t("pg.catalog", {
        file: MAIN_FILE[this.held.lang].toUpperCase(),
        lang: t(`pg.${this.held.lang}` as "pg.rust"),
      });
      const bytes = t("pg.bytes", {
        n: new TextEncoder().encode(this.editor?.source ?? this.held.source).length,
      });
      g.save();
      g.fillStyle = ink;
      g.globalAlpha = 0.75;
      g.shadowColor = ink;
      g.shadowBlur = Math.round(6 * s);
      printf(g, say, cat, lx, gy + Math.round(4 * s), lw, "left");
      printf(g, say, bytes, lx, gy + Math.round(4 * s), lw, "right");
      g.restore();
    }
    const editorRect: Rect = [gx, gy + headH, gw, gh - lineH - outH - 2 - headH];
    this.editorRect = editorRect;
    if (this.editor) {
      this.overlay?.place(editorRect, code.size * this.codeMul);
      this.retro?.place(editorRect);
    } else this.overlay?.hide();
    this.coder?.fly([0, 0, layout.vw, layout.vh]);
  }

  /**
   * CONSOLE's side column: a disk drive — its slot, a light that is lit while
   * a run is out, a big RUN key and EXIT — and a SESSION card with this
   * visit's runs, clears, best time and the day streak. Only RUN and EXIT are
   * buttons; the card is a scoreboard.
   */
  private drawDrive(
    g: Ctx,
    rect: Rect,
    s: number,
    items: Array<{ id: string; label: string; dim?: boolean; primary?: boolean; strong?: boolean }>,
  ): void {
    const [x, y, w, h] = rect;
    const fonts = ensureFonts(s);
    const sm = fonts.stationSm;
    const pad = Math.round(12 * s);
    const r = Math.round(14 * s);
    // The drive: a beige case with a lip, as the monitor is.
    const runH = Math.max(this.app.layout.minTouchH(), Math.round(44 * s));
    const exitH = Math.max(this.app.layout.minTouchH(), Math.round(30 * s));
    const slotH = Math.round(52 * s);
    const machH = Math.max(this.app.layout.minTouchH(), Math.round(30 * s));
    const machGap = Math.round(4 * s);
    // The machine section: its label and one full-width key per machine.
    const machBlock =
      sm.height + Math.round(6 * s) + MACHINES.length * machH + (MACHINES.length - 1) * machGap;
    const driveH =
      pad +
      sm.height +
      Math.round(6 * s) +
      slotH +
      Math.round(8 * s) +
      sm.height +
      Math.round(10 * s) +
      machBlock +
      Math.round(12 * s) +
      runH +
      Math.round(8 * s) +
      exitH +
      pad;
    const beige = g.createLinearGradient(0, y, 0, y + driveH);
    beige.addColorStop(0, "#E4D8B6");
    beige.addColorStop(1, "#CDBF98");
    g.save();
    g.shadowColor = "rgba(0,0,0,0.5)";
    g.shadowBlur = Math.round(20 * s);
    g.fillStyle = beige;
    roundRect(g, x, y, w, driveH, r);
    g.fill();
    g.restore();
    g.fillStyle = "#A8996F";
    roundRect(g, x, y + driveH - Math.round(4 * s), w, Math.round(4 * s), Math.round(2 * s));
    g.fill();
    let cy = y + pad;
    g.fillStyle = "#6A6048";
    printf(g, sm, t("pg.drive"), x + pad, cy, w, "left");
    cy += sm.height + Math.round(6 * s);
    g.fillStyle = "#2A2822";
    roundRect(g, x + pad, cy, w - pad * 2, slotH, Math.round(6 * s));
    g.fill();
    g.fillStyle = "#0C0C0A";
    roundRect(
      g,
      x + pad * 2,
      cy + slotH / 2 - Math.round(3 * s),
      w - pad * 4,
      Math.round(6 * s),
      Math.round(3 * s),
    );
    g.fill();
    cy += slotH + Math.round(8 * s);
    const busy = this.stage !== "idle";
    const led = Math.round(9 * s);
    g.save();
    g.fillStyle = busy ? "#FF4A2A" : "#5A2A20";
    if (busy) {
      g.shadowColor = "#FF4A2A";
      g.shadowBlur = Math.round(8 * s);
    }
    g.beginPath();
    g.arc(x + pad + led / 2, cy + sm.height / 2, led / 2, 0, Math.PI * 2);
    g.fill();
    g.restore();
    g.fillStyle = "#6A6048";
    const st = busy ? t("pg.inUse") : t("pg.idleDrive");
    printf(g, sm, st, x + pad + led + Math.round(6 * s), cy, w, "left");
    cy += sm.height + Math.round(10 * s);
    // MACHINE: one key per computer, full width, the one in use lit and
    // marked. Not while a run is out.
    g.fillStyle = "#6A6048";
    printf(g, sm, t("pg.machine"), x + pad, cy, w, "left");
    cy += sm.height + Math.round(6 * s);
    const nowM = getComputer();
    MACHINES.forEach((m) => {
      this.buttons.add({
        id: `machine:${m}`,
        label: `${nowM === m ? "● " : ""}${MACHINE_SHORT[m]}`,
        rect: [x + pad, cy, w - pad * 2, machH],
        strong: nowM === m,
        dim: busy && nowM !== m,
      });
      cy += machH + machGap;
    });
    cy += Math.round(12 * s) - machGap;
    const run = items.find((i) => i.id === "run");
    const exit = items.find((i) => i.id === "console");
    if (run) this.buttons.add({ ...run, rect: [x + pad, cy, w - pad * 2, runH] });
    cy += runH + Math.round(8 * s);
    if (exit)
      this.buttons.add({
        ...exit,
        label: t("pg.exitEsc"),
        strong: false,
        rect: [x + pad, cy, w - pad * 2, exitH],
      });

    // The session card.
    const sy = y + driveH + Math.round(10 * s);
    const sh = y + h - sy;
    if (sh < sm.height * 3) return;
    this.glass(g, [x, sy, w, sh], s);
    let ry = sy + Math.round(10 * s);
    g.fillStyle = css(Theme.cyan);
    printf(g, sm, t("pg.session"), x + Math.round(10 * s), ry, w, "left");
    ry += sm.height + Math.round(8 * s);
    const rows: Array<[string, string, RGBA]> = [
      [t("pg.sRuns"), String(this.runsN), Theme.cream],
      [t("pg.sClear"), String(this.clearsN), [0.5, 0.88, 0.63, 1]],
      [t("pg.sBest"), this.bestMs === null ? "—" : `${this.bestMs}ms`, Theme.coin],
      [t("pg.sStreak"), String(this.dayStreak), [0.97, 0.6, 0.22, 1]],
    ];
    for (const [k, v, col] of rows) {
      if (ry + sm.height > sy + sh - Math.round(6 * s)) break;
      g.fillStyle = css(Theme.dim);
      printf(g, sm, k, x + Math.round(10 * s), ry, w, "left");
      g.fillStyle = css(col);
      printf(g, sm, v, x, ry, w - Math.round(10 * s), "right");
      ry += sm.height + Math.round(6 * s);
    }
  }

  /**
   * What the code sits in: the sunken well, or — on an old computer — that
   * computer's monitor, casing, chin and all. Returns where the editor goes.
   */
  private screen(g: Ctx, rect: Rect): Rect {
    const machine = getComputer();
    if (machine !== "normal") {
      const [x, y, w, h] = drawMonitor(g, rect, machine, this.t, this.stage !== "idle");
      return [x + 2, y + 2, w - 4, h - 4];
    }
    well(g, rect[0], rect[1], rect[2], rect[3], codeWellFace());
    return [rect[0] + 4, rect[1] + 4, rect[2] - 8, rect[3] - 8];
  }

  /** The editor, the stdin box, the buttons and whatever the program said. */
  private drawBench(g: Ctx, rect: Rect, s: number): void {
    const { layout } = this.app;
    const fonts = ensureFonts(s);
    const accent = landColour(this.held.lang);
    const label = MAIN_FILE[this.held.lang];
    const inner = titledPanel(g, rect, `${label}   ${this.stageLabel()}`, accent);
    // The field, when somebody is renaming: over the title of the panel whose
    // name it is, so the change happens where the name is written.
    if (this.renaming) {
      const h = Math.max(layout.minTouchH(), fonts.button.height + 12);
      this.nameOverlay?.place(
        [rect[0] + 8, rect[1] + 4, Math.min(rect[2] - 16, Math.round(260 * s)), h],
        fonts.button.size,
      );
    } else {
      this.nameOverlay?.hide();
    }
    if (this.stamping) {
      const h = Math.max(layout.minTouchH(), fonts.button.height + 12);
      this.keyOverlay?.place([rect[0] + 8, rect[1] + 4, rect[2] - 16, h], fonts.button.size);
    } else {
      this.keyOverlay?.hide();
    }

    const gap = Math.round(8 * s);
    if (!layout.isPortrait()) return this.drawBenchWide(g, inner, s);
    this.moreOpen = false;
    this.langOpen = false;
    this.langMenu = false;
    // **Wide, the output is a column beside the code**, level with the
    // editor and the input, and the buttons run the full width under all
    // three. Under the band, as it still is when tall, a landscape bench had
    // room for two lines of it: a compile error showed `aborting due to 2
    // previous errors` and neither of the two.
    const wide = !layout.isPortrait();
    const outW = wide ? Math.round(inner[2] * 0.4) : 0;
    const colW = wide ? inner[2] - outW - gap : inner[2];
    const stdinH = Math.max(Math.round(46 * s), fonts.codeSm.height * 2 + Math.round(16 * s));
    // A share of the panel, but never more of it than there is output to
    // read: eight lines and the timing line under them. Past that the pane
    // is reserving room for blank space, and the room comes straight out of
    // the editor — on a desktop the bench is large enough that 28 % of it
    // was a tall empty box under a program whose last brace was cut off.
    const outH = Math.min(
      Math.round(inner[3] * (layout.isPortrait() ? 0.3 : 0.28)),
      fonts.codeSm.height * 8 + fonts.stationSm.height + Math.round(16 * s),
    );
    // One box per land, each as wide as its own label. They are a *state*,
    // not an action, and the chosen one is painted lit in its land's colour.
    // The band is set in `tool`, the code's own size: at the chrome's CJK
    // floor its labels were twice the height of the code they act on, and
    // four rows of them were the editor's rows.
    const bf = fonts.tool;
    const langBoxes = LANGS.map((land) => {
      const label = t(`pg.${land}` as "pg.rust");
      const [bw, bh] = btnBox(bf, [label], 0, btnPad(bf), layout.minTouchH());
      return { land, label, bw, bh };
    });
    const langH = langBoxes[0].bh;
    let shownLangs = langBoxes.filter((b) => this.tools.keeps({ id: b.land, label: b.label }));
    const flowGap = roundGap(bf);
    // The filter box heads the band's first row; the buttons flow after it.
    const filterW = this.tools.width(bf);
    const lead = filterW + flowGap;
    const minOut = fonts.codeSm.height * 3 + Math.round(10 * s);
    // Its label and one whole line of what you typed. Anything less is a box
    // that says STDIN over a sliver of a character, which is how it looked
    // when the editor was allowed to take the last of it.
    const minStdin = fonts.stationSm.height + fonts.codeSm.height + Math.round(12 * s);
    // **The band gives way before the editor does.**
    //
    // Eleven touch-sized buttons — four lands, four actions, CODE and the two
    // display toggles — is five rows on a phone held upright, and five rows
    // is most of the panel. Served in that order the editor came out at its
    // 60-pixel floor: one line of code, which is the screen that was
    // reported. So the optional ones are dropped from the *framed* bench
    // until the editor has its share, last-listed first. Nothing is lost:
    // CODE carries the display toggles and is one tap away, and ESC is MAPS.
    const core = [
      // The way back, never dropped: on a phone the optional buttons go
      // first when the bench is crowded, and the way out must not be one.
      { id: "back", label: t("pg.maps") },
      this.runItem(),
      this.autoItem(),
      this.stderrItem(),
      ...(this.app.client.canFormat(this.land)
        ? [{ id: "format", label: t("pg.format"), dim: this.formatting }]
        : []),
      { id: "save", label: this.dirty ? t("pg.saveDirty") : t("pg.save") },
      // The way out of the crowding, on the screen that is crowded. Never
      // dropped: on a phone it is the only way the editor gets the window.
      { id: "code", label: t("pg.code") },
      { id: "console", label: t("pg.console") },
      // Never dropped either. Text somebody cannot read is the one fault a
      // narrower screen must not be allowed to introduce, and these two are
      // the narrowest buttons on the row.
      ...this.fontItems(),
    ];
    const optional = [
      { id: "hint", label: t("pg.hint"), strong: this.hintPop !== null },
      { id: "agent", label: t("agent.button") },
      { id: "poster", label: t("pg.poster"), dim: this.postering },
      { id: "reader", label: t("pg.reader") },
      ...this.displayItems(),
    ];
    // Five code lines. Below that the editor is a label rather than a place
    // to write, and the bench is better off one button shorter.
    const editorFloor = fonts.codeSm.height * 5 + Math.round(12 * s);
    let actions = [...core, ...optional];
    // **One flow, not two bands.** The lands used to get rows of their own,
    // right-aligned, and the actions rows of their own under them: two
    // half-empty last rows, which on a desktop was a whole row of nothing
    // between the stdin box and the output. Actions first, so RUN is where
    // the band starts; the lands follow in the same wrap.
    const flowLabels = (items: typeof actions) => [
      ...this.tools.filter(items).map((a) => a.label),
      ...shownLangs.map((b) => b.label),
    ];
    const bandFor = (items: typeof actions) => {
      const r = rowsIn(bf, flowLabels(items), inner[2], layout.minTouchH(), lead);
      return r * langH + (r - 1) * flowGap;
    };
    // While a filter is typed every button is a candidate — a dropped one
    // would be the one thing the box could not find — and the few it leaves
    // are no crowd.
    const filtering = this.tools.query.trim() !== "";
    for (let drop = 0; drop < optional.length && !filtering; drop++) {
      const room = inner[3] - bandFor(actions) - minStdin - (wide ? gap * 2 : minOut + gap * 3);
      if (room >= editorFloor) break;
      actions = [...core, ...optional.slice(0, optional.length - 1 - drop)];
    }
    // Last, the lands: ten of them are two rows on a phone, and with every
    // optional button gone the editor could still be one line. They fold to
    // the live one, which steps to the next land when pressed.
    this.langsFolded = false;
    if (
      !filtering &&
      inner[3] - bandFor(actions) - minStdin - (wide ? gap * 2 : minOut + gap * 3) < editorFloor
    ) {
      shownLangs = langBoxes.filter((b) => b.land === this.held.lang);
      this.langsFolded = true;
    }
    const bandH = bandFor(actions);
    actions = this.tools.filter(actions);

    // **The editor is served first.** It used to be served last — whatever a
    // fixed stdin box, a percentage-of-panel output panel and however many
    // rows of buttons happened to leave — which is an editor that vanishes
    // exactly when the screen gets tight. It now claims a share of the panel
    // and the shortfall comes out of the output first, because the output
    // scrolls and the thing being typed into does not.
    const wantEditor = Math.round(inner[3] * (layout.isPortrait() ? 0.34 : 0.36));
    let outRoom = wide ? 0 : outH;
    let stdinRoom = stdinH;
    let editorH = inner[3] - bandH - stdinRoom - outRoom - gap * (wide ? 2 : 3);
    if (editorH < wantEditor) {
      const fromOut = Math.min(wantEditor - editorH, Math.max(0, outRoom - minOut));
      outRoom -= fromOut;
      editorH += fromOut;
    }
    if (editorH < wantEditor) {
      const fromStdin = Math.min(wantEditor - editorH, Math.max(0, stdinRoom - minStdin));
      stdinRoom -= fromStdin;
      editorH += fromStdin;
    }
    editorH = Math.max(60, editorH);

    const editorRect = this.screen(g, [inner[0], inner[1], colW, editorH]);
    this.editorRect = editorRect;
    if (this.editor && this.benchIn.finished) {
      this.overlay?.place(editorRect, fonts.codeSm.size * this.codeMul);
      this.retro?.place(editorRect);
    } else this.overlay?.hide();
    this.coder?.fly([0, 0, layout.vw, layout.vh]);

    // The stdin box. It matters here in a way it never does on a quest screen:
    // there is no test case to supply the input, so without this there is no
    // way to write a program that reads anything.
    const stdinY = inner[1] + editorH + gap;
    well(g, inner[0], stdinY, colW, stdinRoom, [0.06, 0.05, 0.14, 0.98]);
    g.fillStyle = css(Theme.dim);
    printf(
      g,
      fonts.stationSm,
      t("pg.stdin"),
      inner[0] + Math.round(6 * s),
      stdinY + Math.round(4 * s),
      colW,
      "left",
    );
    const stdinRect: Rect = [
      inner[0] + 4,
      stdinY + fonts.stationSm.height + Math.round(4 * s),
      colW - 8,
      stdinRoom - fonts.stationSm.height - Math.round(8 * s),
    ];
    if (this.benchIn.finished) this.stdinOverlay?.place(stdinRect, fonts.codeSm.size);
    else this.stdinOverlay?.hide();

    const rowY = stdinY + stdinRoom + gap;
    if (this.benchIn.finished) this.drawTools(g, [inner[0], rowY, filterW, langH], bf);
    else this.tools.hide();
    {
      let cx = inner[0] + lead;
      let cy = rowY;
      const place = (bw: number): [number, number] => {
        if (cx > inner[0] && cx + bw > inner[0] + inner[2]) {
          cx = inner[0];
          cy += langH + flowGap;
        }
        const at: [number, number] = [cx, cy];
        cx += bw + flowGap;
        return at;
      };
      for (const item of actions) {
        const [bw, bh] = btnBox(bf, fitLabels(item), 0, btnPad(bf), layout.minTouchH());
        const [bx, by] = place(bw);
        this.buttons.add({ ...item, rect: [bx, by, bw, bh] });
      }
      for (const { land: id, label, bw } of shownLangs) {
        const [bx, langY] = place(bw);
        const on = this.held.lang === id;
        const hover = this.buttons.hovered === id;
        if (on) pixBtn(g, bf, bx, langY, bw, langH, label, { face: landColour(id) });
        else pixBtn(g, bf, bx, langY, bw, langH, label, { hover, quiet: true });
        // Painted here, in the land's own colour when it is the live one, so
        // the row says which compiler will run this file. `painted` keeps
        // `Buttons.draw` from putting a plain button over the top of it.
        this.buttons.add({ id, rect: [bx, langY, bw, langH], label, painted: true });
      }
    }

    if (wide) {
      this.drawOutput(g, [inner[0] + colW + gap, inner[1], outW, rowY - gap - inner[1]], s);
    } else {
      const outTop = rowY + bandH + gap;
      this.drawOutput(
        g,
        [inner[0], outTop, inner[2], Math.max(24, inner[1] + inner[3] - outTop)],
        s,
      );
    }
  }

  // -- the landscape look: the design's HUD, glass and columns ---------------

  /** A glass panel: rounded, dark, a thin edge of light. */
  private glass(g: Ctx, rect: Rect, s: number, edge: RGBA = Theme.cyan, edgeA = 0.25): void {
    const [x, y, w, h] = rect;
    const r = Math.round(10 * s);
    g.save();
    g.fillStyle = css([0.06, 0.09, 0.24, 1], 0.88);
    roundRect(g, x, y, w, h, r);
    g.fill();
    g.strokeStyle = css(edge, edgeA);
    g.lineWidth = 1;
    roundRect(g, x + 0.5, y + 0.5, w - 1, h - 1, r);
    g.stroke();
    g.restore();
  }

  /** A titled panel: glass with a small cyan label in the landscape look. */
  private panelFor(g: Ctx, rect: Rect, title: string, accent: RGBA): Rect {
    if (!this.wideLook) return titledPanel(g, rect, title, accent);
    const s = this.app.layout.uiScale();
    const f = ensureFonts(s).stationSm;
    this.glass(g, rect, s);
    const pad = Math.round(8 * s);
    g.fillStyle = css(Theme.cyan);
    printf(
      g,
      f,
      title.toUpperCase(),
      rect[0] + pad,
      rect[1] + Math.round(5 * s),
      rect[2] - pad * 2,
      "left",
    );
    const head = f.height + Math.round(10 * s);
    return [rect[0] + pad, rect[1] + head, rect[2] - pad * 2, rect[3] - head - pad];
  }

  /**
   * The whole landscape screen, as the design draws it: the room under dark
   * glass and a faint grid, the HUD across the top, and three columns —
   * save slots and today's goals; the toolbar, the editor and STDIN; the
   * result and the battle log.
   */
  private drawWide(g: Ctx): void {
    const { layout } = this.app;
    const s = layout.uiScale();
    const fonts = ensureFonts(s);
    const { vw, vh } = layout;
    fill(g, [0.04, 0.06, 0.17, 1], 0, 0, vw, vh, 0.88);
    const glow = (cx: number, cy: number, r: number, col: string) => {
      const gr = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      gr.addColorStop(0, col);
      gr.addColorStop(1, "rgba(0,0,0,0)");
      g.fillStyle = gr;
      g.fillRect(0, 0, vw, vh);
    };
    glow(vw * 0.3, 0, vh * 0.9, "rgba(60,36,140,0.4)");
    glow(vw * 0.9, vh, vh * 0.8, "rgba(15,74,110,0.35)");
    g.fillStyle = css(Theme.cyan, 0.05);
    const cell = Math.round(32 * s);
    for (let x = 0; x < vw; x += cell) g.fillRect(x, 0, 1, vh);
    for (let y = 0; y < vh; y += cell) g.fillRect(0, y, vw, 1);

    const m = Math.round(6 * s);
    const hudH = Math.max(Math.round(46 * s), fonts.station.height + Math.round(18 * s));
    this.drawHud(g, [m, m, vw - m * 2, hudH], s);
    const top = m * 2 + hudH;
    const bodyH = vh - top - m;
    const leftW = Math.round(200 * s);
    const rightW = Math.round(310 * s);
    const centreW = vw - m * 4 - leftW - rightW;
    const goalsH = this.goalsH(s);
    this.drawList(g, [m, top, leftW, bodyH - goalsH - m], s, false);
    this.drawGoals(g, [m, top + bodyH - goalsH, leftW, goalsH], s);
    const cx = m * 2 + leftW;
    this.drawBenchWide(g, [cx, top, centreW, bodyH], s, [cx + centreW + m, top, rightW, bodyH]);
  }

  /** Level n starts at this much XP: the server's own curve (`awards.rs`). */
  private static xpFor(level: number): number {
    const n = Math.max(1, level) - 1;
    return (100 * n * (n + 1)) / 2;
  }

  /** The HUD: the badge, PLAYGROUND, level and XP, the streak; the file, the wallet, LOG OUT. */
  private drawHud(g: Ctx, rect: Rect, s: number): void {
    const { app } = this;
    const [x, y, w, h] = rect;
    this.glass(g, rect, s);
    const fonts = ensureFonts(s);
    const sm = fonts.stationSm;
    const pad = Math.round(10 * s);
    const mid = y + h / 2;
    let cx = x + pad;

    // BACK, first thing on the bar and drawn as one: an arrow and the word,
    // on a pill. MAPS in the toolbar was the same door and nobody read it as
    // the way out; ESC was the only other, and nobody is told about ESC.
    {
      const label = t("pg.back");
      const bh = Math.max(this.app.layout.minTouchH(), sm.height + Math.round(10 * s));
      const aw = Math.round(10 * s);
      const bw = width(sm, label) + aw + Math.round(26 * s);
      const by = mid - bh / 2;
      const hot = this.buttons.hovered === "back";
      g.save();
      roundRect(g, cx, by, bw, bh, bh / 2);
      g.fillStyle = css(hot ? Theme.coin : [0.16, 0.2, 0.46, 1]);
      g.fill();
      g.strokeStyle = css(Theme.cream, hot ? 0.6 : 0.25);
      g.lineWidth = 1;
      roundRect(g, cx + 0.5, by + 0.5, bw - 1, bh - 1, bh / 2);
      g.stroke();
      const ax = cx + Math.round(12 * s);
      g.fillStyle = css(hot ? Theme.ink : Theme.cream);
      g.beginPath();
      g.moveTo(ax, mid);
      g.lineTo(ax + aw, mid - aw * 0.75);
      g.lineTo(ax + aw, mid + aw * 0.75);
      g.closePath();
      g.fill();
      printf(g, sm, label, ax + aw + Math.round(6 * s), inkCentreY(sm, label, by, bh), bw, "left");
      g.restore();
      this.buttons.add({ id: "back", label, rect: [cx, by, bw, bh], painted: true });
      cx += bw + pad;
    }

    const lg = Math.round(28 * s);
    const ly = mid - lg / 2;
    const grad = g.createLinearGradient(cx, ly, cx + lg, ly + lg);
    grad.addColorStop(0, "#F878A8");
    grad.addColorStop(1, "#7C4CE0");
    g.fillStyle = grad;
    roundRect(g, cx, ly, lg, lg, Math.round(7 * s));
    g.fill();
    g.fillStyle = css(Theme.cream);
    printf(g, sm, "</>", cx, inkCentreY(sm, "</>", ly, lg), lg, "center");
    cx += lg + pad;

    // The name in the bar's own small type, gold: a big pixel wordmark
    // was the loudest thing on a screen whose subject is the code.
    const title = t("pg.hudTitle");
    g.fillStyle = css(Theme.coin);
    printf(g, sm, title, cx, inkCentreY(sm, title, y, h), w, "left");
    cx += width(sm, title) + pad;

    // What the right side will take — LOG OUT, the wallet, the file, a
    // little of the pad's name — measured first, so the left side stops
    // short of it instead of printing through it: on an iPad the streak and
    // the file name were drawn on top of each other.
    const fileW = width(sm, `${MAIN_FILE[this.held.lang]}${this.dirty ? " ●" : ""}`);
    const addrW = app.addressLabel
      ? width(sm, t("chrome.logout")) +
        Math.round(16 * s) +
        Math.round(8 * s) +
        width(sm, `${app.addressLabel.slice(0, 6)}…${app.addressLabel.slice(-4)}`) +
        Math.round(16 * s) +
        Math.round(12 * s)
      : 0;
    const limit = x + w - pad - addrW - fileW - Math.round(70 * s);
    const u = app.client.user;
    if (u) {
      const lv = t("pg.hudLevel", { n: u.level });
      const bw = width(sm, lv) + Math.round(12 * s);
      const bh = sm.height + Math.round(4 * s);
      g.fillStyle = css(Theme.coin);
      roundRect(g, cx, mid - bh / 2, bw, bh, Math.round(5 * s));
      g.fill();
      g.fillStyle = css(Theme.ink);
      printf(g, sm, lv, cx, inkCentreY(sm, lv, mid - bh / 2, bh), bw, "center");
      cx += bw + Math.round(8 * s);
      const base = PlaygroundScene.xpFor(u.level);
      const next = PlaygroundScene.xpFor(u.level + 1);
      const frac = Math.max(0, Math.min(1, (u.xp - base) / Math.max(1, next - base)));
      const lvEnd = cx + bw + Math.round(8 * s);
      const barW = Math.max(0, Math.min(Math.round(170 * s), limit - lvEnd - Math.round(8 * s)));
      const barH = Math.round(10 * s);
      g.fillStyle = css([0.04, 0.06, 0.18, 1]);
      roundRect(g, cx, mid - barH / 2, barW, barH, barH / 2);
      g.fill();
      if (frac > 0) {
        g.fillStyle = css(Theme.coin);
        roundRect(g, cx, mid - barH / 2, Math.max(barH, barW * frac), barH, barH / 2);
        g.fill();
      }
      g.strokeStyle = css(Theme.coin, 0.45);
      roundRect(g, cx + 0.5, mid - barH / 2 + 0.5, barW - 1, barH - 1, barH / 2);
      g.stroke();
      cx += barW + Math.round(8 * s);
      const xpText = t("pg.hudXp", { xp: u.xp, next });
      if (cx + width(sm, xpText) <= limit) {
        g.fillStyle = css(Theme.cream, 0.7);
        printf(g, sm, xpText, cx, inkCentreY(sm, xpText, y, h), w, "left");
        cx += width(sm, xpText) + pad * 1.5;
      }
    }
    // The streak is not on the bar: it is in TODAY'S GOALS and CONSOLE's
    // session card, and here it was one more thing crowding the file name.

    // From the right: LOG OUT, the wallet, the file.
    let rx = x + w - pad;
    app.logoutRect = null;
    if (app.addressLabel) {
      const lo = t("chrome.logout");
      const lw = width(sm, lo) + Math.round(16 * s);
      const lh = sm.height + Math.round(8 * s);
      rx -= lw;
      const hot = app.logoutHover;
      if (hot) {
        g.fillStyle = css(Theme.red, 0.9);
        roundRect(g, rx, mid - lh / 2, lw, lh, Math.round(6 * s));
        g.fill();
      }
      g.fillStyle = css(hot ? Theme.cream : [0.73, 0.7, 0.84, 1]);
      printf(g, sm, lo, rx, inkCentreY(sm, lo, mid - lh / 2, lh), lw, "center");
      app.logoutRect = [rx, mid - lh / 2, lw, lh];
      rx -= Math.round(8 * s);
      const a = app.addressLabel;
      const who = `${a.slice(0, 6)}…${a.slice(-4)}`;
      const ww = width(sm, who) + Math.round(16 * s);
      rx -= ww;
      g.fillStyle = css([0.04, 0.06, 0.18, 1]);
      roundRect(g, rx, mid - lh / 2, ww, lh, lh / 2);
      g.fill();
      g.strokeStyle = css(Theme.cyan, 0.3);
      roundRect(g, rx + 0.5, mid - lh / 2 + 0.5, ww - 1, lh - 1, lh / 2);
      g.stroke();
      g.fillStyle = css(Theme.cyan);
      printf(g, sm, who, rx, inkCentreY(sm, who, mid - lh / 2, lh), ww, "center");
      rx -= Math.round(12 * s);
    }
    const file = `${MAIN_FILE[this.held.lang]}${this.dirty ? " ●" : ""}`;
    const fw = width(sm, file);
    rx -= fw;
    g.fillStyle = css(this.dirty ? Theme.coin : Theme.cream);
    printf(g, sm, file, rx, inkCentreY(sm, file, y, h), fw + 4, "left");
    const pad2 = `${this.heldName()} / `;
    const pw = width(sm, pad2);
    const room = Math.max(0, rx - cx - pad);
    if (room >= Math.round(40 * s)) {
      const shown = elide(sm, pad2, room);
      g.fillStyle = css(Theme.dim);
      printf(g, sm, shown, rx - Math.min(pw, room), inkCentreY(sm, shown, y, h), room, "left");
    }
  }

  /** TODAY'S GOALS' height: its label and three goals. */
  private goalsH(s: number): number {
    const f = ensureFonts(s).stationSm;
    return f.height + Math.round(10 * s) + 3 * (f.height + Math.round(14 * s)) + Math.round(6 * s);
  }

  /** Three goals for today, counted from real runs on this device. */
  private drawGoals(g: Ctx, rect: Rect, s: number): void {
    const inner = this.panelFor(g, rect, t("pg.goals"), Theme.coin);
    const f = ensureFonts(s).stationSm;
    const d = this.today;
    const goals: Array<[string, number, number, RGBA]> = [
      [t("pg.goalRuns", { n: GOAL_RUNS }), d.runs, GOAL_RUNS, Theme.cyan],
      [t("pg.goalFix"), d.fixes, GOAL_FIXES, Theme.admit],
      [t("pg.goalLangs", { n: GOAL_LANGS }), d.langs.length, GOAL_LANGS, Theme.pink],
    ];
    let y = inner[1];
    const barH = Math.max(3, Math.round(5 * s));
    for (const [label, n, of, col] of goals) {
      const done = n >= of;
      const count = `${Math.min(n, of)}/${of}`;
      const cw = width(f, count);
      g.fillStyle = css(done ? [0.5, 0.88, 0.63, 1] : Theme.cream);
      printf(g, f, elide(f, label, inner[2] - cw - 8), inner[0], y, inner[2] - cw - 8, "left");
      g.fillStyle = css(done ? Theme.admit : Theme.coin);
      printf(g, f, count, inner[0], y, inner[2], "right");
      const by = y + f.height + Math.round(2 * s);
      g.fillStyle = css([0.04, 0.06, 0.18, 1]);
      roundRect(g, inner[0], by, inner[2], barH, barH / 2);
      g.fill();
      const frac = Math.min(1, n / of);
      if (frac > 0) {
        g.fillStyle = css(done ? Theme.admit : col);
        roundRect(g, inner[0], by, Math.max(barH, inner[2] * frac), barH, barH / 2);
        g.fill();
      }
      y += f.height + Math.round(14 * s);
    }
  }

  /** The code's shape: a bar per line, the caret's line gold, a failed line red. */
  private drawMinimap(g: Ctx, rect: Rect, s: number): void {
    const [x, y, w, h] = rect;
    this.glass(g, rect, s, Theme.cyan, 0.15);
    const src = this.editor?.source ?? this.held.source;
    const lines = src.split("\n");
    const pad = Math.round(6 * s);
    const step = Math.max(
      2,
      Math.min(Math.round(5 * s), (h - pad * 2) / Math.max(1, lines.length)),
    );
    const barH = Math.max(1, step * 0.6);
    const caret = this.caretLine();
    const bad = this.result && this.result.outcome !== "ok" ? errorAt(this.result).line : null;
    const maxW = w - pad * 2;
    for (let i = 0; i < lines.length; i++) {
      const ly = y + pad + i * step;
      if (ly > y + h - pad) break;
      const text = lines[i];
      const indent = text.length - text.trimStart().length;
      const len = text.trim().length;
      if (len === 0) continue;
      const bx = x + pad + Math.min(maxW * 0.5, indent * 1.2 * s);
      const bw = Math.max(2, Math.min(maxW - (bx - x - pad), len * 1.2 * s));
      const n = i + 1;
      g.fillStyle =
        n === bad
          ? css(Theme.red)
          : n === caret
            ? css(Theme.coin)
            : css([0.36, 0.41, 0.72, 1], 0.9);
      g.fillRect(bx, ly, bw, barH);
    }
  }

  /** "edited now", "5m ago", "2h ago", "3d ago". */
  private ago(iso: string): string {
    const then = Date.parse(iso);
    if (!Number.isFinite(then)) return "";
    const min = Math.max(0, Math.round((Date.now() - then) / 60000));
    if (min < 1) return t("pg.agoNow");
    if (min < 60) return t("pg.agoMin", { n: min });
    if (min < 60 * 24) return t("pg.agoHour", { n: Math.round(min / 60) });
    return t("pg.agoDay", { n: Math.round(min / (60 * 24)) });
  }

  /** The caret's line, 1-based, or null without an editor. */
  private caretLine(): number | null {
    if (!this.editor) return null;
    const src = this.editor.source;
    const pos = Math.min(this.editor.caretPos, src.length);
    let n = 1;
    for (let i = 0; i < pos; i++) if (src.charCodeAt(i) === 10) n++;
    return n;
  }

  /** "Ln 19 Col 41", for the STDIN strip. */
  private caretWhere(): string | null {
    if (!this.editor) return null;
    const src = this.editor.source;
    const pos = Math.min(this.editor.caretPos, src.length);
    const lineStart = src.lastIndexOf("\n", pos - 1) + 1;
    return t("pg.caretAt", { line: this.caretLine() ?? 1, col: pos - lineStart + 1 });
  }

  /**
   * The output column in the landscape look: a result card (the outcome in
   * the pixel face, what it means in a line, and three stat tiles), then the
   * battle log with STDOUT / STDERR tabs and COPY, and the recent runs.
   */
  private drawOutputWide(g: Ctx, rect: Rect, s: number): void {
    const [x, y, w, h] = rect;
    const fonts = ensureFonts(s);
    const sm = fonts.stationSm;
    const pad = Math.round(10 * s);
    const gap = Math.round(6 * s);
    const r = this.result;
    const ok = r?.outcome === "ok";
    const neutral = !r || r.outcome === "cancelled";
    const tint: RGBA = neutral ? Theme.cyan : ok ? Theme.admit : Theme.red;

    // The card.
    const tileH = sm.height * 2 + Math.round(8 * s);
    const cardH = pad + fonts.ui.height + Math.round(4 * s) + sm.height + gap + tileH + pad;
    this.glass(g, [x, y, w, cardH], s, tint, r ? 0.7 : 0.25);
    if (r) {
      const gr = g.createLinearGradient(0, y, 0, y + cardH);
      gr.addColorStop(0, css(tint, 0.26));
      gr.addColorStop(1, css(tint, 0.02));
      g.fillStyle = gr;
      roundRect(g, x + 1, y + 1, w - 2, cardH - 2, Math.round(10 * s));
      g.fill();
    }
    let cy = y + pad;
    const title = r
      ? bannerTitle(r.outcome)
      : this.stage !== "idle"
        ? this.stageLabel().toUpperCase()
        : t("pg.ready");
    g.save();
    g.shadowColor = css(tint, 0.8);
    g.shadowBlur = Math.round(10 * s);
    g.fillStyle = css(neutral ? Theme.cyan : ok ? [0.5, 0.88, 0.63, 1] : [1, 0.45, 0.35, 1]);
    printf(g, fonts.ui, elide(fonts.ui, title, w - pad * 2), x + pad, cy, w - pad * 2, "left");
    g.restore();
    if (!r && this.stage !== "idle") {
      const tx = x + pad + width(fonts.ui, title) + Math.round(10 * s);
      if (tx + 40 * s < x + w - pad) {
        waveDots(g, tx, cy + fonts.ui.height * 0.55, this.t, Theme.cyan, s);
      }
    }
    cy += fonts.ui.height + Math.round(4 * s);
    let sub = t("pg.readyHint");
    if (r && ok) sub = t("pg.cleanRun");
    else if (r) {
      const line = consoleLine(r, "idle");
      sub = line;
    }
    g.fillStyle = css(Theme.cream, 0.9);
    printf(g, sm, elide(sm, sub, w - pad * 2), x + pad, cy, w - pad * 2, "left");
    cy += sm.height + gap;
    const tiles: Array<[string, string, RGBA]> = [
      [t("pg.statBuild"), r ? `${r.compile_ms}ms` : "—", Theme.cyan],
      [t("pg.statRun"), r && r.outcome !== "compile_error" ? `${r.run_ms}ms` : "—", Theme.pink],
      [t("pg.statExit"), r && r.exit_code !== null ? String(r.exit_code) : "—", Theme.coin],
    ];
    const tw = (w - pad * 2 - gap * 2) / 3;
    tiles.forEach(([k, v, col], i) => {
      const tx = x + pad + i * (tw + gap);
      g.fillStyle = css([0.04, 0.06, 0.18, 1], 0.75);
      roundRect(g, tx, cy, tw, tileH, Math.round(6 * s));
      g.fill();
      g.fillStyle = css(Theme.dim);
      printf(g, sm, k, tx + Math.round(6 * s), cy + Math.round(3 * s), tw, "left");
      g.fillStyle = css(col);
      printf(g, sm, v, tx + Math.round(6 * s), cy + Math.round(3 * s) + sm.height, tw, "left");
    });

    // The battle log.
    const ly = y + cardH + gap;
    const lh = h - cardH - gap;
    this.glass(g, [x, ly, w, lh], s);
    const headH = Math.max(this.app.layout.minTouchH(), sm.height + Math.round(12 * s));
    const lbl = t("pg.battleLog");
    g.fillStyle = css(Theme.cyan);
    printf(g, sm, lbl, x + pad, inkCentreY(sm, lbl, ly, headH), w, "left");
    let tx = x + pad + width(sm, lbl) + Math.round(10 * s);
    const tab = (id: string, label: string, on: boolean) => {
      const bw = width(sm, label) + Math.round(12 * s);
      const bh = sm.height + Math.round(4 * s);
      const by = ly + (headH - bh) / 2;
      if (on) {
        g.fillStyle = css([0.16, 0.2, 0.47, 1]);
        roundRect(g, tx, by, bw, bh, Math.round(5 * s));
        g.fill();
      }
      g.fillStyle = css(on ? Theme.cream : Theme.dim);
      printf(g, sm, label, tx, inkCentreY(sm, label, by, bh), bw, "center");
      this.buttons.add({ id, rect: [tx, by, bw, bh], label, painted: true });
      tx += bw + Math.round(4 * s);
    };
    tab("tabout", t("pg.tabStdout"), !this.showStderr);
    tab("taberr", t("pg.tabStderr"), this.showStderr);
    const copy = t("pg.copy");
    const cw = width(sm, copy) + Math.round(12 * s);
    const bh = sm.height + Math.round(4 * s);
    const hover = this.buttons.hovered === "copyout";
    g.fillStyle = css(hover ? Theme.coin : Theme.dim);
    printf(
      g,
      sm,
      copy,
      x + w - pad - cw,
      inkCentreY(sm, copy, ly + (headH - bh) / 2, bh),
      cw,
      "center",
    );
    this.buttons.add({
      id: "copyout",
      rect: [x + w - pad - cw, ly + (headH - bh) / 2, cw, bh],
      label: copy,
      painted: true,
    });
    g.fillStyle = css(Theme.cream, 0.08);
    g.fillRect(x + 1, ly + headH, w - 2, 1);

    // The recent runs, along its foot.
    const runsH = sm.height + Math.round(22 * s);
    const ry = ly + lh - runsH;
    g.fillStyle = css(Theme.cream, 0.08);
    g.fillRect(x + 1, ry, w - 2, 1);
    const rl = t("pg.recentRuns");
    g.fillStyle = css(Theme.cyan);
    printf(g, sm, rl, x + pad, ry + Math.round(3 * s), w, "left");
    const cellGap = Math.max(2, Math.round(3 * s));
    const cellW = (w - pad * 2 - cellGap * (RECENT_RUNS - 1)) / RECENT_RUNS;
    const cellY = ry + sm.height + Math.round(5 * s);
    const cellH = Math.round(12 * s);
    for (let i = 0; i < RECENT_RUNS; i++) {
      const o = this.runs[this.runs.length - RECENT_RUNS + i];
      const col =
        o === undefined
          ? ([0.16, 0.2, 0.47, 1] as RGBA)
          : o === "ok"
            ? Theme.admit
            : o === "compile_error"
              ? Theme.red
              : Theme.coin;
      g.fillStyle = css(col, o === undefined ? 0.5 : 1);
      roundRect(g, x + pad + i * (cellW + cellGap), cellY, cellW, cellH, Math.round(3 * s));
      g.fill();
    }

    this.drawLog(g, x + 1, ly + headH + 1, w - 2, ry - 1, s);
  }

  /** The buttons a wide bench keeps behind MORE: everything but the work itself. */
  private moreItems(): Array<{ id: string; label: string; dim?: boolean; strong?: boolean }> {
    return [
      this.stderrItem(),
      this.fxItem(),
      ...this.fontItems(),
      { id: "poster", label: t("pg.poster"), dim: this.postering },
      { id: "reader", label: t("pg.reader") },
      ...this.displayItems(),
    ];
  }

  /**
   * The wide bench, as the design has it: one toolbar across the top — the
   * work on the left, the languages and MORE on the right — then the editor
   * the full height of what is left beside the output, which runs top to
   * bottom too, and a one-line STDIN under the editor.
   *
   * Everything a person reaches for while writing is on the toolbar; the
   * settings and the trips elsewhere are behind MORE, which drops over the
   * output column — canvas, so nothing it draws hides under the editor.
   * While the filter is typed, every button is a candidate again and the bar
   * wraps, as it always has.
   */
  private drawBenchWide(g: Ctx, inner: Rect, s: number, outRect?: Rect): void {
    const { layout } = this.app;
    const fonts = ensureFonts(s);
    const bf = fonts.tool;
    const gap = Math.round(8 * s);
    const flowGap = roundGap(bf);
    const minH = layout.minTouchH();
    // `outRect`: the full-screen look, where the output is a column of its
    // own and the toolbar sits in a glass strip of its own.
    const glassy = outRect !== undefined;
    const tpad = glassy ? Math.round(5 * s) : 0;
    const [cx0, cy0, cw0, ch0] = inner;
    const ix = cx0 + tpad;
    const iy = cy0 + tpad;
    const iw = cw0 - tpad * 2;
    const box = (label: string) => btnBox(bf, [label], 0, btnPad(bf), minH);
    const rowH = box("M")[1];

    const core = [
      this.runItem(),
      this.autoItem(),
      ...(this.app.client.canFormat(this.land)
        ? [{ id: "format", label: t("pg.format"), dim: this.formatting }]
        : []),
      { id: "save", label: this.dirty ? t("pg.saveDirty") : t("pg.save") },
      { id: "code", label: t("pg.code") },
      { id: "console", label: t("pg.console") },
      { id: "hint", label: t("pg.hint"), strong: this.hintPop !== null },
      { id: "agent", label: t("agent.button") },
    ];
    let more = this.moreItems();
    const moreItem = {
      id: "more",
      label: `${t("pg.more")} ${this.moreOpen ? "▴" : "▾"}`,
      strong: this.moreOpen,
    };
    const langs = LANGS.map((land) => ({ land, label: t(`pg.${land}` as "pg.rust") }));
    const filterW = this.tools.width(bf);
    const lead = filterW + flowGap;
    const filtering = this.tools.query.trim() !== "";
    const widthOf = (labels: string[]) => labels.reduce((a, l) => a + box(l)[0] + flowGap, 0);
    // The work buttons are drawn at `fitBox` — the widest label each can wear
    // (AUTO-RUN ON/OFF) — so they are measured by it too. Measured by the
    // label on show, the row came out narrower than it is drawn, and AGENT
    // was painted over the first language.
    const coreW = () => core.reduce((a, c) => a + fitBox(box, c)[0] + flowGap, 0);

    // Spill the toolbar's less-used buttons into MORE until it fits on one
    // row beside the folded language and MORE itself: FORMAT first (it has
    // CTRL+SHIFT+F, the only one of these with a chord of its own), then
    // AGENT, CONSOLE, CODE and last HINT. RUN, AUTO-RUN and SAVE always stay.
    {
      const fixedRight = widthOf([`${t(`pg.${this.held.lang}` as "pg.rust")} ▾`, moreItem.label]);
      const spill = ["format", "agent", "console", "code", "hint"];
      for (const id of spill) {
        if (lead + coreW() + fixedRight <= iw) break;
        const i = core.findIndex((c) => c.id === id);
        if (i >= 0) more = [core.splice(i, 1)[0], ...more];
      }
    }
    this.menuIds = more.map((m) => m.id);

    let toolbarH = rowH;
    const placeRow = (y: number) => {
      // Left: the work. Right: the languages and MORE, flush to the edge.
      const leftW = lead + coreW();
      let shown = langs;
      this.langsFolded = false;
      const rightW = () => widthOf([...shown.map((l) => l.label), moreItem.label]);
      if (leftW + rightW() > iw) {
        // Folded to the live one, which opens the list of them.
        shown = langs
          .filter((l) => l.land === this.held.lang)
          .map((l) => ({ ...l, label: `${l.label} ${this.langOpen ? "▴" : "▾"}` }));
        this.langsFolded = true;
      }
      let cx = ix + lead;
      for (const item of core) {
        const [bw, bh] = fitBox(box, item);
        // RUN is the screen's one action: on a soft gold glow, so it is found
        // first rather than between MAPS and the green AUTO-RUN.
        if (item.id === "run") {
          g.save();
          g.shadowColor = css(Theme.coin, 0.55);
          g.shadowBlur = Math.round(14 * s);
          g.fillStyle = css(Theme.coin, 0.35);
          roundRect(g, cx + 2, y + 3, bw - 4, bh - 6, Math.round(8 * s));
          g.fill();
          g.restore();
        }
        this.buttons.add({ ...item, rect: [cx, y, bw, bh] });
        cx += bw + flowGap;
      }
      let rx = ix + iw - rightW() + flowGap;
      for (const { land: id, label } of shown) {
        const [bw, bh] = box(label);
        const on = this.held.lang === id;
        const hover = this.buttons.hovered === id;
        if (on) pixBtn(g, bf, rx, y, bw, bh, label, { face: landColour(id) });
        else pixBtn(g, bf, rx, y, bw, bh, label, { hover, quiet: true });
        this.buttons.add({ id, rect: [rx, y, bw, bh], label, painted: true });
        rx += bw + flowGap;
      }
      const [mw, mh] = box(moreItem.label);
      this.buttons.add({ ...moreItem, rect: [rx, y, mw, mh] });
      return { mx: rx, mw };
    };

    let moreAt: { mx: number; mw: number } | null = null;
    this.langMenu = false;
    if (glassy && !filtering) this.glass(g, [cx0, cy0, cw0, rowH + tpad * 2], s);
    if (filtering) {
      // Every button, filtered, wrapping: the box can find anything.
      this.moreOpen = false;
      const items = this.tools.filter([...core, ...more]);
      const shownLangs = langs.filter((b) => this.tools.keeps({ id: b.land, label: b.label }));
      const all = [...items.map((i) => i.label), ...shownLangs.map((l) => l.label)];
      const rows = rowsIn(bf, all, iw, minH, lead);
      toolbarH = rows * rowH + (rows - 1) * flowGap;
      if (glassy) this.glass(g, [cx0, cy0, cw0, toolbarH + tpad * 2], s);
      let cx = ix + lead;
      let cy = iy;
      const place = (bw: number): [number, number] => {
        if (cx > ix && cx + bw > ix + iw) {
          cx = ix;
          cy += rowH + flowGap;
        }
        const at: [number, number] = [cx, cy];
        cx += bw + flowGap;
        return at;
      };
      for (const item of items) {
        const [bw, bh] = fitBox(box, item);
        const [bx, by] = place(bw);
        this.buttons.add({ ...item, rect: [bx, by, bw, bh] });
      }
      for (const { land: id, label } of shownLangs) {
        const [bw, bh] = box(label);
        const [bx, by] = place(bw);
        pixBtn(g, bf, bx, by, bw, bh, label, {
          face: this.held.lang === id ? landColour(id) : undefined,
          quiet: true,
        });
        this.buttons.add({ id, rect: [bx, by, bw, bh], label, painted: true });
      }
    } else {
      moreAt = placeRow(iy);
      this.langMenu = this.langsFolded;
      if (!this.langsFolded) this.langOpen = false;
    }
    if (this.benchIn.finished) this.drawTools(g, [ix, iy, filterW, rowH], bf);
    else this.tools.hide();

    // Renaming or stamping: the field over the toolbar, where the work is.
    if (glassy) {
      const fh = Math.max(minH, fonts.button.height + 12);
      const fr: Rect = [ix, iy, Math.min(iw, Math.round(320 * s)), fh];
      if (this.renaming) this.nameOverlay?.place(fr, fonts.button.size);
      else this.nameOverlay?.hide();
      if (this.stamping) this.keyOverlay?.place([ix, iy, iw, fh], fonts.button.size);
      else this.keyOverlay?.hide();
    }

    // The columns under the bar.
    const mgap = glassy ? Math.round(6 * s) : gap;
    const top = cy0 + toolbarH + tpad * 2 + mgap;
    const bottom = cy0 + ch0;
    const outW = glassy ? 0 : Math.round(cw0 * 0.36);
    const colW = glassy ? cw0 : cw0 - outW - gap;
    const stdinH = Math.max(minH, fonts.codeSm.height + Math.round(12 * s));
    const editorH = Math.max(60, bottom - top - stdinH - mgap);
    // The minimap: the code's shape in a strip beside it, the caret's line
    // lit, and the line a failed build points at in red.
    const miniW = glassy ? Math.round(58 * s) : 0;
    if (glassy) this.drawMinimap(g, [cx0 + colW - miniW, top, miniW, editorH], s);
    const editorRect = this.screen(g, [
      cx0,
      top,
      colW - (miniW ? miniW + Math.round(4 * s) : 0),
      editorH,
    ]);
    this.editorRect = editorRect;
    if (this.editor && this.benchIn.finished) {
      this.overlay?.place(editorRect, fonts.codeSm.size * this.codeMul);
      this.retro?.place(editorRect);
    } else this.overlay?.hide();
    this.coder?.fly([0, 0, layout.vw, layout.vh]);

    // STDIN, one line: its label in the well's left end, the field after it.
    const sy = top + editorH + mgap;
    if (glassy) this.glass(g, [cx0, sy, colW, stdinH], s);
    else well(g, cx0, sy, colW, stdinH, [0.06, 0.05, 0.14, 0.98]);
    // Glassy, the strip's right end says where the caret is and holds A-/A+.
    let infoW = 0;
    if (glassy) {
      let rx = cx0 + colW - Math.round(6 * s);
      for (const item of [...this.fontItems().slice(0, 2)].reverse()) {
        const [bw, bh] = fitBox(box, item);
        rx -= bw;
        this.buttons.add({ ...item, rect: [rx, sy + Math.round((stdinH - bh) / 2), bw, bh] });
        rx -= flowGap;
      }
      const where = this.caretWhere();
      if (where) {
        const tw = width(fonts.stationSm, where);
        rx -= tw + Math.round(6 * s);
        g.fillStyle = css(Theme.dim);
        printf(
          g,
          fonts.stationSm,
          where,
          rx,
          inkCentreY(fonts.stationSm, where, sy, stdinH),
          tw + 4,
          "left",
        );
      }
      infoW = cx0 + colW - rx + Math.round(6 * s);
    }
    const label = t("pg.stdin");
    const lw = width(fonts.stationSm, label) + Math.round(16 * s);
    g.fillStyle = css(Theme.cyan, 0.85);
    printf(
      g,
      fonts.stationSm,
      label,
      cx0 + Math.round(8 * s),
      inkCentreY(fonts.stationSm, label, sy, stdinH),
      lw,
      "left",
    );
    const field: Rect = [cx0 + lw, sy + 3, colW - lw - 6 - infoW, stdinH - 6];
    // The field's type fits its one line: the code's size was taller than
    // the strip, and a Korean placeholder was cut off at its foot.
    const stdinPx = Math.min(
      fonts.codeSm.size,
      fonts.stationSm.size,
      Math.round((stdinH - 8) * 0.62),
    );
    if (this.benchIn.finished) this.stdinOverlay?.place(field, stdinPx);
    else this.stdinOverlay?.hide();

    // The output, top to bottom beside it.
    const ox = glassy ? outRect[0] : cx0 + colW + gap;
    if (glassy) this.drawOutputWide(g, outRect, s);
    else this.drawOutput(g, [ox, top, outW, bottom - top], s);

    // A dropped menu's plate, over the output column.
    const plate = (px: number, py: number, pw: number, ph: number) => {
      g.save();
      g.shadowColor = "rgba(0,0,0,0.6)";
      g.shadowBlur = Math.round(16 * s);
      g.fillStyle = css(Theme.void, 0.97);
      roundRect(g, px, py, pw, ph, Math.round(8 * s));
      g.fill();
      g.restore();
      g.strokeStyle = css(Theme.cyan, 0.35);
      g.lineWidth = 1;
      roundRect(g, px + 0.5, py + 0.5, pw - 1, ph - 1, Math.round(8 * s));
      g.stroke();
    };

    // The languages, open: each in its land's colour, the live one lit.
    if (this.langOpen && this.langMenu && moreAt) {
      const pad = Math.round(6 * s);
      const step = rowH + flowGap;
      const itemW = Math.max(...langs.map((l) => box(l.label)[0]));
      const pw = itemW + pad * 2;
      const ph = langs.length * step - flowGap + pad * 2;
      const px = Math.max(ox, moreAt.mx - flowGap - pw);
      const py = top - Math.round(gap / 2);
      plate(px, py, pw, ph);
      langs.forEach(({ land: id, label }, i) => {
        const by = py + pad + i * step;
        const on = this.held.lang === id;
        const hover = this.buttons.hovered === id;
        pixBtn(
          g,
          bf,
          px + pad,
          by,
          itemW,
          rowH,
          label,
          on ? { face: landColour(id) } : { hover, quiet: true },
        );
        // Ahead of the toolbar's own button in the hit order: the menu is on top.
        this.buttons.add({ id, rect: [px + pad, by, itemW, rowH], label, painted: true });
      });
    }

    // MORE, open: a column of its buttons dropped from the button, over the
    // output — on the canvas, where the editor cannot cover it.
    this.benchMenu.follow(this.moreOpen && moreAt !== null);
    if (this.benchMenu.shown && moreAt) {
      const pad = Math.round(6 * s);
      const step = rowH + flowGap;
      const itemW = Math.max(...more.map((m) => box(m.label)[0]), moreAt.mw);
      const room = Math.max(1, Math.floor((bottom - top - pad * 2 + flowGap) / step));
      const cols = Math.ceil(more.length / room);
      const perCol = Math.ceil(more.length / cols);
      const pw = cols * itemW + (cols - 1) * flowGap + pad * 2;
      const ph = perCol * step - flowGap + pad * 2;
      const px = Math.max(ox, ix + iw - pw);
      const py = top - Math.round(gap / 2);
      // Tweened from the MORE button's corner, as CODE's menu is.
      const p = this.benchMenu.value;
      const k = 0.92 + 0.08 * p;
      const drop = -8 * s * (1 - p);
      const fxo = px + pw;
      withFx(g, { alpha: p, k, ox: fxo, oy: py, dy: drop }, () => plate(px, py, pw, ph));
      more.forEach((item, i) => {
        const c = Math.floor(i / perCol);
        const r = i % perCol;
        const a = staggered(p, r + c);
        this.buttons.add({
          ...item,
          rect: [px + pad + c * (itemW + flowGap), py + pad + r * step, itemW, rowH],
          inert: !this.moreOpen,
          fx: { alpha: a, k, ox: fxo, oy: py, dy: drop - 6 * s * (1 - a) },
        });
      });
    }
  }

  /** What the program printed, and what the compiler thought of it. */
  private drawOutput(g: Ctx, rect: Rect, s: number): void {
    const [x, y, w, h] = rect;
    const fonts = ensureFonts(s);
    const pad = Math.round(6 * s);
    // A plate under the whole panel, header included. The well below covers
    // only the log, so in CODE — where this sits straight on a photograph of
    // a room rather than inside a framed panel — the outcome and the timings
    // were read against a lit window. The LÖVE client has always drawn its
    // whole rect as a well and this is that, in the browser's terms.
    fill(g, Theme.ink, x, y, w, h, 0.78);
    let ty = y + pad;

    // The strip of recent runs along the bottom, one cell a run, newest at
    // the right: a session's record at a glance, the way a game shows a
    // streak.
    const stripH = this.runs.length > 0 ? Math.round(8 * s) : 0;
    const stripGap = stripH > 0 ? Math.round(5 * s) : 0;
    if (stripH > 0) {
      const sy = y + h - pad - stripH;
      const gap = Math.max(2, Math.round(2 * s));
      const cw = (w - pad * 2 - gap * (RECENT_RUNS - 1)) / RECENT_RUNS;
      for (let i = 0; i < RECENT_RUNS; i++) {
        const o = this.runs[this.runs.length - RECENT_RUNS + i];
        const cx = x + pad + i * (cw + gap);
        const col =
          o === undefined
            ? Theme.navy
            : o === "ok"
              ? Theme.admit
              : o === "compile_error"
                ? Theme.red
                : Theme.coin;
        g.fillStyle = css(col, o === undefined ? 0.6 : 1);
        roundRect(g, cx, sy, cw, stripH, Math.round(2 * s));
        g.fill();
      }
    }
    const bottom = y + h - stripH - stripGap;

    const r = this.result;
    if (r) {
      const ok = r.outcome === "ok";
      // The banner: the outcome in the pixel face on a band of its colour,
      // flashing in when the answer lands and settling to a glow.
      const age = this.t - this.answeredAt;
      const flash =
        Math.max(0, 1 - age / 0.6) *
        (this.fxLevel === "full" ? 1 : this.fxLevel === "calm" ? 0.35 : 0);
      const title = bannerTitle(r.outcome);
      const bandH = fonts.ui.height + Math.round(14 * s);
      // STOP is neither: the player's own hand, in the neutral cyan.
      const stopped = r.outcome === "cancelled";
      const tint = ok ? Theme.admit : stopped ? Theme.cyan : Theme.red;
      fill(g, tint, x, y, w, bandH, 0.22 + 0.5 * flash);
      fill(g, tint, x, y, w, Math.round(3 * s), 0.95);
      g.save();
      g.shadowColor = css(tint);
      g.shadowBlur = Math.round((10 + 24 * flash) * s);
      g.fillStyle = css(ok ? [0.5, 0.95, 0.65, 1] : stopped ? Theme.cyan : [1, 0.5, 0.4, 1]);
      const pop = 1 + 0.25 * flash * flash;
      g.translate(x + pad, y + bandH / 2);
      g.scale(pop, pop);
      printf(
        g,
        fonts.ui,
        elide(fonts.ui, title, (w - pad * 2) / pop),
        0,
        inkCentreY(fonts.ui, title, -bandH / 2, bandH),
        (w - pad * 2) / pop,
        "left",
      );
      g.restore();
      ty = y + bandH + Math.round(4 * s);
      const exit = r.exit_code === null ? "" : t("pg.exit", { code: r.exit_code });
      const timings = t("pg.timings", { compile: r.compile_ms, run: r.run_ms, exit });
      // In the band, on the right, when the title leaves room; under it when
      // not, so the two never print through each other.
      const together = width(fonts.ui, title) + width(fonts.stationSm, timings) + pad * 4 <= w;
      g.fillStyle = css(together ? Theme.cream : Theme.dim, together ? 0.85 : 1);
      if (together)
        printf(
          g,
          fonts.stationSm,
          timings,
          x,
          inkCentreY(fonts.stationSm, timings, y, bandH),
          w - pad,
          "right",
        );
      else {
        printf(g, fonts.stationSm, timings, x + pad, ty, w - pad * 2, "left");
        ty += fonts.stationSm.height + Math.round(6 * s);
      }
    } else if (this.status) {
      // Wrapped, and the well starts under however many lines it took. A
      // status that says half a sentence is worse than one that says nothing.
      const lines = wrap(fonts.small, this.status, w - pad * 2);
      g.fillStyle = css(Theme.coin);
      for (const line of lines) {
        printf(g, fonts.small, line, x + pad, ty, w - pad * 2, "left");
        ty += fonts.small.height;
      }
      ty += Math.round(4 * s);
    }

    this.drawLog(g, x, ty, w, bottom, s);
  }

  /**
   * The log itself: what the program printed and what the compiler said,
   * in a well from `ty` to `bottom`, scrolled by `outputScroll`.
   */
  private drawLog(g: Ctx, x: number, ty: number, w: number, bottom: number, s: number): void {
    const fonts = ensureFonts(s);
    const pad = Math.round(6 * s);
    const r = this.result;
    well(g, x, ty, w, Math.max(16, bottom - ty), [0.04, 0.03, 0.1, 0.98]);
    this.outputRect = [x, ty, w, bottom - ty];
    const lineH = fonts.codeSm.height;
    const room = Math.max(1, Math.floor((bottom - ty - pad * 2) / lineH));
    const textW = w - pad * 4;
    // **Visual lines, not source lines.** Everything below is wrapped to the
    // panel's width *before* it is counted, so `room`, the scroll and the
    // overflow all speak of the lines that are drawn. `printf` wraps on its
    // own, but a loop that advanced one line height per entry then printed
    // the second visual line of a long diagnostic through the entry under
    // it — `ok` through `variable: \`rx\`` — which is what this used to do.
    const out: Array<[string, readonly [number, number, number, number]]> = [];
    const push = (text: string, col: readonly [number, number, number, number]) => {
      for (const line of wrap(fonts.codeSm, text, textW)) out.push([line, col]);
    };
    // A heading over each block, as the LÖVE client has always drawn them:
    // what the program wrote, what it wrote to stderr, and what the compiler
    // said, in that order — the program's own output is what RUN was pressed
    // for, and a page of warnings above it buried a one-line answer.
    const block = (
      label: string,
      lines: string[],
      col: readonly [number, number, number, number],
    ) => {
      if (lines.length === 0) return;
      if (out.length > 0) out.push(["", Theme.dim]);
      out.push([label, Theme.dim]);
      for (const line of lines) push(line, col);
    };
    // With STDERR off, the program's output and nothing else — unless the
    // build failed, when there is no output and the compiler's error (which
    // the server puts in `stderr`) is the whole answer.
    const loud = this.showStderr || r?.outcome === "compile_error";
    if (r) {
      const nonEmpty = (s: string) => s.split("\n").filter((l) => l !== "");
      block(t("pg.outStdout"), nonEmpty(r.stdout), Theme.cream);
      if (loud) block(t("pg.outStderr"), nonEmpty(r.stderr), Theme.red);
      if (loud)
        block(
          t("pg.outCompiler"),
          r.diagnostics.map((d) => {
            const where = d.line === null ? "" : ` (${d.line}${d.col === null ? "" : ":" + d.col})`;
            return `${d.kind}${d.code ? " " + d.code : ""}${where}  ${d.message}`;
          }),
          Theme.pink,
        );
    }
    // While it is still running, the compiler's own chatter is the progress bar.
    // With STDERR off, only what the program prints shows while it runs.
    if (!r)
      for (const l of this.log.lines)
        if (loud || l.stream === "stdout")
          push(l.text, l.stream === "stderr" ? Theme.red : Theme.dim);
    if (out.length === 0) {
      this.outputOverflow = 0;
      g.fillStyle = css(Theme.dim);
      // Two different silences: nothing has run, or something ran and wrote
      // nothing (or was stopped before it could) — "nothing has been run
      // yet" under a red "it timed out" contradicted the line above it.
      const line = r
        ? t("pg.noOutput")
        : this.stage !== "idle"
          ? this.stageLabel()
          : t("pg.nothingRun");
      printf(g, fonts.codeSm, line, x + pad * 2, ty + pad, w - pad * 4, "left");
      // Waiting for the first line: a cosine wave flowing under the stage.
      if (!r && this.stage !== "idle") {
        const top = ty + pad + fonts.codeSm.height * 1.4;
        if (this.app.layout.isPortrait()) {
          // Held upright the well is wide and tall and holds nothing else:
          // the wave runs its whole width, centred in the room under the
          // label, its texture kept (density) and its swing grown to suit.
          const ww = w - pad * 4;
          const room = bottom - top - pad;
          if (room > 24 * s && ww > 0) {
            const height = Math.max(1, Math.min(2.2, room / (130 * s)));
            clipped(g, x, top, w, bottom - top, () =>
              waveLine(
                g,
                x + pad * 2,
                top + room / 2,
                ww,
                this.t,
                Theme.cyan,
                s,
                this.waveSeed(),
                Math.max(1, ww / (360 * s)),
                height,
              ),
            );
          }
        } else {
          const wy = ty + pad + fonts.codeSm.height * 2.2;
          if (wy + 12 * s < bottom) {
            waveLine(
              g,
              x + pad * 2,
              wy,
              Math.min(w - pad * 4, 360 * s),
              this.t,
              Theme.cyan,
              s,
              this.waveSeed(),
            );
          }
        }
      }
      return;
    }
    // `outputScroll` counts lines back from the tail (0 = live), so the same
    // *moment* stays on screen as more output streams in, rather than an
    // absolute index that would silently point somewhere else. This is the
    // fix for "cannot scroll" — the panel used to always show only the tail,
    // with nothing to move that window and no wheel handler to move it.
    this.outputOverflow = Math.max(0, out.length - room);
    if (this.outputToTop && r) {
      this.outputToTop = false;
      this.outputScroll = this.outputOverflow;
    }
    const scroll = Math.min(this.outputScroll, this.outputOverflow);
    const end = out.length - scroll;
    const shown = out.slice(Math.max(0, end - room), end);
    clipped(g, x, ty, w, bottom - ty, () => {
      let ly = ty + pad;
      for (const [text, col] of shown) {
        g.fillStyle = css(col);
        // Already one visual line each (see `push`), so the limit here is a
        // guard and never wraps.
        printf(g, fonts.codeSm, text, x + pad * 2, ly, textW, "left");
        ly += lineH;
      }
    });
    if (this.outputOverflow > 0) {
      // Same widget as the quest console's brief scrollbar: a track the full
      // height of the well, a thumb sized and placed by how much is hidden —
      // a panel that can scroll and does not say so is a panel nobody finds.
      const trackH = bottom - ty;
      const thumbH = Math.max(12, (trackH * trackH) / (trackH + this.outputOverflow * lineH));
      const frac = 1 - scroll / this.outputOverflow;
      fill(g, Theme.ink, x + w - 4, ty, 4, trackH, 0.5);
      fill(g, Theme.coin, x + w - 4, ty + (trackH - thumbH) * frac, 4, thumbH);
    }
  }

  /** The source's hash, for the waiting curve's shape: kept until it changes. */
  private seedOf: { src: string; seed: number } | null = null;
  private waveSeed(): number {
    const src = this.editor?.source ?? this.held.source;
    if (this.seedOf?.src !== src) this.seedOf = { src, seed: sourceSeed(src) };
    return this.seedOf.seed;
  }

  private stageLabel(): string {
    if (this.stage === "idle") return this.dirty ? t("pg.unsaved") : "";
    // No ticking dots: the cosine wave beside it is the waiting, and a
    // label that changes width shoves the wave along with it.
    return this.stage.toUpperCase();
  }
}
