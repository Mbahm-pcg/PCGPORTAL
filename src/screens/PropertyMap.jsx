// src/screens/PropertyMap.jsx — Property Management: the leases on a map.
// Uses what the portal already has: Leaflet (loaded in index.html, `window.L`) and the same map
// tiles as the Operations Map (StoreMap.jsx), plus the stores' known locations (STORE_COORDS in
// app.jsx, keyed by store number). A lease is placed at its property's own latitude / longitude
// when it has one, otherwise at its store's location (../pm-view.mjs leasePoints, tested).
import { card, microLabel, sectionTitle } from '../theme.js';
import { STORE_COORDS } from '../../app.jsx';
import { leasePoints, sideLabel, counterparty, fmtDate } from '../pm-view.mjs';
import { GREEN, BLUE, PURPLE, money, linkButton, Chip } from './PropertyBits.jsx';

const { useEffect, useState, useMemo, useRef } = React;
const TILES = (dark) => (dark
  ? ['https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', { attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors © <a href="https://carto.com/attributions">CARTO</a>', maxZoom: 19, subdomains: 'abcd', detectRetina: true }]
  : ['https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors', maxZoom: 18 }]);
const colorOf = (list) => {
  const inn = list.some(l => l.direction === 'receivable'), out = list.some(l => l.direction !== 'receivable');
  return inn && out ? PURPLE : inn ? GREEN : BLUE;
};

export function PropertyMap({ th, leases, properties, onOpen }) {
  const [side, setSide] = useState('');
  const [ended, setEnded] = useState(false);
  const [picked, setPicked] = useState(null); // 'lat,lng' of the point clicked
  const [showMissing, setShowMissing] = useState(false);
  const box = useRef(null), map = useRef(null), tiles = useRef(null), layer = useRef(null), fitted = useRef(false);
  const hasMap = typeof window !== 'undefined' && !!window.L;

  const wanted = useMemo(() => (leases || []).filter(l => (!side || l.direction === side) && (ended || (l.status !== 'expired' && l.status !== 'terminated' && l.status !== 'inactive'))), [leases, side, ended]);
  const { points, missing } = useMemo(() => leasePoints(wanted, properties, STORE_COORDS), [wanted, properties]);
  const keyOf = (p) => `${p.lat},${p.lng}`;
  const chosen = points.find(p => keyOf(p) === picked) || null;

  useEffect(() => {
    const L = window.L;
    if (!L || !box.current || map.current) return undefined;
    map.current = L.map(box.current, { zoomControl: true, scrollWheelZoom: true }).setView([40.12, -75.18], 10);
    layer.current = L.layerGroup().addTo(map.current);
    return () => { if (map.current) { map.current.remove(); map.current = null; tiles.current = null; layer.current = null; } };
  }, []);
  useEffect(() => {
    const L = window.L;
    if (!L || !map.current) return;
    if (tiles.current) tiles.current.remove();
    const [url, options] = TILES(th.dark);
    tiles.current = L.tileLayer(url, options).addTo(map.current);
  }, [th.dark]);
  useEffect(() => {
    const L = window.L;
    if (!L || !map.current || !layer.current) return;
    layer.current.clearLayers();
    for (const p of points) {
      const color = colorOf(p.leases);
      const on = keyOf(p) === picked;
      const marker = L.circleMarker([p.lat, p.lng], { radius: on ? 11 : 8, color: on ? th.text : '#ffffff', weight: 2, fillColor: color, fillOpacity: 0.9 });
      // The label is set as text, never as HTML, so a lease name can only ever be shown, not run.
      const label = document.createElement('div');
      label.textContent = p.leases.length === 1 ? p.leases[0].name : `${p.leases.length} leases: ${p.leases.map(l => l.name).join(', ')}`;
      marker.bindTooltip(label);
      marker.on('click', () => setPicked(keyOf(p)));
      marker.addTo(layer.current);
    }
    if (points.length && !fitted.current) {
      fitted.current = true;
      map.current.fitBounds(L.latLngBounds(points.map(p => [p.lat, p.lng])).pad(0.15), { maxZoom: 14 });
    }
  }, [points, picked, th.text]);

  const legend = (color, label) => (
    <span key={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: th.muted }}>
      <span style={{ width: 12, height: 12, borderRadius: 999, background: color, border: '2px solid #fff', boxShadow: '0 0 0 1px rgba(0,0,0,0.25)' }} />{label}
    </span>
  );
  const placed = points.reduce((n, p) => n + p.leases.length, 0);

  return (
    <div>
      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center', marginBottom: '0.6rem' }}>
        <Chip th={th} on={side === ''} label="All" onClick={() => setSide('')} />
        <Chip th={th} on={side === 'payable'} label="We pay" onClick={() => setSide('payable')} />
        <Chip th={th} on={side === 'receivable'} label="Pays us" onClick={() => setSide('receivable')} />
        <span style={{ width: 8 }} />
        <Chip th={th} on={ended} label="Include expired leases" onClick={() => setEnded(v => !v)} />
        <span style={{ flex: 1 }} />
        {legend(BLUE, 'We pay')}{legend(GREEN, 'Pays us')}{legend(PURPLE, 'Both at one place')}
      </div>

      {!hasMap ? <div style={{ ...card(th), padding: '1rem', color: th.muted, marginBottom: '0.75rem' }}>The map could not be loaded. Check your connection and refresh the page.</div> : (
        <div style={{ ...card(th), overflow: 'hidden', marginBottom: '0.75rem' }}>
          <div ref={box} role="application" aria-label="Map of leases" style={{ height: 'min(62vh, 560px)', minHeight: 320, width: '100%' }} />
        </div>
      )}
      <div style={{ fontSize: '0.78rem', color: th.muted, marginBottom: '0.75rem' }}>
        {placed} of {wanted.length} lease{wanted.length === 1 ? '' : 's'} on the map. Click a dot to see its leases.
      </div>

      {chosen && (
        <div style={{ ...card(th), padding: '0.8rem 1rem', marginBottom: '0.75rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', alignItems: 'baseline' }}>
            <div style={sectionTitle(th)}>{[chosen.leases[0].address, chosen.leases[0].city, chosen.leases[0].state].filter(Boolean).join(', ') || chosen.leases[0].property_name || 'Selected place'}</div>
            <button style={linkButton(th, { fontSize: '0.78rem' })} onClick={() => setPicked(null)}>Close</button>
          </div>
          {chosen.leases.map(l => (
            <div key={l.id} style={{ borderTop: `1px solid ${th.cardBorder}`, padding: '0.5rem 0', marginTop: '0.5rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ flex: '1 1 260px' }}>
                <div style={{ fontWeight: 700, color: th.text, fontSize: '0.9rem' }}>{l.name}</div>
                <div style={{ color: th.muted, fontSize: '0.78rem' }}>
                  {[sideLabel(l), counterparty(l), l.monthly_base_rent != null && `${money(l.monthly_base_rent)} a month`, l.expiration_date && `expires ${fmtDate(l.expiration_date)}`, l.pc_number && `store ${l.pc_number}`].filter(Boolean).join(' · ')}
                </div>
              </div>
              <button style={linkButton(th)} onClick={() => onOpen(l.id)}>Open lease</button>
            </div>
          ))}
        </div>
      )}

      {missing.length > 0 && (
        <div style={{ ...card(th), padding: '0.8rem 1rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'baseline' }}>
            <div style={{ fontSize: '0.85rem', color: th.text }}><b>{missing.length} lease{missing.length === 1 ? ' is' : 's are'} not on the map.</b> The property has no map location, and no store number that matches a store.</div>
            <button style={linkButton(th, { fontSize: '0.8rem' })} aria-expanded={showMissing} onClick={() => setShowMissing(v => !v)}>{showMissing ? 'Hide the list' : 'Show the list'}</button>
          </div>
          {showMissing && missing.map(l => (
            <div key={l.id} style={{ borderTop: `1px solid ${th.cardBorder}`, padding: '0.4rem 0', marginTop: '0.4rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ flex: '1 1 260px', fontSize: '0.85rem', color: th.text }}>{l.name}<span style={{ color: th.muted }}>{[l.address, l.city, l.state].filter(Boolean).length ? ` · ${[l.address, l.city, l.state].filter(Boolean).join(', ')}` : ''}</span></div>
              <button style={linkButton(th)} onClick={() => onOpen(l.id)}>Open lease</button>
            </div>
          ))}
          {showMissing && <div style={microLabel(th, { marginTop: 8, textTransform: 'none', letterSpacing: 0, fontWeight: 400 })}>To place one, give its property a store number that matches a store.</div>}
        </div>
      )}
    </div>
  );
}
