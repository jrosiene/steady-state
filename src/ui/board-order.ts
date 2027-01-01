import type { PatientView } from '../game/types';
import { acuityLabel } from '../game/clinical';

/**
 * How the board is ordered.
 *
 * Room order is the default because it is how a ward is actually walked and it
 * does not move under the player's hand. The other two are for the moments when
 * the list is long: forty patients on three floors is more than anyone holds in
 * their head, and being able to bring the sick ones, or the ones who have paged,
 * to the top is the difference between a list and a pile.
 */
export type BoardSort = 'room' | 'acuity' | 'unread';

export const BOARD_SORTS: { id: BoardSort; label: string }[] = [
  { id: 'room', label: 'Room' },
  { id: 'acuity', label: 'Sickest first' },
  { id: 'unread', label: 'Unread first' },
];

/** Worst to best, for sorting. */
const ACUITY_RANK: Record<string, number> = {
  critical: 0, unstable: 1, watch: 2, ok: 3, gone: 4,
};

/**
 * Pinned patients first, then whatever order the player asked for.
 *
 * Pinning is a working-memory aid rather than a clinical judgement: the two
 * people you have decided to keep an eye on stay at the top whatever the sort is
 * doing underneath them — including when they look well, which is exactly when a
 * sort by acuity would have dropped them off the bottom of the screen.
 */
export function orderBoard(
  views: PatientView[],
  pinned: ReadonlySet<string>,
  sort: BoardSort,
): PatientView[] {
  const key = (v: PatientView): number[] => {
    const acuity = ACUITY_RANK[acuityOf(v)] ?? 3;
    const unread = v.runtime.unread > 0 ? 0 : 1;
    switch (sort) {
      case 'acuity': return [acuity, unread];
      case 'unread': return [unread, acuity];
      default: return [0];
    }
  };

  return [...views]
    .map((v, i) => ({ v, i }))
    .sort((a, b) => {
      const pinDiff = Number(pinned.has(b.v.runtime.case.id)) - Number(pinned.has(a.v.runtime.case.id));
      if (pinDiff !== 0) return pinDiff;
      const ka = key(a.v);
      const kb = key(b.v);
      for (let n = 0; n < ka.length; n++) {
        if (ka[n] !== kb[n]) return ka[n] - kb[n];
      }
      // Ties keep the ward's own order, which is by room.
      return a.i - b.i;
    })
    .map((e) => e.v);
}

/** The acuity class the board shows, from whatever the player is entitled to see. */
export function acuityOf(view: PatientView): string {
  if (view.runtime.status === 'died') return 'gone';
  return view.live
    ? acuityLabel(view.snapshot, view.runtime.case.baselineDrive)
    : acuityFromVitals(view.displayVitals);
}

/**
 * Acuity inferred from charted numbers alone.
 *
 * Intentionally cruder than `acuityLabel`, which sees lactate and cardiac
 * output. A blood pressure cuff cannot detect occult hypoperfusion, and neither
 * can this — so an unmonitored patient can sit at the bottom of a sorted list
 * while deteriorating in the room, which is the point.
 */
export function acuityFromVitals(v: PatientView['displayVitals']): string {
  if (!v) return 'ok';
  if (v.map < 55 || v.spo2 < 88 || v.hr > 130) return 'critical';
  if (v.map < 65 || v.spo2 < 91 || v.hr > 115) return 'unstable';
  if (v.map < 72 || v.spo2 < 94 || v.hr > 100 || v.tempC >= 38.3) return 'watch';
  return 'ok';
}
