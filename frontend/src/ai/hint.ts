/**
 * HINT: the coder reads the pad and says how to fix it — and changes nothing.
 *
 * The AGENT panel's model has the editor in its hands: `edit_code`,
 * `write_code`, a reply noted into the file as a comment. That is the right
 * tool when somebody wants the program written, and the wrong one when they
 * want to know what they did wrong, because a fix that appears while you are
 * reading is a fix you did not make. So this is the other ask: **one call,
 * no tools at all**, the file and the last RUN in, a few sentences out, and
 * the text goes in a popover (`ui/hint.ts`) and nowhere near the buffer.
 *
 * It is not part of the room either. The room is a conversation that is kept
 * with the pad; a hint is read and closed.
 *
 * The answer comes back in the language the screen is in. The model is told
 * which one in the same call, so there is no second round trip to translate —
 * and told to leave code and the compiler's own words alone, because a
 * translated error message is one nobody can search for.
 *
 * The prompts are pure and `tests/hint.test.ts` pins them. Same rule as every
 * other call (docs/agent.md §1): nothing here runs unless a person pressed
 * HINT.
 */
import type { Lang } from "../net/protocol";
import type { Provider } from "./prefs";
import { chat } from "./providers";
import { numbered } from "./tools";

/** The names the game uses for itself, for the model. */
const LANG_NAME: Record<Lang, string> = {
  rust: "Rust (std only, no crates)",
  go: "Go (standard library)",
  cpp: "C++ (C++20, standard library)",
  python: "Python 3 (standard library)",
  pytorch: "Python 3 with PyTorch",
  typescript: "TypeScript (tsc --strict, run on Node)",
  zig: "Zig 0.16",
  lua: "Lua (LuaJIT 2.1, the Lua 5.1 dialect)",
};

/** What a RUN said, as much of it as the prompt needs. */
export interface HintRun {
  outcome: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  /** Whether the text has been edited since this run. */
  stale: boolean;
}

export interface HintInput {
  lang: Lang;
  source: string;
  stdin: string;
  run: HintRun | null;
  /** The language to answer in, by its English name (`LocaleInfo.english`). */
  answerIn: string;
}

/** The most of one stream that goes into the prompt. */
const CLIP = 2400;

/** The tail when it is an error (the last lines say what broke), else the head. */
function clip(text: string, tail: boolean): string {
  if (text.length <= CLIP) return text;
  const cut = text.length - CLIP;
  return tail
    ? `… (${cut} earlier characters)\n${text.slice(-CLIP)}`
    : `${text.slice(0, CLIP)}\n… (${cut} more characters)`;
}

/** The standing orders: a hint, never a rewrite, in the reader's language. */
export function hintSystem(lang: Lang, answerIn: string): string {
  const english = /^english$/i.test(answerIn.trim());
  return [
    `You are the hint voice of Causewaybay Hacker, a 16-bit coding game. The person is writing ${LANG_NAME[lang] ?? lang} in a scratchpad — one source file, compiled and run with whatever is typed into STDIN — and has pressed HINT.`,
    "",
    "Your job is to tell them how to fix their program so that THEY fix it. You cannot edit the file and must not try to.",
    "",
    "How to answer:",
    "- First, in one sentence, say what is wrong (or, if nothing is, that it works and what the one most useful improvement would be).",
    "- Then say how to fix it, as one to four short numbered steps. Name the line numbers and the names involved.",
    "- You may show a fragment of at most two lines of code when words would be longer than the code. Never write out the whole corrected program or function.",
    "- If the compiler or the runtime said something, say what its message means in plain words.",
    "- If several things are wrong, start with the one that stops it compiling or running; mention at most two more.",
    "- Plain text. No markdown headings, no bold, no code fences; wrap identifiers and code fragments in single backticks. Under 130 words.",
    "- Never invent an API. If unsure, prefer the plain standard-library way.",
    "",
    english
      ? "Write the answer in English."
      : `Write the whole answer in ${answerIn} — the person reads the game in ${answerIn}. Keep code, identifiers, keywords and the compiler's own messages exactly as they are; do not translate those.`,
  ].join("\n");
}

/** The one message: the file, the input, and what the last RUN said. */
export function hintMessage(i: HintInput): string {
  const out = [
    "The file, with line numbers (the numbers are not part of it):",
    "```",
    numbered(i.source),
    "```",
  ];
  if (i.stdin.trim()) out.push("", "STDIN for the run:", "```", clip(i.stdin, false), "```");
  const r = i.run;
  if (!r) {
    out.push("", "It has not been run yet, so read it and reason about what it will do.");
  } else {
    out.push(
      "",
      r.stale
        ? `The last RUN — of an earlier version; the file has been edited since — ended: ${r.outcome}${r.exit_code === null ? "" : `, exit code ${r.exit_code}`}.`
        : `The last RUN of exactly this text ended: ${r.outcome}${r.exit_code === null ? "" : `, exit code ${r.exit_code}`}.`,
    );
    if (r.stderr.trim())
      out.push(
        "What the compiler or the program said (stderr):",
        "```",
        clip(r.stderr, true),
        "```",
      );
    if (r.stdout.trim()) out.push("What it printed (stdout):", "```", clip(r.stdout, false), "```");
    else if (r.outcome === "ok") out.push("It printed nothing.");
  }
  out.push("", "How do I fix it? Tell me; do not rewrite it for me.");
  return out.join("\n");
}

export interface HintAsk extends HintInput {
  provider: Provider;
  key: string;
  model: string;
  signal: AbortSignal;
  /** The answer so far, every time more of it lands. */
  onText: (soFar: string) => void;
}

/**
 * Ask. Resolves to the whole hint; throws what the provider throws (a bad
 * key, no network, an abort). No tools go out, so nothing can come back that
 * touches the editor.
 */
export async function askHint(o: HintAsk): Promise<string> {
  let soFar = "";
  const turn = await chat({
    provider: o.provider,
    key: o.key,
    model: o.model,
    system: hintSystem(o.lang, o.answerIn),
    messages: [{ role: "user", content: [{ type: "text", text: hintMessage(o) }] }],
    tools: [],
    signal: o.signal,
    onText: (d) => {
      soFar += d;
      o.onText(soFar);
    },
  });
  return (turn.text || soFar).trim();
}
