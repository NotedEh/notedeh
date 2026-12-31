// Saving usually takes less time than reading a word about it, so the page only mentions it when it takes long.

const SLOW_MS = 3000;
const SETTLED_MS = 1000;

/** Tells when changes wait for long without the server taking any, and when all of it has arrived after that. */
export class Slow {
  private tell: (slow: boolean) => void;
  private slow = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(tell: (slow: boolean) => void) { this.tell = tell; }

  /** `heard`: the server took something just now. While someone types on, there is always more on its way. */
  note(saved: boolean, heard = false): void {
    if (this.slow ? !saved : saved || heard) this.end();
    if (this.slow === saved) this.timer ??= setTimeout(() => { this.timer = undefined; this.slow = !this.slow; this.tell(this.slow); }, this.slow ? SETTLED_MS : SLOW_MS);
  }

  end(): void { clearTimeout(this.timer); this.timer = undefined; }
}
