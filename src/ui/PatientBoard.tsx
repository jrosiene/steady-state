import type { PatientView } from '../game/types';
import { ageLabel } from '../game/clinical';
import { acuityOf, orderBoard, type BoardSort } from './board-order';

/**
 * The patient board.
 *
 * Deliberately shows only what a covering doctor would actually have: the last
 * charted vitals and how old they are. The acuity dot is computed from the true
 * physiology for monitored patients and from the last charted set otherwise, so
 * an unmonitored patient can look calm on this list while deteriorating in the
 * room.
 */
export function PatientBoard({
  views,
  selectedId,
  pinned,
  sort,
  onSelect,
  onTogglePin,
}: {
  views: PatientView[];
  selectedId: string | null;
  pinned: ReadonlySet<string>;
  sort: BoardSort;
  onSelect: (id: string) => void;
  onTogglePin: (id: string) => void;
}) {
  const ordered = orderBoard(views, pinned, sort);
  // Where the pinned block ends, so the eye has something to stop at.
  const pinnedCount = ordered.filter((v) => pinned.has(v.runtime.case.id)).length;

  return (
    <div className="scroll">
      {ordered.map((v, i) => (
        <PatientCard
          key={v.runtime.case.id}
          view={v}
          selected={v.runtime.case.id === selectedId}
          pinned={pinned.has(v.runtime.case.id)}
          lastPinned={pinnedCount > 0 && i === pinnedCount - 1}
          onSelect={onSelect}
          onTogglePin={onTogglePin}
        />
      ))}
    </div>
  );
}

function PatientCard({
  view,
  selected,
  pinned,
  lastPinned,
  onSelect,
  onTogglePin,
}: {
  view: PatientView;
  selected: boolean;
  pinned: boolean;
  lastPinned: boolean;
  onSelect: (id: string) => void;
  onTogglePin: (id: string) => void;
}) {
  const { runtime: p, displayVitals, vitalsAgeSec, live } = view;
  const dead = p.status === 'died';
  const acuity = acuityOf(view);

  return (
    <div className={`patient-row${lastPinned ? ' pin-boundary' : ''}`}>
      <button
        className={`patient-card${selected ? ' selected' : ''}${dead ? ' gone' : ''}`}
        onClick={() => onSelect(p.case.id)}
      >
        <div className="pc-top">
          <span className={`dot ${acuity}`} />
          <span className="pc-room">{p.case.room}</span>
          <span className="pc-name">{p.case.name}</span>
          {p.unread > 0 && <span className="badge">{p.unread}</span>}
        </div>

        <div className="pc-dx">{p.case.admissionDx}</div>

        <div className="pc-vitals">
          {dead ? (
            <span style={{ color: 'var(--dead)' }}>Deceased</span>
          ) : displayVitals ? (
            <>
              <span>{displayVitals.sbp}/{displayVitals.dbp}</span>
              <span>♥ {displayVitals.hr}{displayVitals.irregular ? ' irreg' : ''}</span>
              <span>SpO₂ {displayVitals.spo2}%</span>
            </>
          ) : (
            <span>No vitals charted</span>
          )}
        </div>

        <div className="pc-age">
          {p.case.age}{p.case.sex} ·{' '}
          {dead
            ? '—'
            : live
              ? 'monitored, live'
              : displayVitals
                ? `vitals ${ageLabel(vitalsAgeSec)}`
                : '—'}
          {p.location === 'icu' && !dead && <span className="tag icu" style={{ marginLeft: 6 }}>ICU</span>}
          {p.case.codeStatus === 'DNR/DNI' && <span className="tag dnr" style={{ marginLeft: 6 }}>DNR</span>}
        </div>
      </button>

      {/*
        Outside the card rather than inside it: a button cannot contain a button,
        and the card has to stay one — it is what the player clicks all night.
      */}
      <button
        className={`pin-btn${pinned ? ' pinned' : ''}`}
        onClick={() => onTogglePin(p.case.id)}
        aria-pressed={pinned}
        aria-label={pinned ? `Unpin ${p.case.name}` : `Pin ${p.case.name} to the top`}
        title={pinned ? 'Unpin' : 'Pin to the top of the list'}
      >
        ★
      </button>
    </div>
  );
}
