import type { PatientView, LabResult, Vitals } from '../game/types';
import { ageLabel, clockTime, isAbnormal, swanNumbers } from '../game/clinical';
import { HandoffCard } from './HandoffCard';

/**
 * Everything that is known about this patient.
 *
 * Deliberately separate from the orders. The two were one scrolling column, and
 * the consequence was a player who spent the night travelling between them:
 * read the vitals at the top, scroll past the chart to the order palette at the
 * bottom, place the order, scroll back up to see what it did. Data and action
 * are the two halves of the same decision and they belong side by side.
 */
export function PatientData({ view }: { view: PatientView }) {
  const { runtime: p, displayVitals, vitalsAgeSec, live } = view;
  const dead = p.status === 'died';

  return (
    <div className="scroll">
      <div className="detail">
        <div className="section-title">Patient</div>
        <div className="chart-line">
          <strong>{p.case.name}</strong>, {p.case.age}{p.case.sex} · Room {p.case.room}
          <br />
          {p.case.admissionDx}
          <br />
          <span style={{ color: 'var(--text-faint)' }}>
            {p.case.history.join(' · ')}
          </span>
          <br />
          <span style={{ color: 'var(--text-faint)' }}>
            Allergies: {p.case.allergies} · {p.case.codeStatus}
          </span>
        </div>

        <details className="handoff-details">
          <summary>Day team handoff</summary>
          <HandoffCard handoff={p.case.handoff} compact />
        </details>

        {p.case.medications.length > 0 && (
          <details className="handoff-details">
            <summary>Medications ({p.case.medications.length})</summary>
            <div className="med-list">
              {p.case.medications.map((m) => {
                // Held rather than removed: "we stopped the beta-blocker at 23:00"
                // is something the morning team needs to be able to read.
                const held = p.heldMeds.some((h) => m.name.toLowerCase().includes(h));
                return (
                  <div key={m.name} className={`med${held ? ' held' : ''}`}>
                    <span className="med-name">{m.name}</span>
                    <span className="med-detail">{m.detail}</span>
                    <span className="med-since">{held ? 'held by you overnight' : m.since}</span>
                  </div>
                );
              })}
            </div>
          </details>
        )}

        <div className="section-title">Vitals</div>
        <VitalsCard vitals={displayVitals} ageSec={vitalsAgeSec} live={live} dead={dead} />

        {p.swan && !dead && (
          <>
            <div className="section-title">Pulmonary artery catheter</div>
            <SwanCard view={view} />
          </>
        )}

        {p.labs.length > 0 && (
          <>
            <div className="section-title">Results</div>
            {[...p.labs].reverse().map((l) => (
              <LabCard key={l.id} lab={l} />
            ))}
          </>
        )}

        {p.case.priorLabs.length > 0 && (
          <details className="handoff-details">
            {/* Folded away rather than absent. What the day team already drew is
                often the answer — the afternoon gas on a COPD patient, the sputum
                sensitivities behind the antibiotic that is running — and it is
                also the last thing a covering doctor thinks to look for. */}
            <summary>Earlier today ({p.case.priorLabs.length} results)</summary>
            {[...p.case.priorLabs]
              .sort((a, b) => b.drawnAt - a.drawnAt)
              .map((l) => <LabCard key={l.id} lab={l} />)}
          </details>
        )}

        {p.pendingLabs.length > 0 && (
          <>
            <div className="section-title">Pending</div>
            <div className="active-orders">
              {p.pendingLabs.map((l, i) => (
                <span key={i} className="order-chip pending">
                  {l.panel} · back ~{clockTime(l.resultsAt)}
                </span>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function VitalsCard({
  vitals,
  ageSec,
  live,
  dead,
}: {
  vitals: Vitals | null;
  ageSec: number;
  live: boolean;
  dead: boolean;
}) {
  if (dead) {
    return <div className="vitals-card"><div className="empty" style={{ padding: 14 }}>Patient deceased.</div></div>;
  }
  if (!vitals) {
    return <div className="vitals-card"><div className="empty" style={{ padding: 14 }}>No vitals charted.</div></div>;
  }

  // Staleness is the point of this component: an hours-old set of vitals is a
  // statement about a patient who no longer exists.
  const staleClass = live ? '' : ageSec > 7200 ? ' very-stale' : ageSec > 3600 ? ' stale' : '';

  return (
    <div className="vitals-card">
      <div className={`staleness${staleClass}`}>
        {live ? (
          <>
            <span className="dot ok" />
            <span>LIVE · continuous monitoring</span>
          </>
        ) : (
          <span>Charted {clockTime(vitals.time)} · {ageLabel(ageSec)}</span>
        )}
      </div>

      <div className="vitals-grid">
        <Vital
          label="BP"
          value={`${vitals.sbp}/${vitals.dbp}`}
          bad={vitals.map < 60}
          warn={vitals.map < 70}
        />
        <Vital label="MAP" value={vitals.map} bad={vitals.map < 60} warn={vitals.map < 70} />
        <Vital label={vitals.irregular ? 'HR irreg' : 'HR'} value={vitals.hr} bad={vitals.hr > 130 || vitals.hr < 45} warn={vitals.hr > 110 || vitals.irregular === true} />
        <Vital label="RR" value={vitals.rr} bad={vitals.rr > 30 || vitals.rr < 8} warn={vitals.rr > 22 || vitals.rr < 10} />
        <Vital label="SpO₂" value={`${vitals.spo2}%`} bad={vitals.spo2 < 88} warn={vitals.spo2 < 93} />
        <Vital label="Temp" value={vitals.tempC.toFixed(1)} bad={vitals.tempC >= 39} warn={vitals.tempC >= 38.3 || vitals.tempC < 36} />
      </div>

      <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-faint)', fontFamily: 'var(--mono)' }}>
        O₂: {vitals.o2}
      </div>
    </div>
  );
}

/**
 * The invasive numbers, for the one patient somebody floated a catheter on.
 *
 * Always live: a transducer does not go stale, which is most of the reason the
 * line is there. The reference ranges are the ones a unit works to, so a wedge
 * of 28 and a cardiac index of 1.8 read as the two halves of cardiogenic shock
 * rather than as four digits on a monitor.
 */
function SwanCard({ view }: { view: PatientView }) {
  const s = swanNumbers(view.snapshot, view.runtime.params);
  return (
    <div className="vitals-card">
      <div className="staleness">
        <span className="dot ok" />
        <span>LIVE · transduced</span>
      </div>
      <div className="vitals-grid swan-grid">
        <Vital label="RA" value={s.ra.toFixed(0)} warn={s.ra > 12} bad={s.ra > 18} />
        <Vital
          label="PA"
          value={`${s.paSystolic.toFixed(0)}/${s.paDiastolic.toFixed(0)}`}
          warn={s.paMean > 25}
          bad={s.paMean > 40}
        />
        <Vital label="PA mean" value={s.paMean.toFixed(0)} warn={s.paMean > 25} bad={s.paMean > 40} />
        <Vital label="Wedge" value={s.pcwp.toFixed(0)} warn={s.pcwp > 18} bad={s.pcwp > 25} />
        <Vital label="CO" value={s.co.toFixed(1)} warn={s.co < 4} bad={s.co < 2.5} />
        <Vital label="CI" value={s.ci.toFixed(1)} warn={s.ci < 2.2} bad={s.ci < 1.8} />
        <Vital label="SVR" value={s.svr.toFixed(0)} warn={s.svr < 800 || s.svr > 1400} />
        <Vital label="PVR" value={s.pvr.toFixed(0)} warn={s.pvr > 240} bad={s.pvr > 400} />
        <Vital label="SvO₂" value={`${s.svO2.toFixed(0)}%`} warn={s.svO2 < 65} bad={s.svO2 < 55} />
      </div>
      <div style={{ marginTop: 8, fontSize: 11, color: 'var(--text-faint)', fontFamily: 'var(--mono)' }}>
        TPG {s.tpg.toFixed(0)} mmHg · resistances in dyne·s·cm⁻⁵
      </div>
    </div>
  );
}

function Vital({
  label,
  value,
  warn,
  bad,
}: {
  label: string;
  value: string | number;
  warn?: boolean;
  bad?: boolean;
}) {
  return (
    <div className={`vital${bad ? ' bad' : warn ? ' warn' : ''}`}>
      <div className="vital-label">{label}</div>
      <div className="vital-value">{value}</div>
    </div>
  );
}

function LabCard({ lab }: { lab: LabResult }) {
  return (
    <div className="lab-card">
      <div className="lab-head">
        <span className="lab-panel-name">{lab.panel}</span>
        <span className="lab-time">drawn {clockTime(lab.drawnAt)}</span>
      </div>
      {lab.impression ? (
        <div className="lab-impression">{lab.impression}</div>
      ) : (
        <div className="lab-values">
          {lab.values.map((v) => (
            <span
              key={v.label}
              className={`lab-value${v.critical ? ' critical' : isAbnormal(v) ? ' abnormal' : ''}`}
            >
              <span className="lv-label">{v.label} </span>
              <span className="lv-num">{v.value.toFixed(v.decimals)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
