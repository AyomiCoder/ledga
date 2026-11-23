import { Redirect, Route, Router, Switch } from 'wouter';
import { useHashLocation } from 'wouter/use-hash-location';
import { useBusiness, useLatestDay } from './hooks';
import { CloseDay } from './screens/CloseDay';
import { EntryAmount, EntryTypePicker, type Kind } from './screens/NewEntry';
import { Pending } from './screens/Pending';
import { ChargeTable, Settings } from './screens/Settings';
import { Setup } from './screens/Setup';
import { StartDay, Today } from './screens/Today';
import { ToastProvider } from './ui';

const KINDS = new Set<Kind>(['withdrawal', 'transfer', 'deposit', 'bill', 'move', 'expense']);

/**
 * Hash routing (#/close) so every screen opens offline from the cached index.html,
 * whatever server the app is hosted on.
 */
export function App() {
  const business = useBusiness();
  const latest = useLatestDay();
  if (business === undefined || latest === undefined) return null; // first IndexedDB read, a few ms

  if (!business || !latest) return <ToastProvider><Setup /></ToastProvider>;
  const open = latest.closedAt ? null : latest;

  return (
    <ToastProvider>
      <Router hook={useHashLocation}>
        <Switch>
          <Route path="/pending"><Pending openDay={open} /></Route>
          <Route path="/settings"><Settings /></Route>
          <Route path="/settings/charges"><ChargeTable /></Route>
          {/* Everything below needs an open page. */}
          {!open && <Route><StartDay last={latest} /></Route>}
          <Route path="/new">{open && <EntryTypePicker />}</Route>
          <Route path="/new/:kind">
            {(params) => (KINDS.has(params.kind as Kind) && open ? <EntryAmount kind={params.kind as Kind} day={open} /> : <Redirect to="/new" />)}
          </Route>
          <Route path="/close">{open && <CloseDay day={open} />}</Route>
          <Route>{open && <Today day={open} />}</Route>
        </Switch>
      </Router>
    </ToastProvider>
  );
}
