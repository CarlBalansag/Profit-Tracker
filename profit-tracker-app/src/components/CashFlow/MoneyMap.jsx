// Where the money you've put in sits right now: still in stock, sold and on
// its way, delivered and waiting for the payout, or paid back to you. Small
// dots drift along each path (slowly, and only while the map is on screen).
// Phones get a stacked list instead of the flow picture.
import React, { useEffect, useRef } from 'react';
import { useInView } from 'motion/react';
import { useMatchMedia } from '../../hooks/useMatchMedia';

const W = 560;
const H = 236;
const SOURCE = { x: 0, y: 86, w: 120, h: 64 };
const TARGETS = [
  { key: 'stock', y: 2, color: 'var(--dp-warning-text)' },
  { key: 'onTheWay', y: 62, color: 'var(--dp-neutral-text)' },
  { key: 'awaiting', y: 122, color: 'var(--dp-info-text)' },
  { key: 'back', y: 182, color: 'var(--dp-green-text)' },
];
const TX = 250;
const TW = 160;
const TH = 52;
const DOTS = 12;

const fmt = (n) => `${Math.round(n ?? 0) < 0 ? '−' : ''}$${Math.abs(Math.round(n ?? 0)).toLocaleString('en-US')}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

const pathFor = (t) => {
  const sx = SOURCE.x + SOURCE.w;
  const sy = SOURCE.y + SOURCE.h / 2;
  const ty = t.y + TH / 2;
  return `M${sx} ${sy} C ${sx + 70} ${sy}, ${TX - 70} ${ty}, ${TX} ${ty}`;
};

// Older responses only had one "unpaid" number: show it all as waiting.
const stagesOf = (map) => {
  const split = map.onTheWay != null || map.awaitingPayout != null;
  return {
    onTheWay: split ? map.onTheWay || 0 : 0,
    onTheWayCount: split ? map.onTheWayCount || 0 : 0,
    awaiting: split ? map.awaitingPayout || 0 : map.unpaid || 0,
    awaitingCount: split ? map.awaitingPayoutCount || 0 : map.unpaidCount || 0,
  };
};

export default function MoneyMap({ map }) {
  const phone = useMatchMedia('(max-width: 639px)');
  const st = stagesOf(map);
  const values = { stock: map.inStock || 0, onTheWay: st.onTheWay, awaiting: st.awaiting, back: map.paidBack || 0 };
  const total = Object.values(values).reduce((a, b) => a + Math.max(0, b), 0);
  const share = (v) => (total > 0 ? Math.max(0, v) / total : 0);
  const labels = {
    stock: 'In stock',
    onTheWay: 'Sold, not delivered yet',
    awaiting: 'Waiting for payout',
    back: 'Paid back to you',
  };
  const notes = {
    stock: `${plural(map.stockUnits || 0, 'unit')} at cost, unsold`,
    onTheWay: st.onTheWayCount ? `${plural(st.onTheWayCount, 'sale')} shipping out` : 'Nothing shipping',
    awaiting: st.awaitingCount ? `${plural(st.awaitingCount, 'sale')} delivered, unpaid` : 'Nothing waiting',
    back: 'payouts received',
  };
  const aria = `Put in ${fmt(map.putIn)}: ${fmt(values.stock)} in stock, ${fmt(values.onTheWay)} sold and not delivered yet, `
    + `${fmt(values.awaiting)} delivered and waiting for payout, ${fmt(values.back)} paid back`;

  if (phone) {
    return (
      <div role="img" aria-label={aria}>
        <div className="flex items-baseline justify-between gap-3 pb-3 border-b border-[color:var(--dp-border)]">
          <span className="text-sm text-[var(--dp-text-label)]">Put in</span>
          <span className="text-xl font-bold tabular-nums text-[var(--dp-text-primary)]">{fmt(map.putIn)}</span>
        </div>
        <div className="mt-1 divide-y divide-[color:var(--dp-border)]" aria-hidden="true">
          {TARGETS.map((t) => (
            <div key={t.key} className="py-3">
              <div className="flex items-baseline justify-between gap-3">
                <span className="flex items-center gap-2 min-w-0 text-sm font-medium text-[var(--dp-text-primary)]">
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: t.color }} />
                  <span className="truncate">{labels[t.key]}</span>
                </span>
                <span className="shrink-0 text-base font-bold tabular-nums text-[var(--dp-text-primary)]">{fmt(values[t.key])}</span>
              </div>
              <div className="mt-1.5 h-1.5 rounded-full bg-[var(--dp-hover-bg)] overflow-hidden">
                <div className="h-full rounded-full" style={{ width: `${Math.round(share(values[t.key]) * 100)}%`, background: t.color }} />
              </div>
              <p className="mt-1 text-xs text-[var(--dp-text-muted)]">{notes[t.key]}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return <FlowMap map={map} values={values} share={share} labels={labels} notes={notes} aria={aria} />;
}

function FlowMap({ map, values, share, labels, notes, aria }) {
  const svgRef = useRef(null);
  const dotsRef = useRef(null);
  const inView = useInView(svgRef, { amount: 0.3 });

  useEffect(() => {
    if (!inView || !svgRef.current || !dotsRef.current) return undefined;
    const paths = Array.from(svgRef.current.querySelectorAll('path[data-flow]'));
    const lengths = paths.map((p) => p.getTotalLength?.() ?? 0);
    // More dots on the paths that carry more money.
    const weights = TARGETS.map((t) => Math.max(0.12, share(values[t.key])));
    const sum = weights.reduce((a, b) => a + b, 0);
    const dots = Array.from(dotsRef.current.children);
    const plan = dots.map((el, i) => {
      let acc = 0; let pi = 0;
      const pick = (i + 0.5) / dots.length;
      for (; pi < weights.length; pi += 1) { acc += weights[pi] / sum; if (pick <= acc) break; }
      pi = Math.min(pi, paths.length - 1);
      el.setAttribute('fill', TARGETS[pi].color);
      return { el, pi, t: (i * 0.37) % 1 };
    });
    let frame;
    let last = performance.now();
    const tick = (now) => {
      const dt = Math.min(now - last, 50) / 1000;
      last = now;
      plan.forEach((d) => {
        d.t = (d.t + dt * 0.22) % 1;
        const pt = paths[d.pi].getPointAtLength(d.t * lengths[d.pi]);
        d.el.setAttribute('cx', pt.x);
        d.el.setAttribute('cy', pt.y);
        d.el.setAttribute('opacity', Math.sin(d.t * Math.PI).toFixed(2));
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inView, values.stock, values.onTheWay, values.awaiting, values.back]);

  return (
    <div className="w-full overflow-x-auto">
      <svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="w-full min-w-[480px]" role="img" aria-label={aria}>
        {TARGETS.map((t) => (
          <path key={t.key} data-flow={t.key} d={pathFor(t)} fill="none" stroke={t.color} strokeOpacity={0.3}
            strokeWidth={3 + share(values[t.key]) * 16} strokeLinecap="round" />
        ))}
        <rect x={SOURCE.x} y={SOURCE.y} width={SOURCE.w} height={SOURCE.h} rx={12} fill="var(--dp-card-bg)" stroke="var(--dp-border-hover)" />
        <text x={SOURCE.x + 12} y={SOURCE.y + 22} fontSize={11} fill="var(--dp-text-label)">Put in</text>
        <text x={SOURCE.x + 12} y={SOURCE.y + 44} fontSize={17} fontWeight={700} fill="var(--dp-text-primary)">{fmt(map.putIn)}</text>
        {TARGETS.map((t) => (
          <g key={t.key}>
            <rect x={TX} y={t.y} width={TW} height={TH} rx={10} fill="var(--dp-card-bg)" stroke={t.color} strokeOpacity={0.55} />
            <text x={TX + 12} y={t.y + 20} fontSize={10.5} fill="var(--dp-text-label)">{labels[t.key]}</text>
            <text x={TX + 12} y={t.y + 40} fontSize={15} fontWeight={700} fill="var(--dp-text-primary)">{fmt(values[t.key])}</text>
            <text x={W} y={t.y + 30} fontSize={10.5} fill="var(--dp-text-muted)" textAnchor="end">{notes[t.key]}</text>
          </g>
        ))}
        <g ref={dotsRef} aria-hidden="true">
          {Array.from({ length: DOTS }, (_, i) => <circle key={i} r={2.8} cx={-10} cy={-10} />)}
        </g>
      </svg>
    </div>
  );
}
