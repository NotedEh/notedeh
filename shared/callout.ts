// Text that stands out: something to know, to watch out for, or not to miss.
import { say } from './i18n.ts';

export const CALLOUTS = {
  info: { name: say('Info'), about: say('Something good to know'), markdown: 'NOTE' },
  warning: { name: say('Warning'), about: say('Something to watch out for'), markdown: 'WARNING' },
  important: { name: say('Important'), about: say('Something nobody should miss'), markdown: 'IMPORTANT' },
} as const;
export type CalloutKind = keyof typeof CALLOUTS;

/** There used to be one kind, with an emoji that people picked. These say which kind was meant. The light bulb was the standard one. */
const MEANT: Record<string, CalloutKind> = {
  '💡': 'info', 'ℹ': 'info', '📌': 'info', '📝': 'info',
  '⚠': 'warning', '🚧': 'warning', '🔔': 'warning',
  '❗': 'important', '❕': 'important', '‼': 'important', '🚨': 'important', '🛑': 'important', '⛔': 'important', '🚫': 'important', '📢': 'important', '📣': 'important',
};

/** How a callout looks: its kind, and an emoji where someone had picked one that says something else. */
export function calloutLook(props: Record<string, unknown> | undefined): { kind: CalloutKind; emoji: string } {
  const icon = typeof props?.icon === 'string' ? props.icon : '';
  // The same emoji comes with and without the character that asks for its colored form.
  const meant = MEANT[icon.replaceAll('\ufe0f', '')];
  if (meant) return { kind: meant, emoji: '' };
  const kind = typeof props?.kind === 'string' && Object.hasOwn(CALLOUTS, props.kind) ? props.kind as CalloutKind : 'info';
  return { kind, emoji: icon };
}
