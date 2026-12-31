import { ExternalNote } from './external.tsx';
import type { PageSummary, Space } from './api.ts';
import { childrenOf, findPage, movePage, titleOf, type Place } from './pages.ts';
import { Confirm, notify } from './ui.tsx';
import { mayFill, personalSpace } from './vault/vault.ts';
import { language, t } from './i18n.ts';

/** In the order of the sidebar. */
export const SPACES: Record<Space, string> = { workspace: t('Workspace'), work: t('My work'), personal: t('Personal') };
/** `vault` is for a Personal space other than the first. */
export type Area = { space: Space; vault?: string };
export const areaAt = (place: Place): Area => (place.parentId === null ? place : findPage(place.parentId) ?? { space: 'workspace' });
export const sameArea = (a: Area, b: Area) => a.space === b.space && a.vault === b.vault;
export const nameOfArea = ({ space, vault }: Area) => (space === 'personal' && personalSpace(vault)?.name) || SPACES[space];
/** What belongs to the workspace never moves to Personal. Between two Personal spaces, both have to be open to encrypt it anew, and Personal must not be ending. */
export const maySwitch = (page: PageSummary, to: Area) => to.space !== 'personal' || sameArea(page, to) || (page.sealed === true && mayFill(to.vault));

/** Shown on a page from Personal for as long as nobody shared it. */
export const landedLabel = ({ by, at }: NonNullable<PageSummary['landed']>) => t('Moved from Personal by {by}, {day}', { by: by ?? t('someone'), day: new Date(at).toLocaleDateString(language(), { month: 'short', day: 'numeric' }) });

/** Asks before a page moves to another space, because that changes who can read it. */
export function MoveDialog({ page, place, before = null, onClose }: { page: PageSummary; place: Place; before?: string | null; onClose: () => void }) {
  /** It is not shared by moving it, and lands at the top level wherever it was dropped. */
  const lands = page.space === 'personal' && areaAt(place).space === 'workspace';
  const inside = page.kind === 'database' || childrenOf({ parentId: page.id }).length > 0;
  const what = inside ? t('this page and the pages inside it') : t('this page');
  const area = areaAt(place);
  const name = area.space === 'workspace' ? t('the workspace') : nameOfArea(area);
  const target = place.parentId === null ? undefined : findPage(place.parentId);
  const lost = page.space === 'workspace' ? ` ${t('Everyone else loses access, admins included.')}` : '';
  const final = page.space === 'personal' ? ` ${t('It then belongs to the workspace, and cannot move back to Personal.')}` : '';
  // An encrypted page leaves its history behind, so that something deleted long ago does not come along.
  const versions = page.sealed ? t('It is no longer encrypted then. Older versions are deleted.') : t('That includes older versions in the history.');
  return (
    <Confirm title={t('Move “{title}” to {name}?', { title: titleOf(page), name })} action={t('Move')} danger={false} onClose={onClose}
      onConfirm={async () => { await movePage(page.id, place, before); notify(lands ? t('Moved to the workspace. Only you and admins can open it.') : t('Moved to {name}', { name })); }}>
      {lands && <>
        <span className="para">{t('Only you and admins will be able to open {what}, until you or an admin shares it. Admins can read it right away, and are told that you moved it.', { what })}</span>
        {target && <span className="para">{t('It goes to the top level, not into “{title}”. You can move it there afterwards.', { title: titleOf(target) })}</span>}
        <span className="para">{page.sealed ? t('It is no longer encrypted then. Older versions are deleted.') : t('Older versions in the history come along.')}{final}</span>
      </>}
      {area.space === 'workspace' && !lands && <>{target ? t('Everyone who can open “{title}” will be able to open {what}.', { title: titleOf(target), what }) : t('Everyone in the workspace will be able to open {what}.', { what })} {versions}</>}
      {area.space === 'work' && <>{t('Only you will be able to open {what}.', { what })}{lost} {t('If your account is turned off, an admin can take over what is in My work.')} {versions}{final}</>}
      {area.space === 'personal' && t('Nobody else can open {what}, as before. From then on, it takes the passphrase of {name} to read it.', { what, name })}
      <ExternalNote parentId={place.parentId} />
    </Confirm>
  );
}
