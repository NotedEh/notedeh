// What people may do in the workspace, apart from what is on single pages (server/access.ts). The server and the matrix both use this.
import { say } from './i18n.ts';

/** Everyone is in one of these. A super admin may do everything, always. Externals are people from outside the team: they only open what is shared with them. */
export type Role = 'super' | 'admin' | 'member' | 'external';
/** Those whose permissions can be changed. */
export type OpenRole = Exclude<Role, 'super'>;
export const OPEN_ROLES: OpenRole[] = ['admin', 'member', 'external'];
export const isOpenRole = (value: unknown): value is OpenRole => OPEN_ROLES.some((role) => role === value);
export const ROLES: Record<Role, { one: string; many: string }> = {
  super: { one: say('Super Admin'), many: say('Super Admins') }, admin: { one: say('Admin'), many: say('Admins') }, member: { one: say('Member'), many: say('Members') }, external: { one: say('External'), many: say('Externals') },
};

type About = {
  label: string; hint?: string;
  /** Who has it as long as nobody changes that. */
  from: Role[];
  /** Has no effect for members. With these, someone could read closed pages, get into other accounts or disturb the workspace. */
  admins?: true;
  /** People from outside can have it too. */
  outside?: true;
  /** Cannot be handed out. */
  fixed?: true;
};
const about = <K extends string>(permissions: Record<K, About>) => permissions;

export const PERMISSIONS = about({
  'pages.top': { label: say('Make pages at the top level of the workspace'), hint: say('Without it, people make pages inside other pages.'), from: ['admin', 'member'] },
  'pages.share': { label: say('Choose who can open a page they made'), hint: say('For admins: any page in the workspace.'), from: ['admin', 'member'] },
  'pages.trash': { label: say('Delete workspace pages'), hint: say('To the trash and from there. Only pages that they can edit.'), from: ['admin', 'member'], outside: true },
  comments: { label: say('Write comments on workspace pages'), from: ['admin', 'member', 'external'], outside: true },
  offline: { label: say('Keep copies of pages on their device, to work offline'), hint: say('Pages they opened lately and pages they mark. The copies go away when they log out.'), from: ['admin', 'member'], outside: true },
  import: { label: say('Import into the workspace'), from: ['admin'] },
  export: { label: say('Export pages from the workspace and My work'), hint: say('Only pages that they can open.'), from: ['admin'], outside: true },

  'people.outside': { label: say('Work with people from outside'), hint: say('Invite them for a limited time, and share pages with them.'), from: ['admin'] },
  'links.make': { label: say('Make links for people outside'), hint: say('For pages where they choose who can open them.'), from: ['admin'] },
  'links.all': { label: say('See all links for people outside, and turn them off'), from: ['admin'], admins: true },

  'people.invite': { label: say('Invite members'), from: ['admin'] },
  'people.manage': { label: say('Manage accounts'), hint: say('Reset passwords, turn accounts on and off, take over work pages, and make someone an admin.'), from: ['admin'], admins: true },
  groups: { label: say('Make and change groups'), from: ['admin'], admins: true },
  activity: { label: say('See what everyone did'), from: ['admin'], admins: true },
  'personal.access': { label: say('Answer people who want to read a closed Personal space'), from: ['admin'], admins: true },

  look: { label: say('Color and logo'), from: ['admin'], admins: true },
  system: { label: say('See versions, disk space and the last backup'), from: ['admin'], admins: true },
  'settings.general': { label: say('Name and address of the workspace'), from: [], admins: true },
  'settings.sign-in': { label: say('Sign-in with Google'), from: [], admins: true },
  'settings.notifications': { label: say('Email, Slack and Discord'), from: [], admins: true },
  'settings.personal': { label: say('Limits of Personal spaces, and turning them off'), from: [], admins: true },
  'settings.files': { label: say('Upload limits and link previews'), from: [], admins: true },
  'settings.backups': { label: say('When backups are made, and how long activity is kept'), from: [], admins: true },
  permissions: { label: say('Change permissions'), from: [], admins: true, fixed: true },
});
export type Permission = keyof typeof PERMISSIONS;
export const ALL = Object.keys(PERMISSIONS) as Permission[];
export const isPermission = (value: unknown): value is Permission => typeof value === 'string' && Object.hasOwn(PERMISSIONS, value);

export const SECTIONS: { title: string; permissions: Permission[] }[] = [
  { title: say('Pages'), permissions: ['pages.top', 'pages.share', 'pages.trash', 'comments', 'offline', 'import', 'export'] },
  { title: say('People outside'), permissions: ['people.outside', 'links.make', 'links.all'] },
  { title: say('People'), permissions: ['people.invite', 'people.manage', 'groups', 'activity', 'personal.access'] },
  { title: say('Workspace'), permissions: ['look', 'system', 'settings.general', 'settings.sign-in', 'settings.notifications', 'settings.personal', 'settings.files', 'settings.backups', 'permissions'] },
];
export const SETTINGS = ALL.filter((permission) => permission.startsWith('settings.'));

/** What a group says about a permission. `none` says nothing, so that other groups decide. */
export const CHOICES = ['allow', 'none', 'block'] as const;
export type Choice = (typeof CHOICES)[number];
export const isChoice = (value: unknown): value is Choice => CHOICES.some((choice) => choice === value);
export type Choices = Partial<Record<Permission, Choice>>;

/** What a role says about a permission: what someone chose, or how it is from the start. */
export const roleChoice = (role: OpenRole, permission: Permission, changed: Choices): Choice => changed[permission] ?? (PERMISSIONS[permission].from.includes(role) ? 'allow' : 'none');

/** Whether a role or group can be allowed this at all. */
export const canAllow = (who: OpenRole | 'group', permission: Permission): boolean => !PERMISSIONS[permission].fixed && !(who === 'member' && PERMISSIONS[permission].admins) && !(who === 'external' && !PERMISSIONS[permission].outside);

/** The names of who allows and who blocks something. */
export type Reason = { may: boolean; allowedBy: string[]; blockedBy: string[] };

/** What someone may do, out of what their role says and every group they are in, also through another group. One "block" beats every "allow". */
export function decide(role: Role, changed: Choices, groups: { name: string; choices: Choices }[], permission: Permission): Reason {
  if (role === 'super') return { may: true, allowedBy: [ROLES.super.many], blockedBy: [] };
  const said = [{ name: ROLES[role].many, choice: roleChoice(role, permission, changed) }, ...groups.map(({ name, choices }) => ({ name, choice: choices[permission] ?? 'none' }))];
  const by = (choice: Choice) => said.filter((one) => one.choice === choice).map((one) => one.name);
  const [allowedBy, blockedBy] = [by('allow'), by('block')];
  return { may: canAllow(role, permission) && allowedBy.length > 0 && blockedBy.length === 0, allowedBy, blockedBy };
}

/** A group with everything that it is inside of, or, turned around, everything inside of it. Stops where it has been. */
export function reach(start: string[], next: (id: string) => string[]): Set<string> {
  const found = new Set(start);
  for (const id of found) for (const other of next(id)) found.add(other);
  return found;
}
