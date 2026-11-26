import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';
import { localDate } from '../book';
import { dateLabel } from '../copy';
import type { StoredDay } from '../db';
import { t } from '../i18n';
import { Drawer, Icon } from '../ui';

/** A page from an earlier date that was never closed. New entries wait until it is. */
export const isStale = (day: StoredDay, today = localDate()) => day.date < today;

/** Minutes past midnight, local time. */
const minuteOfDay = (d = new Date()) => d.getHours() * 60 + d.getMinutes();
const LAST_MINUTE = 23 * 60 + 59;

/**
 * Nudges the agent to close their page:
 *  - at 11:59 pm, if today's page is still open (once per evening);
 *  - whenever the app opens on a page from an earlier day that was never closed.
 * Not shown while they're already closing or adding an entry.
 */
export function ClosePrompt({ day }: { day: StoredDay | null }) {
  const [location, navigate] = useLocation();
  const [now, setNow] = useState(() => new Date());
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try { return sessionStorage.getItem('ledjah-close-prompt'); } catch { return null; }
  });
  useEffect(() => {
    const tick = window.setInterval(() => setNow(new Date()), 20_000);
    return () => window.clearInterval(tick);
  }, []);
  if (!day) return null;

  const stale = isStale(day, localDate(now));
  const lateEvening = !stale && day.date === localDate(now) && minuteOfDay(now) >= LAST_MINUTE;
  const key = `${day.id}:${stale ? 'stale' : 'night'}`;
  const busy = location.startsWith('/close') || location.startsWith('/new');
  const open = (stale || lateEvening) && dismissed !== key && !busy;
  const dismiss = () => {
    setDismissed(key);
    try { sessionStorage.setItem('ledjah-close-prompt', key); } catch { /* private mode */ }
  };

  return (
    <Drawer open={open} onClose={dismiss}
      title={stale ? t("You haven't closed {date}", { date: dateLabel(day.date) }) : t("It's almost midnight")}>
      <p className="small" style={{ margin: 0, lineHeight: 1.5 }}>
        {stale
          ? t('Page {n} is still open. Close it before you start a new day.', { n: day.pageNo })
          : t('Close page {n} now so tomorrow starts fresh.', { n: day.pageNo })}
      </p>
      <button type="button" className="btn" onClick={() => { dismiss(); navigate('/close'); }}>
        <Icon name="lock" stroke={2} />{t('Close page {n}', { n: day.pageNo })}
      </button>
      <button type="button" className="btn btn-secondary" onClick={dismiss}>{t('Later')}</button>
    </Drawer>
  );
}
