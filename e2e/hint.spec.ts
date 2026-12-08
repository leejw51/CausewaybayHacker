/**
 * HINT on the playground, driven the way a person drives it.
 *
 * The button asks the coder how to fix the pad and shows the answer in a
 * popover; the three things worth a real browser are that the popover is
 * actually on top of the editor and takes the press that closes it, that the
 * ask goes out **with no tools** and names the language the screen is in,
 * and that the editor's text is byte-for-byte what it was afterwards.
 *
 * The provider is stubbed at the network (`page.route`), so no key is needed
 * and nothing is spent: the stub answers OpenAI's streamed dialect, which is
 * what four of the five providers speak.
 */
import { expect, type Page } from "@playwright/test";
import {
  clickButton,
  editorText,
  freshAccount,
  login,
  sceneNow,
  test,
} from "./fixtures";

const ANSWER =
  "`x` is declared as `i32` but given a string. 1. On line 2, change the type to `&str`. 2. Or give it a number.";

async function ids(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__cwbCapture!.buttons().map((b) => b.id));
}

async function atPlayground(page: Page): Promise<void> {
  await expect
    .poll(async () => sceneNow(page), { timeout: 30_000 })
    .toBe("playground");
  await page.evaluate(() => {
    window.__cwbCapture?.settle();
    window.__cwbCapture?.resume();
  });
}

/** Answer chat completions with a short stream, and keep what was asked. */
async function stubProvider(page: Page): Promise<Array<Record<string, any>>> {
  const asked: Array<Record<string, any>> = [];
  const cors = {
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "POST, OPTIONS",
  };
  await page.route("https://api.openai.com/**", async (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    asked.push(req.postDataJSON());
    const words = ANSWER.split(/(?<= )/);
    const chunk = (delta: object, finish: string | null = null) =>
      `data: ${JSON.stringify({
        id: "c1",
        object: "chat.completion.chunk",
        created: 0,
        model: "stub",
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`;
    const body =
      chunk({ role: "assistant", content: "" }) +
      words.map((w) => chunk({ content: w })).join("") +
      chunk({}, "stop") +
      "data: [DONE]\n\n";
    await route.fulfill({
      status: 200,
      headers: { ...cors, "content-type": "text/event-stream" },
      body,
    });
  });
  return asked;
}

test("HINT says how to fix it, in a popover, and leaves the code alone", async ({
  page,
}, info) => {
  const asked = await stubProvider(page);
  await login(page, freshAccount());
  await clickButton(page, "playground");
  await atPlayground(page);
  expect(await ids(page)).toContain("hint");
  const pop = page.locator(".cwb-hintpop");
  const card = page.locator(".cwb-hintpop-card");

  // -- no key: the popover says so, nothing is asked, a click closes it.
  await page.evaluate(() => {
    localStorage.setItem("cwbhacker.ai.provider", "openai");
    localStorage.removeItem("cwbhacker.ai.key.openai");
  });
  const before = await editorText(page);
  expect(before.trim()).not.toBe("");
  await clickButton(page, "hint");
  await expect(card).toHaveAttribute("data-state", "fail");
  await expect(card).toContainText("OPENAI");
  expect(asked).toHaveLength(0);
  await page.waitForTimeout(400);
  await page.mouse.click(8, 8);
  await expect(pop).toHaveCount(0);

  // -- with a key: one ask, no tools, the answer in the card.
  await page.evaluate(() =>
    localStorage.setItem("cwbhacker.ai.key.openai", "sk-stub"),
  );
  await clickButton(page, "hint");
  await expect(card).toHaveAttribute("data-state", "done");
  await expect(card.locator(".cwb-hintpop-body")).toHaveText(
    ANSWER.replace(/`/g, ""),
  );
  await expect(card.locator("code").first()).toHaveText("x");
  expect(asked).toHaveLength(1);
  expect(asked[0].tools).toBeUndefined();
  const system = asked[0].messages[0].content as string;
  expect(system).toContain("Write the answer in English.");
  expect(asked[0].messages[1].content).toContain(before.split("\n")[0]);
  await page.waitForTimeout(700);
  await page.screenshot({ path: info.outputPath("hint.png") });

  // The card is what is under the pointer, over the editor.
  const box = (await card.boundingBox())!;
  const top = await page.evaluate(
    ([x, y]) =>
      document.elementFromPoint(x, y)?.closest(".cwb-hintpop") !== null,
    [box.x + box.width / 2, box.y + box.height / 2],
  );
  expect(top, "the popover is on top").toBe(true);

  // A click on the card itself closes it too: anywhere means anywhere.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(pop).toHaveCount(0);
  expect(await editorText(page), "the code is untouched").toBe(before);

  // ESC closes it and does not leave the screen.
  await clickButton(page, "hint");
  await expect(card).toHaveAttribute("data-state", "done");
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  expect(await sceneNow(page)).toBe("playground");

  // -- CODE mode, with the agent's panel open beside it: the same button,
  // and the popover is over the panel too.
  await clickButton(page, "code");
  await expect.poll(async () => ids(page)).toContain("unfocus");
  await clickButton(page, "agent");
  await expect.poll(async () => ids(page)).toContain("send");
  await clickButton(page, "hint");
  await expect(card).toHaveAttribute("data-state", "done");
  await page.waitForTimeout(700);
  await page.screenshot({ path: info.outputPath("hint-code.png") });
  await page.mouse.click(8, 8);
  await expect(pop).toHaveCount(0);
  expect(await ids(page), "the panel is still open").toContain("send");
  // CODE shows more of the file than the bench did, so the lines on screen
  // are compared as far as both go — and UNDO, which lights the moment the
  // buffer has a change in it, is still dim.
  const after = await editorText(page);
  const n = Math.min(after.length, before.length);
  expect(after.slice(0, n), "the code is untouched").toBe(before.slice(0, n));
  const undo = await page.evaluate(
    () => window.__cwbCapture!.buttons().find((b) => b.id === "undo")?.dim,
  );
  expect(undo, "nothing to undo: the buffer was never edited").toBe(true);
  await clickButton(page, "close");
  await page.screenshot({ path: info.outputPath("code-bar.png") });

  // -- another language: the same ask names it.
  await page.evaluate(() => localStorage.setItem("cwbhacker.locale", "ko"));
  await page.reload();
  // A reload comes back signed in or not, depending on the build; either way
  // the road to the pad is the same from wherever it lands.
  await expect
    .poll(async () => sceneNow(page), { timeout: 30_000 })
    .toMatch(/^(login|lands|playground)$/);
  if ((await sceneNow(page)) === "login") await login(page, freshAccount());
  if ((await sceneNow(page)) === "lands") await clickButton(page, "playground");
  await atPlayground(page);
  await page.evaluate(() =>
    localStorage.setItem("cwbhacker.ai.key.openai", "sk-stub"),
  );
  await clickButton(page, "hint");
  await expect(card).toHaveAttribute("data-state", "done");
  expect(asked[asked.length - 1].messages[0].content).toContain(
    "Write the whole answer in Korean",
  );
  await expect(page.locator(".cwb-hintpop-title")).toHaveText("힌트");
  await page.waitForTimeout(700);
  await page.screenshot({ path: info.outputPath("hint-ko.png") });
});
