import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { decode, DecodeError, type Readback, type Segment, type Flag } from './lib/decode';
import { SAMPLES } from './lib/samples';
import { rehydrate, countRedactions, scanPrompt, boundary } from './lib/redact';
import { strings, type Strings } from './lib/i18n';
import {
  configured, start, deviceState, route, run, explainPrompt, askPrompt, LANG_NATIVE,
  type DeviceState, type Explanation, type Receipt, type Route,
} from './lib/ai';
import { IconStop, IconCaution, IconCheck, IconInfo, IconChip, IconCloud, IconLock, IconMark, IconOffline, IconTick } from './icons';

const REPO = 'https://github.com/malikdevhunk/readback';
const LEVEL = {
  danger: { Icon: IconStop },
  caution: { Icon: IconCaution },
  routine: { Icon: IconCheck },
} as const;

// The rules engine is deterministic, so each sample's verdict can be shown before it is opened.
const SAMPLE_LEVEL: Record<string, Readback['level']> = Object.fromEntries(
  SAMPLES.map((s) => { try { return [s.id, decode(s.body(), { site: s.site }).level]; } catch { return [s.id, 'caution']; } }),
);

type AiState =
  | { status: 'idle' }
  | { status: 'off' }
  | { status: 'loading'; progress?: number }
  | { status: 'done'; data: Explanation; receipt: Receipt }
  | { status: 'error'; message: string };

type AskState = { status: 'idle' } | { status: 'loading' } | { status: 'done'; q: string; answer: string; receipt: Receipt } | { status: 'error'; message: string };

// Development-only UI review hook (?mockai=device|cloud). Removed from production builds.
const MOCK = import.meta.env.DEV ? new URLSearchParams(location.search).get('mockai') : null;

const store = {
  get: (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export default function App() {
  const [input, setInput] = useState('');
  const [site, setSite] = useState('');
  const [rb, setRb] = useState<Readback | null>(null);
  const [err, setErr] = useState<{ message: string; hint?: string } | null>(null);
  const [lang, setLang] = useState(() => store.get('rb.lang', 'en'));
  const [allowCloud, setAllowCloud] = useState(() => store.get('rb.cloud', 'yes') === 'yes');
  const [device, setDevice] = useState<DeviceState>('unsupported');
  const [online, setOnline] = useState(() => navigator.onLine);
  const [ai, setAi] = useState<AiState>({ status: 'idle' });
  const [ask, setAsk] = useState<AskState>({ status: 'idle' });
  const [question, setQuestion] = useState('');
  const resultRef = useRef<HTMLElement>(null);
  const inputId = useId();

  useEffect(() => { void start(); }, []);
  useEffect(() => { deviceState(lang).then(setDevice); }, [lang]);
  useEffect(() => {
    const on = () => setOnline(true); const off = () => setOnline(false);
    addEventListener('online', on); addEventListener('offline', off);
    return () => { removeEventListener('online', on); removeEventListener('offline', off); };
  }, []);
  useEffect(() => { store.set('rb.lang', lang); }, [lang]);
  useEffect(() => { store.set('rb.cloud', allowCloud ? 'yes' : 'no'); }, [allowCloud]);

  // ?sample=<id> opens a sample directly (handy for demos and judges).
  useEffect(() => {
    const id = new URLSearchParams(location.search).get('sample');
    const s = SAMPLES.find((x) => x.id === id);
    if (s) { const body = s.body(); setInput(body); setSite(s.site); read(body, s.site, false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function read(text = input, from = site, explainNow = true) {
    setAsk({ status: 'idle' });
    try {
      const r = decode(text, { site: from.trim() || undefined });
      setRb(r); setErr(null);
      if (explainNow && matchMedia('(max-width: 960px)').matches) requestAnimationFrame(() => resultRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      if (!configured && !(import.meta.env.DEV && MOCK)) setAi({ status: 'off' });
      else if (explainNow) void explain(r);
      else setAi({ status: 'idle' });
    } catch (e) {
      setRb(null); setAi({ status: 'idle' });
      setErr(e instanceof DecodeError ? { message: e.message, hint: e.hint } : { message: 'Readback could not read this request.', hint: String((e as Error).message) });
    }
  }

  async function explain(r = rb, l = lang) {
    if (!r) return;
    if (!scanPrompt(explainPrompt(r, l)).ok) {
      setAi({ status: 'error', message: 'Leak check stopped the call: the prompt still had a raw address, long hex, or email.' });
      return;
    }
    if (import.meta.env.DEV && MOCK) {
      setAi({ status: 'loading' });
      const m = await import('./dev/mock');
      setAi(await m.mockExplain(r, l, MOCK, allowCloud, MOCK === 'device' ? 'available' : device));
      return;
    }
    if (!configured) { setAi({ status: 'off' }); return; }
    const prompt = explainPrompt(r, l);
    const rt = route(l, prompt.length, allowCloud, device);
    if ('blocked' in rt) { setAi({ status: 'error', message: rt.blocked }); return; }
    setAi({ status: 'loading' });
    try {
      const out = await run<Explanation>('explain', prompt, l, rt, (p) => setAi({ status: 'loading', progress: p }));
      setAi({ status: 'done', data: out.data, receipt: out.receipt });
    } catch (e) {
      setAi({ status: 'error', message: friendly(e, allowCloud, online) });
    }
  }

  async function onAsk(e: FormEvent) {
    e.preventDefault();
    if (!rb || !question.trim()) return;
    const { prompt } = askPrompt(rb, question, lang);
    if (!scanPrompt(prompt).ok) {
      setAsk({ status: 'error', message: 'Readback stopped the question: a raw address, long hex value, or email was still in the prompt.' });
      return;
    }
    const rt = route(lang, prompt.length, allowCloud, device);
    if ('blocked' in rt) { setAsk({ status: 'error', message: rt.blocked }); return; }
    setAsk({ status: 'loading' });
    try {
      const out = await run<{ answer: string }>('ask', prompt, lang, rt);
      setAsk({ status: 'done', q: question, answer: out.data.answer, receipt: out.receipt });
    } catch (e2) { setAsk({ status: 'error', message: friendly(e2, allowCloud, online) }); }
  }

  function openSample(id: string) {
    const s = SAMPLES.find((x) => x.id === id)!;
    const body = s.body();
    setInput(body); setSite(s.site);
    history.replaceState(null, '', `?sample=${s.id}`);
    read(body, s.site);
  }

  return (
    <div className="shell">
      <a className="skip" href="#h1">Skip to the tool</a>
      <header className="top">
        <a className="brand" href="./" aria-label="Readback home"><IconMark size={28} /><span>Readback</span></a>
        <DeviceStatus device={device} online={online} />
      </header>

      <main className="grid">
        <section className="intake" aria-labelledby="h1">
          <h1 id="h1">Read it back before you sign.</h1>
          <p className="lead">Paste what your wallet is asking you to sign. Readback decodes it on this device and tells you, in plain words, what you would give away.</p>

          <form onSubmit={(e) => { e.preventDefault(); read(); }} noValidate>
            <label htmlFor={inputId} className="label">Signature request</label>
            <textarea
              id={inputId} name="request" className="code" spellCheck={false} autoComplete="off" rows={11}
              value={input} onChange={(e) => setInput(e.target.value)}
              placeholder={'{ "primaryType": "Permit", "domain": { … }, "message": { … } }'}
              aria-invalid={err ? true : undefined} aria-describedby={err ? 'input-error' : 'input-help'}
            />
            {err ? (
              <p id="input-error" className="field-error" role="alert"><IconCaution size={16} /> <span><strong>{err.message}</strong>{err.hint ? ' ' + err.hint : ''}</span></p>
            ) : (
              <p id="input-help" className="help">Typed data JSON, a transaction, raw calldata, or a sign-in message. In most wallets, open the request details and copy the raw data.</p>
            )}
            <label htmlFor="site" className="label">Site asking you to sign <span className="optional">optional</span></label>
            <input id="site" name="site" type="text" inputMode="url" autoComplete="off" spellCheck={false} placeholder="app.example.org" value={site} onChange={(e) => setSite(e.target.value)} />
            <button type="submit" className="btn primary">Read it back</button>
          </form>
        </section>

        <section className="sheet" ref={resultRef} tabIndex={-1} aria-live="polite" aria-label="Readback result">
          {rb ? (
            <Result rb={rb} ai={ai} ask={ask} lang={lang} device={device} setLang={(l) => { setLang(l); void explain(rb, l); }}
              allowCloud={allowCloud} setAllowCloud={setAllowCloud} onExplain={() => explain()}
              question={question} setQuestion={setQuestion} onAsk={onAsk} />
          ) : <Empty />}
        </section>
        <section className="samples" aria-labelledby="samples-h">
          <h2 id="samples-h" className="h-small">Or open a real-shaped request</h2>
          <ul>
            {SAMPLES.map((s) => {
              const lv = SAMPLE_LEVEL[s.id] ?? 'caution';
              return (
                <li key={s.id}>
                  <button type="button" className={`sample tone-${lv}`} onClick={() => openSample(s.id)}>
                    <span className="sample-title">{s.title}</span>
                    <span className="sample-meta">
                      <span>{s.hint}</span>
                      <span className="sample-verdict">{strings('en').verdict[lv]}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="note">Contracts in samples are real mainnet addresses. Wallets, spenders and sites are illustrative.</p>
        </section>
      </main>

      <footer className="foot">
        <div className="foot-copy">
          <p className="credit">Designed, developed and built by <a href="https://saddammalik.com" rel="noopener">Saddam Malik</a></p>
          <p>Readback is a reading aid, not a guarantee. Verdicts come from fixed rules in the <a href={REPO}>open-source code</a>; the AI only explains them.</p>
        </div>
        <p><a href="./privacy.html">Privacy</a></p>
      </footer>
    </div>
  );
}

function friendly(e: unknown, allowCloud: boolean, online: boolean): string {
  const m = String((e as Error)?.message ?? e);
  if (/leak check/i.test(m)) return 'Readback stopped the explanation: a raw address, long hex value, or email was still in the prompt. The verdict above still holds.';
  if (/discarded|inferenceSource/i.test(m)) return 'Cloud fallback is off, but this answer did not come from the device. Readback discarded it. The verdict above still holds.';
  if (/on-device|ONLY_ON_DEVICE|not available/i.test(m) && !allowCloud) return 'Gemini Nano isn’t available in this browser and cloud fallback is off. Use Chrome on desktop, or allow redacted cloud fallback.';
  if (!online) return 'You’re offline and Gemini Nano isn’t ready on this device, so no model could answer. The verdict above still holds.';
  if (/app.?check|403|permission/i.test(m)) return 'The cloud model refused the request (App Check). Reload the page and try again.';
  if (/quota|429|resource.?exhausted/i.test(m)) return 'The cloud model is busy right now. Try again in a minute.';
  return 'The explanation didn’t come through. The verdict above still holds. Try again.';
}

function DeviceStatus({ device, online }: { device: DeviceState; online: boolean }) {
  const map: Record<DeviceState, { text: string; tone: string }> = {
    available: { text: 'Gemini Nano ready on this device', tone: 'ok' },
    downloadable: { text: 'Gemini Nano can be downloaded', tone: 'wait' },
    downloading: { text: 'Gemini Nano is downloading', tone: 'wait' },
    unavailable: { text: 'No on-device model here', tone: 'off' },
    unsupported: { text: 'No on-device model in this browser', tone: 'off' },
  };
  const s = map[device];
  return (
    <div className="status" role="status">
      {!online && <span className="status-item"><IconOffline size={16} /> Offline</span>}
      <span className={`status-item tone-${s.tone}`}><IconChip size={16} /> {s.text}</span>
    </div>
  );
}

function Empty() {
  return (
    <div className="empty">
      <h2 className="h-section">What you’ll see here</h2>
      <ol className="steps">
        <li><span><strong>This device decides.</strong> Fixed rules give the verdict: do not sign, check first, or routine. Gemini never chooses the risk.</span></li>
        <li><span><strong>Private values stay here.</strong> Addresses, long hex and emails become placeholders. A leak check blocks the model if a raw value is still in the prompt.</span></li>
        <li><span><strong>Gemini explains.</strong> On this device with Gemini Nano when it can. The cloud, if it is used, gets that same redacted prompt.</span></li>
      </ol>
      <p className="empty-foot"><IconLock size={16} /> Readback never asks you to connect a wallet.</p>
    </div>
  );
}

function Sentence({ parts }: { parts: Segment[] }) {
  return (
    <p className="sentence">
      {parts.map((p, i) => p.tone ? (
        <span key={i} className={`seg seg-${p.tone}`} title={p.title}>{p.text}</span>
      ) : <span key={i}>{p.text}</span>)}
    </p>
  );
}

const SEV: Record<Flag['severity'], { Icon: typeof IconStop }> = {
  critical: { Icon: IconStop },
  high: { Icon: IconCaution },
  caution: { Icon: IconCaution },
  info: { Icon: IconInfo },
};

interface ResultProps {
  rb: Readback; ai: AiState; ask: AskState; lang: string; device: DeviceState; setLang: (l: string) => void;
  allowCloud: boolean; setAllowCloud: (v: boolean) => void; onExplain: () => void;
  question: string; setQuestion: (q: string) => void; onAsk: (e: FormEvent) => void;
}

function Result({ rb, ai, ask, lang, device, setLang, allowCloud, setAllowCloud, onExplain, question, setQuestion, onAsk }: ResultProps) {
  const L = LEVEL[rb.level];
  const t = strings(lang);
  return (
    <article className={`result level-${rb.level}`}>
      <div className="verdict">
        <L.Icon size={28} />
        <div>
          <p className="verdict-label" lang={lang}>{t.verdict[rb.level]}</p>
          <p className="kind">{rb.kind}</p>
        </div>
      </div>
      <Sentence parts={rb.sentence} />

      {rb.flags.length > 0 && (
        <ul className="flags" aria-label={t.findings} lang={lang}>
          {rb.flags.map((f, i) => {
            const S = SEV[f.severity];
            return (
              <li key={i} className={`flag sev-${f.severity}`}>
                <S.Icon size={18} />
                <div className="flag-body">
                  <p className="flag-title"><span className="sev">{t.severity[f.severity]}</span><span lang="en">{f.title}</span></p>
                  <p className="flag-detail" lang="en">{f.detail}</p>
                  {f.evidence && <p className="evidence"><code>{f.evidence}</code></p>}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <HybridPath rb={rb} lang={lang} allowCloud={allowCloud} device={device} ai={ai} t={t} />

      <section className="explain" aria-labelledby="explain-h" lang={lang}>
        <div className="explain-head">
          <h2 id="explain-h" className="h-section">{t.plain}</h2>
          <div className="controls">
            <label className="toggle">
              <input type="checkbox" checked={allowCloud} onChange={(e) => setAllowCloud(e.target.checked)} name="cloud" />
              <span className="switch" aria-hidden="true" />
              <span>{t.cloudToggle}</span>
            </label>
          </div>
        </div>
        <fieldset className="langs">
          <legend className="visually-hidden">{t.language}</legend>
          {Object.entries(LANG_NATIVE).map(([k, v]) => (
            <label key={k} className="lang-opt">
              <input type="radio" name="lang" value={k} checked={lang === k} onChange={() => setLang(k)} />
              <span lang={k}>{v}</span>
            </label>
          ))}
        </fieldset>
        <ExplainBody ai={ai} rb={rb} onExplain={onExplain} t={t} lang={lang} />
      </section>

      {ai.status === 'done' && (
        <section className="ask" aria-labelledby="ask-h" lang={lang}>
          <h2 id="ask-h" className="h-small">{t.ask}</h2>
          <form onSubmit={onAsk} className="ask-row">
            <label htmlFor="q" className="visually-hidden">{t.askLabel}</label>
            <input id="q" name="q" type="text" autoComplete="off" placeholder={t.askPlaceholder} value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={500} />
            <button type="submit" className="btn" disabled={ask.status === 'loading'}>{ask.status === 'loading' ? t.asking : t.askBtn}</button>
          </form>
          {ask.status === 'done' && (<div className="answer"><p><Hydrated text={ask.answer} rb={rb} /></p><ReceiptLine r={ask.receipt} t={t} entities={rb.entities} compact /></div>)}
          {ask.status === 'error' && <p className="field-error" role="alert"><IconCaution size={16} /> {ask.message}</p>}
        </section>
      )}

      <details className="fields">
        <summary><span lang={lang}>{t.fields}</span> <span className="count">{rb.fields.length}</span></summary>
        <dl>
          {rb.fields.map((f, i) => (
            <div key={i} className="field-row"><dt>{f.label}</dt><dd className={f.mono ? 'mono' : undefined}>{f.value}</dd></div>
          ))}
        </dl>
      </details>
    </article>
  );
}

function Hydrated({ text, rb }: { text: string; rb: Readback }) {
  return <>{rehydrate(text, rb.entities).map((p, i) => p.entity ? <span key={i} className={`seg ${p.entity.label ? 'seg-name' : 'seg-addr'}`} title={p.entity.value}>{p.text}</span> : <span key={i}>{p.text}</span>)}</>;
}

function ExplainBody({ ai, rb, onExplain, t, lang }: { ai: AiState; rb: Readback; onExplain: () => void; t: Strings; lang: string }) {
  if (ai.status === 'off') return (
    <div className="ai-off">
      <p>Plain-words explanations are switched off on this copy of Readback because it has no Firebase project connected. The verdict and findings above come from the rules engine and work without AI.</p>
      <p><a href={`${REPO}#run-it-yourself`}>Connect Firebase AI Logic</a> to turn them on.</p>
    </div>
  );
  if (ai.status === 'idle') return <button type="button" className="btn" onClick={onExplain}>{t.explainBtn}</button>;
  if (ai.status === 'loading') return (
    <div className="skeleton" aria-busy="true">
      <p className="loading-line">{ai.progress !== undefined && ai.progress < 1 ? t.downloading(Math.round(ai.progress * 100)) : t.explaining}</p>
      <span className="bar" style={{ width: '82%' }} /><span className="bar" style={{ width: '64%' }} /><span className="bar" style={{ width: '72%' }} />
    </div>
  );
  if (ai.status === 'error') return (
    <div className="ai-error" role="alert"><p><IconCaution size={16} /> {ai.message}</p><button type="button" className="btn" onClick={onExplain}>{t.tryAgain}</button></div>
  );
  const d = ai.data;
  return (
    <div className="explanation" lang={lang}>
      <p className="ex-headline"><Hydrated text={d.headline} rb={rb} /></p>
      <ul className="ex-list">{(d.whatHappens ?? []).map((x, i) => <li key={i}><Hydrated text={x} rb={rb} /></li>)}</ul>
      {d.worstCase && (
        <div className="worst">
          <strong>{t.worst}</strong>
          <span><Hydrated text={d.worstCase} rb={rb} /></span>
        </div>
      )}
      {d.checks?.length > 0 && (
        <div className="checks-box">
          <h3 className="h-small">{t.checks}</h3>
          <ul className="ex-list checks">{d.checks.map((x, i) => <li key={i}><IconTick size={16} /><span><Hydrated text={x} rb={rb} /></span></li>)}</ul>
        </div>
      )}
      <ReceiptLine r={ai.receipt} t={t} entities={rb.entities} />
    </div>
  );
}

function ReceiptLine({ r, t, entities, compact = false }: { r: Receipt; t: Strings; entities: Readback['entities']; compact?: boolean }) {
  const local = r.source === 'on_device';
  const n = countRedactions(r.sent, entities);
  const why = t.reasons[r.reasonKey]?.(r.reasonVars) ?? r.reason;
  const secs = `${(r.ms / 1000).toFixed(1)} s`;
  const summary = <summary>{local ? t.seeLocal : t.seeCloud}</summary>;
  if (compact) return (
    <div className={`receipt compact ${local ? 'is-local' : 'is-cloud'}`}>
      <p className="receipt-main">{local ? <IconChip size={16} /> : <IconCloud size={16} />}<span>{local ? t.onDevice : t.inCloud} · {r.model} · {secs}</span></p>
      <details className="sent">{summary}<PromptText text={r.sent} /></details>
    </div>
  );
  return (
    <aside className={`receipt ${local ? 'is-local' : 'is-cloud'}`} aria-label={t.receipt}>
      <div className="receipt-head">
        <p className="receipt-title">{t.receipt}</p>
        <span className="receipt-badge">{local ? <IconChip size={14} /> : <IconCloud size={14} />}{local ? t.onDevice : t.inCloud}</span>
      </div>
      <dl className="receipt-grid">
        <div><dt>{t.modelLabel}</dt><dd className="mono" lang="en">{r.model}</dd></div>
        <div><dt>{t.timeLabel}</dt><dd className="mono">{secs}</dd></div>
        <div><dt>{t.redactedLabel}</dt><dd className="mono">{local ? t.none : n}</dd></div>
      </dl>
      <p className="receipt-note">{local ? t.localNote : t.cloudNote(n)}</p>
      <p className="receipt-why">{why}</p>
      <details className="sent">{summary}<PromptText text={r.sent} /></details>
    </aside>
  );
}

function PromptText({ text }: { text: string }) {
  const parts = text.split(/(\[[A-Z][A-Z0-9_]*\])/g);
  return (
    <pre lang="en">
      {parts.map((p, i) => /^\[[A-Z][A-Z0-9_]*\]$/.test(p) ? <mark key={i} className="ph">{p}</mark> : <span key={i}>{p}</span>)}
    </pre>
  );
}

function HybridPath({ rb, lang, allowCloud, device, ai, t }: { rb: Readback; lang: string; allowCloud: boolean; device: DeviceState; ai: AiState; t: Strings }) {
  const prompt = explainPrompt(rb, lang);
  const leak = scanPrompt(prompt);
  const planned = route(lang, prompt.length, allowCloud, device);
  const { rows, publicNames } = boundary(rb.entities);
  const done = ai.status === 'done' ? ai.receipt : null;
  const planMode = 'blocked' in planned ? null : planned.mode;
  const where = done
    ? (done.source === 'on_device' ? t.onDevice : t.inCloud)
    : (planMode ? t.modes[planMode] : t.whereDevice);
  return (
    <section className="path" aria-labelledby="path-h" lang={lang}>
      <h2 id="path-h" className="h-small">{t.pathTitle}</h2>
      <ol className="path-steps">
        <li className="path-step">
          <span className="path-num">1</span>
          <div>
            <span className="path-kicker">{t.whereDevice}</span>
            <strong>{t.stepRules}</strong>
            <p>{t.rulesDetail(t.verdict[rb.level])}</p>
          </div>
        </li>
        <li className="path-step">
          <span className="path-num">2</span>
          <div>
            <span className="path-kicker">{t.whereDevice}</span>
            <strong>{t.stepKeep}</strong>
            <p className={leak.ok ? 'leak-ok' : 'leak-bad'}>{leak.ok ? t.leakOk : t.leakBad}</p>
            {rows.length > 0 ? (
              <table className="boundary">
                <thead><tr><th scope="col">{t.staysHere}</th><th scope="col">{t.modelSees}</th></tr></thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.model}>
                      <td className="mono" title={row.title}>{row.local}</td>
                      <td><span className="ph">{row.model}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : <p>{t.noPrivate}</p>}
            {publicNames.length > 0 && <p>{t.publicKept(publicNames.join(', '))}</p>}
          </div>
        </li>
        <li className="path-step">
          <span className="path-num">3</span>
          <div>
            <span className="path-kicker">{where}</span>
            <strong>{t.stepExplain}</strong>
            <PathExplain planned={planned} done={done} t={t} leakOk={leak.ok} />
          </div>
        </li>
      </ol>
    </section>
  );
}

function PathExplain({ planned, done, t, leakOk }: { planned: Route | { blocked: string }; done: Receipt | null; t: Strings; leakOk: boolean }) {
  if (!leakOk) return <p>{t.leakBad}</p>;
  if ('blocked' in planned) return <p>{planned.blocked}</p>;
  const why = t.reasons[planned.key]?.(planned.vars) ?? planned.reason;
  if (!done) return <p><span className="mono">{planned.mode}</span> · {why}</p>;
  const drifted = done.mode !== planned.mode;
  return (
    <>
      <p><span className="mono">inferenceSource {done.source}</span> · {done.model} · <span className="mono">mode {done.mode}</span></p>
      <p>{t.reasons[done.reasonKey]?.(done.reasonVars) ?? done.reason}</p>
      {drifted && <p>{t.nextExplain}: <span className="mono">{planned.mode}</span> · {why}</p>}
    </>
  );
}
