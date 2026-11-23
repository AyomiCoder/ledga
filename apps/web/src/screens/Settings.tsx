import { useEffect, useState } from 'react';
import { formatNaira, naira, type RateCard, type RateCardKind } from '@ledjah/ledger';
import { Link, useLocation } from 'wouter';
import { saveRateCards } from '../book';
import { PROVIDER_LABEL } from '../copy';
import { useBusiness, useRateCards } from '../hooks';
import { Icon, Segmented, TopBar, useToast } from '../ui';
import { BottomNav } from './Today';

export function Settings() {
  const business = useBusiness();
  return (
    <main className="screen">
      <div className="intro"><h1 className="title">Settings</h1></div>
      <div className="pad grow" style={{ paddingTop: 18 }}>
        <div className="card card-pad">
          <div className="line"><span className="label">Business</span><span className="value">{business?.name}</span></div>
          <div className="line">
            <span className="label">POS</span>
            <span className="value">{business ? (business.provider === 'other' ? business.providerOther : PROVIDER_LABEL[business.provider]) : ''}</span>
          </div>
          <Link href="/settings/charges" className="line" style={{ textDecoration: 'none', color: 'inherit' }}>
            <span className="label">Charges</span>
            <span className="c-green" style={{ display: 'flex', alignItems: 'center', gap: 4, fontWeight: 600, fontSize: 15 }}>Edit<Icon name="chevron" size={16} stroke={2} /></span>
          </Link>
        </div>
        <p className="small" style={{ textAlign: 'center', marginTop: 24 }}>Ledjah · your book is saved on this phone</p>
      </div>
      <BottomNav current="settings" />
    </main>
  );
}

/** Edit the charge table. Withdrawals and transfers/deposits are kept separately. */
export function ChargeTable() {
  const saved = useRateCards();
  const [cards, setCards] = useState<RateCard[] | null>(null);
  const [kind, setKind] = useState<RateCardKind>('withdrawal');
  const [, navigate] = useLocation();
  const toast = useToast();
  useEffect(() => { if (saved && !cards) setCards(structuredClone(saved)); }, [saved, cards]);
  if (!cards) return <main className="screen" />;
  const card = cards.find((c) => c.kind === kind)!;

  const setCharge = (i: number, text: string) => {
    const digits = text.replace(/[^0-9]/g, '');
    setCards(cards.map((c) => c.kind !== kind ? c : {
      ...c, bands: c.bands.map((b, j) => (j === i ? { ...b, charge: naira(Number(digits || 0)) } : b)),
    }));
  };

  return (
    <main className="screen">
      <TopBar back="/settings" />
      <div className="intro"><h1 className="title">Edit charges</h1><p className="sub">Above ₦100,000, you type the charge each time.</p></div>
      <div className="pad" style={{ paddingTop: 16, paddingBottom: 12 }}>
        <Segmented label="Transaction type" value={kind} onChange={setKind}
          options={[['withdrawal', 'Withdrawal'], ['transfer', 'Transfer & deposit']]} />
      </div>
      <div className="pad grow">
        <div className="card" style={{ padding: '2px 14px' }}>
          {card.bands.map((b, i) => (
            <div className="line" key={b.min} style={{ minHeight: 52 }}>
              <label htmlFor={`b${i}`} className="label">{formatNaira(b.min)} – {formatNaira(b.max).slice(1)}</label>
              <input id={`b${i}`} className="input" inputMode="numeric" value={formatNaira(b.charge)}
                onChange={(e) => setCharge(i, e.target.value)}
                style={{ width: 100, height: 40, textAlign: 'right', fontWeight: 600, background: 'var(--paper)' }} />
            </div>
          ))}
        </div>
      </div>
      <div className="actions">
        <button type="button" className="btn" onClick={async () => { await saveRateCards(cards); toast({ text: 'Charges saved' }); navigate('/settings'); }}>
          Save charges
        </button>
      </div>
    </main>
  );
}
