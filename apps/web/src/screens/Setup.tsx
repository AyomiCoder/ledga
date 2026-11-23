import { useState } from 'react';
import { DEFAULT_BANDS, defaultRateCards, formatNaira, type Kobo } from '@ledjah/ledger';
import { completeSetup } from '../book';
import { PROVIDER_LABEL } from '../copy';
import type { Provider } from '../db';
import { AmountDisplay, Choice, Logo, NumberPad, Progress, TopBar, useAmount } from '../ui';

type Step = 'welcome' | 'name' | 'provider' | 'charges' | 'cash' | 'float';
const ORDER: Step[] = ['welcome', 'name', 'provider', 'charges', 'cash', 'float'];

export function Setup() {
  const [step, setStep] = useState<Step>('welcome');
  const [name, setName] = useState('');
  const [provider, setProvider] = useState<Provider | null>(null);
  const [providerOther, setProviderOther] = useState('');
  const [cash, setCash] = useState<Kobo>(0);
  const go = (s: Step) => setStep(s);
  const back = () => setStep(ORDER[Math.max(ORDER.indexOf(step) - 1, 0)]!);
  const n = ORDER.indexOf(step); // 1..5 after welcome

  if (step === 'welcome') {
    return (
      <main className="screen">
        <div className="pad grow" style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 22 }}>
          <Logo size={64} />
          <div className="stack">
            <h1 className="title-xl">Your POS book, always balanced.</h1>
            <p className="sub">Write each transaction in seconds. At closing, Ledjah tells you your profit and where any shortage came from.</p>
          </div>
        </div>
        <div className="actions"><button type="button" className="btn" onClick={() => go('name')}>Get started</button></div>
      </main>
    );
  }

  if (step === 'name') {
    return (
      <main className="screen">
        <TopBar onBack={back} />
        <Progress step={n} of={5} />
        <div className="intro"><h1 className="title">What's your business called?</h1><p className="sub">This is how it shows on your book.</p></div>
        <div className="pad" style={{ paddingTop: 22 }}>
          <input className="input" aria-label="Business name" autoFocus value={name} maxLength={60}
            placeholder="e.g. Chinedu POS" onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="actions"><button type="button" className="btn" disabled={!name.trim()} onClick={() => go('provider')}>Continue</button></div>
      </main>
    );
  }

  if (step === 'provider') {
    const ok = provider && (provider !== 'other' || providerOther.trim());
    return (
      <main className="screen">
        <TopBar onBack={back} />
        <Progress step={n} of={5} />
        <div className="intro"><h1 className="title">Which POS do you use?</h1><p className="sub">So we know where your POS balance lives.</p></div>
        <div role="radiogroup" aria-label="POS provider" className="pad stack" style={{ paddingTop: 22 }}>
          {(Object.keys(PROVIDER_LABEL) as Provider[]).map((p) => (
            <Choice key={p} checked={provider === p} onSelect={() => setProvider(p)} title={PROVIDER_LABEL[p]} />
          ))}
          {provider === 'other' && (
            <input className="input" aria-label="Provider name" autoFocus value={providerOther} maxLength={40}
              placeholder="Type the name" onChange={(e) => setProviderOther(e.target.value)} />
          )}
        </div>
        <div className="actions"><button type="button" className="btn" disabled={!ok} onClick={() => go('charges')}>Continue</button></div>
      </main>
    );
  }

  if (step === 'charges') {
    return (
      <main className="screen">
        <TopBar onBack={back} />
        <Progress step={n} of={5} />
        <div className="intro">
          <h1 className="title">Your withdrawal charges</h1>
          <p className="sub">We've filled in what most agents charge. You can change them in Settings, and charge any customer less on the day.</p>
        </div>
        <div className="pad" style={{ paddingTop: 22 }}>
          <div className="card card-pad">
            {DEFAULT_BANDS.slice(0, 5).map((b) => (
              <div className="line" key={b.min}>
                <span className="label">{formatNaira(b.min)} – {formatNaira(b.max).slice(1)}</span>
                <span className="value">{formatNaira(b.charge)}</span>
              </div>
            ))}
            <div className="line"><span className="label">…up to ₦100,000</span><span className="value">₦1,000</span></div>
          </div>
        </div>
        <div className="actions"><button type="button" className="btn" onClick={() => go('cash')}>Use these charges</button></div>
      </main>
    );
  }

  return (
    <OpeningStep
      key={step}
      step={n}
      title={step === 'cash' ? 'How much cash do you have now?' : "What's your POS balance now?"}
      sub={step === 'cash'
        ? 'Count all the cash at your stand and type the total.'
        : `Check the balance on your ${provider === 'other' ? providerOther || 'POS' : PROVIDER_LABEL[provider ?? 'moniepoint']} app.`}
      onBack={back}
      onDone={async (amount) => {
        if (step === 'cash') { setCash(amount); go('float'); return; }
        await completeSetup({
          business: { name: name.trim(), provider: provider!, providerOther: provider === 'other' ? providerOther.trim() : undefined },
          cards: defaultRateCards(),
          openingCash: cash,
          openingFloat: amount,
        });
      }}
    />
  );
}

function OpeningStep(props: { step: number; title: string; sub: string; onBack: () => void; onDone: (k: Kobo) => void }) {
  const amount = useAmount();
  return (
    <main className="screen">
      <TopBar onBack={props.onBack} />
      <Progress step={props.step} of={5} />
      <div className="intro"><h1 className="title">{props.title}</h1><p className="sub">{props.sub}</p></div>
      <div className="grow" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}><AmountDisplay kobo={amount.kobo} /></div>
      <NumberPad onPress={amount.press} />
      <div className="actions"><button type="button" className="btn" onClick={() => props.onDone(amount.kobo)}>Continue</button></div>
    </main>
  );
}
