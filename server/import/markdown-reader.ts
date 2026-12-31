import { Worker } from 'node:worker_threads';
import { config } from '../config.ts';
import { HttpError } from '../http.ts';

/** A piece of Markdown, with only what an import needs of it. */
export type MarkdownNode = {
  type: string; value?: string; children?: MarkdownNode[]; url?: string; alt?: string; lang?: string; identifier?: string;
  depth?: number; start?: number; ordered?: boolean; checked?: boolean; align?: ('left' | 'right' | 'center' | null)[];
};

/** Marks an equation between words. A character that no text has. */
export const MATH = '\ue000';

/** Reads Markdown without holding up the server. Text that takes too long, or too much memory, gives null. */
export class MarkdownReader {
  private worker: Worker | null = null;
  private done: (value: MarkdownNode[] | null | undefined) => void = () => {};
  private left: number;
  private each: number;

  constructor({ each = 20_000, total = 15 * 60_000 } = {}) {
    this.each = each;
    this.left = total;
  }

  async read(source: string): Promise<MarkdownNode[] | null> {
    // Someone else may be waiting to import.
    if (this.left <= 0) throw new HttpError(400, 'These files take too long to read. Import fewer of them at a time.');
    // A copy of the demo may not start threads, because those would not have its limits. It has one visitor, and is ended when it hangs.
    if (config.demo) {
      const { readMarkdown } = await import('./markdown-worker.ts');
      try { return readMarkdown(source); } catch { return null; }
    }
    const worker = this.worker ??= this.start();
    const started = performance.now();
    const found = await new Promise<MarkdownNode[] | null | undefined>((resolve) => {
      const timer = setTimeout(resolve, this.each, undefined);
      this.done = (value) => { clearTimeout(timer); resolve(value); };
      worker.postMessage(source);
    });
    this.left -= performance.now() - started;
    if (found === undefined) await this.close();
    return found ?? null;
  }

  private start(): Worker {
    const worker = new Worker(new URL('./markdown-worker.ts', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 768, stackSizeMb: 4 } });
    const done = (value: MarkdownNode[] | null | undefined) => { if (this.worker === worker) this.done(value); };
    worker.on('message', done);
    worker.on('error', () => done(undefined));
    worker.on('exit', () => done(undefined));
    return worker;
  }

  async close(): Promise<void> {
    const { worker } = this;
    this.worker = null;
    await worker?.terminate();
  }
}
