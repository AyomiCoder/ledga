import { Redirect, Route, Router, Switch } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { useSearch as useBrowserSearch } from 'wouter/use-browser-location';
import { useEffect } from 'react';
import { useBusiness, useLatestDay } from './hooks';
import { hideSplash } from './splash';
import { useLanguage } from './i18n';
import { BalanceEdit, Balances } from './screens/Balances';
import { CloseDay } from './screens/CloseDay';
import { EntryAmount, EntryTypePicker, type Kind } from './screens/NewEntry';
import { BuyDays, PaySuccess, PayTransfer, TrialEnded } from './screens/Billing';
import { ClosePrompt, isStale } from './screens/ClosePrompt';
import { DayBook, History } from './screens/History';
import { Pending, PendingDetail } from './screens/Pending';
import { ChargeTable, LanguageSettings, Settings } from './screens/Settings';
import { AuthLayout, Setup } from './screens/Setup';
import { StartDay, Today } from './screens/Today';
import { Brand, ToastProvider } from './ui';

const KINDS = new Set<Kind>(['withdrawal', 'transfer', 'bill', 'move', 'expense']);

/**
 * wouter's hash router keeps "?a=b" in the page's real query string, and a later navigation without one
 * leaves it there (so "?then=close" would follow the agent around). Every navigation without its own
 * query now clears it.
 */
const useCleanHashLocation: typeof useHashLocation = (opts) => {
  const [location, navigate] = useHashLocation(opts);
  return [location, (to: string, options?: Parameters<typeof navigate>[1]) => navigate(to.includes('?') ? to : `${to}?`, options)];
};


/**
 * Hash routing (#/close) so every screen opens offline from the cached index.html,
 * whatever server the app is hosted on.
 */
export function App() {
  const business = useBusiness();
  const latest = useLatestDay();
  const language = useLanguage(); // re-renders everything in the new language when it changes
  const ready = business !== undefined && latest !== undefined && language !== undefined;
  useEffect(() => { if (ready) hideSplash(); }, [ready]);
  if (!ready) return null; // the loader in index.html is still showing // first IndexedDB read, a few ms

  if (!business || !latest) return <ToastProvider><AuthLayout><Setup /></AuthLayout></ToastProvider>;
  const open = latest.closedAt ? null : latest;

  return (
    <ToastProvider>
      <div className="desk-brand desk-only" aria-hidden="true"><Brand size={30} text={22} /></div>
      <Router hook={useCleanHashLocation} searchHook={useBrowserSearch}>
        <ClosePrompt day={open} />
        <Switch>
          <Route path="/pending"><Pending /></Route>
          <Route path="/pending/:id">{(p) => <PendingDetail id={p.id} openDay={open} />}</Route>
          <Route path="/history"><History /></Route>
          <Route path="/history/:id">{(p) => <DayBook id={p.id} />}</Route>
          <Route path="/trial-ended"><TrialEnded /></Route>
          <Route path="/buy"><BuyDays /></Route>
          <Route path="/buy/pay/:days">{(p) => <PayTransfer days={Number(p.days)} />}</Route>
          <Route path="/buy/done"><PaySuccess /></Route>
          <Route path="/settings"><Settings /></Route>
          <Route path="/settings/charges"><ChargeTable /></Route>
          <Route path="/settings/language"><LanguageSettings /></Route>
          {/* Everything below needs an open page. */}
          {!open && <Route><StartDay last={latest} /></Route>}
          <Route path="/new">{open && <EntryTypePicker stale={isStale(open)} />}</Route>
          <Route path="/new/:kind">
            {(params) => (KINDS.has(params.kind as Kind) && open ? <EntryAmount kind={params.kind as Kind} day={open} /> : <Redirect to="/new" />)}
          </Route>
          <Route path="/close">{open && <CloseDay day={open} />}</Route>
          <Route path="/balances">{open && <Balances day={open} />}</Route>
          <Route path="/balances/:account">{(p) => open && <BalanceEdit day={open} account={decodeURIComponent(p.account)} />}</Route>
          <Route>{open && <Today day={open} />}</Route>
        </Switch>
      </Router>
    </ToastProvider>
  );
}
