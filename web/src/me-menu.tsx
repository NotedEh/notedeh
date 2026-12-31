import { useState } from 'react';
import { api, type User } from './api.ts';
import { AccountIcon, ActivityIcon, BesideIcon, calloutIcons, SignOutIcon, ThemeIcon } from './icons.tsx';
import { colorOf } from './live.ts';
import { forget, isOnline, unsent, useOffline } from './offline/offline.ts';
import { mayI } from './pages.ts';
import { linkTo } from './router.ts';
import { Confirm, notify, notifyError, Popover, toggleTheme, useTheme } from './ui.tsx';
import { settle, signedOut } from './vault/vault.ts';
import { rich, t } from './i18n.ts';

/** What is about you, at the top right of every screen. What is about the workspace is in the sidebar. */
export function MeMenu({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const theme = useTheme();
  const face = <span className="avatar" style={{ background: colorOf(user.id) }}>{user.name[0]}</span>;
  const offline = useOffline();
  const [asking, setAsking] = useState(false);
  // What was written last is saved first.
  const signOut = () => settle().then(() => api('POST', '/api/logout')).then(async () => { await forget({ all: true }); signedOut(); onSignOut(); }).catch(notifyError);
  return (
    <div className="me">
      <Popover label={t('Your profile and account')} placement="bottom-end" trigger={<button type="button" aria-label={t('{name}: profile and account', { name: user.name })} title={t('Profile and account')}>{face}</button>}>
        {(close) => (
          <div className="menu" onClick={(event) => { if ((event.target as Element).closest('a')) close(); }}>
            <p className="hint"><strong>{user.name}</strong><br />{user.email}</p>
            <a {...linkTo(`/person/${user.id}`)}>{face} {t('My profile')}</a>
            <a {...linkTo('/settings')}><AccountIcon /> {t('My account')}</a>
            {!mayI('activity') && <a {...linkTo('/activity')}><ActivityIcon /> {t('My activity')}</a>}
            {offline.reviews.length > 0 && <a {...linkTo('/review')}><BesideIcon /> {rich('Changes to look at <small>{reviews}</small>', { reviews: offline.reviews.length, small: (text) => <small>{text}</small> })}</a>}
            <hr />
            <button type="button" onClick={toggleTheme}><ThemeIcon /> {theme === 'dark' ? t('Switch to light') : t('Switch to dark')}</button>
            <a {...linkTo('/about')}><calloutIcons.info /> {t('About NotedEh')}</a>
            <hr />
            <button type="button" onClick={() => { close(); if (offline.on && !isOnline()) notify(t('Logging out needs a connection.')); else if (unsent(offline) > 0) setAsking(true); else void signOut(); }}><SignOutIcon /> {t('Log out')}</button>
          </div>
        )}
      </Popover>
      {asking && (
        <Confirm title={t('Log out and lose what was not sent?')} action={t('Log out')} onClose={() => setAsking(false)} onConfirm={signOut}>
          {t('Something that you wrote offline has not reached NotedEh yet. Logging out takes everything off this device, that included. Wait a moment, and it is sent by itself.')}
        </Confirm>
      )}
    </div>
  );
}
