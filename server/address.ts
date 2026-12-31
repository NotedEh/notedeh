import { config } from './config.ts';

/** Where people reach NotedEh. Admins can change it while NotedEh runs, so read it each time. Over https, cookies are only sent encrypted. */
export const address = {
  url: config.publicUrl,
  get secure(): boolean { return this.url.startsWith('https:'); },
};
