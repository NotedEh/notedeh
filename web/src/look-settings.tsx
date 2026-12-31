import { useState, type CSSProperties } from 'react';
import { isColor, pageColors, sidebarColors, type Look, type Theme } from '../../shared/look.ts';
import { api } from './api.ts';
import { PageIcon } from './icons.tsx';
import { SidebarLogo, toLogo, useLook } from './look.tsx';
import { Confirm, notify, notifyError } from './ui.tsx';
import { rich, t } from './i18n.ts';

/** The first one is what NotedEh looks like by itself. */
const COLORS: { name: string; color: string | null }[] = [
  { name: t('Standard green'), color: null }, { name: t('Blue'), color: '#1c64a3' }, { name: t('Indigo'), color: '#4453b8' }, { name: t('Purple'), color: '#7b3fa0' }, { name: t('Raspberry'), color: '#b3305f' },
  { name: t('Brick'), color: '#b8452b' }, { name: t('Yellow'), color: '#e5a800' }, { name: t('Slate'), color: '#3d4f5c' },
];
const GREEN = '#1f5c56';

/** A small page in the colors that are being picked, for light and for dark. */
function Preview({ look, theme }: { look: Look; theme: Theme }) {
  return (
    <figure>
      <div className="look-preview" data-theme={theme} style={(look.color ? pageColors(look.color, theme) : {}) as CSSProperties} inert>
        <div className="sidebar" style={(look.color && look.sidebar ? { ...sidebarColors(look.color), color: 'var(--ink)' } : {}) as CSSProperties}>
          <span className="workspace"><SidebarLogo look={look} theme={theme} /><span>{t('Workspace')}</span></span>
          <span className="quiet" data-current><PageIcon /> {t('Welcome')}</span>
          <span className="quiet"><PageIcon /> {t('Plans')}</span>
        </div>
        <div className="look-page">
          <b>{t('Welcome')}</b>
          <span>{rich('Text with <a>a link</a>', { a: (text) => <a>{text}</a> })}</span>
          <span className="mention">{t('@Someone')}</span>
          <span className="button primary">{t('Button')}</span>
        </div>
      </div>
      <figcaption>{theme === 'light' ? t('Light') : t('Dark')}</figcaption>
    </figure>
  );
}

function LogoField({ kind, url, label, hint, onChange }: { kind: Theme; url: string | null; label: string; hint: string; onChange: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const run = (task: () => Promise<unknown>) => { setBusy(true); task().then(onChange).then(() => notify(t('Saved')), notifyError).finally(() => setBusy(false)); };
  return (
    <div className="logo-field">
      <div className="logo-shown" data-kind={kind}>{url ? <img src={url} alt="" /> : <small>{t('None')}</small>}</div>
      <div>
        <label>
          <span>{label}</span>
          <input type="file" accept="image/*" disabled={busy} onChange={(event) => {
            const { files } = event.target;
            const file = files?.[0];
            event.target.value = '';
            if (file) run(async () => api('PUT', `/api/look/logo/${kind}`, await toLogo(file)));
          }} />
          <small>{hint}</small>
        </label>
        {url && <button type="button" className="button" disabled={busy} onClick={() => run(() => api('DELETE', `/api/look/logo/${kind}`))}>{t('Remove')}</button>}
      </div>
    </div>
  );
}

export function LookSettings({ onChange }: { onChange: () => Promise<void> }) {
  const saved = useLook();
  const [draft, setDraft] = useState<{ color: string | null; sidebar: boolean } | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resetting, setResetting] = useState(false);
  const { color, sidebar } = draft ?? saved;
  const pick = (next: string | null) => { setDraft({ color: next, sidebar: next !== null && sidebar }); setTyped(null); };
  const save = async (next: { color: string | null; sidebar: boolean }) => {
    await api('PUT', '/api/look', next);
    await onChange();
    setDraft(null);
    setTyped(null);
  };
  const wrong = typed !== null && !isColor(typed.toLowerCase());
  const shown = color && pageColors(color, 'light')['--accent'];
  const isStandard = !saved.color && !saved.logo && !saved.logoDark;
  return (
    <>
      <section>
        <h2>{t('Color')}</h2>
        <div className="swatches" role="group" aria-label={t('Color')}>
          {COLORS.map((one) => <button key={one.name} type="button" aria-label={one.name} title={one.name} aria-pressed={one.color === color} style={{ background: one.color ?? GREEN }} onClick={() => pick(one.color)} />)}
        </div>
        <div className="row">
          <label><span>{t('Your own')}</span><input type="color" value={color ?? GREEN} onChange={(event) => pick(event.target.value)} /></label>
          <label><span>{t('Code')}</span><input value={typed ?? color ?? GREEN} maxLength={7} size={9} spellCheck={false} autoComplete="off" aria-invalid={wrong} onChange={(event) => {
            const text = event.target.value.trim();
            if (isColor(text.toLowerCase())) pick(text.toLowerCase());
            setTyped(text);
          }} /></label>
        </div>
        {wrong && <p className="hint">{t('Write it like #1f5c56.')}</p>}
        {shown && shown !== color && <p className="hint">{t('On a light page this color is made darker, so that text in it can be read.')}</p>}
        <label className="check-line"><input type="checkbox" checked={sidebar} disabled={!color} onChange={(event) => setDraft({ color, sidebar: event.target.checked })} /><span>{t('Use it for the sidebar as well')}</span></label>
        <div className="look-previews">
          <Preview look={{ ...saved, color, sidebar }} theme="light" />
          <Preview look={{ ...saved, color, sidebar }} theme="dark" />
        </div>
        <div className="row">
          <button type="button" className="button primary" disabled={busy || wrong || !draft || (draft.color === saved.color && draft.sidebar === saved.sidebar)} onClick={() => { setBusy(true); save({ color, sidebar }).then(() => notify(t('Saved')), notifyError).finally(() => setBusy(false)); }}>{t('Save')}</button>
          {draft && <button type="button" className="button" disabled={busy} onClick={() => { setDraft(null); setTyped(null); }}>{t('Cancel')}</button>}
        </div>
      </section>
      <section>
        <h2>{t('Logo')}</h2>
        <p>{t('Shown in the sidebar, on the sign-in page and in the browser tab.')}</p>
        <LogoField kind="light" url={saved.logo} label={t('Logo')} hint={t('Any picture. A PNG or SVG without a background works best.')} onChange={onChange} />
        <LogoField kind="dark" url={saved.logoDark} label={t('For dark backgrounds')} hint={t('Only needed if your logo is hard to see on a dark background.')} onChange={onChange} />
      </section>
      {!isStandard && <section>
        <h2>{t('Standard look')}</h2>
        <div><button type="button" className="button danger" onClick={() => setResetting(true)}>{t('Go back to the standard look')}</button></div>
      </section>}
      {resetting && (
        <Confirm title={t('Go back to the standard look?')} action={t('Go back')} onClose={() => setResetting(false)} onConfirm={async () => {
          for (const [kind, url] of [['light', saved.logo], ['dark', saved.logoDark]]) if (url) await api('DELETE', `/api/look/logo/${kind}`);
          await save({ color: null, sidebar: false });
        }}>
          {t('The color and the logo are removed for everyone.')}
        </Confirm>
      )}
    </>
  );
}
