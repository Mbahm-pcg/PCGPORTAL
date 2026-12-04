// src/tax-forms-form-ui.jsx — the W-4 / W-9 form the person fills on their phone (v23.52). No sign-in:
// opened from the private emailed link (?taxform=<token>). The official IRS form is filled on the server
// (tax-forms-form.mjs); this page collects the answers, shows the attestation word for word, and the
// typed-name signature. The SSN / TIN box is masked while typing unless they tap Show.
// v23.53 (user, 2026-12-04): TWO steps — 1) they sign the attestation first (typed name, signature drawn
// or typed, date), 2) then fill the form; that signature goes on the form too, and both are saved.
import { O, FONTS, getTheme } from './theme.js';
import { FinBanner, finStyles, FIN_CSS } from './finance-ui.jsx';
import { W4_ATTEST, W9_ATTEST, W4_FILING, W9_CLASSES, cleanW4, w4Problems, cleanW9, w9Problems, w4Step3, fmtSsn, fmtEin, digitsOf, attestProblems } from './tax-forms.mjs';
import { InlineSign } from './transfer-notice-ui.jsx';

const { useState, useEffect } = React;
const FN = '/.netlify/functions/tax-forms-form';
const api = async (qs, body) => {
  const res = await fetch(FN + (qs || ''), { method: body ? 'POST' : 'GET', cache: 'no-store', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const b = await res.json().catch(() => ({}));
  if (!res.ok && !b.expired) throw new Error(b.error || `HTTP ${res.status}`);
  return b;
};
const usd = (n) => '$' + Number(n || 0).toLocaleString('en-US');

export function TaxFormPage({ token }) {
  const th = getTheme(false);
  const S = finStyles(th);
  const [info, setInfo] = useState(null);
  const [err, setErr] = useState(null);
  const [f, setF] = useState({});
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [step, setStep] = useState('attest'); // 'attest' → 'form'
  useEffect(() => { api(`?t=${encodeURIComponent(token)}`).then(b => { setInfo(b); if (b.kind === 'w4') setF({ firstName: b.firstName || '', lastName: b.lastName || '' }); if (b.kind === 'w9') setF({ name: b.name || '', tinType: 'ssn' }); }).catch(e => setErr(e.message)); }, [token]);
  const set = (k) => (e) => setF(x => ({ ...x, [k]: e?.target ? (e.target.type === 'checkbox' ? e.target.checked : e.target.value) : e }));
  const page = (inner) => (
    <div style={{ minHeight: '100vh', background: th.bg, color: th.text, fontFamily: FONTS.body, padding: '1rem' }}>
      <style>{FIN_CSS}</style>
      <div style={{ maxWidth: 640, margin: '0 auto' }}>
        <div style={{ fontFamily: FONTS.heading, fontWeight: 900, color: O, fontSize: '1rem', margin: '0.4rem 0 0.8rem' }}>People Capital Group</div>
        {inner}
      </div>
    </div>);
  if (err) return page(<FinBanner th={th} tone="error">{err}</FinBanner>);
  if (!info) return page(<p style={{ color: th.muted }}>Loading…</p>);
  if (info.expired) return page(<FinBanner th={th} tone="warn">{info.error}</FinBanner>);
  const W4 = info.kind === 'w4';
  if (done || info.done) return page(<div style={{ ...S.panel, padding: '1.4rem', textAlign: 'center' }}><div style={{ fontWeight: 800, fontSize: '1.15rem', marginBottom: '0.4rem' }}>Thank you</div>Your Form {W4 ? 'W-4' : 'W-9'} was signed and sent to People Capital Group{W4 ? ' payroll' : ''}. You can close this page.</div>);

  const v = W4 ? cleanW4({ ...f, children: f.children, otherDependents: f.otherDependents }) : cleanW9(f);
  const probs = W4 ? w4Problems(v) : w9Problems(v);
  const label = (t, el, hint) => <label style={{ ...S.fieldLabel, display: 'grid', gap: 4 }}>{t}{el}{hint && <span style={{ fontSize: '0.75rem', color: th.muted, fontWeight: 400 }}>{hint}</span>}</label>;
  const input = (k, props = {}) => <input className="fin-input" value={f[k] ?? ''} onChange={set(k)} style={S.input} {...props} />;
  const sect = (title, children) => <div style={{ ...S.panel, padding: '1rem', display: 'grid', gap: '0.8rem', marginBottom: '0.9rem' }}><b style={{ fontSize: '0.95rem' }}>{title}</b>{children}</div>;
  const radio = (k, opts) => <div style={{ display: 'grid', gap: '0.4rem' }}>{opts.map(([val, t]) => <label key={val} style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', fontSize: '0.9rem', cursor: 'pointer' }}><input type="radio" name={k} checked={f[k] === val} onChange={() => setF(x => ({ ...x, [k]: val }))} style={{ accentColor: O, marginTop: 3 }} />{t}</label>)}</div>;
  const check = (k, t) => <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', fontSize: '0.9rem', cursor: 'pointer' }}><input type="checkbox" checked={!!f[k]} onChange={set(k)} style={{ accentColor: O, marginTop: 3 }} />{t}</label>;
  const tinKey = W4 ? 'ssn' : 'tin';
  const tinIsEin = !W4 && f.tinType === 'ein';
  const tinShown = (s) => (tinIsEin ? fmtEin(s) : fmtSsn(s));
  const tinBox = (
    <div style={{ display: 'flex', gap: '0.5rem' }}>
      <input className="fin-input" type={show ? 'text' : 'password'} value={show ? tinShown(f[tinKey] || '') : String(f[tinKey] || '')} inputMode="numeric" autoComplete="off" spellCheck={false}
        onChange={e => setF(x => ({ ...x, [tinKey]: digitsOf(e.target.value).slice(0, 9) }))}
        style={{ ...S.input, flex: 1, letterSpacing: '0.08em' }} placeholder={tinIsEin ? '12-3456789' : '123-45-6789'} />
      <button type="button" className="fin-btn" style={S.ghost} onClick={() => setShow(s => !s)}>{show ? 'Hide' : 'Show'}</button>
    </div>);
  const submit = async () => {
    setBusy(true); setErr(null);
    try { await api('', { t: token, values: W4 ? { ...f, children: Number(f.children) || 0, otherDependents: Number(f.otherDependents) || 0 } : f }); setDone(true); }
    catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const s3 = W4 ? w4Step3(v) : null;
  const lines = (t) => String(t).split('\n').map((part, j) => <span key={j} style={{ display: 'block', paddingLeft: j ? '1rem' : 0 }}>{part}</span>);
  const today = new Date().toLocaleDateString('en-US');

  if (step === 'attest') {
    const aProbs = attestProblems(v);
    return page(<>
      <h2 style={{ ...S.title, marginTop: 0 }}>{W4 ? 'ELECTRONIC SIGNATURE AND ATTESTATION - FORM W-4' : 'ELECTRONIC SIGNATURE AND CERTIFICATION - FORM W-9'}</h2>
      <p style={{ color: th.muted, fontSize: '0.88rem', marginTop: 0 }}>Step 1 of 2: read and sign this first. Then you'll fill in your Form {W4 ? 'W-4' : 'W-9'}.</p>
      {sect('', <>
        <span style={{ fontSize: '0.88rem' }}>By typing my name and clicking "Sign and Submit," I acknowledge and agree to the following:</span>
        <ol style={{ margin: 0, paddingLeft: '1.2rem', display: 'grid', gap: '0.5rem', fontSize: '0.86rem', lineHeight: 1.45 }}>
          {(W4 ? W4_ATTEST : W9_ATTEST).map(([h, t]) => <li key={h}><b>{h}.</b> {lines(t)}</li>)}
        </ol>
        {check('agreed', 'I have read and agree to the statements above')}
        {label(W4 ? 'Employee Name (typed)' : 'Name (typed)', input('signedName', { autoComplete: 'name' }))}
        {!W4 && label('Title (if signing for an entity)', input('title'))}
        <span style={S.fieldLabel}>{W4 ? 'Employee Signature' : 'Signature'}</span>
        {f.signature
          ? <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap' }}><img src={f.signature} alt="Your signature" style={{ height: 48, background: '#fff', border: `1px solid ${th.cardBorder}`, borderRadius: 8, padding: 4 }} />
              <button type="button" className="fin-btn" style={S.link} onClick={() => setF(x => ({ ...x, signature: '' }))}>Sign again</button></div>
          : <InlineSign th={th} can={!!String(f.signedName || '').trim()} blockedText="Type your name above first" label="Your" name={f.signedName || ''} onSign={(png) => setF(x => ({ ...x, signature: png }))} />}
        <span style={{ fontSize: '0.85rem' }}><b>Date:</b> {today}</span>
      </>)}
      {aProbs.length > 0 && <p style={{ fontSize: '0.8rem', color: th.muted }}>Still needed: {aProbs.join(', ')}</p>}
      <button type="button" className="fin-btn" disabled={aProbs.length > 0} onClick={() => { setStep('form'); window.scrollTo(0, 0); }}
        style={{ ...S.primary, width: '100%', minHeight: 48, fontSize: '1rem', opacity: aProbs.length ? 0.5 : 1, marginBottom: '2rem' }}>Sign and continue to the form</button>
    </>);
  }

  return page(<>
    <p style={{ color: th.muted, fontSize: '0.85rem', margin: '0 0 0.3rem' }}>Step 2 of 2</p>
    <h2 style={{ ...S.title, marginTop: 0 }}>Form {W4 ? 'W-4: Employee\'s Withholding Certificate (2026)' : 'W-9: Request for Taxpayer Identification Number and Certification'}</h2>
    <p style={{ color: th.muted, fontSize: '0.88rem', marginTop: 0 }}>{W4 ? 'This tells payroll how much federal income tax to withhold from your pay.' : 'People Capital Group needs this to pay you and to report those payments to the IRS.'} We fill in the official IRS form with your answers. Your {W4 ? 'Social Security number' : 'taxpayer number'} is encrypted and only payroll can see it. <a href={W4 ? 'https://www.irs.gov/forms-pubs/about-form-w-4' : 'https://www.irs.gov/forms-pubs/about-form-w-9'} target="_blank" rel="noreferrer" style={{ color: O }}>IRS instructions</a></p>
    {W4 ? <>
      {sect('Step 1: Your information', <>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>{label('First name and middle initial', input('firstName', { autoComplete: 'given-name' }))}{label('Last name', input('lastName', { autoComplete: 'family-name' }))}</div>
        {label('Social Security number', tinBox, 'Does your name match your Social Security card? If not, contact SSA at 800-772-1213.')}
        {label('Address', input('address', { autoComplete: 'street-address' }))}
        {label('City or town, state, and ZIP code', input('cityStateZip', { placeholder: 'Philadelphia, PA 19103' }))}
        <span style={S.fieldLabel}>Filing status</span>{radio('filing', W4_FILING)}
      </>)}
      {sect('Step 2: Multiple jobs or spouse works (only if it applies)', <>
        <span style={{ fontSize: '0.85rem', color: th.muted }}>If you hold more than one job, or you're married filing jointly and your spouse works: use the IRS estimator (www.irs.gov/W4App) for the most accurate result, or, if there are only two jobs in total, tick this box (do the same on the other job's W-4).</span>
        {check('twoJobs', 'There are only two jobs in total')}
      </>)}
      {sect('Step 3: Dependents (if your income will be $200,000 or less, $400,000 married filing jointly)', <>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>
          {label('Qualifying children under 17', input('children', { inputMode: 'numeric', placeholder: '0' }), `× $2,200 = ${usd(s3.a)}`)}
          {label('Other dependents', input('otherDependents', { inputMode: 'numeric', placeholder: '0' }), `× $500 = ${usd(s3.b)}`)}
        </div>
        {label('Other credits (optional)', input('otherCredits', { inputMode: 'decimal', placeholder: '$0' }), `Step 3 total: ${usd(s3.total)}`)}
      </>)}
      {sect('Step 4: Other adjustments (optional)', <>
        {label('(a) Other income (not from jobs), per year', input('otherIncome', { inputMode: 'decimal', placeholder: '$0' }))}
        {label('(b) Deductions (from the IRS Deductions Worksheet)', input('deductions', { inputMode: 'decimal', placeholder: '$0' }))}
        {label('(c) Extra withholding each pay period', input('extraWithholding', { inputMode: 'decimal', placeholder: '$0' }))}
        {check('exempt', 'I claim exemption from withholding for 2026 (only if you meet both IRS conditions; see the IRS instructions)')}
      </>)}
    </> : <>
      {sect('About you or your business', <>
        {label('1. Name (as shown on your income tax return)', input('name'))}
        {label('2. Business name / disregarded entity name, if different', input('businessName'))}
        <span style={S.fieldLabel}>3a. Federal tax classification</span>{radio('taxClass', W9_CLASSES)}
        {f.taxClass === 'llc' && label('LLC tax classification', <select className="fin-input" value={f.llcClass || ''} onChange={set('llcClass')} style={S.input}><option value="">Choose…</option><option value="C">C: C corporation</option><option value="S">S: S corporation</option><option value="P">P: Partnership</option></select>)}
        {f.taxClass === 'other' && label('Other (say which)', input('otherClass'))}
        {(f.taxClass === 'partnership' || f.taxClass === 'trust' || (f.taxClass === 'llc' && f.llcClass === 'P')) && check('foreignPartners', '3b. I have foreign partners, owners or beneficiaries (see IRS instructions)')}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem' }}>{label('4. Exempt payee code (if any)', input('exemptPayee'))}{label('FATCA exemption code (if any)', input('fatca'))}</div>
        {label('5. Address', input('address', { autoComplete: 'street-address' }))}
        {label('6. City, state, and ZIP code', input('cityStateZip'))}
      </>)}
      {sect('Part I: Taxpayer identification number', <>
        {radio('tinType', [['ssn', 'Social Security number (individuals, sole proprietors)'], ['ein', 'Employer identification number (businesses)']])}
        {tinBox}
      </>)}
    </>}
    {sect(W4 ? 'Step 5: Sign here' : 'Part II: Certification', <>
      <span style={{ fontSize: '0.85rem' }}>Your signature from step 1 goes on this form{W4 ? ' (Employee’s signature)' : ' (Signature of U.S. person)'}, dated {today}.</span>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.8rem', flexWrap: 'wrap' }}>
        {f.signature && <img src={f.signature} alt="Your signature" style={{ height: 44, background: '#fff', border: `1px solid ${th.cardBorder}`, borderRadius: 8, padding: 4 }} />}
        <span style={{ fontSize: '0.85rem' }}>{f.signedName}{!W4 && f.title ? `, ${f.title}` : ''}</span>
        <button type="button" className="fin-btn" style={S.link} onClick={() => { setStep('attest'); window.scrollTo(0, 0); }}>Change</button>
      </div>
    </>)}
    {err && <FinBanner th={th} tone="error">{err}</FinBanner>}
    {probs.length > 0 && <p style={{ fontSize: '0.8rem', color: th.muted }}>Still needed: {probs.join(', ')}</p>}
    <button type="button" className="fin-btn" disabled={busy || probs.length > 0} onClick={submit}
      style={{ ...S.primary, width: '100%', minHeight: 48, fontSize: '1rem', opacity: busy || probs.length ? 0.5 : 1, marginBottom: '2rem' }}>{busy ? 'Signing…' : 'Sign and Submit'}</button>
  </>);
}
