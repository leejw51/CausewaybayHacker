/**
 * HINT's prompt, and the one promise the button makes.
 *
 * `ai/hint.ts` asks the model how to fix the pad and shows what it says; it
 * must never be able to change the file. That is not a matter of asking the
 * model nicely — it is that the call goes out with no tools — so that is what
 * is pinned here, with the provider mocked, beside the shape of the prompt:
 * the answer's language, the numbered file, and what the last RUN said.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatOpts } from "../src/ai/providers";

vi.mock("../src/ai/providers", () => ({
  chat: vi.fn(),
  image: vi.fn(),
  listModels: vi.fn(),
}));

import { chat } from "../src/ai/providers";
import { askHint, hintMessage, hintSystem, type HintInput } from "../src/ai/hint";
import { LOCALES } from "../src/i18n";

const mocked = vi.mocked(chat);

const base: HintInput = {
  lang: "rust",
  source: 'fn main() {\n    let x: i32 = "one";\n}\n',
  stdin: "",
  run: null,
  answerIn: "English",
};

describe("the hint's standing orders", () => {
  it("say to explain the fix and not to write it", () => {
    const s = hintSystem("rust", "English");
    expect(s).toContain("Rust");
    expect(s).toMatch(/cannot edit the file/);
    expect(s).toMatch(/Never write out the whole corrected program/);
  });

  it("answer in English without a word about translating", () => {
    const s = hintSystem("go", "English");
    expect(s).toContain("Write the answer in English.");
    expect(s).not.toMatch(/do not translate/);
  });

  it("answer in every other language the game speaks, code left alone", () => {
    for (const l of LOCALES.filter((x) => x.id !== "en")) {
      const s = hintSystem("python", l.english);
      expect(s, l.id).toContain(`Write the whole answer in ${l.english}`);
      expect(s, l.id).toMatch(/do not translate those/);
    }
  });
});

describe("the hint's message", () => {
  it("carries the file with line numbers", () => {
    const m = hintMessage(base);
    expect(m).toMatch(/2\s*[|:│ ]\s*let x: i32 = "one";/);
    expect(m).toContain("It has not been run yet");
  });

  it("carries what the compiler said, and whether it was about this text", () => {
    const run = { outcome: "compile_error", stdout: "", stderr: "E0308", exit_code: 1 };
    const fresh = hintMessage({ ...base, run: { ...run, stale: false } });
    expect(fresh).toContain("The last RUN of exactly this text ended: compile_error, exit code 1.");
    expect(fresh).toContain("E0308");
    const stale = hintMessage({ ...base, run: { ...run, stale: true } });
    expect(stale).toContain("the file has been edited since");
  });

  it("keeps the end of a long error and the start of long output", () => {
    const stderr = `${"x".repeat(5000)}THE-LAST-LINE`;
    const stdout = `THE-FIRST-LINE${"y".repeat(5000)}`;
    const m = hintMessage({
      ...base,
      run: { outcome: "runtime_error", stdout, stderr, exit_code: 101, stale: false },
    });
    expect(m).toContain("THE-LAST-LINE");
    expect(m).toContain("THE-FIRST-LINE");
    expect(m.length).toBeLessThan(7000);
  });

  it("includes stdin only when there is some", () => {
    expect(hintMessage(base)).not.toContain("STDIN for the run");
    expect(hintMessage({ ...base, stdin: "3 4\n" })).toContain("STDIN for the run");
  });
});

describe("asking for a hint", () => {
  beforeEach(() => {
    mocked.mockReset();
  });

  it("sends no tools, so nothing can come back that edits the file", async () => {
    let seen: ChatOpts | null = null;
    mocked.mockImplementation(async (o) => {
      seen = o;
      o.onText("Line 2: ");
      o.onText("wrong type.");
      return { text: "Line 2: wrong type.", toolUses: [], stop: "end" };
    });
    const parts: string[] = [];
    const text = await askHint({
      ...base,
      answerIn: "Korean",
      provider: "anthropic",
      key: "k",
      model: "m",
      signal: new AbortController().signal,
      onText: (s) => parts.push(s),
    });
    expect(text).toBe("Line 2: wrong type.");
    // The popover is handed the answer so far, not the delta.
    expect(parts).toEqual(["Line 2: ", "Line 2: wrong type."]);
    const o = seen as unknown as ChatOpts;
    expect(o.tools).toEqual([]);
    expect(o.messages).toHaveLength(1);
    expect(o.system).toContain("Write the whole answer in Korean");
  });

  it("lets a provider error through to the caller", async () => {
    mocked.mockRejectedValue(new Error("401 bad key"));
    await expect(
      askHint({
        ...base,
        provider: "openai",
        key: "k",
        model: "m",
        signal: new AbortController().signal,
        onText: () => {},
      }),
    ).rejects.toThrow("401 bad key");
  });
});
