/**
 * The HINT popover: what the coder said, over the editor, until you touch it.
 *
 * DOM, on the overlay, for the reason `ui/popups.ts` gives: the editor is a
 * DOM element on top of the game canvas, so anything read *over* it has to be
 * DOM too. It is a veil across the whole screen with one card on it. The veil
 * is what makes "click anywhere and it goes" true — it is the only thing
 * under the pointer while it is up, so the press that closes the hint cannot
 * also land on RUN.
 *
 * Three states, one card: `thinking` (the three pixels bounce while the
 * model reads), `stream` (the words arrive with a block caret after them)
 * and `done` / `fail`. The motion is the game's own vocabulary, in
 * `style.css` under `.cwb-hintpop`: it flies out of the button that was
 * pressed and switches on like a tube, a beam sweeps it once, the border
 * breathes while the answer is live, and it switches off to a line and a dot
 * when dismissed. The particles are not here — they are the screen's
 * (`CodeFx`), and the screen plays them at the points this hands back.
 *
 * Text only ever goes in as `textContent`. The answer is a model's, and a
 * model's answer is not markup.
 */
import type { Layout } from "../engine/layout";

/** Presses this soon after opening are the press that opened it. */
const GUARD_MS = 260;
/** How long the switch-off runs before the element goes (`cwb-hint-off`). */
const OFF_MS = 240;

export interface HintLabels {
  title: string;
  /** Under the title: who is answering. */
  by: string;
  thinking: string;
  close: string;
}

export class HintPop {
  private readonly veil = document.createElement("div");
  private readonly card = document.createElement("div");
  private readonly body = document.createElement("div");
  private readonly foot = document.createElement("div");
  private readonly openedAt = performance.now();
  private gone = false;
  private readonly onKey = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    // Before the editor and the app: ESC here closes the hint, and only that.
    ev.preventDefault();
    ev.stopImmediatePropagation();
    this.close();
  };

  /**
   * @param from where the press was, in virtual coordinates: the card flies
   *   out of it. Null opens it in place.
   * @param onClose called once, when it is dismissed or destroyed, with the
   *   card's centre in virtual coordinates (for a burst), or null.
   */
  constructor(
    host: HTMLElement,
    private readonly layout: Layout,
    labels: HintLabels,
    from: readonly [number, number] | null,
    private readonly onClose: (at: [number, number] | null) => void,
  ) {
    this.veil.className = "cwb-hintpop";
    this.veil.setAttribute("role", "dialog");
    this.veil.setAttribute("aria-label", labels.title);
    this.card.className = "cwb-hintpop-card";

    const head = document.createElement("div");
    head.className = "cwb-hintpop-head";
    const title = document.createElement("span");
    title.className = "cwb-hintpop-title";
    title.textContent = labels.title;
    const by = document.createElement("span");
    by.className = "cwb-hintpop-by";
    by.textContent = labels.by;
    head.append(title, by);

    this.body.className = "cwb-hintpop-body";
    this.body.setAttribute("aria-live", "polite");
    this.foot.className = "cwb-hintpop-foot";
    this.foot.textContent = labels.close;

    const beam = document.createElement("div");
    beam.className = "cwb-hintpop-beam";
    beam.setAttribute("aria-hidden", "true");

    this.card.append(head, this.body, this.foot, beam);
    this.veil.appendChild(this.card);
    this.thinking(labels.thinking);
    host.appendChild(this.veil);

    // Fly out of the button: the offset from where the card rests to where
    // the press was, read after layout and handed to the keyframes.
    if (from) {
      const [cx, cy] = layout.toClient(from[0], from[1]);
      const r = this.card.getBoundingClientRect();
      this.card.style.setProperty("--cwb-from-x", `${Math.round(cx - (r.left + r.width / 2))}px`);
      this.card.style.setProperty("--cwb-from-y", `${Math.round(cy - (r.top + r.height / 2))}px`);
    }
    this.card.classList.add("cwb-in");

    // `click`, not `pointerdown`: a finger dragging a long hint up the card
    // is a scroll and makes no click; a tap does.
    this.veil.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (performance.now() - this.openedAt < GUARD_MS) return;
      this.close();
    });
    addEventListener("keydown", this.onKey, true);
  }

  get open(): boolean {
    return !this.gone;
  }

  /** The card's centre, in virtual coordinates. */
  centre(): [number, number] | null {
    const r = this.card.getBoundingClientRect();
    if (r.width === 0) return null;
    return this.layout.toVirtual(r.left + r.width / 2, r.top + r.height / 2);
  }

  private state(name: "thinking" | "stream" | "done" | "fail"): void {
    this.card.dataset.state = name;
  }

  private thinking(label: string): void {
    this.state("thinking");
    const wait = document.createElement("div");
    wait.className = "cwb-hintpop-wait";
    for (let i = 0; i < 3; i++) wait.appendChild(document.createElement("i"));
    const text = document.createElement("span");
    text.textContent = label;
    wait.appendChild(text);
    this.body.replaceChildren(wait);
  }

  /**
   * The words, with `backticked` runs set as code. An odd backtick — the
   * answer is still arriving and the closing one has not — leaves the tail
   * as code, which is what it is about to be.
   */
  private write(text: string, live: boolean): void {
    const nodes: Node[] = [];
    text.split("`").forEach((piece, i) => {
      if (!piece) return;
      if (i % 2 === 1) {
        const code = document.createElement("code");
        code.textContent = piece;
        nodes.push(code);
      } else nodes.push(document.createTextNode(piece));
    });
    if (live) {
      const caret = document.createElement("span");
      caret.className = "cwb-hintpop-caret";
      caret.setAttribute("aria-hidden", "true");
      nodes.push(caret);
    }
    // Reading the top while the bottom grows: only follow the tail if the
    // reader was already at it.
    const b = this.body;
    const atTail = b.scrollHeight - b.scrollTop - b.clientHeight < 24;
    b.replaceChildren(...nodes);
    if (live && atTail) b.scrollTop = b.scrollHeight;
  }

  /** The answer so far. */
  stream(soFar: string): void {
    if (this.gone || !soFar.trim()) return;
    this.state("stream");
    this.write(soFar.trimStart(), true);
  }

  /** The whole answer. */
  done(text: string): void {
    if (this.gone) return;
    this.state("done");
    this.write(text, false);
    this.body.scrollTop = 0;
  }

  /** It could not be answered, and why. */
  fail(why: string): void {
    if (this.gone) return;
    this.state("fail");
    this.body.replaceChildren(document.createTextNode(why));
  }

  /** Dismissed: switch off like a tube, then go. */
  close(): void {
    if (this.gone) return;
    const at = this.centre();
    this.finish();
    this.veil.classList.add("cwb-out");
    const el = this.veil;
    setTimeout(() => el.remove(), OFF_MS);
    this.onClose(at);
  }

  /** Gone now, no animation: the screen is leaving or the pad changed. */
  destroy(): void {
    if (this.gone) return;
    this.finish();
    this.veil.remove();
    this.onClose(null);
  }

  private finish(): void {
    this.gone = true;
    removeEventListener("keydown", this.onKey, true);
  }
}
