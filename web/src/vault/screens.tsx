import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { linkTo, navigate } from '../router.ts';
import { Dialog, notify, notifyError } from '../ui.tsx';
import { makeWords, unknownWord, type Opened } from './crypto.ts';
import { askToRead, canEncrypt, countPlain, deleteSpace, encryptPlain, leaveSpace, lock, openedBy, renameSpace, replaceKey, setUp, unlock, useVault, type PersonalSpace } from './vault.ts';
import { language, rich, t, tn } from '../i18n.ts';

const MIN_PASSPHRASE = 12;
export const dayAndTime = (at: string) => new Date(at).toLocaleString(language(), { dateStyle: 'long', timeStyle: 'short' });
const dayOf = (at: string) => new Date(at).toLocaleDateString(language(), { day: 'numeric', month: 'long', ...(new Date(at).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }) });

/** A form that does one thing at a time, and says what went wrong. */
function Ask({ action, danger = false, onSubmit, children }: { action: string; danger?: boolean; onSubmit: (values: Record<string, string>) => Promise<string | void>; children: ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    onSubmit(Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>).then((problem) => setError(problem ?? ''), (problem: Error) => setError(problem.message)).finally(() => setBusy(false));
  };
  return (
    <form className="vault-form" onSubmit={submit}>
      {children}
      {error && <p className="error" role="alert">{error}</p>}
      <button className={`button ${danger ? 'danger' : 'primary'}`} disabled={busy}>{busy ? t('One moment…') : action}</button>
    </form>
  );
}

const NewPassphrase = () => (
  <>
    <label><span>{t('Passphrase, at least {min_passphrase} characters', { min_passphrase: MIN_PASSPHRASE })}</span><input name="passphrase" type="password" required minLength={MIN_PASSPHRASE} maxLength={256} autoComplete="new-password" autoFocus /></label>
    <label><span>{t('The same again')}</span><input name="again" type="password" required autoComplete="new-password" /></label>
  </>
);
const problemWith = ({ passphrase, again }: Record<string, string>) => (passphrase.trim().length < MIN_PASSPHRASE ? t('Use at least {min_passphrase} characters.', { min_passphrase: MIN_PASSPHRASE }) : passphrase !== again ? t('The two are not the same.') : undefined);

/** Shows the recovery words, then asks for two of them, so that nobody goes on without having them somewhere. */
function SaveWords({ words, name, action, onDone }: { words: string; name: string; action: string; onDone: () => Promise<void> }) {
  const [asking, setAsking] = useState<[number, number] | null>(null);
  const list = words.split(' ');
  if (asking) {
    return (
      <Ask action={action} onSubmit={async (values) => {
        if (asking.some((index) => values[`word${index}`].trim().toLowerCase() !== list[index])) return t('That is not right. Look at what you saved, or go back to see the words again.');
        await onDone();
      }}>
        <p>{t('To check that you have them, type two of your recovery words.')}</p>
        {asking.map((index, order) => <label key={index}><span>{t('Word')} {index + 1}</span><input name={`word${index}`} required autoFocus={order === 0} autoComplete="off" autoCapitalize="off" spellCheck={false} /></label>)}
        <button type="button" className="button" onClick={() => setAsking(null)}>{t('Show the words again')}</button>
      </Ask>
    );
  }
  return (
    <div className="vault-form">
      <p>{t('These are your recovery words. Keep them on paper or in a password manager. They open {name} when you forget the passphrase, and this is the only time you see them.', { name })}</p>
      <ol className="words">{list.map((word, index) => <li key={index}>{word}</li>)}</ol>
      <p>{rich('<b>If you lose both the passphrase and these words, the pages in {name} are gone.</b> No admin can bring them back.', { name, b: (text) => <strong>{text}</strong> })}</p>
      <div className="row">
        <button type="button" className="button" onClick={() => navigator.clipboard.writeText(words).then(() => notify(t('Words copied')), notifyError)}>{t('Copy')}</button>
        <button type="button" className="button primary" onClick={() => { const first = Math.floor(Math.random() * 6); setAsking([first, 6 + Math.floor(Math.random() * 6)]); }}>{t('I saved them')}</button>
      </div>
    </div>
  );
}

/** Encrypts the pages that are not yet. No page may be open for editing meanwhile, so this shows on top of the settings. */
function Encrypting({ onDone }: { onDone: () => void }) {
  const [part, setPart] = useState(0);
  const [error, setError] = useState('');
  const [round, setRound] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    navigate('/settings');
    encryptPlain((next) => { if (current) setPart(next); }).then(() => { if (current) { notify(t('Your Personal pages are encrypted')); onDone(); } }, (problem: Error) => { if (current) setError(problem.message); });
    return () => { current = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [round]);
  if (error) return <div className="vault-form"><p className="error" role="alert">{error}</p><button type="button" className="button primary" onClick={() => setRound(round + 1)}>{t('Try again')}</button></div>;
  return <div role="status"><p>{t('Encrypting your pages. Keep this open until it is done.')}</p><progress value={part || undefined} max={1} /></div>;
}

/** Encrypts the first space, or adds another one, which is encrypted from the start. */
export function SetUpDialog({ space, onClose }: { space?: PersonalSpace; onClose: () => void }) {
  const [asked, setAsked] = useState<{ passphrase: string; name: string } | null>(null);
  const [words] = useState(makeWords);
  const [encrypting, setEncrypting] = useState(false);
  const { spaces } = useVault();
  const plain = space?.plain ?? 0;
  const action = space ? t('Encrypt {name}', { name: space.name }) : t('Add space');
  useEffect(() => { countPlain().catch(notifyError); }, []);
  return (
    <Dialog title={space ? action : t('New Personal space')} onClose={onClose}>
      {encrypting ? <Encrypting onDone={onClose} /> : asked ? (
        <SaveWords words={words} name={asked.name} action={action} onDone={async () => {
          await setUp(asked.passphrase, words, space ? undefined : asked.name);
          if (space && await countPlain() > 0) setEncrypting(true); else { notify(space ? t('{name} is encrypted from now on', { name: space.name }) : t('Added {name}', { name: asked.name })); onClose(); }
        }} />
      ) : (
        <Ask action={t('Continue')} onSubmit={async (values) => {
          const name = space?.name ?? values.name.trim();
          if (!space && spaces.some((other) => other.name.toLowerCase() === name.toLowerCase())) return t('You have a space with that name already.');
          const problem = problemWith(values);
          if (problem) return problem;
          setAsked({ passphrase: values.passphrase, name });
        }}>
          <p>{t('Your browser encrypts what is in {name} before it is sent, so nobody else can read it: no admin, and not whoever runs the server. You need a passphrase for it, next to the one you sign in with.', { name: space?.name ?? t('the space') })}</p>
          {!space && <>
            <p>{t('This space gets a passphrase and recovery words of its own. Those of your other spaces do not open it.')}</p>
            <label><span>{t('Name')}</span><input name="name" required maxLength={60} autoComplete="off" autoFocus /><small>{t('Not encrypted, so that you can tell your spaces apart while they are locked.')}</small></label>
          </>}
          {plain > 0 && <p>{tn(plain, '1 page in {name} is encrypted right away.', '{count} pages in {name} are encrypted right away.', { name: space!.name })} {t('Comments on them become part of the page. Backups made before today still hold them as they are now, until those are replaced.')}</p>}
          <NewPassphrase />
        </Ask>
      )}
    </Dialog>
  );
}

export function UnlockDialog({ space, onClose }: { space: PersonalSpace; onClose: () => void }) {
  const { max } = useVault();
  const [by, setBy] = useState<'passphrase' | 'words'>('passphrase');
  const [opened, setOpened] = useState<Opened | null>(null);
  return (
    <Dialog title={t('Unlock {name}', { name: space.name })} onClose={onClose}>
      {opened ? (
        <Ask action={t('Save passphrase')} onSubmit={async (values) => { const problem = problemWith(values); if (problem) return problem; await replaceKey(space.id, opened, 'passphrase', values.passphrase); notify(t('Passphrase saved')); onClose(); }}>
          <p>{t('{name} is open. Choose a new passphrase for the next time. Your recovery words stay the same.', { name: space.name })}</p>
          <NewPassphrase />
        </Ask>
      ) : by === 'words' ? (
        <Ask key="words" action={t('Unlock')} onSubmit={async ({ words }) => {
          const wrong = unknownWord(words);
          if (wrong) return t('“{wrong}” is not one of the words that NotedEh uses. Check how it is spelled.', { wrong });
          const found = await unlock(space.id, 'words', words);
          if (!found) return t('These are not the right words, or they are in another order.');
          setOpened(found);
        }}>
          <label><span>{t('Your 12 recovery words, in order')}</span><textarea name="words" rows={3} required autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} /></label>
          <button type="button" className="button" onClick={() => setBy('passphrase')}>{t('Use the passphrase')}</button>
          <p className="hint">{t('Without the passphrase and the words, nobody can open it.')} {max > 1 ? t('On your account page you can delete it, or keep it and add another space.') : t('On your account page you can delete it.')}</p>
        </Ask>
      ) : (
        <Ask key="passphrase" action={t('Unlock')} onSubmit={async ({ passphrase }) => { if (!await unlock(space.id, 'passphrase', passphrase)) return t('That passphrase is not right.'); onClose(); }}>
          <p className="hint">{t('{name} stays open in this browser until you lock it or sign out.', { name: space.name })}</p>
          <label><span>{t('Passphrase for {name}', { name: space.name })}</span><input name="passphrase" type="password" required autoFocus autoComplete="current-password" /></label>
          <button type="button" className="button" onClick={() => setBy('words')}>{t('Use my recovery words')}</button>
        </Ask>
      )}
    </Dialog>
  );
}

/** Under the heading of a Personal space in the sidebar: what someone should know or do about its encryption. */
export function PersonalNote({ space }: { space: PersonalSpace }) {
  const { status, plain, name } = space;
  const [open, setOpen] = useState<'setup' | 'unlock' | 'encrypt' | null>(null);
  const safe = canEncrypt();
  const { ends } = useVault();
  if (status === 'closed') return <a className="quiet note" {...linkTo('/settings')}>{t('Move it to My work or delete it')}</a>;
  return (
    <>
      {ends && !ends.off && <a className="quiet note" {...linkTo('/settings')}>{t('Ends on {until}', { until: dayOf(ends.until) })}</a>}
      {space.closed && <p className="hint empty">{t('You can read it until {openUntil}.', { openUntil: dayOf(space.openUntil!) })}</p>}
      {status === 'off' && safe && !ends && <button type="button" className="quiet note" onClick={() => setOpen('setup')}>{t('Not encrypted. Encrypt now')}</button>}
      {status === 'off' && !safe && !ends && <p className="hint empty">{t('Not encrypted. That needs an https:// address.')}</p>}
      {status === 'locked' && safe && <button type="button" className="quiet note" onClick={() => setOpen('unlock')}>{t('Locked. Unlock')}</button>}
      {status === 'locked' && !safe && <p className="hint empty">{t('Encrypted. Open NotedEh over https:// to read it.')}</p>}
      {status === 'open' && plain > 0 && <button type="button" className="quiet note" onClick={() => setOpen('encrypt')}>{tn(plain, '1 page not encrypted yet. Encrypt now', '{count} pages not encrypted yet. Encrypt now')}</button>}
      {open === 'setup' && <SetUpDialog space={space} onClose={() => setOpen(null)} />}
      {open === 'unlock' && <UnlockDialog space={space} onClose={() => setOpen(null)} />}
      {open === 'encrypt' && <Dialog title={t('Encrypt {name}', { name })} onClose={() => setOpen(null)}><Encrypting onDone={() => setOpen(null)} /></Dialog>}
    </>
  );
}

/** On a page that cannot be opened: maybe it is only locked. */
export function LockedHint() {
  const locked = useVault().spaces.filter((space) => space.status === 'locked');
  const [open, setOpen] = useState<string | null>(null);
  const space = locked.find((one) => one.id === open);
  if (locked.length === 0 || !canEncrypt()) return null;
  return (
    <>
      <p>{t('If it is one of your Personal pages, unlock {locked} first.', { locked: locked.length === 1 ? locked[0].name : t('the space that it is in') })}</p>
      {locked.map(({ id, name }) => <button key={id} type="button" className="button primary" onClick={() => setOpen(id)}>{t('Unlock {name}', { name })}</button>)}
      {space && <UnlockDialog space={space} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Changes the passphrase or makes new words. Both ask for the passphrase as it is now. */
function ChangeDialog({ space, what, onClose }: { space: PersonalSpace; what: 'passphrase' | 'words'; onClose: () => void }) {
  const [opened, setOpened] = useState<Opened | null>(null);
  const [words] = useState(makeWords);
  return (
    <Dialog title={what === 'passphrase' ? t('Change the passphrase') : t('New recovery words')} onClose={onClose}>
      {!opened ? (
        <Ask key="now" action={t('Continue')} onSubmit={async ({ now }) => { const found = await openedBy(space.id, now); if (!found) return t('That passphrase is not right.'); setOpened(found); }}>
          <label><span>{t('Your passphrase for {name}', { name: space.name })}</span><input name="now" type="password" required autoFocus autoComplete="current-password" /></label>
        </Ask>
      ) : what === 'words' ? (
        <SaveWords words={words} name={space.name} action={t('Use these words')} onDone={async () => { await replaceKey(space.id, opened, 'words', words); notify(t('The old recovery words no longer work')); onClose(); }} />
      ) : (
        <Ask key="new" action={t('Save passphrase')} onSubmit={async (values) => { const problem = problemWith(values); if (problem) return problem; await replaceKey(space.id, opened, 'passphrase', values.passphrase); notify(t('Passphrase saved')); onClose(); }}><NewPassphrase /></Ask>
      )}
    </Dialog>
  );
}

function RenameDialog({ space, onClose }: { space: PersonalSpace; onClose: () => void }) {
  return (
    <Dialog title={t('Rename {name}', { name: space.name })} onClose={onClose}>
      <Ask action={t('Save name')} onSubmit={async ({ name }) => { await renameSpace(space.id, name); onClose(); }}>
        <label><span>{t('Name')}</span><input name="name" required maxLength={60} defaultValue={space.name} autoFocus autoComplete="off" /></label>
      </Ask>
    </Dialog>
  );
}

function DeleteDialog({ space, hasPassword, onClose }: { space: PersonalSpace; hasPassword: boolean; onClose: () => void }) {
  const { spaces, ends } = useVault();
  const only = spaces.filter((one) => !one.closed).length === 1 && !space.closed && !ends;
  return (
    <Dialog title={t('Delete {name}?', { name: space.name })} onClose={onClose}>
      <Ask danger action={t('Delete {name}', { name: space.name })} onSubmit={async ({ sure, password }) => {
        if (sure.trim().toLowerCase() !== space.name.toLowerCase()) return t('Type “{name}” to go on.', { name: space.name });
        await deleteSpace(space.id, sure.trim(), password ?? '');
        notify(t('Deleted {name}', { name: space.name }));
        onClose();
      }}>
        <p>{rich('Every page and file in it is deleted right away, including its trash and history. <b>Nobody can bring them back</b>, unless whoever runs the server puts back an older backup of everything.', { b: (text) => <strong>{text}</strong> })}</p>
        {(space.status === 'locked' || space.status === 'closed') && <p>{t('You can do this without the passphrase. If you may still find it, keep the space: a locked one does no harm.')}</p>}
        {only && <p>{t('It is your only Personal space, so you get a new, empty one in its place.')}</p>}
        {hasPassword && <label><span>{t('The password you sign in with')}</span><input name="password" type="password" required autoComplete="current-password" /></label>}
        <label><span>{t('Type the name of the space: {name}', { name: space.name })}</span><input name="sure" required autoComplete="off" /></label>
      </Ask>
    </Dialog>
  );
}

/** Moves a whole space to My work. It asks for the passphrase even when the space is open, because it deletes the space in the end. */
function LeaveDialog({ space, onClose }: { space: PersonalSpace; onClose: () => void }) {
  const [by, setBy] = useState<'passphrase' | 'words'>('passphrase');
  const [part, setPart] = useState<number | null>(null);
  return (
    <Dialog title={t('Move everything in {name} to My work?', { name: space.name })} onClose={onClose}>
      <Ask key={by} action={t('Move everything')} onSubmit={async ({ secret }) => {
        const wrong = by === 'words' && unknownWord(secret);
        if (wrong) return t('“{wrong}” is not one of the words that NotedEh uses. Check how it is spelled.', { wrong });
        try {
          if (!await leaveSpace(space.id, by, secret, setPart)) return by === 'words' ? t('These are not the right words, or they are in another order.') : t('That passphrase is not right.');
        } finally { setPart(null); }
        notify(t('Everything from {name} is in My work now', { name: space.name }));
        onClose();
      }}>
        <p>{t('All pages go into a page called “From {name}” in My work. They are no longer encrypted then, and belong to the workspace: an admin can take over what is in My work once your account is turned off.', { name: space.name })}</p>
        <p>{t('The trash and older versions are deleted, and so is this space.')}</p>
        {by === 'words'
          ? <label><span>{t('Your 12 recovery words, in order')}</span><textarea name="secret" rows={3} required autoFocus autoComplete="off" autoCapitalize="off" spellCheck={false} /></label>
          : <label><span>{t('Passphrase for {name}', { name: space.name })}</span><input name="secret" type="password" required autoFocus autoComplete="current-password" /></label>}
        <button type="button" className="button" onClick={() => setBy(by === 'words' ? 'passphrase' : 'words')}>{by === 'words' ? t('Use the passphrase') : t('Use my recovery words')}</button>
        {part !== null && <div role="status"><p>{t('Moving your pages. Keep this open until it is done.')}</p><progress value={part || undefined} max={1} /></div>}
      </Ask>
    </Dialog>
  );
}

function AskDialog({ space, onClose }: { space: PersonalSpace; onClose: () => void }) {
  return (
    <Dialog title={t('Ask to read {name} again', { name: space.name })} onClose={onClose}>
      <Ask action={t('Ask an admin')} onSubmit={async ({ reason }) => { await askToRead(space.id, reason.trim()); notify(t('Admins can see that you asked')); onClose(); }}>
        <p>{t('If an admin agrees, you can read it for some days, with your passphrase. You cannot change or export anything. The admin does not see what is in it, or what it is called.')}</p>
        <label><span>{t('Why you need it')}</span><textarea name="reason" rows={3} maxLength={300} autoFocus /><small>{t('Admins read this. You can leave it empty.')}</small></label>
      </Ask>
    </Dialog>
  );
}

const HIDDEN = 'personal-ending-hidden';
/** Above every page, for people who have something in Personal while an admin is turning it off. Hidden, it is back the next day. */
export function PersonalEnding() {
  const { ends, spaces } = useVault();
  const today = new Date().toDateString();
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN));
  if (!ends || ends.off || hidden === today || !spaces.some((space) => (space.keys ? space.used > 0 : space.plain > 0))) return null;
  return (
    <div className="banner" role="status">
      <p>{rich('Personal is being turned off here on {until}. <a>See what happens with your pages</a>', { until: dayAndTime(ends.until), a: (text) => <a {...linkTo('/settings')}>{text}</a> })}</p>
      <button type="button" className="button" onClick={() => { localStorage.setItem(HIDDEN, today); setHidden(today); }}>{t('Hide for today')}</button>
    </div>
  );
}

type Task = 'setup' | 'leave' | 'ask' | 'unlock' | 'passphrase' | 'words' | 'rename' | 'delete';
const sizeOf = (bytes: number) => { const mb = bytes / 1024 / 1024; return t('{mb} MB', { mb: mb.toLocaleString(language(), { maximumFractionDigits: mb < 10 ? 1 : 0 }) }); };
function SpaceUsed({ used }: { used: number }) {
  const { maxBytes } = useVault();
  if (!Number.isFinite(maxBytes)) return null;
  return (
    <div className="space-used">
      <progress aria-label={t('How full it is')} value={Math.min(used, maxBytes)} max={maxBytes} />
      <span>{t('{used} of {maxBytes} used', { used: sizeOf(used), maxBytes: sizeOf(maxBytes) })}</span>
      {used >= maxBytes && <span className="error">{t('It is full, so it takes no new pages and files. Delete something from the trash for good, or move pages out of it.')}</span>}
    </div>
  );
}

function SpaceSettings({ space, hasPassword }: { space: PersonalSpace; hasPassword: boolean }) {
  const { status, name } = space;
  const [task, setTask] = useState<Task | null>(null);
  const close = () => setTask(null);
  const safe = canEncrypt();
  const { ends } = useVault();
  const button = (what: Task, label: string, look = '') => <button type="button" className={`button ${look}`} onClick={() => setTask(what)}>{label}</button>;
  return (
    <section aria-label={name}>
      <h3>{name}{space.closed && ` (${t('closed')})`}</h3>
      {status === 'off' && <p>{safe ? t('Not encrypted. Whoever runs the server can read these pages.') : t('Not encrypted. Browsers only allow that when NotedEh is opened over https://.')}</p>}
      {ends && !ends.off && status !== 'off' && <p>{t('After {until} you cannot open it anymore, only move everything to My work or delete it.', { until: dayAndTime(ends.until) })}</p>}
      {ends && !ends.off && space.plain > 0 && <p>{tn(space.plain, '1 page in it is not encrypted and will move to your My work on {until}, with older versions and what is in the trash.', '{count} pages in it are not encrypted and will move to your My work on {until}, with older versions and what is in the trash.', { until: dayAndTime(ends.until) })} {t('Delete what should not stay with the workspace.')}</p>}
      {status === 'closed' && <p>{t('An admin turned Personal off, so nobody can read this space anymore.')} {safe ? t('You can move everything in it to My work, which belongs to the workspace, or delete it.') : t('Open NotedEh over https:// to move it to My work, or delete it.')}</p>}
      {status === 'closed' && space.asked && <p>{t('You asked to read it again. An admin decides about that.')}</p>}
      {space.openUntil && <p>{t('An admin allowed you to read it until {openUntil}. You cannot change anything in it.', { openUntil: dayAndTime(space.openUntil) })}</p>}
      {status === 'locked' && <p>{safe ? t('Encrypted, and locked in this browser.') : t('Encrypted. Open NotedEh over https:// to read it.')}</p>}
      {status === 'open' && <p>{t('Encrypted, and open in this browser until you lock it or sign out.')}</p>}
      <SpaceUsed used={space.used} />
      <div className="row">
        {status === 'off' && safe && !ends && button('setup', t('Encrypt {name}', { name }), 'primary')}
        {status === 'locked' && safe && button('unlock', t('Unlock'), 'primary')}
        {status === 'open' && <button type="button" className="button" onClick={() => lock(space.id).then(() => notify(t('{name} is locked', { name })), notifyError)}>{t('Lock now')}</button>}
        {(ends || space.closed) && space.keys && safe && status !== 'loading' && button('leave', t('Move everything to My work'), status === 'closed' ? 'primary' : '')}
        {status === 'closed' && !space.asked && button('ask', t('Ask to read it again'))}
        {status === 'open' && !space.closed && button('passphrase', t('Change passphrase'))}
        {status === 'open' && !space.closed && button('words', t('New recovery words'))}
        {space.keys && !space.closed && button('rename', t('Rename'))}
        {status !== 'loading' && button('delete', t('Delete this space'), 'danger')}
      </div>
      {task === 'setup' && <SetUpDialog space={space} onClose={close} />}
      {task === 'unlock' && <UnlockDialog space={space} onClose={close} />}
      {(task === 'passphrase' || task === 'words') && <ChangeDialog space={space} what={task} onClose={close} />}
      {task === 'leave' && <LeaveDialog space={space} onClose={close} />}
      {task === 'ask' && <AskDialog space={space} onClose={close} />}
      {task === 'rename' && <RenameDialog space={space} onClose={close} />}
      {task === 'delete' && <DeleteDialog space={space} hasPassword={hasPassword} onClose={close} />}
    </section>
  );
}

export function PersonalSettings({ hasPassword }: { hasPassword: boolean }) {
  const { spaces, max, ends } = useVault();
  const [adding, setAdding] = useState(false);
  // An admin may have changed how many there can be.
  useEffect(() => { countPlain().catch(notifyError); }, []);
  if (spaces.length === 0) return null;
  return (
    <section aria-label={t('Personal spaces')} className="personal-spaces">
      <h2>{max > 1 || spaces.length > 1 ? t('Personal spaces') : t('Personal')}</h2>
      <p className="hint">{spaces.every((space) => space.closed) ? t('No admin sees what is in here.') : t('Only you can open these pages, and no admin sees them.')}{max > 1 && !ends && ` ${t('You can have up to {max} spaces. Each added one has a passphrase of its own.', { max })}`}</p>
      {ends && !ends.off && <p>{rich('An admin is turning Personal off. It ends on <b>{until}</b>. Until then you can open and change what is there, but not add pages. Move what may stay with the workspace to My work, and delete the rest.', { until: dayAndTime(ends.until), b: (text) => <strong>{text}</strong> })}</p>}
      {spaces.map((space) => <SpaceSettings key={space.id} space={space} hasPassword={hasPassword} />)}
      {!ends && spaces.filter((space) => !space.closed).length < max && (canEncrypt()
        ? <button type="button" className="button" onClick={() => setAdding(true)}>{t('Add a Personal space')}</button>
        : <p className="hint">{t('Another space can be added when NotedEh is opened over https://.')}</p>)}
      {adding && <SetUpDialog onClose={() => setAdding(false)} />}
    </section>
  );
}
