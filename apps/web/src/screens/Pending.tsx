import { formatNaira } from '@ledjah/ledger';
import { reversePending, settlePending } from '../book';
import { ageLabel, entryLabel } from '../copy';
import type { StoredDay } from '../db';
import { useOpenPending } from '../hooks';
import { buzz, Icon, useToast } from '../ui';
import { BottomNav } from './Today';

export function Pending({ openDay }: { openDay: StoredDay | null }) {
  const pending = useOpenPending();
  const toast = useToast();
  return (
    <main className="screen">
      <div className="intro">
        <h1 className="title">Pending</h1>
        <p className="sub">Money that hasn't come in yet. Check each one with the customer or your provider.</p>
      </div>
      <div className="pad grow stack" style={{ paddingTop: 18, gap: 12 }}>
        {pending?.length === 0 && <div className="card"><p className="empty">Nothing pending. Good.</p></div>}
        {pending?.map((p) => (
          <div key={p.id} className="card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div className="row-between">
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: 20, fontWeight: 600 }}>{formatNaira(p.amount)}</span>
                <span className="small">{entryLabel(p)} · {ageLabel(p.createdAt)}</span>
              </span>
              {p.customerPhone && (
                <a className="icon-btn" href={`tel:${p.customerPhone.replace(/\s/g, '')}`} aria-label={`Call ${p.customerPhone}`}>
                  <Icon name="phone" />
                </a>
              )}
            </div>
            {openDay ? (
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <button type="button" className="btn" style={{ height: 48, fontSize: 15 }}
                  onClick={async () => { await settlePending(p.id, openDay.id); buzz(); toast({ text: 'Added to today' }); }}>
                  I was credited
                </button>
                <button type="button" className="btn btn-secondary" style={{ height: 48, fontSize: 15 }}
                  onClick={async () => { await reversePending(p.id, openDay.id); buzz(); toast({ text: 'Closed. Nothing changed.' }); }}>
                  Reversed
                </button>
              </div>
            ) : (
              <span className="small">Start today's page to settle it.</span>
            )}
          </div>
        ))}
      </div>
      <BottomNav current="pending" />
    </main>
  );
}
