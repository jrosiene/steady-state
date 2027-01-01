import { useState } from 'react';
import type { PatientView, OrderCategory } from '../game/types';
import { ORDERS, ORDER_CATEGORIES } from '../game/orders';
import { clockTime } from '../game/clinical';

/**
 * Everything the player can do about this patient.
 *
 * Its own column, beside the chart rather than below it, because the order set
 * is long and the night is spent going back and forth between a number and the
 * thing you do about it.
 */
export function OrderPanel({
  view,
  onOrder,
  time,
}: {
  view: PatientView;
  onOrder: (orderId: string) => void;
  time: number;
}) {
  const p = view.runtime;
  const dead = p.status === 'died';

  return (
    <div className="scroll">
      <div className="detail">
        {p.orders.length > 0 && (
          <>
            <div className="section-title">Orders placed</div>
            <div className="active-orders">
              {p.orders.map((o) => (
                <span
                  key={o.id}
                  className={`order-chip${time < o.effectiveAt ? ' pending' : ''}`}
                  title={time < o.effectiveAt ? `Takes effect ${clockTime(o.effectiveAt)}` : undefined}
                >
                  {o.label}
                  {time < o.effectiveAt ? ' …' : ''}
                </span>
              ))}
            </div>
          </>
        )}

        <div className="section-title">Place an order</div>
        <OrderPalette patient={view} onOrder={onOrder} disabled={dead} />
      </div>
    </div>
  );
}

function OrderPalette({
  patient,
  onOrder,
  disabled,
}: {
  patient: PatientView;
  onOrder: (orderId: string) => void;
  disabled: boolean;
}) {
  const [tab, setTab] = useState<OrderCategory>('nursing');
  const [query, setQuery] = useState('');
  const p = patient.runtime;
  const placed = new Set(p.orders.map((o) => o.orderId));

  // Searching cuts across the categories, because the player searching for
  // "naloxone" does not know or care that it lives under Medications — and at
  // three in the morning, remembering which tab a drug is filed under is not the
  // skill this game is trying to teach.
  const needle = query.trim().toLowerCase();
  const visible = needle
    ? ORDERS.filter((o) =>
      `${o.label} ${o.detail}`.toLowerCase().includes(needle))
    : ORDERS.filter((o) => o.category === tab);

  return (
    <>
      <input
        className="order-search"
        type="search"
        value={query}
        placeholder="Search orders…"
        aria-label="Search orders"
        onChange={(e) => setQuery(e.target.value)}
      />

      {needle ? (
        <div className="order-search-note">
          {visible.length === 0
            ? 'Nothing matches that.'
            : `${visible.length} order${visible.length === 1 ? '' : 's'} matching “${query.trim()}”`}
          <button className="link-btn" onClick={() => setQuery('')}>clear</button>
        </div>
      ) : (
        <div className="order-tabs">
          {ORDER_CATEGORIES.map((c) => (
            <button
              key={c.id}
              className={`order-tab${c.id === tab ? ' active' : ''}`}
              onClick={() => setTab(c.id)}
            >
              {c.label}
            </button>
          ))}
        </div>
      )}

      {visible.map((o) => {
        const alreadyPlaced = o.once === true && placed.has(o.id);
        const locked = o.requiresIcu === true && p.location !== 'icu';
        return (
          <button
            key={o.id}
            className={`order-btn${alreadyPlaced ? ' placed' : ''}`}
            disabled={disabled || alreadyPlaced}
            onClick={() => onOrder(o.id)}
            title={locked ? 'Requires ICU-level care' : undefined}
          >
            <div className="ob-label">
              {o.label}
              {locked && <span className="lock">ICU only</span>}
              {alreadyPlaced && <span className="ob-lead">ordered</span>}
            </div>
            <div className="ob-detail">{o.detail}</div>
            {o.leadTimeSec > 0 && (
              <div className="ob-lead">
                ~{Math.round(o.leadTimeSec / 60)} min to take effect
              </div>
            )}
            {o.lab && (
              <div className="ob-lead">
                result in ~{Math.round(o.lab.turnaroundSec / 60)} min
              </div>
            )}
          </button>
        );
      })}
    </>
  );
}
