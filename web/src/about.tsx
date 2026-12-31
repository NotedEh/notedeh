import { Fragment, useEffect, useState } from 'react';
import type { Projects } from '../../scripts/licenses.ts';
import { api } from './api.ts';
import { LogoName } from './logo.tsx';
import { linkTo } from './router.ts';
import { formatDate } from './trash.tsx';
import { notifyError } from './ui.tsx';
import { VERSION } from './version.ts';
import { language, rich, t } from './i18n.ts';

type SystemInfo = { version: string; startedAt: string; node: string; postgres: string; platform: string; memoryBytes: number; databaseBytes: number; files: number; fileBytes: number; freeBytes: number | null; people: number; limited: boolean };
const tenths = (amount: number) => Math.round(amount * 10) / 10;
const sizeOf = (bytes: number) => (bytes >= 1e9 ? t('{size} GB', { size: tenths(bytes / 1e9) }) : bytes >= 1e5 ? t('{size} MB', { size: tenths(bytes / 1e6) }) : t('{bytes} KB', { bytes: Math.ceil(bytes / 1e3) }));

/** For those who look after the server. */
function System() {
  const [info, setInfo] = useState<SystemInfo | null>(null);
  useEffect(() => { api<SystemInfo>('GET', '/api/system').then(setInfo, notifyError); }, []);
  if (!info) return null;
  const rows: [string, string][] = [
    ['NotedEh', info.version], [t('Running since'), formatDate(info.startedAt)], ['Node.js', info.node], ['PostgreSQL', info.postgres.split(' ')[0]], [t('System'), info.platform], [t('Memory in use'), sizeOf(info.memoryBytes)],
    [t('Database'), sizeOf(info.databaseBytes)], [t('Rights in the database'), info.limited ? t('Only what NotedEh needs') : t('Everything, also what NotedEh does not need')], [t('Uploaded files'), `${info.files.toLocaleString(language())} (${sizeOf(info.fileBytes)})`], ...(info.freeBytes === null ? [] : [[t('Free space for files'), sizeOf(info.freeBytes)] as [string, string]]), [t('Active accounts'), info.people.toLocaleString(language())],
  ];
  return (
    <>
      <h2>{t('This installation')}</h2>
      <p className="hint">{t('Only people with the permission for it see this part.')}</p>
      <dl className="page-details system">{rows.map(([name, value]) => <Fragment key={name}><dt>{name}</dt><dd>{value}</dd></Fragment>)}</dl>
    </>
  );
}

/** What NotedEh is, and whose work is in it. Everyone who opens the app gets a copy of that work, so this page does not need an account. */
export function About({ back = false, system = false }: { back?: boolean; system?: boolean }) {
  const [list, setList] = useState<Projects | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch('/projects.json').then((response) => response.json()).then(setList, () => setFailed(true));
  }, []);
  return (
    <main className="panel about">
      <LogoName />
      <h1>{t('About NotedEh')}</h1>
      <p>{t('Version {version}', { version: VERSION })}</p>
      {system && <System />}
      <p>{t('NotedEh is an independent project. It is not affiliated with, endorsed by or sponsored by Notion Labs, Inc. or Google LLC. Notion is a trademark of Notion Labs, Inc., and Google is a trademark of Google LLC. Their names are only used to say what NotedEh can import from and sign in with.')}</p>
      <p>
        {rich('Copyright © 2025–2026 <b>StartupIT</b>. It is free software under the <a>GNU Affero General Public License, version 3</a>, and comes without any warranty. The name and the logo are not part of that license.', {
          b: (text) => <a href="https://www.startupit.ca" target="_blank" rel="noopener noreferrer">{text}</a>,
          a: (text) => <a href="/licenses.txt" target="_blank">{text}</a>,
        })}
        {list && <> {rich('It is made from this <a>source code</a>.', { a: (text) => <a href={list.ours.url} target="_blank" rel="noreferrer">{text}</a> })}</>}</p>
      <h2>{t('Made with')}</h2>
      <p>{t('NotedEh contains the work of these projects, as they published it. Thank you to everyone who made them.')}</p>
      {failed && <p className="hint">{t('The list could not be loaded. It is made when the app is built.')}</p>}
      <ul>
        {list?.others.map(({ name, license, url }) => <li key={url}><a href={url} target="_blank" rel="noreferrer">{name}</a> <small>{license}</small></li>)}
      </ul>
      <p className="hint"><a href="/licenses.txt" target="_blank">{t('Full license texts')}</a></p>
      {back && <p><a className="button" {...linkTo('/')}>{t('Back to sign in')}</a></p>}
    </main>
  );
}
