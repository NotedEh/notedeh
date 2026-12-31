import { config } from '../config.ts';
import { HttpError } from '../http.ts';

export const OFF = 'This is switched off in the demo.';

/** Called right before anything leaves this server. In a demo, what leads here is off already (mode.ts), so this is for a way that was overlooked. */
export function stayInside(): void {
  if (config.demo) throw new HttpError(403, 'This is switched off in the demo.');
}
