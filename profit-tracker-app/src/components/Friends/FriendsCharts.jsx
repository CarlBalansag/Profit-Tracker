import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { monotonePath, niceTicks } from '../../utils/trendPoints';
import { GrowBar } from '../Analytics/Motion';
import { dayLabel, feedDayLabel, money, signedMoney } from './friendsFormat';

// The Friends charts, drawn by hand in SVG in the Dashboard trend chart's
// style: a dashed, quiet grid, money on the left, 2px lines, dots at the
// ends. Each one follows the pointer, a tap or the arrow keys with a
// tooltip, and carries a visually hidden table of the same numbers.

const MotionPath = motion.path;
const MotionG = motion.g;
const DRAW = { duration: 1.2, ease: [0.65, 0, 0.35, 1], delay: 0.15 };
const LATE = { duration: 0.45, ease: 'easeOut', delay: 1.15 };
const FALLBACK_WIDTH = 600;
const LABEL_GAP = 30;

// $1.2k, -$300, $0.
const tickMoney = (v) => {
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  return a >= 1000 ? `${sign}$${(a / 1000).toFixed(a % 1000 ? 1 : 0)}k` : `${sign}$${Math.round(a)}`;
};

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(FALLBACK_WIDTH);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const w = Math.round(el.clientWidth) || FALLBACK_WIDTH;
      setWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    if (!('ResizeObserver' in window)) return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

function frame(width, height, values, rightPad) {
  const compact = width < 460;
  const ticks = niceTicks(Math.min(0, ...values), Math.max(1, ...values), 4);
  const P = { l: compact ? 42 : 52, t: 10, r: rightPad(compact), b: 28 };
  const pw = Math.max(10, width - P.l - P.r);
  const ph = Math.max(10, height - P.t - P.b);
  const y0 = ticks[0];
  const y1 = ticks[ticks.length - 1];
  const yAt = (v) => P.t + ph - ((v - y0) / (y1 - y0 || 1)) * ph;
  return { compact, ticks, P, pw, ph, yAt, y0 };
}

function Grid({ f }) {
  return f.ticks.map((t) => (
    <g key={t}>
      <line
        x1={f.P.l}
        x2={f.P.l + f.pw}
        y1={f.yAt(t)}
        y2={f.yAt(t)}
        stroke={t === 0 ? 'var(--dp-text-muted)' : 'var(--dp-border-hover)'}
        strokeOpacity={t === 0 ? 0.55 : 1}
        strokeDasharray={t === 0 ? undefined : '3 4'}
      />
      <text x={f.P.l - 8} y={f.yAt(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--dp-text-muted)">{tickMoney(t)}</text>
    </g>
  ));
}

// Pointer, tap and arrow keys pick an index; Escape or leaving clears it.
function usePicker(count, indexAt) {
  const [index, setIndex] = useState(null);
  const handlers = {
    onPointerMove: (e) => setIndex(indexAt(e)),
    onPointerDown: (e) => setIndex(indexAt(e)),
    onPointerLeave: (e) => { if (e.pointerType !== 'touch') setIndex(null); },
    onBlur: () => setIndex(null),
    onKeyDown: (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const left = e.key === 'ArrowLeft';
        setIndex((i) => Math.max(0, Math.min(count - 1, (i ?? (left ? count : -1)) + (left ? -1 : 1))));
      }
      if (e.key === 'Escape') setIndex(null);
    },
  };
  return [index, handlers];
}

function Tooltip({ title, rows, x, width, format }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const tip = ref.current;
    if (!tip) return;
    const w = tip.offsetWidth;
    let left = x + 14;
    if (left + w > width) left = x - w - 14;
    tip.style.left = `${Math.max(0, left)}px`;
  });
  return (
    <div
      ref={ref}
      role="status"
      className="pointer-events-none absolute top-2 z-[3] min-w-[168px] rounded-xl border border-[color:var(--dp-border-hover)] bg-[var(--dp-card-bg)] px-3 py-2 text-xs shadow-lg"
    >
      <b className="mb-1 block text-[var(--dp-text-primary)]">{title}</b>
      {rows.map((row) => (
        <div key={row.key} className="flex justify-between gap-4 py-px">
          <span className="flex min-w-0 items-center gap-1.5 text-[var(--dp-text-secondary)]">
            <i className="h-2 w-2 shrink-0 rounded-full" style={{ background: row.color }} aria-hidden="true" />
            <span className="truncate">{row.label}</span>
          </span>
          <b className="tabular-nums text-[var(--dp-text-primary)]">{format(row.value)}</b>
        </div>
      ))}
    </div>
  );
}

// The hiding class goes on a wrapper: a table ignores the 1px width it sets
// and would stick out past the right edge of a phone screen.
function NumbersTable({ label, head, rows }) {
  return (
    <div className="sr-only">
      <table>
        <caption>{label}</caption>
        <thead><tr>{head.map((h, i) => <th key={`${h}-${i}`} scope="col">{h}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row[0]}>{row.map((cell, i) => (i === 0 ? <th key={i} scope="row">{cell}</th> : <td key={i}>{cell}</td>))}</tr>)}</tbody>
      </table>
    </div>
  );
}

const axisDay = (key) => (feedDayLabel(key) === 'Today' ? 'Today' : dayLabel(key));

// One line per entry over the 30 days. `lines`: [{ key, label, short, color, values }].
export function TrendChart({ label, lines, days, area = false, endLabels = true, height = 260, format = signedMoney }) {
  const [ref, width] = useWidth();
  const hintId = useId();
  const reduced = useReducedMotion();
  const n = days.length;
  const f = useMemo(
    () => frame(width, height, lines.flatMap((l) => l.values), (compact) => (endLabels ? (compact ? 74 : 96) : 10)),
    [width, height, lines, endLabels],
  );
  const xAt = (i) => f.P.l + (n > 1 ? (i * f.pw) / (n - 1) : f.pw / 2);
  const indexAt = (e) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    return Math.max(0, Math.min(n - 1, Math.round(((x - f.P.l) / f.pw) * (n - 1))));
  };
  const [active, handlers] = usePicker(n, indexAt);
  const base = f.yAt(Math.max(0, f.y0));
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(f.pw / (f.compact ? 58 : 70)))));
  const xLabels = [];
  for (let i = n - 1; i >= 0; i -= every) xLabels.push(i);

  const ends = lines
    .map((l) => ({ l, y: f.yAt(l.values[n - 1] ?? 0) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i += 1) if (ends[i].y - ends[i - 1].y < LABEL_GAP) ends[i].y = ends[i - 1].y + LABEL_GAP;
  const over = ends.length ? ends[ends.length - 1].y - (f.P.t + f.ph) : 0;
  if (over > 0) ends.forEach((e) => { e.y -= over; });

  const later = reduced ? false : { opacity: 0 };
  return (
    <div className="relative">
      <div
        ref={ref}
        role="img"
        aria-label={label}
        aria-describedby={hintId}
        tabIndex={0}
        className="relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[var(--dp-accent)]"
        style={{ height, touchAction: 'pan-y' }}
        {...handlers}
      >
        <svg width={width} height={height} className="block select-none overflow-visible tabular-nums" style={{ fontFamily: 'inherit' }}>
          <Grid f={f} />
          {xLabels.map((i) => (
            <text key={days[i]} x={xAt(i)} y={height - 8} textAnchor={i === n - 1 ? 'end' : 'middle'} fontSize={11} fill="var(--dp-text-muted)">
              {axisDay(days[i])}
            </text>
          ))}
          {lines.map((l) => {
            const pts = l.values.map((v, i) => [xAt(i), f.yAt(v)]);
            const d = monotonePath(pts);
            const last = pts[pts.length - 1] || [xAt(0), base];
            return (
              <g key={l.key}>
                {area && pts.length > 1 && (
                  <MotionPath
                    d={`${d}L${last[0]},${base}L${pts[0][0]},${base}Z`}
                    fill={l.color}
                    fillOpacity={0.13}
                    initial={reduced ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.9, delay: 0.65 }}
                  />
                )}
                <MotionPath
                  data-line={l.key}
                  d={d}
                  fill="none"
                  stroke={l.color}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  initial={reduced ? false : { pathLength: 0 }}
                  animate={{ pathLength: 1 }}
                  transition={DRAW}
                />
                <MotionG initial={later} animate={{ opacity: 1 }} transition={LATE}>
                  <circle cx={last[0]} cy={last[1]} r={4} fill={l.color} stroke="var(--dp-card-bg)" strokeWidth={2} />
                </MotionG>
              </g>
            );
          })}
          {endLabels && ends.map(({ l, y }) => (
            <MotionG key={l.key} initial={later} animate={{ opacity: 1 }} transition={LATE}>
              <text x={f.P.l + f.pw + 10} y={y - 2} fontSize={12} fontWeight={700} fill="var(--dp-text-primary)">{l.short}</text>
              <text x={f.P.l + f.pw + 10} y={y + 12} fontSize={11.5} fill="var(--dp-text-secondary)">{format(l.values[n - 1] ?? 0)}</text>
            </MotionG>
          ))}
          {active !== null && (
            <g>
              <line x1={xAt(active)} x2={xAt(active)} y1={f.P.t} y2={f.P.t + f.ph} stroke="var(--dp-text-muted)" strokeDasharray="4 4" strokeOpacity={0.7} />
              {lines.map((l) => (
                <circle key={l.key} cx={xAt(active)} cy={f.yAt(l.values[active] ?? 0)} r={5} fill={l.color} stroke="var(--dp-card-bg)" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
        <span id={hintId} className="sr-only">Use the left and right arrow keys to read each day.</span>
      </div>
      {active !== null && lines.length > 0 && (
        <Tooltip
          title={feedDayLabel(days[active])}
          rows={lines.map((l) => ({ key: l.key, label: l.label, color: l.color, value: l.values[active] ?? 0 })).sort((a, b) => b.value - a.value)}
          x={xAt(active)}
          width={width}
          format={format}
        />
      )}
      <NumbersTable
        label={label}
        head={['Day', ...lines.map((l) => l.label)]}
        rows={days.map((day, i) => [dayLabel(day), ...lines.map((l) => format(l.values[i] ?? 0))])}
      />
    </div>
  );
}

// Grouped bars per week. `series`: [{ label, color, values }] (one value per week).
export function WeekBars({ label, weeks, series, format = money, height = 220 }) {
  const [ref, width] = useWidth();
  const hintId = useId();
  const n = weeks.length;
  const k = series.length;
  const f = useMemo(() => frame(width, height, series.flatMap((s) => s.values), () => 10), [width, height, series]);
  const band = f.pw / Math.max(1, n);
  const gap = 2;
  const bw = Math.max(6, Math.min(30, (band * 0.66 - gap * (k - 1)) / Math.max(1, k)));
  const left = (i) => f.P.l + i * band + (band - (bw * k + gap * (k - 1))) / 2;
  const base = f.yAt(0);
  const indexAt = (e) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    return Math.max(0, Math.min(n - 1, Math.floor((x - f.P.l) / band)));
  };
  const [active, handlers] = usePicker(n, indexAt);
  const tick = (w) => (band < 58 ? w.tiny : f.compact || band < 90 ? w.short : w.label);

  return (
    <div className="relative">
      <div
        ref={ref}
        role="img"
        aria-label={label}
        aria-describedby={hintId}
        tabIndex={0}
        className="relative rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-[var(--dp-accent)]"
        style={{ height, touchAction: 'pan-y' }}
        {...handlers}
      >
        <svg width={width} height={height} className="block select-none overflow-visible tabular-nums" style={{ fontFamily: 'inherit' }}>
          {active !== null && <rect x={f.P.l + active * band + 2} y={f.P.t} width={Math.max(0, band - 4)} height={f.ph} rx={8} fill="var(--dp-hover-bg)" />}
          <Grid f={f} />
          {weeks.map((w, i) => (
            <g key={w.from}>
              <text x={f.P.l + i * band + band / 2} y={height - 8} textAnchor="middle" fontSize={11} fill="var(--dp-text-muted)">{tick(w)}</text>
              {series.map((s, j) => {
                const v = s.values[i] || 0;
                const y = f.yAt(Math.max(0, v));
                const h = Math.abs(f.yAt(v) - base);
                const x = left(i) + j * (bw + gap);
                const r = Math.min(4, bw / 2, h);
                if (h <= 0.5) return null;
                const d = v >= 0
                  ? `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + bw - r}Q${x + bw},${y} ${x + bw},${y + r}V${base}Z`
                  : `M${x},${base}V${base + h - r}Q${x},${base + h} ${x + r},${base + h}H${x + bw - r}Q${x + bw},${base + h} ${x + bw},${base + h - r}V${base}Z`;
                return (
                  <MotionPath
                    key={s.label}
                    data-bar={`${s.label}-${w.from}`}
                    d={d}
                    fill={s.color}
                    style={{ transformBox: 'fill-box', transformOrigin: v >= 0 ? '50% 100%' : '50% 0%' }}
                    initial={{ scaleY: 0 }}
                    animate={{ scaleY: 1 }}
                    transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1], delay: 0.18 + i * 0.07 + j * 0.035 }}
                  />
                );
              })}
            </g>
          ))}
        </svg>
        <span id={hintId} className="sr-only">Use the left and right arrow keys to read each week.</span>
      </div>
      {active !== null && (
        <Tooltip
          title={weeks[active].label}
          rows={series.map((s) => ({ key: s.label, label: s.label, color: s.color, value: s.values[active] || 0 }))}
          x={f.P.l + active * band + band / 2}
          width={width}
          format={format}
        />
      )}
      <NumbersTable
        label={label}
        head={['Week', ...series.map((s) => s.label)]}
        rows={weeks.map((w, i) => [w.label, ...series.map((s) => format(s.values[i] || 0))])}
      />
    </div>
  );
}

// Where someone buys or sells: one row per place with its money, its share
// of the total and a bar that grows. Empty: says so.
export function PlaceBars({ label, rows, color, format = money }) {
  if (!rows?.length) return <p className="text-sm text-[var(--dp-text-muted)]">Nothing in the last 30 days.</p>;
  const max = Math.max(1, ...rows.map((r) => r.value));
  const total = rows.reduce((t, r) => t + r.value, 0) || 1;
  return (
    <ul aria-label={label} className="grid gap-3">
      {rows.map((r, i) => (
        <li key={`${r.name}-${i}`} className="min-w-0">
          <div className="flex items-baseline justify-between gap-3 text-[13px]">
            <span className="min-w-0 truncate font-semibold text-[var(--dp-text-primary)]">{r.name}</span>
            <span className="shrink-0 tabular-nums">
              <b className="text-[var(--dp-text-primary)]">{format(r.value)}</b>
              <small className="ml-1.5 text-[11.5px] text-[var(--dp-text-muted)]">{Math.round((r.value / total) * 100)}%</small>
            </span>
          </div>
          <div className="mt-1.5">
            <GrowBar pct={Math.max(3, (r.value / max) * 100)} color={color} height={6} delay={0.26 + i * 0.045} />
          </div>
        </li>
      ))}
    </ul>
  );
}
