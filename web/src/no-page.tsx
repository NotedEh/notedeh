import { linkTo } from './router.ts';
import { LockedHint } from './vault/screens.tsx';
import { t } from './i18n.ts';

export const NoPage = ({ message }: { message: string }) => <main className="panel"><h1>{t('Page not available')}</h1><p>{message}</p><LockedHint /> <a className="button" {...linkTo('/')}>{t('Go to your pages')}</a></main>;
