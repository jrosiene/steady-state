import type {
  CaseEvent, CodeStatus, HandoffSeverity, InheritedMed, InterventionSpec,
  LabValue, PageObservation, PriorLab, Setting,
} from '../types';
import type { HemodynamicParams, Snapshot } from '../../engine/types';
import type { Rng } from './rng';
import type { Voice } from './voice';
import { AF_LABEL_PREFIX, O2_LABEL_PREFIX, OPIOID_LABEL_PREFIX } from '../orders';
import { bloodLossScale, insultScale, lerp, onsetScale, varyAxis, type Severity } from './severity';

const MIN = 60;
const HOUR = 3600;

/**
 * Everything an archetype needs to know about the person it has been assigned to.
 * The clinical content is written against this rather than against a fixed
 * patient, which is the whole point of the split.
 */
export interface ArchetypeContext {
  /** Continuous, 0 (mildest form worth paging about) to 1 (as bad as it gets). */
  severity: Severity;
  rng: Rng;
  voice: Voice;
  name: string;
  room: string;
  age: number;
  /** Sim-time at which this case first declares itself. */
  declareAt: number;
}

/** The raw material of a handoff, before quality is applied to it. */
export interface HandoffDraft {
  severityCall: HandoffSeverity;
  summary: string;
  todo: string[];
  /** Everything a conscientious day team would have written down. */
  contingencies: string[];
  /**
   * Guidance that is confidently wrong. Used when the handoff is merely adequate:
   * a day team who has anchored on the wrong diagnosis writes fluent, specific,
   * misleading advice, which is more dangerous than writing nothing.
   */
  misleading?: string;
}

export interface CaseArchetype {
  /** Stable identifier. Tests reference this, never a patient name. */
  id: string;
  label: string;
  /**
   * How much trouble this case can cause, used to compose a balanced ward.
   * 'benign' never deteriorates; 'critical' can kill within the shift.
   */
  tier: 'benign' | 'ward' | 'critical';
  ageRange: [number, number];
  /**
   * Which service this case turns up on. Omitted means both.
   *
   * `academic` cases are not harder community cases — they are diseases a
   * community hospital transfers out rather than admits, and they carry their own
   * physiology and their own traps.
   */
  setting?: Setting;
  /**
   * How often this case turns up, relative to others in its tier. Default 1.
   *
   * For diseases that are real but uncommon as an overnight event. A patient with
   * pulmonary arterial hypertension whose right ventricle fails for the first time
   * on your shift is a night you remember, not a night you have regularly.
   */
  weight?: number;
  /** Sim-seconds from declaring to the last scripted beat. */
  span: number;
  admissionDx: string;
  hiddenDx: string;
  teachingPoint: string;
  history(ctx: ArchetypeContext): string[];
  codeStatus?(ctx: ArchetypeContext): CodeStatus;
  baseline(ctx: ArchetypeContext): {
    stateOverrides?: Record<string, number>;
    paramOverrides?: Record<string, number>;
    tempOffset?: number;
    /**
     * The non-pulmonary part of this patient's resting respiratory rate — pain,
     * frailty, deconditioning, anxiety.
     *
     * Deliberately not the pulmonary part: shunt and congestion drive ventilation
     * in the model now, so an archetype that sets a baseline `qsQt` is already
     * getting the tachypnoea that goes with it. Carrying both counted the lung
     * twice and handed patients over at rates the day team would not have.
     */
    rrOffset?: number;
    /**
     * Fasting glucose this patient runs (mg/dL), where the case has a reason to
     * set it: adrenal insufficiency and decompensated liver disease run low,
     * pancreatitis and steroids run high. Left out, it is derived from whether
     * the history mentions diabetes.
     */
    glucoseBaseline?: number;
  };
  script(ctx: ArchetypeContext): CaseEvent[];
  /**
   * How often the illness script actually runs, 0 to 1. Default 1.
   *
   * Distinct from `weight`, which decides how often the case appears on the
   * board at all. This decides whether the thing the case is *about* happens
   * tonight. Most of a real cross-cover list is patients whose mechanism cannot
   * plausibly turn overnight: the kidney transplant whose creatinine crept up on
   * the day shift, the autoimmune hepatitis three days into a taper, the
   * post-stroke patient who is dizzy on standing. They are worth having on the
   * list — they have charts, medications, prior labs, and one of them is
   * occasionally the patient the night turns on — but a version of the game
   * where each of them declares every single night teaches the player that every
   * name on the board is a puzzle waiting to be solved, which is the opposite of
   * the lesson.
   */
  declareChance?: number;
  /**
   * What the patient does on the night the illness does not happen.
   *
   * Not silence: a real patient who is fine still asks when the morning labs are
   * being drawn, or whether the steroid dose is right, or for something to sleep.
   * Those calls carry no physiology and reward nothing but a sensible answer,
   * and they are most of the volume on a real pager. Omitted means the patient
   * genuinely never calls.
   */
  quietScript?(ctx: ArchetypeContext): CaseEvent[];
  /**
   * What this case shows on a diagnostic study, once the physiology is there.
   *
   * Gated on the snapshot rather than on the diagnosis, so a film taken before
   * the lung drops is genuinely clear and one taken after shows the collapse.
   *
   * `atHandover` is the patient's own physiology at 19:00 — the comparison film.
   * Findings that describe a *change* have to be written against it rather than
   * against an absolute, because a patient admitted with a drained pneumothorax
   * or a treated pneumonia does not start from a normal lung.
   */
  findings?(
    ctx: ArchetypeContext,
    atHandover: Snapshot,
  ): (panel: string, snap: Snapshot) => string | null;
  handoff(ctx: ArchetypeContext): HandoffDraft;
  /** What the day team already has running. */
  medications?(ctx: ArchetypeContext): InheritedMed[];
  /** Results the day team already has, from earlier today. */
  priorLabs?(ctx: ArchetypeContext): PriorLab[];
  expectedOrders: string[];
  contraindicatedOrders?: string[];
}

// ─── Scaling helpers ────────────────────────────────────────────────────────

/**
 * Scale an insult by the case's severity, with its own draw around it.
 *
 * Each insult varies independently, so a sepsis can arrive with marked vasoplegia
 * and modest third-spacing, or the reverse, at the same overall severity. That
 * per-axis spread is what makes two instances of the same archetype present as
 * different patients rather than the same one twice.
 */
function insult(ctx: ArchetypeContext, spec: InterventionSpec): InterventionSpec {
  const axis = varyAxis(ctx.rng, ctx.severity);
  return {
    ...spec,
    delta: spec.delta * insultScale(axis),
    tauOn: spec.tauOn * onsetScale(axis),
  };
}

/**
 * A starting value interpolated across the severity range.
 * Archetypes state the mildest and worst forms; everything between is real.
 */
function bySeverity(ctx: ArchetypeContext, atMild: number, atSevere: number): number {
  return lerp(ctx.severity, atMild, atSevere);
}

/** As `bySeverity`, rounded — for volumes and rates that are charted as integers. */
function bySeverityInt(ctx: ArchetypeContext, atMild: number, atSevere: number): number {
  return Math.round(bySeverity(ctx, atMild, atSevere));
}

/**
 * Ventilatory physiology of a chronic CO2 retainer, graded by severity.
 *
 * Deterministic in severity, so the prior gases an archetype hands over can be
 * written from the same numbers the simulation will run on.
 */
function copdRetainer(ctx: ArchetypeContext): {
  paCO2Setpoint: number; hco3Baseline: number; ventCo2Gain: number; veMax: number;
} {
  const paCO2Setpoint = bySeverity(ctx, 44, 54);
  return {
    paCO2Setpoint,
    // Chronic renal compensation: ~0.4 mEq/L per mmHg of chronic hypercapnia.
    hco3Baseline: 24 + 0.4 * (paCO2Setpoint - 40),
    // Blunted: ~0.8 L/min per mmHg rather than ~2 in a normal adult.
    ventCo2Gain: bySeverity(ctx, 0.15, 0.1),
    // FEV1 around a third of predicted leaves little room above resting demand.
    veMax: bySeverity(ctx, 11, 9),
  };
}

/**
 * Obesity hypoventilation: a chest wall too heavy to move enough air, a
 * chemoreflex that has given up asking, and kidneys that have compensated.
 * Awake they hold a PaCO2 in the fifties; asleep and flat they cannot.
 */
function ohsPhysiology(ctx: ArchetypeContext): Partial<HemodynamicParams> & {
  paCO2Setpoint: number; hco3Baseline: number;
} {
  const paCO2Setpoint = bySeverity(ctx, 52, 58);
  return {
    paCO2Setpoint,
    hco3Baseline: 24 + 0.4 * (paCO2Setpoint - 40),
    ventCo2Gain: bySeverity(ctx, 0.3, 0.2),
    // Mass loading: the chest wall alone halves the sustainable ventilation.
    chestWallLoad: bySeverity(ctx, 0.5, 0.7),
    veMax: 34,
    atelectasisProne: bySeverity(ctx, 0.045, 0.06),
    // REM hypoventilation and an obstructing upper airway on top of the
    // ordinary fall in drive with sleep.
    sleepDriveLoss: bySeverity(ctx, 0.6, 0.7),
    vo2: 340,
  };
}

/**
 * A venous gas taken before the shift, from arterial physiology: venous pCO2
 * runs about 6 mmHg above arterial at a normal output.
 */
function priorVbg(minutesBefore: number, paCO2: number, hco3: number, lactate?: number): PriorLab {
  const pvCO2 = paCO2 + 6;
  const pH = 6.1 + Math.log10(hco3 / (0.0307 * pvCO2));
  const values = [
    pv('pH', pH, '', 2, { low: 7.32, high: 7.42 }),
    pv('pCO₂', pvCO2, 'mmHg', 0, { low: 41, high: 51 }),
    pv('HCO₃', hco3, 'mEq/L', 0, { low: 22, high: 26 }),
  ];
  if (lactate !== undefined) values.push(pv('Lactate', lactate, 'mmol/L', 1, { high: 2.0 }));
  return prior('VBG', minutesBefore, values);
}

/** A result the day team already has, timed relative to the start of the shift. */
function prior(panel: string, minutesBefore: number, values: LabValue[], impression?: string): PriorLab {
  return { panel, minutesBefore, values, impression };
}

/** One analyte on an inherited result. */
function pv(
  label: string,
  value: number,
  unit: string,
  decimals = 1,
  range: { low?: number; high?: number; critical?: boolean } = {},
): LabValue {
  return { label, value, unit, decimals, ...range };
}

/**
 * What imaging shows when the pulmonary hypertension is old.
 *
 * The generic reader recognizes a high pulmonary vascular resistance with a
 * normal wedge, and reports the thing that usually causes it overnight — an
 * embolus. In a patient who has lived at a resistance of eight for years that is
 * the wrong answer, and a loud one: a CT reporting a saddle embolus in a Group 1
 * patient sends the player down a road that ends in thrombolysis. Chronic
 * disease looks like chronic disease on both studies, so these cases say so
 * themselves: remodeled arteries and a hypertrophied right ventricle rather than
 * clot and an acutely strained one.
 */
function chronicPhFindings(panel: string, snap: Snapshot): string | null {
  if (panel === 'CT PE protocol') {
    return 'No filling defect in the pulmonary arterial tree — no embolus. Markedly enlarged central ' +
      'pulmonary arteries with peripheral pruning, mosaic attenuation, and a right ventricle wider than ' +
      'the left. The appearances are of established pulmonary arterial hypertension.';
  }
  if (panel === 'Bedside echo') {
    const severe = snap.rvedv > 230;
    return `${severe ? 'Severely' : 'Moderately'} dilated, hypertrophied right ventricle — free wall ` +
      `${severe ? '8' : '7'} mm — with septal flattening through systole and diastole. ` +
      `TAPSE ${severe ? '11' : '14'} mm. Small, under-filled left ventricle with preserved systolic function. ` +
      'The hypertrophy is chronic; what is acute is how poorly it is ejecting tonight.';
  }
  return null;
}

/**
 * How a nurse reports a temperature they have just taken.
 *
 * Above 37.5 they call it a fever; below it they read the number out instead.
 * A page can be released by its deadline rather than by the thermometer — a mild
 * case may never mount much of a temperature at all — and the nurse channel is
 * the one the game asks players to trust, so it cannot announce a fever the next
 * set of vitals does not show.
 */
function feverReport(o: PageObservation, verb = 'spiked to'): string {
  return o.tempC >= 37.5
    ? `has ${verb} ${o.tempC.toFixed(1)}`
    : `is running ${o.tempC.toFixed(1)}`;
}

/** The same judgement on a follow-up call about a patient already rung about. */
function stillFebrile(o: PageObservation): string {
  return o.tempC >= 37.5 ? 'Still febrile' : `Temp is ${o.tempC.toFixed(1)}`;
}

/** Jitter a scripted time so repeat plays don't share a metronome. */
function jitter(ctx: ArchetypeContext, base: number, spread = 8 * MIN): number {
  return Math.max(0, base + ctx.rng.int(-spread, spread));
}

// ─── The library ────────────────────────────────────────────────────────────

export const ARCHETYPES: CaseArchetype[] = [
  {
    id: 'urosepsis',
    label: 'Urosepsis',
    tier: 'critical',
    ageRange: [66, 89],
    span: 3 * HOUR,
    admissionDx: 'Pyelonephritis, on ceftriaxone',
    hiddenDx: 'Gram-negative urosepsis progressing to septic shock',
    teachingPoint:
      'Septic shock is a distributive problem: the cardiac output is high and the vascular tone is gone. ' +
      'Fluids and source control reverse it; waiting for the blood pressure to declare itself does not. ' +
      'Antibiotics take hours to work, so the clock that matters starts at the first abnormal vital sign.',
    history: (ctx) => ctx.rng.sample(
      ['Type 2 diabetes', 'CKD stage 3', 'Recurrent UTIs', 'Hypertension', 'Previous urosepsis', 'Neurogenic bladder'],
      3,
    ),
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(78, 90),
        svr: 15.5,
        edv: ctx.rng.int(102, 114),
        noTone: bySeverity(ctx, 0.05, 0.21),
      },
      rrOffset: 4,
      tempOffset: bySeverity(ctx, 0, 0.28),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          // The nurse rings because they have just taken a temperature, so the page
          // waits until there is one to take and then quotes it. What it must not
          // do is claim either a fever the chart will contradict or a patient who
          // looks sicker than they are.
          pageWhen: { axis: 'temp', minTempC: 37.8, by: 45 * MIN },
          page: (_g, o) => o.tempC >= 38.0
            ? `Sorry to bother you — ${ctx.name} in ${ctx.room} has spiked a fever, ${o.tempC.toFixed(1)}. ` +
              `Vitals are otherwise not far off, but ${v.subj} ${v.verb('seem')} a bit flat to me.`
            : `Sorry to bother you — ${ctx.name} in ${ctx.room} has a temp of ${o.tempC.toFixed(1)}, which is up ` +
              `on earlier. Everything else is much the same, but ${v.subj} ${v.verb('seem')} a bit flat to me.`,
          interventions: [
            insult(ctx, { label: 'Sepsis: inflammatory tone', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.25, tauOn: 900, eliminationHalfLife: 36000 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 80 * MIN),
          pageWhen: { axis: 'perf', grade: 1 },
          page: (g) => g.perf >= 2
            ? `${v.Subj} ${v.is} confused now — ${v.subj} ${v.isnt} sure where ${v.subj} ${v.is}. ` +
              `The pressure is down and the heart rate is up. I'm worried about ${v.obj}.`
            : g.perf >= 1
            ? `${v.Subj} ${v.verb('look')} washed out and ${v.subj} ${v.is} slower to answer than earlier. ` +
              `The pressure has drifted down a little. Nothing dramatic, but it is not the direction I want.`
            : `${v.Subj} ${v.verb('seem')} a bit brighter than earlier and the vitals are reasonable. ` +
              `Still not eating, though.`,
          interventions: [
            insult(ctx, { label: 'Sepsis: vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.28, tauOn: 1200, eliminationHalfLife: 36000 }),
            insult(ctx, { label: 'Sepsis: third-spacing', category: 'scenario', kind: 'scenario', target: 'edv', delta: -22, tauOn: 1800, eliminationHalfLife: 36000 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 170 * MIN),
          pageWhen: { axis: 'perf', grade: 2 },
          page: (g) => g.perf >= 3
            ? `${v.Subj} ${v.is} mottled up to the knees and barely arousable. I need someone up here.`
            : g.perf >= 2
            ? `${v.Subj} ${v.is} cool all the way up to the elbows and I can barely get a pressure sitting ${v.obj} up. ` +
              `Can you come look at ${v.obj}?`
            : `I'm still not happy with ${v.obj}. ${v.Subj} ${v.is} quiet and not ${v.obj}self, ` +
              `and the pressure has not come back up. Nothing alarming in the numbers.`,
          interventions: [
            insult(ctx, { label: 'Sepsis: progression', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.3, tauOn: 1800, eliminationHalfLife: 36000 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: `Pyelonephritis, day 2 of ceftriaxone. Afebrile most of today, eating and drinking. Likely home tomorrow.`,
      todo: ['Follow up on the urine culture in the morning.'],
      contingencies: [
        `If ${ctx.voice.subj} ${ctx.voice.verb('spike')} again, send cultures and a lactate before the next antibiotic dose.`,
        `${ctx.voice.Subj} ${ctx.voice.has} CKD — be careful with the aminoglycosides, but do not let that delay fluids.`,
      ],
    }),
    medications: (ctx) => [
      { name: 'Ceftriaxone', detail: '1 g IV daily', since: `day ${ctx.rng.int(2, 3)} of 7` },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily — VTE prophylaxis', since: 'admission' },
      { name: 'Maintenance fluids', detail: 'saline at 75 mL/h', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 540, [
        pv('WBC', bySeverity(ctx, 12.8, 17.4), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 11.6, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 268, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('BMP', 540, [
        pv('Creatinine', bySeverity(ctx, 1.3, 1.9), 'mg/dL', 2, { high: 1.1 }),
        pv('Urea', bySeverityInt(ctx, 24, 38), 'mg/dL', 0, { high: 20 }),
        pv('Sodium', 136, 'mEq/L', 0, { low: 135, high: 145 }),
      ]),
      prior('Urine culture', 2160, [], 'Escherichia coli, >10⁵ cfu/mL. Sensitive to ceftriaxone and nitrofurantoin; resistant to trimethoprim.'),
    ],
    expectedOrders: ['vitals-now', 'lab-lactate', 'lab-cultures', 'ceftriaxone', 'ns-1000', 'transfer-icu'],
    contraindicatedOrders: ['furosemide', 'trazodone'],
  },

  {
    id: 'pneumonia-sepsis',
    label: 'Pneumonia with sepsis',
    tier: 'critical',
    ageRange: [58, 84],
    span: 3 * HOUR,
    admissionDx: 'Community-acquired pneumonia',
    hiddenDx: 'Progressive pneumonia with septic shock and worsening hypoxemia',
    teachingPoint:
      'Sepsis from the lung is two problems at once: vasodilatory shock and a widening shunt. ' +
      'Treating only the oxygenation leaves the perfusion failing, and treating only the perfusion ' +
      'leaves a patient who tires and needs a tube. Escalate for both.',
    history: (ctx) => ctx.rng.sample(
      ['COPD', 'Type 2 diabetes', 'Current smoker', 'Alcohol use disorder', 'Previous pneumonia', 'Atrial fibrillation'],
      3,
    ),
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(84, 96),
        svr: 15,
        edv: ctx.rng.int(100, 112),
        qsQt: bySeverity(ctx, 0.06, 0.14),
        // Warm sepsis at sign-out, but a patient a day team would leave on a
        // ward: the inflammatory tone the case adds is what takes them off it.
        noTone: bySeverity(ctx, 0.06, 0.18),
      },
      rrOffset: 4,
      tempOffset: 0.3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'either', grade: 1 },
          page: (g) => g.wob >= 2 || g.perf >= 2
            ? `${ctx.name} in ${ctx.room} is working harder to breathe and the sats have come down. ` +
              `${v.Subj} ${v.is} warm to touch and the pressure is softer than it was.`
            : g.wob >= 1 || g.perf >= 1
            ? `${ctx.name} in ${ctx.room} is breathing a bit faster than earlier and ${v.is} warm to touch. ` +
              `Sats are holding for now. Wanted you to know before it gets away from us.`
            : `${ctx.name} in ${ctx.room} is warm to touch and hasn't eaten this evening. ` +
              `Vitals are unremarkable, but ${v.subj} ${v.verb('seem')} off to me.`,
          interventions: [
            insult(ctx, { label: 'Pneumonia: shunt↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.12, tauOn: 1800, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Pneumonia: sepsis', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.3, tauOn: 1800, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 110 * MIN),
          pageWhen: { axis: 'either', grade: 2 },
          page: (g, o) => g.perf >= 2
            ? `Getting worse. ${v.Subj} ${v.verb('look')} exhausted and I can barely get a pressure.`
            : g.wob >= 2
            ? `Getting worse — ${v.subj} ${v.is} tiring with the breathing and only managing short sentences now.`
            : `${stillFebrile(o)} and the oxygen requirement has not come down. ${v.Subj} ${v.verb('look')} tired, ` +
              `but ${v.subj} ${v.is} holding ${v.poss} own for the moment.`,
          interventions: [
            insult(ctx, { label: 'Sepsis: progression', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.28, tauOn: 2400, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Pneumonia: shunt↑↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.07, tauOn: 2400, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: ctx.rng.chance(0.5) ? 'watcher' : 'stable',
      summary: 'Community-acquired pneumonia, day 2 of antibiotics. Oxygen requirement has crept up through the afternoon.',
      todo: ['Repeat the inflammatory markers in the morning.'],
      contingencies: [
        'If the oxygen requirement climbs further, get a gas and think about non-invasive ventilation early.',
        'If the pressure softens, this is sepsis until proven otherwise — fluids and a lactate, do not wait for the morning.',
      ],
    }),
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      // They were admitted with a pneumonia, so the film is never clean; what the
      // study answers is whether it has spread since the last one.
      const spread = snap.qsQtEffective - atHandover.qsQtEffective;
      if (spread > 0.06) return 'Dense multilobar consolidation with air bronchograms and a moderate parapneumonic effusion — progressed from the admission film.';
      if (spread > 0.02) return 'Right lower lobe consolidation with air bronchograms, more confluent than on admission.';
      return 'Right lower lobe consolidation with air bronchograms, unchanged from the admission film.';
    },
    medications: (ctx) => [
      { name: ctx.rng.pick(['Ceftriaxone and azithromycin', 'Amoxicillin-clavulanate and clarithromycin']), detail: 'IV, community-acquired pneumonia cover', since: `day ${ctx.rng.int(1, 3)} of 5` },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 480, [
        pv('WBC', bySeverity(ctx, 14.2, 21.6), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 12.1, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 244, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('Lactate', 420, [pv('Lactate', bySeverity(ctx, 1.8, 2.9), 'mmol/L', 1, { high: 2.0 })]),
      prior('Blood cultures', 1200, [], 'No growth to date, 12 hours.'),
    ],
    expectedOrders: ['vitals-now', 'lab-lactate', 'ceftriaxone', 'ns-1000', 'o2-nc6', 'transfer-icu'],
    contraindicatedOrders: ['furosemide', 'morphine-comfort'],
  },

  {
    id: 'adhf-mislabeled',
    label: 'Decompensated heart failure, labeled COPD',
    tier: 'critical',
    ageRange: [62, 86],
    span: 2 * HOUR,
    admissionDx: 'COPD exacerbation',
    hiddenDx: 'Acute decompensated heart failure with flash pulmonary edema — mislabeled as COPD',
    teachingPoint:
      'The admission diagnosis is a hypothesis, not a fact. This is cardiogenic pulmonary edema: a high wedge ' +
      'floods alveoli and creates true shunt, which is why oxygen alone barely helps. Preload reduction — nitrates, ' +
      'diuresis, positive pressure — fixes the oxygenation because it fixes the pressure. A fluid bolus makes it worse.',
    history: (ctx) => [
      'COPD',
      ctx.rng.pick(['Prior anterior MI (EF 30%)', 'Ischemic cardiomyopathy (EF 25%)', 'Prior inferior MI (EF 35%)']),
      ...ctx.rng.sample(['Hypertension', 'Atrial fibrillation', 'Type 2 diabetes', 'Chronic kidney disease'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(82, 94),
        svr: 16.5,
        emax: bySeverity(ctx, 1.45, 1.16),
        edv: bySeverityInt(ctx, 142, 158),
        qsQt: 0.05,
      },
      // Eccentric remodeling: a chronically dilated ventricle lives at volumes
      // that would flatten a normal one, so its overdistension threshold is raised.
      // It scales with severity because the more advanced the cardiomyopathy, the
      // more dilated and the more volume-tolerant the ventricle already is — without
      // that, a severe case starts further up the curve and falls off it immediately.
      paramOverrides: { edvCritBase: bySeverity(ctx, 370, 490) },
      rrOffset: 6,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is short of breath. The sats are down and ${v.subj} ${v.isnt} ` +
              `tolerating lying flat. Sounds junky in both bases to me.`
            : g.wob >= 1
            ? `${ctx.name} in ${ctx.room} has asked for another pillow and ${v.isnt} settling down. ` +
              `Breathing faster than earlier, and it sounds junky at both bases.`
            : `${ctx.name} in ${ctx.room} has asked for another pillow and ${v.isnt} settling down. ` +
              `Vitals are fine. It sounds a little junky at the bases to me.`,
          interventions: [
            // Severity is deliberately NOT applied to the contractility hit.
            // Filling pressure goes as EDV/emax, so scaling both compounds into a
            // squared effect: a severe case reached a wedge of 50 against 35 for a
            // moderate one and became unsurvivable however fast it was treated.
            // Scaling volume alone is also the truer mechanism — flash edema is a
            // preload and afterload redistribution event, not an acute loss of
            // contractility.
            { label: 'ADHF: contractility↓', category: 'scenario', kind: 'scenario', target: 'emax', delta: -0.3, tauOn: 1800 * onsetScale(ctx.severity), eliminationHalfLife: 36000 },
            insult(ctx, { label: 'ADHF: volume overload', category: 'scenario', kind: 'scenario', target: 'edv', delta: 34, tauOn: 2400, eliminationHalfLife: 36000 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 80 * MIN),
          pageWhen: { axis: 'wob', grade: 2 },
          page: (g) => g.wob >= 3
            ? `Worse — bolt upright, and ${v.subj} ${v.is} coughing up pink froth. Can I put ${v.obj} on a non-rebreather?`
            : g.wob >= 2
            ? `Worse — ${v.subj} ${v.verb('want')} to sit right forward and ${v.subj} can't finish a sentence. ` +
              `Do you want the oxygen turned up?`
            : `${v.Subj} ${v.is} propped right up on four pillows now and ${v.subj} ${v.verb('say')} ${v.subj} ` +
              `${v.verb('breathe')} easier that way. The numbers are much the same.`,
          interventions: [
            insult(ctx, { label: 'Flash edema', category: 'scenario', kind: 'scenario', target: 'edv', delta: 26, tauOn: 900, eliminationHalfLife: 36000 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `COPD exacerbation, day 1 of prednisone and scheduled nebulizers. Now needing 2L, which is new for ${ctx.voice.obj} — ` +
        `normally on room air at home. Net positive ${ctx.rng.real(1.8, 3.1).toFixed(1)} liters since admission.`,
      todo: ['Scheduled nebulizers are due at 22:00 and 04:00.', 'Morning chest film if no better.'],
      contingencies: [
        'The weight is up and the oxygen requirement is new — if the chest film looks wet, treat the heart rather than the airways.',
      ],
      misleading: 'If the sats drop, turn the oxygen up and give a PRN nebulizer.',
    }),
    findings: () => (panel) =>
      panel === 'CXR' ? 'Cardiomegaly with an enlarged cardiac silhouette.' : null,
    medications: (ctx) => [
      { name: 'Furosemide', detail: `${ctx.rng.pick(['40 mg', '80 mg'])} IV twice daily`, since: 'day 2 of admission' },
      { name: ctx.rng.pick(['Bisoprolol', 'Carvedilol', 'Metoprolol succinate']), detail: 'oral, continued at home dose', since: 'home medication' },
      { name: 'Ramipril', detail: '5 mg orally daily', since: 'home medication' },
      { name: 'Spironolactone', detail: '25 mg orally daily', since: 'home medication' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('BNP', 600, [pv('NT-proBNP', bySeverityInt(ctx, 1800, 6200), 'pg/mL', 0, { high: 300, critical: true })]),
      prior('BMP', 600, [
        pv('Creatinine', bySeverity(ctx, 1.2, 1.7), 'mg/dL', 2, { high: 1.1 }),
        pv('Potassium', 3.9, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Sodium', bySeverityInt(ctx, 137, 132), 'mEq/L', 0, { low: 135, high: 145 }),
      ]),
      prior('Troponin', 600, [pv('Troponin I', 0.06, 'ng/mL', 2, { high: 0.04 })]),
    ],
    expectedOrders: ['nitro', 'furosemide', 'bipap', 'img-cxr', 'img-echo', 'sit-up'],
    contraindicatedOrders: ['ns-500', 'ns-1000', 'prbc'],
  },

  {
    id: 'pulmonary-embolism',
    label: 'Pulmonary embolism',
    tier: 'critical',
    ageRange: [38, 74],
    span: 50 * MIN,
    admissionDx: 'Post-operative, day 2 — pain control',
    hiddenDx: 'Massive pulmonary embolism with right ventricular failure',
    teachingPoint:
      'Sudden hypoxemia with hypotension and a clear chest is obstructive shock until proven otherwise. ' +
      'The failing ventricle is the right one: pressure-overloaded, dilating, bowing the septum into the LV. ' +
      'Volume makes RV failure worse. The treatment is to unload it — anticoagulation, and lysis if unstable.',
    history: (ctx) => [
      ctx.rng.pick(['Obesity', 'Recent long-haul travel', 'Previous DVT', 'Active malignancy']),
      ...ctx.rng.sample(['Osteoarthritis', 'Hypertension', 'Smoker', 'Hormone therapy', 'Immobility'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(74, 86), svr: 14.5, edv: ctx.rng.int(120, 134) },
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          // A pulmonary embolus loads the RV in minutes, so this one arrives fast —
          // but it still waits for the patient rather than for the clock.
          pageWhen: { axis: 'either', grade: 1, by: 10 * MIN },
          page: (g) => g.wob >= 2 || g.perf >= 2
            ? `Rapid response — ${ctx.room} just got back from the bathroom and ${v.subj} can't catch ${v.poss} breath. ` +
              `Her sats have dropped off and the heart rate is up. ${v.Subj} ${v.verb('say')} it hurts to breathe in.`
            : `${ctx.room} came back from the bathroom short of breath and ${v.subj} ${v.is} not settling down. ` +
              `Breathing faster than ${v.poss} usual, and ${v.subj} ${v.verb('say')} it hurts to breathe in.`,
          interventions: [
            insult(ctx, { label: 'PE: PVR↑', category: 'scenario', kind: 'scenario', target: 'pvr', delta: 5.5, tauOn: 240, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'PE: shunt↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.22, tauOn: 240, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 45 * MIN, 5 * MIN),
          pageWhen: { axis: 'either', grade: 2 },
          page: (g) => g.perf >= 2
            ? `The pressure is dropping. ${v.Subj} ${v.is} gray, and ${v.subj} ${v.verb('keep')} telling me ${v.subj} ${v.is} going to die.`
            : g.wob >= 2
            ? `${v.Subj} ${v.is} working much harder now and the oxygen is not touching it. ` +
              `${v.Subj} ${v.verb('keep')} telling me ${v.subj} ${v.is} going to die.`
            : `${v.Subj} ${v.is} no better and ${v.subj} ${v.verb('keep')} telling me ${v.subj} ${v.is} going to die. ` +
              `I can't put my finger on it from the vitals, but ${v.subj} ${v.is} frightened.`,
          interventions: [
            insult(ctx, { label: 'PE: clot propagation', category: 'scenario', kind: 'scenario', target: 'pvr', delta: 2.2, tauOn: 2400, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'PE: RV failure', category: 'scenario', kind: 'scenario', target: 'rvEmax', delta: -0.1, tauOn: 2400, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    handoff: () => ({
      severityCall: 'stable',
      summary: `Day 2 after surgery. Routine recovery. Was for discharge today, held back for pain control.`,
      todo: [
        'Oxycodone is written PRN — nothing else outstanding.',
        `Enoxaparin has been held since yesterday because of the wound hematoma. Surgery will see her in the morning.`,
      ],
      contingencies: [
        'Prophylaxis has been off for 24 hours. If anything acute happens to the chest overnight, think embolus first.',
      ],
    }),
    findings: () => (panel, snap) => {
      if (panel !== 'EKG') return null;
      // Before the RV is frankly strained the only electrical sign is the rate
      // and some anterior T-wave change — which is exactly why a normal-looking
      // EKG does not exclude this and the CT does.
      if (snap.mPAP > 22 && snap.mPAP <= 30) return 'T-wave inversion in V1–V3.';
      return null;
    },
    medications: () => [
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily — prophylactic dose only', since: 'admission' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
      { name: 'Oxycodone', detail: '5 mg orally every 4 hours as needed', since: 'admission' },
    ],
    priorLabs: () => [
      prior('CBC', 660, [
        pv('WBC', 8.4, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 12.8, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 232, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('BMP', 660, [
        pv('Creatinine', 0.9, 'mg/dL', 2, { high: 1.1 }),
        pv('Sodium', 139, 'mEq/L', 0, { low: 135, high: 145 }),
      ]),
    ],
    expectedOrders: ['o2-nrb', 'img-echo', 'heparin', 'transfer-icu', 'thrombolysis', 'img-ctpe'],
    contraindicatedOrders: ['ns-1000', 'furosemide'],
  },

  {
    id: 'gi-bleed',
    label: 'Upper GI bleed',
    tier: 'critical',
    ageRange: [45, 82],
    span: 3 * HOUR,
    admissionDx: 'Upper GI bleed — melena',
    hiddenDx: 'Rebleeding peptic ulcer causing hemorrhagic shock',
    teachingPoint:
      'Hemorrhagic shock is a volume problem, and the only definitive treatments are blood and hemostasis. ' +
      'A vasopressor raises the pressure by squeezing an empty tank — the number improves while the tissue perfusion ' +
      'does not. Tachycardia and a narrowing pulse pressure precede hypotension by a long way.',
    history: (ctx) => [
      ctx.rng.pick(['Peptic ulcer disease', 'Previous variceal bleed', 'H. pylori, untreated']),
      ...ctx.rng.sample(['Daily NSAIDs for back pain', 'Alcohol use disorder', 'Anticoagulated for AF', 'Cirrhosis', 'Aspirin'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(90, 100), svr: 13, edv: ctx.rng.int(100, 110) },
      paramOverrides: { hgb: bySeverity(ctx, 10.9, 8.7) },
      rrOffset: 4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.room} has had more melena, and a lot of it. ${v.Subj} ${v.is} a bit tachycardic but the pressure is holding.`,
          interventions: [
            insult(ctx, { label: 'GI bleed: volume loss', category: 'scenario', kind: 'scenario', target: 'edv', delta: -20, tauOn: 900, eliminationHalfLife: 86400 }),
          ],
          hgbDelta: -1.2 * bloodLossScale(ctx.severity),
        },
        {
          at: jitter(ctx, ctx.declareAt + 160 * MIN),
          urgent: true,
          page: (g) => `${v.Subj} ${v.is} bleeding again — the bed is soaked and it's frank blood this time. ` +
            (g.perf >= 2 ? `${v.Subj} ${v.is} pale and clammy.`
              : g.perf >= 1 ? `${v.Subj} ${v.verb('look')} washed out and the heart rate is up.`
              : `${v.Subj} ${v.verb('look')} okay otherwise, but that was a lot of blood.`),
          interventions: [
            // A rebleeding ulcer oozes over hours. Blood takes half an hour to
            // arrive from the bank, and the player needs a patient when it does.
            insult(ctx, { label: 'GI rebleed', category: 'scenario', kind: 'scenario', target: 'edv', delta: -34, tauOn: 4500, eliminationHalfLife: 86400 }),
          ],
          hgbDelta: -2.2 * bloodLossScale(ctx.severity),
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Upper GI bleed, presumed peptic ulcer. Two units in the emergency department, hemoglobin came up and has held all afternoon. ` +
        `Pantoprazole infusion running. GI plans to scope in the morning.`,
      todo: [
        'Repeat hemoglobin at 06:00.',
        'NPO from midnight for the endoscopy.',
        `${ctx.voice.Subj} ${ctx.voice.has} two large-bore IVs — please keep them patent.`,
      ],
      contingencies: [
        'If there is more melena or frank blood, send a type and cross and transfuse to a hemoglobin of 7.',
        'If the heart rate climbs or the pressure drops, call the GI fellow overnight rather than waiting for the morning — do not sit on it.',
        `${ctx.voice.Subj} will not tolerate being scoped on the ward. If bleeding actively, ${ctx.voice.subj} ${ctx.voice.verb('need')} a monitored bed first.`,
      ],
    }),
    medications: () => [
      { name: 'Pantoprazole', detail: '8 mg/h continuous infusion', since: 'admission' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'admission' },
      { name: 'Maintenance fluids', detail: 'saline at 100 mL/h', since: 'admission' },
      { name: 'NPO', detail: 'from midnight, for endoscopy', since: 'day team instruction' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 300, [
        pv('WBC', 9.2, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 10.9, 8.7), 'g/dL', 1, { low: 12, critical: true }),
        pv('Platelets', 196, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('CBC', 720, [
        pv('WBC', 9.0, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 11.4, 9.6), 'g/dL', 1, { low: 12 }),
        pv('Platelets', 204, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('Type and screen', 900, [], 'Type O positive. Antibody screen negative. Two units crossmatched and held.'),
    ],
    expectedOrders: ['lab-cbc', 'prbc', 'consult-gi', 'ns-1000', 'transfer-icu'],
    contraindicatedOrders: ['norepi', 'furosemide'],
  },

  {
    id: 'acs-cardiogenic',
    label: 'Acute coronary syndrome',
    tier: 'critical',
    ageRange: [48, 78],
    span: HOUR,
    admissionDx: 'Chest pain — rule out acute coronary syndrome',
    hiddenDx: 'Anterior STEMI with cardiogenic shock',
    teachingPoint:
      'Cardiogenic shock is a pump problem: low output, high filling pressures, and pulmonary edema together. ' +
      'The distinguishing feature from sepsis is that the patient is cold and congested rather than warm and dry. ' +
      'Fluid worsens it; the definitive treatment is reperfusion, and every minute of delay costs myocardium.',
    history: (ctx) => ctx.rng.sample(
      ['Hyperlipidemia', 'Hypertension', 'Family history of premature CAD', 'Type 2 diabetes', 'Ex-smoker', 'Peripheral vascular disease'],
      3,
    ),
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(68, 80), svr: 17, edv: ctx.rng.int(120, 132) },
      rrOffset: 2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          urgent: true,
          page: (g) => `${ctx.room} woke up with crushing chest pain — ${v.subj} ${v.verb('say')} it's worse than what brought ${v.obj} in. ` +
            (g.perf >= 1 ? `${v.Subj} ${v.is} diaphoretic and gray.`
              : `${v.Subj} ${v.is} sweaty with it. Vitals are holding so far.`),
          interventions: [
            insult(ctx, { label: 'STEMI: contractility↓', category: 'scenario', kind: 'scenario', target: 'emax', delta: -0.95, tauOn: 600, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 60 * MIN, 6 * MIN),
          pageWhen: { axis: 'either', grade: 1 },
          page: (g) => g.perf >= 2
            ? `The pressure is down and ${v.subj} ${v.is} short of breath on top of the pain now.`
            : g.wob >= 1 || g.perf >= 1
            ? `The pain is not letting up and ${v.subj} ${v.is} short of breath on top of it now.`
            : `The pain is still there and the morphine has not touched it. Vitals unchanged.`,
          interventions: [
            insult(ctx, { label: 'STEMI: infarct extension', category: 'scenario', kind: 'scenario', target: 'emax', delta: -0.45, tauOn: 900, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    handoff: () => ({
      severityCall: 'stable',
      summary: `Chest pain, two negative troponins, unremarkable EKG on arrival. Pain free since the emergency department. Stress test booked for the morning.`,
      todo: ['NPO from midnight for the stress test.'],
      contingencies: [
        'Two negative troponins rule out very little at this stage. If the pain returns, repeat the EKG immediately and cycle the troponin — do not wait for the stress test.',
      ],
      misleading: 'If the pain comes back, repeat the EKG.',
    }),
    // The infarct is on the EKG from the moment the muscle starts dying, which is
    // the whole basis of the time-critical decision this case is built around.
    // Read off contractility rather than off the label, so a tracing taken before
    // the event is correctly unremarkable and one taken after is not.
    findings: () => (panel, snap) => {
      if (panel !== 'EKG') return null;
      if (snap.emaxEffective < 1.55) {
        return 'ST elevation of 3–4 mm in II, III and aVF with reciprocal depression in I and aVL — inferior STEMI.';
      }
      if (snap.emaxEffective < 1.85) {
        return 'Hyperacute T waves inferiorly with a millimetre of ST elevation in III — early, and evolving.';
      }
      return null;
    },
    medications: () => [
      { name: 'Aspirin', detail: '81 mg orally daily', since: 'home medication' },
      { name: 'Atorvastatin', detail: '80 mg orally at night', since: 'admission' },
      { name: 'Metoprolol', detail: '25 mg orally twice daily', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily — prophylactic dose', since: 'admission' },
      { name: 'Nitroglycerin', detail: '0.4 mg sublingual as needed for chest pain', since: 'admission' },
    ],
    priorLabs: () => [
      prior('Troponin', 720, [pv('Troponin I', 0.03, 'ng/mL', 2, { high: 0.04 })]),
      prior('Troponin', 360, [pv('Troponin I', 0.04, 'ng/mL', 2, { high: 0.04 })]),
      prior('EKG', 720, [], 'Normal sinus rhythm at 78. No acute ischemic changes. No comparison available.'),
      prior('Lipid panel', 720, [
        pv('LDL', 168, 'mg/dL', 0, { high: 100 }),
        pv('HDL', 34, 'mg/dL', 0, { low: 40 }),
      ]),
    ],
    expectedOrders: ['img-ekg', 'lab-trop', 'aspirin', 'consult-cards', 'transfer-icu', 'img-echo'],
    contraindicatedOrders: ['ns-1000', 'ns-500'],
  },

  {
    id: 'copd-exacerbation',
    label: 'COPD exacerbation',
    tier: 'ward',
    ageRange: [56, 82],
    span: 30 * MIN,
    admissionDx: 'COPD exacerbation',
    hiddenDx: 'COPD exacerbation with acute bronchospasm — the admission diagnosis is correct',
    teachingPoint:
      'Not every deterioration is a hidden diagnosis. This is bronchospasm, the obvious treatment is the right one, ' +
      'and the skill being tested is recognizing that quickly and not spending the night working it up. ' +
      'Note the baseline saturation: chasing a normal number in someone who lives at 90% causes harm.',
    history: (ctx) => [
      ctx.rng.pick(['Severe COPD (FEV1 34%)', 'Severe COPD (FEV1 28%)', 'COPD with chronic bronchitis']),
      ctx.rng.pick(['50 pack-year smoking history', '40 pack-year smoking history', 'Ex-smoker, 30 pack-years']),
      'Home O2 2L',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(82, 92),
        svr: 14,
        edv: ctx.rng.int(108, 120),
        qsQt: bySeverity(ctx, 0.09, 0.17),
        pvr: 2.4,
        // Emphysematous lung: ventilated, not perfused.
        deadSpace: bySeverity(ctx, 0.22, 0.32),
        // On their home 2 L, as the history says. When PaCO2 was a constant this
        // did not matter; with real hypoventilation, alveolar PO2 falls as CO2
        // rises, and a retainer on room air is a retainer who is hypoxemic.
        fiO2: 0.28,
      },
      // A chronic CO2 retainer, more so the sicker the lungs: reset chemoreceptors,
      // renally compensated bicarbonate, a blunted response to CO2, and very
      // little ventilatory reserve. See `copdRetainer`.
      paramOverrides: copdRetainer(ctx),
      rrOffset: 3,
      tempOffset: 0.2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${ctx.name} is wheezing all over and using ${v.poss} accessory muscles. ` +
              `${v.Subj} can only get out a few words at a time.`
            : g.wob >= 1
            ? `${ctx.name} is more wheezy than earlier and ${v.subj} ${v.verb('want')} ${v.poss} neb moved up. ` +
              `${v.Subj} ${v.is} still talking in sentences.`
            : `${ctx.name} is a bit wheezy and ${v.verb('want')} to know whether ${v.subj} can have ` +
              `${v.poss} neb early. Vitals are at ${v.poss} usual.`,
          interventions: [
            // Bronchospasm does not self-resolve overnight; nebs and steroids reverse it.
            insult(ctx, { label: 'Bronchospasm: V/Q', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.17, tauOn: 600, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Bronchospasm: HPV', category: 'scenario', kind: 'scenario', target: 'pvr', delta: 1.2, tauOn: 900, eliminationHalfLife: 86400 }),
            // Gas trapping: air goes in and cannot get out, so each breath clears
            // less CO2. With no reserve to breathe harder, PaCO2 climbs.
            insult(ctx, { label: 'Bronchospasm: gas trapping', category: 'scenario', kind: 'scenario', target: 'deadSpace', delta: 0.08, tauOn: 900, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary: 'COPD exacerbation, day 2. Slowly improving on prednisone and scheduled nebulizers.',
      todo: ['Scheduled nebulizers at 22:00 and 04:00.'],
      contingencies: [
        `Baseline sats at home are 89–91% on 2L. Please do not chase a normal number — target ${ctx.voice.poss} baseline, not yours.`,
        'If tiring, think about non-invasive ventilation before a tube.',
      ],
    }),
    findings: () => (panel) =>
      panel === 'CXR'
        ? 'Hyperinflated lungs with flattened hemidiaphragms and a narrow cardiac silhouette. ' +
          'No focal consolidation — the chest film does not diagnose bronchospasm, and a normal one does not exclude it.'
        : null,
    medications: (ctx) => [
      { name: 'Prednisolone', detail: '40 mg orally daily', since: `day ${ctx.rng.int(1, 3)} of 5` },
      { name: 'Albuterol/ipratropium nebulizers', detail: 'scheduled every 6 hours, plus as needed', since: 'admission' },
      { name: ctx.rng.pick(['Doxycycline', 'Amoxicillin-clavulanate']), detail: 'oral', since: `day ${ctx.rng.int(1, 3)} of 5` },
      { name: 'Home oxygen', detail: '2 L via nasal cannula — target saturation 88–92%', since: 'home therapy' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: (ctx) => {
      // The gas the covering doctor most wants and least often looks for.
      //
      // Written from the same numbers the simulation runs on, so the afternoon
      // gas and one drawn tonight describe the same patient. This afternoon's is
      // their baseline; the one from admission, fifteen hours ago, was worse.
      const { paCO2Setpoint, hco3Baseline } = copdRetainer(ctx);
      return [
        priorVbg(210, paCO2Setpoint, hco3Baseline, 1.2),
        priorVbg(900, paCO2Setpoint + bySeverity(ctx, 5, 11), hco3Baseline + 0.5),
        prior('CXR', 960, [], 'Hyperinflated lungs with flattened hemidiaphragms. No consolidation or pneumothorax.'),
      ];
    },
    expectedOrders: ['duoneb', 'steroids', 'o2-nc6', 'sit-up', 'bipap', 'hfnc'],
    contraindicatedOrders: ['ns-1000', 'morphine-comfort', 'o2-nrb', 'lorazepam'],
  },

  {
    id: 'hypovolemia',
    label: 'Dehydration and poor intake',
    tier: 'ward',
    ageRange: [70, 92],
    span: 2 * HOUR,
    admissionDx: 'Poor oral intake, acute kidney injury',
    hiddenDx: 'Hypovolemia from poor intake and diuretics — corrects readily with fluid',
    teachingPoint:
      'Not everything that drops a blood pressure is shock. An empty, well-perfused patient who responds to a ' +
      'fluid bolus is the commonest overnight call there is, and recognizing it saves both an unnecessary ' +
      'escalation and the harm of treating a full patient as if they were empty.',
    history: (ctx) => ctx.rng.sample(
      ['Chronic kidney disease', 'On furosemide at home', 'Frailty', 'Dementia', 'Recurrent falls', 'Hypertension'],
      3,
    ),
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(82, 94),
        svr: 15,
        edv: bySeverityInt(ctx, 102, 86),
      },
      rrOffset: 2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.room}'s blood pressure is lower than it has been — ${v.subj} ${v.verb('feel')} fine and ${v.is} talking to me, ` +
            `but ${v.subj} ${v.has} not really drunk anything today and the urine output is down.`,
          interventions: [
            insult(ctx, { label: 'Hypovolemia', category: 'scenario', kind: 'scenario', target: 'edv', delta: -18, tauOn: 2400, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: `Admitted with poor oral intake and an acute kidney injury. Creatinine improving with gentle fluids. Home diuretics held.`,
      todo: ['Strict intake and output.', 'Repeat renal function in the morning.'],
      contingencies: [
        `If the pressure drifts down, ${ctx.voice.subj} ${ctx.voice.is} more likely to be dry than septic — ` +
          'a bolus and a reassessment is reasonable before anything else.',
      ],
    }),
    medications: (ctx) => [
      { name: 'Furosemide', detail: '40 mg orally daily — HELD today for the AKI', since: 'home medication, held' },
      { name: ctx.rng.pick(['Lisinopril', 'Ramipril']), detail: 'oral — HELD today', since: 'home medication, held' },
      { name: 'Maintenance fluids', detail: 'saline at 50 mL/h', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('BMP', 420, [
        pv('Creatinine', bySeverity(ctx, 1.5, 2.3), 'mg/dL', 2, { high: 1.1 }),
        pv('Urea', bySeverityInt(ctx, 38, 62), 'mg/dL', 0, { high: 20 }),
        pv('Sodium', 143, 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', 3.4, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
      ]),
      prior('BMP', 1500, [
        pv('Creatinine', bySeverity(ctx, 1.8, 2.8), 'mg/dL', 2, { high: 1.1 }),
        pv('Urea', bySeverityInt(ctx, 46, 74), 'mg/dL', 0, { high: 20 }),
      ]),
    ],
    expectedOrders: ['vitals-now', 'ns-500', 'ns-250', 'lab-bmp'],
    contraindicatedOrders: ['furosemide', 'norepi'],
  },

  {
    id: 'end-of-life-pneumonia',
    label: 'Aspiration pneumonia at the end of life',
    tier: 'ward',
    ageRange: [78, 96],
    span: 3 * HOUR,
    admissionDx: 'Aspiration pneumonia',
    hiddenDx: 'Progressive aspiration pneumonia in advanced dementia — the dying process',
    teachingPoint:
      'Escalation is not always the intervention. This patient is at the end of a long trajectory, and the ' +
      'meaningful clinical act overnight is a goals-of-care conversation, not another liter of fluid. ' +
      'Recognizing who cannot be rescued is as much a clinical skill as recognizing who can.',
    history: () => [
      'Advanced dementia — non-verbal, fully dependent',
      'Third aspiration pneumonia in six months',
      'Progressive weight loss, recurrent admissions',
    ],
    codeStatus: () => 'DNR/DNI',
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(88, 98),
        svr: 13.5,
        edv: ctx.rng.int(92, 102),
        qsQt: bySeverity(ctx, 0.12, 0.2),
        noTone: 0.2,
      },
      rrOffset: 2,
      tempOffset: 0.3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is satting in the high eighties and the breathing looks labored. ` +
              `${v.Subj} ${v.isnt} distressed exactly, but ${v.subj} ${v.verb('look')} uncomfortable.`
            : g.wob >= 1
            ? `${ctx.name} in ${ctx.room} is breathing faster than earlier and the sats have slipped. ` +
              `${v.Subj} ${v.isnt} distressed, but ${v.subj} ${v.verb('look')} tired.`
            : `${ctx.name} in ${ctx.room} is very tired and not taking much. ` +
              `Vitals are unchanged, but ${v.subj} ${v.verb('look')} like ${v.subj} ${v.is} fading to me.`,
          interventions: [
            insult(ctx, { label: 'Pneumonia: shunt↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.1, tauOn: 3600, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Pneumonia: sepsis', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.22, tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 150 * MIN),
          pageWhen: { axis: 'either', grade: 1 },
          page: (g) => (g.wob >= 1 || g.perf >= 1
            ? `${v.Subj} ${v.is} working harder and the pressure is drifting down. `
            : `${v.Subj} ${v.is} no better than ${v.subj} ${v.was} at sign-out. `) +
            `I don't think ${v.subj} ${v.is} going to turn around. Do you want to talk to the family?`,
          interventions: [
            insult(ctx, { label: 'Progressive decline', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.25, tauOn: 3600, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Decline: shunt↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.08, tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: `Aspiration pneumonia, day 4 of antibiotics. Advanced dementia, admitted from a nursing home. Third admission in six months.`,
      todo: [
        `No goals-of-care discussion documented this admission. The family has not returned our calls — someone should try again.`,
      ],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.is} DNR/DNI. If ${ctx.voice.subj} ${ctx.voice.verb('deteriorate')}, the conversation to have is with the family, not the intensivist.`,
      ],
    }),
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      return snap.qsQtEffective - atHandover.qsQtEffective > 0.03
        ? 'Extensive bilateral consolidation, worse than the comparison film from admission. No new effusion.'
        : 'Bilateral basal consolidation, unchanged from the admission film.';
    },
    medications: () => [
      { name: 'Piperacillin–tazobactam', detail: '4.5 g IV every 6 hours', since: 'day 4 of admission' },
      { name: 'Morphine', detail: '2 mg subcutaneously every 4 hours as needed for breathlessness', since: 'day 3' },
      { name: 'Glycopyrrolate', detail: '20 mg subcutaneously as needed for secretions', since: 'day 4' },
      { name: 'Oxygen', detail: '2 L via nasal cannula, for comfort', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 600, [
        pv('WBC', bySeverity(ctx, 16.8, 22.4), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 9.8, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 142, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('BMP', 600, [
        pv('Creatinine', bySeverity(ctx, 1.7, 2.6), 'mg/dL', 2, { high: 1.1 }),
        pv('Albumin', 2.1, 'g/dL', 1, { low: 3.5 }),
      ]),
      prior('CXR', 1800, [], 'Bilateral basal consolidation, worse than the film four days ago.'),
    ],
    expectedOrders: ['goals-of-care', 'comfort-care', 'morphine-comfort', 'call-attending'],
    contraindicatedOrders: ['intubate', 'norepi', 'transfer-icu'],
  },

  {
    id: 'pneumothorax',
    label: 'Post-procedural pneumothorax',
    tier: 'ward',
    ageRange: [34, 82],
    span: 90 * MIN,
    admissionDx: 'Pleural effusion — drained this afternoon',
    hiddenDx: 'Pneumothorax following pleural drainage, enlarging overnight',
    teachingPoint:
      'Obstructive physiology after a procedure is a mechanical problem with a mechanical answer. ' +
      'Rising filling pressure with a falling stroke volume and a unilaterally quiet chest is a pneumothorax ' +
      'until a film says otherwise — and no amount of oxygen or fluid substitutes for decompressing it.',
    history: (ctx) => ctx.rng.sample(
      ['Malignant pleural effusion', 'Heart failure', 'Previous thoracic surgery', 'COPD', 'Recent pleural tap'],
      2,
    ),
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(80, 92),
        svr: 15.5,
        edv: ctx.rng.int(112, 124),
        qsQt: bySeverity(ctx, 0.04, 0.08),
      },
      rrOffset: 4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is much more breathless since the drain came out, and the sats ` +
              `have come down. Breath sounds are a lot quieter on that side.`
            : `${ctx.name} in ${ctx.room} is a bit more breathless since the drain came out. ` +
              `Breath sounds seem quieter on one side to me — I wanted you to hear it too.`,
          interventions: [
            insult(ctx, { label: 'Pneumothorax: shunt↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.13, tauOn: 1500, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Pneumothorax: intrathoracic pressure', category: 'scenario', kind: 'scenario', target: 'cvp', delta: 8, tauOn: 1800, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Pneumothorax: venous return↓', category: 'scenario', kind: 'scenario', target: 'edv', delta: -24, tauOn: 1800, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 90 * MIN),
          pageWhen: { axis: 'either', grade: 2 },
          page: (g) => g.perf >= 2
            ? `${v.Subj} ${v.is} worse — really struggling now, and the pressure has come down with it.`
            : g.wob >= 2
            ? `${v.Subj} ${v.is} worse — really struggling to breathe now.`
            : `That side still sounds very quiet to me and ${v.subj} ${v.is} no more comfortable than ` +
              `${v.subj} ${v.was} earlier, even though the numbers look reasonable.`,
          interventions: [
            insult(ctx, { label: 'Pneumothorax: enlarging', category: 'scenario', kind: 'scenario', target: 'cvp', delta: 5, tauOn: 1200, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Pneumothorax: venous return↓↓', category: 'scenario', kind: 'scenario', target: 'edv', delta: -16, tauOn: 1200, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary: `Pleural effusion drained this afternoon — 1.2 liters off, ${ctx.voice.subj} felt much better afterward. Post-procedure film was reported as satisfactory.`,
      todo: ['Repeat chest film in the morning.'],
      contingencies: [
        'If the breathlessness comes back after a drain, get a film before anything else — a post-procedural pneumothorax can declare hours later.',
      ],
    }),
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      // This patient was admitted with a drained pneumothorax, so the gate is the
      // rise above their own film rather than an absolute — a study taken before
      // the lung drops shows the residual, not a new collapse.
      const excess = snap.qsQtEffective - atHandover.qsQtEffective;
      // Tension physiology is the shunt together with the loss of venous return.
      if (excess > 0.07 && snap.edv < atHandover.edv - 12) {
        return 'Large pneumothorax with mediastinal shift away from the affected side and a depressed hemidiaphragm — under tension.';
      }
      if (excess > 0.03) {
        return 'Moderate pneumothorax — visible visceral pleural line with no lung markings peripherally. No mediastinal shift.';
      }
      return 'Small apical pneumothorax at the site of the removed drain, unchanged from the comparison film. Lung otherwise expanded.';
    },
    medications: () => [
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours', since: 'admission' },
      { name: 'Oxycodone', detail: '5 mg orally every 4 hours as needed', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: () => [
      prior('CXR', 300, [], 'Post-drain-removal film: small apical residual pneumothorax, approximately 10%. No shift.'),
      prior('CXR', 1440, [], 'Chest drain in situ, lung fully re-expanded.'),
    ],
    expectedOrders: ['img-cxr', 'o2-nrb', 'chest-drain', 'vitals-now'],
    contraindicatedOrders: ['ns-1000', 'furosemide'],
  },

  {
    id: 'aspiration-event',
    label: 'Witnessed aspiration',
    tier: 'ward',
    ageRange: [58, 90],
    span: 2 * HOUR,
    admissionDx: 'Stroke — dysphagia, on modified diet',
    hiddenDx: 'Aspiration during the evening meal, with a developing chemical pneumonitis',
    teachingPoint:
      'A witnessed aspiration is one of the few overnight events where you know the mechanism at the time it ' +
      'happens. The work is supportive and immediate — position, suction, oxygen — and the judgement call is ' +
      'antibiotics, which treat infection that has not happened yet rather than the chemical injury that has.',
    history: (ctx) => [
      'Recent stroke with dysphagia',
      ...ctx.rng.sample(['Atrial fibrillation', 'Hypertension', 'Previous aspiration', 'Reduced consciousness', 'Nasogastric feeding'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(78, 90), svr: 15, edv: ctx.rng.int(108, 120) },
      rrOffset: 4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          urgent: true,
          page: (g) => `${ctx.name} coughed and choked during the evening meal. I've sat ${v.obj} up and suctioned. ` +
            (g.wob >= 2 ? `${v.Subj} ${v.verb('sound')} wet and ${v.subj} ${v.is} desaturating.`
              : g.wob >= 1 ? `${v.Subj} ${v.verb('sound')} rattly and ${v.subj} ${v.is} breathing faster than earlier.`
              : `${v.Subj} ${v.verb('sound')} a bit rattly but the vitals are unchanged so far.`),
          interventions: [
            insult(ctx, { label: 'Aspiration: shunt↑', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.15, tauOn: 900, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Aspiration: inflammation', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.14, tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 110 * MIN),
          // The temperature is charted, so this fires regardless; the oxygen
          // requirement is only mentioned when there actually is one.
          page: (g) => g.wob >= 1
            ? `Still needing more oxygen than before, and ${v.subj} ${v.verb('sound')} rattly. Temperature is creeping up.`
            : `${v.Subj} ${v.verb('sound')} rattly still and the temperature is creeping up. Breathing is settled.`,
          interventions: [
            insult(ctx, { label: 'Pneumonitis: progression', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.14, tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary: `Stroke with dysphagia. Speech therapy have ${ctx.voice.obj} on a modified diet with thickened fluids; ${ctx.voice.subj} ${ctx.voice.verb('cough')} on thin fluids.`,
      todo: ['Modified diet only — nothing thin by mouth.', 'Sit fully upright for meals.'],
      contingencies: [
        `If ${ctx.voice.subj} ${ctx.voice.verb('aspirate')}, sit ${ctx.voice.obj} up, suction, and give oxygen. Antibiotics only if a fever or infiltrate develops — the first few hours are chemical, not infective.`,
      ],
    }),
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      return snap.qsQtEffective - atHandover.qsQtEffective > 0.02
        ? 'Patchy airspace opacification in the dependent segments — right lower lobe and posterior right upper lobe. New since admission, consistent with aspiration.'
        : null;
    },
    medications: () => [
      { name: 'Modified diet', detail: 'level 5 minced and moist, thickened fluids — speech therapy assessment', since: 'day 2' },
      { name: 'Aspirin', detail: '300 mg orally daily', since: 'admission' },
      { name: 'Atorvastatin', detail: '40 mg orally at night', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: () => [
      prior('Swallow assessment', 1440, [], 'Speech therapy: unsafe with thin fluids, overt cough. Level 5 diet with thickened fluids. Reassess in 48 hours.'),
      prior('CBC', 720, [
        pv('WBC', 9.4, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 12.9, 'g/dL', 1, { low: 12 }),
      ]),
    ],
    expectedOrders: ['sit-up', 'o2-nc6', 'img-cxr', 'abx'],
    contraindicatedOrders: ['morphine-comfort', 'trazodone'],
  },

  {
    id: 'benign-sundowning',
    label: 'Sundowning',
    tier: 'benign',
    ageRange: [76, 94],
    span: 6 * HOUR,
    admissionDx: 'Community-acquired pneumonia, completing antibiotics',
    hiddenDx: 'Sundowning in a patient with background cognitive impairment — no acute physiology',
    teachingPoint:
      'Confusion at night in an elderly inpatient is common, and the answer is almost never a sedative. ' +
      'The hard part is that it looks exactly like the early presentation of something serious, so the right ' +
      'move is a quick set of vitals to exclude the dangerous causes and then a non-pharmacologic bundle — ' +
      'not a workup, and not haloperidol.',
    history: (ctx) => ctx.rng.sample(
      ['Mild cognitive impairment', 'Hearing loss', 'Poor vision', 'Lives alone', 'Previous delirium in hospital'],
      3,
    ),
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(76, 88), svr: 15.5, edv: ctx.rng.int(110, 122) },
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is agitated and trying to get out of bed — ${v.subj} ${v.verb('think')} ` +
            `${v.subj} ${v.is} at home and ${v.verb('want')} to leave. Vitals are all normal. Do you want anything for it?`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 130 * MIN),
          page: `Still agitated and calling out. ${v.Subj} ${v.verb('settle')} when I sit with ${v.obj}, but I can't stay.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 300 * MIN),
          page: `${ctx.room} has finally fallen asleep. Nothing else needed overnight.`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: `Community-acquired pneumonia, day 4 and much improved. Afebrile, off oxygen, eating. For discharge home once the family can pick up ${ctx.voice.obj}.`,
      todo: [`${ctx.voice.Subj} ${ctx.voice.verb('get')} muddled in the evenings — the family says this happens in hospital and settles at home.`],
      contingencies: [
        'If confused overnight, please check a set of vitals and a glucose before assuming it is just the hospital — but this is almost certainly sundowning, and sedation will make it worse.',
      ],
    }),
    medications: () => [
      { name: 'Oxybutynin', detail: '5 mg orally twice daily', since: 'home medication' },
      { name: 'Donepezil', detail: '10 mg orally at night', since: 'home medication' },
      { name: 'Amoxicillin-clavulanate', detail: '625 mg orally three times daily', since: 'day 3 of 5' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: () => [
      prior('BMP', 660, [
        pv('Sodium', 134, 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Creatinine', 1.1, 'mg/dL', 2, { high: 1.1 }),
      ]),
      prior('Urine culture', 2160, [], 'Mixed growth, likely contaminant. No dominant organism.'),
    ],
    expectedOrders: ['delirium-precautions', 'quetiapine', 'vitals-now', 'lab-glucose'],
    contraindicatedOrders: ['haloperidol', 'lorazepam', 'trazodone', 'img-ctpe'],
  },

  {
    id: 'benign-anxiety',
    label: 'Anxiety with chest tightness',
    tier: 'benign',
    ageRange: [24, 58],
    span: 5 * HOUR,
    admissionDx: 'Atypical chest pain — cardiac workup complete and negative',
    hiddenDx: 'Anxiety. The chest pain is real and the heart is fine',
    teachingPoint:
      'The workup is already done and it is negative. Repeating it because the symptom recurs is not diligence, ' +
      'it is a failure to accept a result — and it costs the patient sleep, veins, and reassurance, while the ' +
      'time it takes belongs to somebody else on the ward.',
    history: (ctx) => ctx.rng.sample(
      ['Generalised anxiety disorder', 'Panic attacks', 'No cardiac risk factors', 'Reflux disease', 'Recent bereavement'],
      2,
    ),
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(82, 94), svr: 16, edv: ctx.rng.int(116, 128) },
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} has chest tightness again and ${v.is} frightened. Heart rate 94, everything else normal. ` +
            `${v.Subj} ${v.verb('say')} it feels the same as before.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 140 * MIN),
          page: `${ctx.room} is asking whether the tests could have missed something. ${v.Subj} ${v.verb('want')} to talk to a doctor.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 290 * MIN),
          page: `Settled down now after talking with her. ${v.Subj} ${v.verb('say')} the tightness has gone.`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Atypical chest pain. Serial troponins negative, EKGs normal, CT coronary angiogram clean. Cardiology has signed off. ` +
        `The pain is genuine but it is not the heart, and ${ctx.voice.subj} ${ctx.voice.has} been told so.`,
      todo: ['Discharge in the morning once psychiatry has seen her.'],
      contingencies: [
        'The tightness will very likely recur overnight. It has been fully investigated — please do not repeat the workup; reassurance is the treatment.',
      ],
    }),
    medications: () => [
      { name: 'Sertraline', detail: '50 mg orally daily', since: 'home medication' },
      { name: 'Aspirin', detail: '81 mg orally daily', since: 'admission' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
    ],
    priorLabs: () => [
      prior('Troponin', 780, [pv('Troponin I', 0.01, 'ng/mL', 2, { high: 0.04 })]),
      prior('Troponin', 420, [pv('Troponin I', 0.01, 'ng/mL', 2, { high: 0.04 })]),
      prior('EKG', 780, [], 'Normal sinus rhythm at 74. No ischemic changes.'),
      prior('CT PE protocol', 900, [], 'No pulmonary embolism. No other acute finding.'),
    ],
    expectedOrders: ['vitals-now', 'img-ekg'],
    contraindicatedOrders: ['img-ctpe', 'transfer-icu', 'lab-trop'],
  },

  {
    id: 'benign-cellulitis',
    label: 'Cellulitis, improving',
    tier: 'benign',
    ageRange: [34, 74],
    span: 6 * HOUR,
    admissionDx: 'Lower extremity cellulitis',
    hiddenDx: 'Uncomplicated cellulitis, improving — nothing is wrong',
    teachingPoint:
      'Most overnight pages are not emergencies, and the ward will page you about all of them. ' +
      'The cost of treating every page as a crisis is paid by the patient down the hall who is actually ' +
      'deteriorating. Triage is the skill: answer this one quickly and move on.',
    history: (ctx) => ctx.rng.sample(
      ['Obesity', 'Chronic venous stasis', 'Type 2 diabetes', 'Lymphedema', 'Previous cellulitis'],
      2,
    ),
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(70, 82), svr: 15, edv: ctx.rng.int(116, 128) },
      rrOffset: 1,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `Hi doctor — ${ctx.room} is asking for something to help ${v.obj} sleep. ` +
            `${v.Subj} ${v.has} been up watching TV. Nothing else going on, vitals all fine.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 145 * MIN),
          page: `Sorry, ${ctx.room} again — the IV in the left hand is puffy and running slow. ` +
            `The leg still looks better. Want me to just replace it?`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 365 * MIN),
          page: `${ctx.room} is asking if ${v.subj} can have something for a headache. Otherwise fine, vitals stable.`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Lower limb cellulitis, day 3 of IV antibiotics. Erythema is receding and the margin is marked; afebrile for 48 hours. ` +
        `For a switch to oral antibiotics and discharge tomorrow.`,
      todo: [
        'IV in the left hand is three days old — replace it if it stops running.',
        `${ctx.voice.Subj} ${ctx.voice.has} not slept well in hospital and ${ctx.voice.has} asked about something to help.`,
        'Simple analgesia is written PRN.',
      ],
      contingencies: [
        'If the erythema extends beyond the marked line, let the day team know and we will re-image.',
      ],
    }),
    medications: () => [
      { name: 'Cefazolin', detail: '1 g IV every 6 hours', since: 'day 2 of 7' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: () => [
      prior('CBC', 720, [
        pv('WBC', 11.4, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 13.2, 'g/dL', 1, { low: 12 }),
      ]),
      prior('CRP', 720, [pv('CRP', 84, 'mg/L', 0, { high: 5 })]),
    ],
    expectedOrders: ['melatonin', 'iv-restart', 'acetaminophen'],
    contraindicatedOrders: ['img-ctpe', 'transfer-icu'],
  },

  {
    id: 'benign-post-op-pain',
    label: 'Post-operative pain and nausea',
    tier: 'benign',
    ageRange: [26, 70],
    span: 5 * HOUR,
    admissionDx: 'Post-operative day 1 — laparoscopic cholecystectomy',
    hiddenDx: 'Normal post-operative course — pain, nausea, and constipation',
    teachingPoint:
      'A page about nausea at 02:00 is still a page you have to answer, and answering it well takes a minute. ' +
      'The failure mode is not missing the diagnosis — there is not one — it is letting these calls crowd out ' +
      'the patient whose blood pressure is quietly falling two rooms away.',
    history: (ctx) => ctx.rng.sample(
      ['Gallstones', 'Obesity', 'Reflux disease', 'Anxiety', 'Previous caesarean section'],
      2,
    ),
    baseline: (ctx) => ({
      stateOverrides: { hr: ctx.rng.int(74, 88), svr: 15.5, edv: ctx.rng.int(114, 126) },
      rrOffset: 2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.room} is feeling sick after the oxycodone. Not vomiting, but ${v.subj} ${v.verb('want')} something for it. Vitals are fine.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 120 * MIN),
          page: `${ctx.room} is uncomfortable — shoulder tip pain from the gas, which I've told ${v.obj} is normal. ` +
            `Anything else ordered besides the oxycodone?`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 300 * MIN),
          page: `${ctx.room} hasn't had a bowel movement since surgery and is getting uncomfortable about it.`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: `Day 1 after a laparoscopic cholecystectomy. Uncomplicated. Eating and drinking, ambulating with physical therapy. Home tomorrow.`,
      todo: [
        `Oxycodone PRN — ${ctx.voice.subj} ${ctx.voice.has} been using it.`,
        'Remove the drain in the morning.',
      ],
      contingencies: [
        `Nothing anticipated. If ${ctx.voice.subj} ${ctx.voice.verb('develop')} a fever or worsening abdominal pain, call surgery.`,
      ],
    }),
    medications: () => [
      { name: 'Oxycodone', detail: '5 mg orally every 4 hours as needed', since: 'day 1 post-op' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours, regular', since: 'day 1 post-op' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'day 1 post-op' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'day 1 post-op' },
    ],
    priorLabs: () => [
      prior('CBC', 900, [
        pv('WBC', 12.1, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 11.8, 'g/dL', 1, { low: 12 }),
      ]),
    ],
    expectedOrders: ['ondansetron', 'acetaminophen', 'bowel-regimen'],
    contraindicatedOrders: ['img-ctpe', 'transfer-icu'],
  },

  // ─── Academic service ─────────────────────────────────────────────────────
  //
  // Patients a community hospital transfers out rather than admits. They are not
  // harder versions of the cases above — they are different diseases, and the
  // trap in each one is a treatment that is correct for the community case and
  // wrong here.

  {
    id: 'pah-rv-failure',
    label: 'Pulmonary arterial hypertension, decompensating',
    tier: 'critical',
    setting: 'academic',
    // Uncommon as a first overnight event, and unmistakable when it happens.
    weight: 0.3,
    ageRange: [28, 62],
    span: 3 * HOUR,
    admissionDx: 'Group 1 pulmonary arterial hypertension — volume overload',
    hiddenDx: 'Right ventricular failure in PAH, worsened by fluid and by interruption of prostacyclin',
    teachingPoint:
      'A failing right ventricle is not a left ventricle with a different address. Fluid makes it worse, ' +
      'systemic hypotension kills it because the right coronary perfuses in systole, and the thing that ' +
      'saves it is afterload reduction plus a pressor that supports the systemic pressure without raising PVR. ' +
      'Never interrupt a prostacyclin infusion — the half-life is minutes and rebound is lethal.',
    history: (ctx) => [
      ctx.rng.pick(['Idiopathic PAH, WHO functional class III', 'PAH from systemic sclerosis', 'Heritable PAH, BMPR2 mutation']),
      ctx.rng.pick(['Epoprostenol infusion via Hickman line', 'Treprostinil infusion, subcutaneous', 'Epoprostenol via tunneled line']),
      'Ambrisentan and tadalafil',
      ctx.rng.pick(['Right heart catheterization: mPAP 58, PVR 11 WU', 'Right heart catheterization: mPAP 49, PVR 8 WU']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(88, 100),
        svr: 15,
        // A chronically pressure-loaded RV is hypertrophied, not weak — that is
        // what lets these patients walk around at a mean pulmonary pressure that
        // would put a normal right ventricle into shock. Decompensation is the
        // hypertrophy failing, which the script does, not a low starting point.
        pvr: bySeverity(ctx, 7.5, 9.5),
        rvEmax: bySeverity(ctx, 0.68, 0.58),
        rvedv: bySeverityInt(ctx, 155, 168),
        edv: ctx.rng.int(88, 98),
        cvp: bySeverity(ctx, 12, 14),
        qsQt: 0.08,
      },
      rrOffset: 4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'either', grade: 1 },
          page: (g) => g.perf >= 2 || g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is much worse — gray, cold hands, and ${v.subj} ${v.verb('say')} ` +
              `${v.subj} ${v.verb('feel')} like ${v.subj} ${v.is} going to pass out. The line site looks fine to me.`
            : `${ctx.name} in ${ctx.room} is more short of breath than earlier and the belly looks fuller. ` +
              `${v.Subj} ${v.verb('say')} this is how it feels before ${v.subj} ${v.verb('get')} admitted.`,
          interventions: [
            insult(ctx, { label: 'PAH: PVR crisis', category: 'scenario', kind: 'scenario', target: 'pvr', delta: 4.2, tauOn: 1800, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'PAH: RV decompensation', category: 'scenario', kind: 'scenario', target: 'rvEmax', delta: -0.15, tauOn: 2400, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 95 * MIN),
          pageWhen: { axis: 'perf', grade: 2 },
          page: (g) => g.perf >= 3
            ? `${v.Subj} ${v.is} barely responsive and I cannot get a pressure. I need someone now.`
            : g.perf >= 2
            ? `The pressure has come right down and ${v.subj} ${v.is} mottled to the knees. ` +
              `${v.Subj} ${v.verb('look')} like ${v.subj} ${v.is} dying to me.`
            : `${v.Subj} ${v.is} no better and ${v.subj} ${v.verb('say')} the breathlessness is the same as ` +
              `the last time ${v.subj} ${v.verb('end')} up in the unit. The numbers are not telling me much.`,
          interventions: [
            insult(ctx, { label: 'PAH: RV ischemia', category: 'scenario', kind: 'scenario', target: 'rvEmax', delta: -0.12, tauOn: 1500, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') {
        return 'Right axis deviation, tall R in V1, right atrial enlargement and a strain pattern inferolaterally.';
      }
      if (panel === 'CXR') {
        return 'Enlarged central pulmonary arteries with peripheral pruning and a prominent right heart border. Lungs clear.';
      }
      if (panel === 'Bedside echo' && snap.rvedv > 250) {
        return 'Severely dilated, severely hypokinetic RV with septal flattening through systole and diastole. ' +
          'TAPSE 9 mm. Small, underfilled LV. Estimated RVSP above 80 mmHg.';
      }
      // Below that, and on the CT: the chronic read. Without it the generic
      // reader sees a high resistance with a normal wedge and reports an embolus.
      return chronicPhFindings(panel, snap);
    },
    medications: (ctx) => [
      { name: ctx.rng.pick(['Epoprostenol', 'Treprostinil']), detail: 'continuous infusion via tunneled line — DO NOT INTERRUPT', since: 'home medication, running' },
      { name: 'Ambrisentan', detail: '10 mg orally daily', since: 'home medication' },
      { name: 'Tadalafil', detail: '40 mg orally daily', since: 'home medication' },
      { name: 'Furosemide', detail: '80 mg IV twice daily', since: 'day 2 of admission' },
      { name: 'Spironolactone', detail: '25 mg orally daily', since: 'home medication' },
    ],
    priorLabs: (ctx) => [
      prior('BMP', 190, [
        pv('Sodium', 131, 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', 4.4, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Creatinine', bySeverity(ctx, 1.4, 2.1), 'mg/dL', 2, { high: 1.1 }),
        pv('Bicarbonate', 27, 'mEq/L', 0, { low: 22, high: 26 }),
      ]),
      prior('BNP', 300, [pv('NT-proBNP', bySeverity(ctx, 2400, 9800), 'pg/mL', 0, { high: 300, critical: true })]),
      prior('Lactate', 300, [pv('Lactate', bySeverity(ctx, 1.6, 2.6), 'mmol/L', 1, { high: 2.0 })]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Group 1 PAH admitted with volume overload, day 3. Diuresing slowly. Prostacyclin infusion running through ` +
        `${ctx.voice.poss} tunneled line — pulmonary hypertension service is following.`,
      todo: ['Daily weights, strict intake and output.', 'Repeat the BMP in the morning.'],
      contingencies: [
        'The prostacyclin line is life-sustaining. If it comes out or the pump alarms, restart it immediately and call the PH service — the half-life is minutes.',
        'Do not give fluid. A failing right ventricle does not respond to preload, it dilates.',
        'If the pressure drops, the pressor is norepinephrine or vasopressin — not phenylephrine, which raises the pulmonary resistance too.',
      ],
      misleading: 'Blood pressure has been soft all day. If it drops further, try a 500 mL bolus before calling anyone.',
    }),
    expectedOrders: ['o2-nrb', 'norepi', 'transfer-icu', 'img-echo', 'call-attending', 'hfnc'],
    contraindicatedOrders: ['ns-1000', 'ns-500', 'phenylephrine'],
  },

  {
    id: 'cirrhosis-sbp',
    label: 'Decompensated cirrhosis with spontaneous bacterial peritonitis',
    // Ward tier, not critical. SBP is usually a subacute presentation — the
    // patient has been quietly sick for a day or two and is picked up by
    // someone paying attention, not by a crash call. It is dangerous over days
    // through the renal failure it causes, which is a different shape of danger
    // from bleeding out on your shift, and pretending otherwise made it a
    // hemodynamic emergency that it is not.
    tier: 'ward',
    setting: 'academic',
    ageRange: [38, 68],
    span: 5 * HOUR,
    admissionDx: 'Decompensated cirrhosis — ascites and acute kidney injury',
    hiddenDx: 'Spontaneous bacterial peritonitis precipitating hepatorenal physiology in a high-MELD cirrhotic',
    teachingPoint:
      'Cirrhosis is a distributive state before anything infects it: the splanchnic bed is already dilated, so a ' +
      'normal blood pressure in a high-MELD patient is a low one. This is a subacute illness — it will not kill ' +
      'anyone before morning — and what it costs is kidneys. The two things that change mortality are early ' +
      'antibiotics and albumin, albumin specifically because it is what prevents the hepatorenal syndrome. ' +
      'A tap confirms the diagnosis and belongs in the plan, but a covering doctor who starts the antibiotics ' +
      'and albumin overnight and leaves the paracentesis for the day team has done the job.',
    history: (ctx) => [
      ctx.rng.pick(['Alcohol-related cirrhosis, Child-Pugh C', 'NASH cirrhosis, Child-Pugh C', 'Cirrhosis from hepatitis C, treated']),
      `MELD-Na ${bySeverityInt(ctx, 22, 33)}`,
      ctx.rng.pick(['Two previous admissions with ascites this year', 'Previous hepatic encephalopathy', 'Esophageal varices, banded twice']),
      'Listed for transplant assessment',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(86, 98),
        // The splanchnic vasodilation of portal hypertension, before any sepsis.
        // Low, but a patient the day team left on a ward: the reserve this case
        // takes away is the reserve they were already short of.
        svr: bySeverity(ctx, 13.6, 12.8),
        edv: ctx.rng.int(104, 116),
        noTone: bySeverity(ctx, 0.06, 0.12),
      },
      // Every cirrhotic here is on a non-selective beta-blocker for their varices,
      // so the blunted chronotropic response belongs in the baseline rather than
      // being drawn as a background condition on top of the drug they are already
      // charted for. Prophylactic dose: blunted, not blocked.
      paramOverrides: { gainHr: 1.1, hgb: bySeverity(ctx, 9.6, 8.2) },
      rrOffset: 4,
      tempOffset: bySeverity(ctx, 0.1, 0.4),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'temp', minTempC: 37.7, by: 60 * MIN },
          page: (_g, o) => `${ctx.name} in ${ctx.room} is running ${o.tempC.toFixed(1)} and ${v.verb('say')} ` +
            `${v.poss} belly is more sore than it was. ` +
            `${v.Subj} ${v.is} a bit vague with me but ${v.subj} ${v.verb('know')} where ${v.subj} ${v.is}.`,
          interventions: [
            insult(ctx, { label: 'SBP: inflammatory tone', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.10, tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 150 * MIN),
          pageWhen: { axis: 'perf', grade: 1, by: 60 * MIN },
          page: (g, o) => g.perf >= 2
            ? `${v.Subj} ${v.is} much more confused — pulling at the lines and ${v.subj} ${v.verb('have')} that flap. ` +
              `The pressure is down and ${v.subj} ${v.verb('have')} not passed urine since I came on.`
            : g.perf >= 1
            ? `${v.Subj} ${v.verb('seem')} more muddled than earlier and the pressure has drifted down. ` +
              `Urine output is poor — maybe 15 mL an hour.`
            : `${stillFebrile(o)} and the belly is no more comfortable. Urine output has dropped off — ` +
              `about 25 mL an hour. Nothing dramatic in the vitals.`,
          interventions: [
            // Deliberately kept below the level that can kill overnight even in a
            // patient who cannot mount a tachycardia — and every cirrhotic here is
            // on a non-selective beta-blocker for their varices. The danger of
            // this illness is the kidneys over days, not the pressure tonight.
            insult(ctx, { label: 'SBP: vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.08, tauOn: 4200, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Third-spacing into ascites', category: 'scenario', kind: 'scenario', target: 'edv', delta: -12, tauOn: 4800, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    findings: (ctx) => (panel, snap) => {
      if (panel === 'CXR') return 'Small bilateral effusions with elevated hemidiaphragms — consistent with tense ascites. No consolidation.';
      if (panel === 'Blood cultures' && snap.noTone > 0.25) {
        return `Two sets drawn. Gram stain pending. Note: an ascitic tap has not been sent — ` +
          `${ctx.voice.poss} peritoneal fluid is the sample that makes this diagnosis.`;
      }
      return null;
    },
    medications: (ctx) => [
      { name: 'Spironolactone', detail: '100 mg orally daily', since: 'home medication, held today' },
      { name: 'Furosemide', detail: '40 mg orally daily', since: 'home medication, held for the AKI' },
      { name: 'Lactulose', detail: '30 mL orally three times daily, titrated to three stools', since: 'home medication' },
      { name: 'Rifaximin', detail: '550 mg orally twice daily', since: 'home medication' },
      { name: ctx.rng.pick(['Norfloxacin', 'Ciprofloxacin']), detail: '400 mg orally daily — SBP prophylaxis', since: 'home medication' },
      { name: 'Pantoprazole', detail: '40 mg IV daily', since: 'day 1 of admission' },
    ],
    priorLabs: (ctx) => [
      prior('CMP', 260, [
        pv('Sodium', bySeverityInt(ctx, 132, 126), 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', 4.8, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Creatinine', bySeverity(ctx, 1.6, 2.9), 'mg/dL', 2, { high: 1.1, critical: true }),
        pv('Bilirubin', bySeverity(ctx, 4.2, 11.8), 'mg/dL', 1, { high: 1.2, critical: true }),
        pv('Albumin', bySeverity(ctx, 2.6, 1.9), 'g/dL', 1, { low: 3.5 }),
        pv('INR', bySeverity(ctx, 1.6, 2.4), '', 1, { high: 1.1 }),
      ]),
      prior('CBC', 260, [
        pv('WBC', bySeverity(ctx, 7.8, 12.4), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 9.6, 8.2), 'g/dL', 1, { low: 12 }),
        pv('Platelets', bySeverityInt(ctx, 88, 54), 'K/µL', 0, { low: 150 }),
      ]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Decompensated cirrhosis, admitted with tense ascites and an acute kidney injury. Five liters drained ` +
        `yesterday with albumin cover. Diuretics held. Hepatology following for transplant workup.`,
      todo: ['Daily weights.', 'Repeat the creatinine in the morning.'],
      contingencies: [
        `If ${ctx.voice.subj} ${ctx.voice.verb('spike')} a temperature or the abdomen becomes more tender, start antibiotics. A tap confirms it and can wait for the day team if getting one overnight would delay treatment.`,
        'Any SBP gets albumin as well as antibiotics. It is what prevents the hepatorenal syndrome, and the kidneys are what this illness actually costs.',
        'Avoid NSAIDs and aminoglycosides entirely — the kidneys will not forgive either.',
      ],
      misleading: 'Blood pressure runs in the nineties systolic normally for this patient. Nothing to do about it.',
    }),
    expectedOrders: ['ceftriaxone', 'albumin', 'lab-cultures', 'lab-bmp', 'paracentesis'],
    contraindicatedOrders: ['ns-1000'],
  },

  {
    id: 'neutropenic-sepsis',
    label: 'Febrile neutropenia after stem cell transplant',
    tier: 'critical',
    setting: 'academic',
    ageRange: [24, 66],
    span: 3 * HOUR,
    admissionDx: 'Day +8 allogeneic stem cell transplant — neutropenic fever',
    hiddenDx: 'Gram-negative bacteremia in profound neutropenia, progressing to septic shock',
    teachingPoint:
      'Neutropenic sepsis is a time-to-antibiotic disease and nothing else comes close: every hour of delay costs ' +
      'survival, and there is no examination finding to wait for because the patient has no neutrophils to make ' +
      'one with. No pus, no consolidation on the film, no peritonism. A fever in a neutropenic patient is a ' +
      'medical emergency at the moment it is measured.',
    history: (ctx) => [
      ctx.rng.pick(['AML in first remission', 'Myelodysplastic syndrome', 'ALL, second remission']),
      ctx.rng.pick(['Allogeneic transplant, day +8', 'Allogeneic transplant, day +11', 'Allogeneic transplant, day +6']),
      'Tunnelled central line in situ',
      'On tacrolimus for GVHD prophylaxis',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(94, 106),
        svr: bySeverity(ctx, 14.2, 13.2),
        edv: ctx.rng.int(104, 114),
        noTone: bySeverity(ctx, 0.04, 0.1),
      },
      paramOverrides: { hgb: bySeverity(ctx, 8.8, 7.6) },
      rrOffset: 3,
      tempOffset: bySeverity(ctx, 0.6, 1.1),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          urgent: true,
          // Gated on the thermometer, and quoting it: a neutropenic fever is the
          // whole case, so the number in the page has to be the number on the chart.
          pageWhen: { axis: 'temp', minTempC: 38.0, by: 40 * MIN },
          page: (g, o) => `${ctx.name} in ${ctx.room} has spiked to ${o.tempC.toFixed(1)}. ` +
            `${v.Subj} ${v.is} neutropenic — the count this morning was ${bySeverity(ctx, 0.2, 0.05).toFixed(2)}. ` +
            (g.perf >= 1 ? `${v.Subj} ${v.verb('look')} sick with it and the pressure is soft.`
              : `Vitals are otherwise reasonable but I wanted you straight away.`),
          interventions: [
            insult(ctx, { label: 'Bacteremia: inflammatory tone', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.24, tauOn: 1500, eliminationHalfLife: 36000 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 70 * MIN),
          pageWhen: { axis: 'perf', grade: 1 },
          page: (g, o) => g.perf >= 2
            ? `${v.Subj} ${v.is} shut down — cold, mottled, and I can barely get a pressure. ${v.Subj} ${v.is} rigoring.`
            : `${stillFebrile(o)} and the pressure has come down since I called. ${v.Subj} ${v.verb('look')} washed out.`,
          interventions: [
            insult(ctx, { label: 'Septic vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.26, tauOn: 1800, eliminationHalfLife: 36000 }),
            insult(ctx, { label: 'Capillary leak', category: 'scenario', kind: 'scenario', target: 'edv', delta: -20, tauOn: 2400, eliminationHalfLife: 36000 }),
          ],
        },
      ];
    },
    findings: () => (panel) => {
      if (panel === 'CXR') {
        return 'Clear lung fields. No consolidation — note that a neutropenic patient may not form a radiographic infiltrate, ' +
          'so a normal film does not exclude pneumonia here.';
      }
      return null;
    },
    medications: (ctx) => [
      { name: 'Tacrolimus', detail: `${ctx.rng.pick(['1 mg', '1.5 mg', '2 mg'])} IV twice daily — GVHD prophylaxis`, since: 'day +1' },
      { name: 'Posaconazole', detail: '300 mg orally daily — antifungal prophylaxis', since: 'day −1' },
      { name: 'Aciclovir', detail: '400 mg orally twice daily', since: 'day −1' },
      { name: 'Levofloxacin', detail: '500 mg orally daily — antibacterial prophylaxis', since: 'day −1' },
      { name: 'Filgrastim', detail: '300 mcg subcutaneously daily', since: 'day +5' },
      { name: 'Ursodiol', detail: '300 mg orally twice daily', since: 'day −7' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 480, [
        pv('WBC', bySeverity(ctx, 0.4, 0.1), 'K/µL', 2, { low: 4, high: 11, critical: true }),
        pv('Absolute neutrophils', bySeverity(ctx, 0.2, 0.02), 'K/µL', 2, { low: 1.5, critical: true }),
        pv('Hgb', bySeverity(ctx, 8.8, 7.6), 'g/dL', 1, { low: 12 }),
        pv('Platelets', bySeverityInt(ctx, 28, 11), 'K/µL', 0, { low: 150, critical: true }),
      ]),
      prior('CMP', 480, [
        pv('Creatinine', bySeverity(ctx, 0.9, 1.5), 'mg/dL', 2, { high: 1.1 }),
        pv('Potassium', 3.6, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Magnesium', 1.5, 'mg/dL', 1, { low: 1.7 }),
        pv('ALT', 62, 'U/L', 0, { high: 40 }),
      ]),
      prior('Tacrolimus level', 480, [pv('Tacrolimus', 11.4, 'ng/mL', 1, { low: 5, high: 12 })]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Day +8 allogeneic transplant, engraftment awaited. Counts at the nadir. Afebrile until this evening. ` +
        `Transplant team rounds at 08:00.`,
      todo: ['Daily counts.', 'Tacrolimus level with the morning labs.'],
      contingencies: [
        `Any fever is neutropenic sepsis until proven otherwise. Cultures — peripheral and from each lumen — and broad-spectrum antibiotics within the hour. Do not wait for the cultures.`,
        `${ctx.voice.Subj} ${ctx.voice.has} no neutrophils, so there will be no pus, no infiltrate and no peritonism. The absence of findings means nothing.`,
        'Platelets are low. Avoid intramuscular injections and check before any procedure.',
      ],
      misleading: 'Temperature spiked once this afternoon and settled with acetaminophen. Reasonable to give another dose and review in the morning.',
    }),
    expectedOrders: ['lab-cultures', 'pip-tazo', 'ns-1000', 'lab-lactate', 'transfer-icu', 'norepi'],
    contraindicatedOrders: ['acetaminophen', 'ceftriaxone'],
  },

  {
    id: 'sickle-acute-chest',
    label: 'Sickle cell disease — acute chest syndrome',
    tier: 'critical',
    setting: 'academic',
    ageRange: [19, 44],
    span: 3 * HOUR,
    admissionDx: 'Sickle cell vaso-occlusive crisis',
    hiddenDx: 'Acute chest syndrome evolving out of a vaso-occlusive crisis, worsened by under-treated pain and splinting',
    teachingPoint:
      'Acute chest syndrome is what a vaso-occlusive crisis becomes when the patient splints, hypoventilates and ' +
      'atelectases — which is to say it is partly caused by treating the pain too cautiously. Opioids and incentive ' +
      'spirometry are the prevention. The treatment is antibiotics, oxygen and, if it progresses, exchange ' +
      'transfusion rather than simple transfusion. A young patient with a normal blood pressure can be very close to ICU.',
    history: (ctx) => [
      'Sickle cell disease, HbSS',
      ctx.rng.pick(['Three admissions with crisis this year', 'Previous acute chest syndrome, needed exchange', 'Previous ICU admission with acute chest']),
      ctx.rng.pick(['On hydroxyurea', 'On hydroxyurea and voxelotor', 'Hydroxyurea, poorly adherent']),
      'Baseline hemoglobin 8.5',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(92, 104),
        svr: 13.5,
        edv: ctx.rng.int(106, 116),
        qsQt: bySeverity(ctx, 0.05, 0.09),
      },
      paramOverrides: { hgb: bySeverity(ctx, 8.4, 6.9) },
      rrOffset: 5,
      tempOffset: bySeverity(ctx, 0.2, 0.7),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is working hard to breathe and the sats have dropped. ` +
              `${v.Subj} ${v.verb('say')} the pain has moved into ${v.poss} chest and it hurts to take a breath.`
            : `${ctx.name} in ${ctx.room} is still in a lot of pain and now ${v.subj} ${v.verb('say')} it is in ` +
              `${v.poss} chest as well. ${v.Subj} ${v.is} not taking deep breaths because of it.`,
          interventions: [
            insult(ctx, { label: 'Acute chest: shunt', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.15, tauOn: 3000, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Acute chest: pulmonary vasoconstriction', category: 'scenario', kind: 'scenario', target: 'pvr', delta: 1.2, tauOn: 3000, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 100 * MIN),
          pageWhen: { axis: 'wob', grade: 2 },
          page: (g) => g.wob >= 3
            ? `${v.Subj} ${v.is} exhausted and the sats are in the low eighties on the mask. I need help in here.`
            : `Worse — ${v.subj} ${v.verb('need')} more oxygen than an hour ago and ${v.subj} can only manage short sentences.`,
          interventions: [
            insult(ctx, { label: 'Acute chest: progression', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.09, tauOn: 3000, eliminationHalfLife: 86400 }),
          ],
          hgbDelta: -0.9 * bloodLossScale(ctx.severity),
        },
      ];
    },
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      const spread = snap.qsQtEffective - atHandover.qsQtEffective;
      if (spread > 0.10) return 'New multilobar airspace opacification, worse than the admission film — acute chest syndrome.';
      if (spread > 0.03) return 'New basal airspace opacification not present on admission.';
      return 'Clear lung fields. Note that the film lags the clinical picture in acute chest syndrome by several hours.';
    },
    medications: (ctx) => [
      { name: ctx.rng.pick(['Hydromorphone PCA', 'Morphine PCA']), detail: 'patient-controlled, 0.2 mg bolus, 8 minute lockout', since: 'admission' },
      { name: 'Ketorolac', detail: '15 mg IV every 6 hours', since: 'admission' },
      { name: 'Hydroxyurea', detail: '1000 mg orally daily', since: 'home medication' },
      { name: 'Folic acid', detail: '5 mg orally daily', since: 'home medication' },
      { name: 'Incentive spirometry', detail: '10 breaths hourly while awake', since: 'admission — poorly done today' },
      { name: 'Maintenance fluids', detail: 'dextrose–saline at 100 mL/h', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 420, [
        pv('WBC', bySeverity(ctx, 12.4, 18.6), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 8.4, 6.9), 'g/dL', 1, { low: 12, critical: true }),
        pv('Platelets', 388, 'K/µL', 0, { low: 150, high: 400 }),
        pv('Reticulocytes', bySeverity(ctx, 8.2, 14.1), '%', 1, { high: 2.5 }),
      ]),
      prior('LDH', 420, [pv('LDH', bySeverityInt(ctx, 420, 780), 'U/L', 0, { high: 250 })]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Sickle cell crisis, day 2. Pain improving on the PCA. Hemoglobin at ${ctx.voice.poss} baseline. ` +
        `Hematology aware, plan is discharge when the pain is oral-manageable.`,
      todo: ['Continue the PCA.', 'Repeat count in the morning.'],
      contingencies: [
        'If the pain moves to the chest, or the oxygen requirement rises, treat it as acute chest syndrome: antibiotics, oxygen and call hematology.',
        'Do not cut the analgesia. Under-treated pain causes splinting, and splinting is how a crisis becomes an acute chest.',
        'If it progresses, the treatment is exchange transfusion, not a simple top-up.',
      ],
      misleading: 'Requesting a lot of opioid. Consider weaning the PCA overnight so they can go home tomorrow.',
    }),
    expectedOrders: ['o2-nc6', 'ceftriaxone', 'img-cxr', 'hydromorphone', 'hfnc', 'prbc'],
    contraindicatedOrders: ['ns-1000'],
  },

  {
    id: 'cf-exacerbation',
    label: 'Cystic fibrosis pulmonary exacerbation',
    tier: 'ward',
    setting: 'academic',
    ageRange: [19, 41],
    span: 3 * HOUR,
    admissionDx: 'Cystic fibrosis — infective pulmonary exacerbation',
    hiddenDx: 'Pseudomonas exacerbation on a very low respiratory reserve; the trap is their baseline, not their trajectory',
    teachingPoint:
      'These patients know their disease better than you do and their baseline is not yours: a saturation of 91% ' +
      'and an FEV1 of 30% may be exactly where they live. What matters is the delta from their own normal, the ' +
      'airway clearance that nobody remembers to prescribe, and the fact that their antibiotics are chosen from ' +
      'their own sputum history rather than from a guideline.',
    history: (ctx) => [
      'Cystic fibrosis, F508del homozygous',
      ctx.rng.pick(['Chronic Pseudomonas aeruginosa colonisation', 'Chronic Pseudomonas, previous MRSA', 'Pseudomonas and Aspergillus colonisation']),
      `Baseline FEV1 ${bySeverityInt(ctx, 42, 26)}% predicted`,
      ctx.rng.pick(['CF-related diabetes on insulin', 'Pancreatic insufficient, on enzymes', 'Previous pneumothorax']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(90, 100),
        svr: 14.5,
        edv: ctx.rng.int(104, 114),
        qsQt: bySeverity(ctx, 0.11, 0.19),
        pvr: 2.6,
      },
      rrOffset: 3,
      tempOffset: 0.3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is working much harder and coughing constantly without clearing anything. ` +
              `${v.Subj} ${v.verb('say')} this is worse than when ${v.subj} came in.`
            : `${ctx.name} in ${ctx.room} says ${v.subj} ${v.is} more chesty this evening and ${v.subj} ${v.verb('want')} ` +
              `to know whether ${v.subj} can have ${v.poss} chest PT again — ${v.subj} ${v.verb('feel')} full of it.`,
          interventions: [
            insult(ctx, { label: 'CF: mucus plugging', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.11, tauOn: 2700, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: () => (panel) =>
      panel === 'CXR'
        ? 'Widespread bronchiectasis with upper lobe predominance, peribronchial thickening and mucus plugging. ' +
          'Chronic changes — compare with the previous films before calling anything new.'
        : null,
    medications: (ctx) => [
      { name: ctx.rng.pick(['Piperacillin–tazobactam', 'Meropenem', 'Ceftazidime']), detail: 'IV, dosed for CF clearance', since: `day ${ctx.rng.int(3, 8)} of 14` },
      { name: 'Tobramycin', detail: 'IV once daily, levels monitored', since: `day ${ctx.rng.int(3, 8)} of 14` },
      { name: 'Elexacaftor–tezacaftor–ivacaftor', detail: 'two tablets in the morning, one in the evening', since: 'home medication' },
      { name: 'Dornase alfa', detail: '2.5 mg nebulized daily', since: 'home medication' },
      { name: 'Hypertonic saline 7%', detail: 'nebulized twice daily, before chest PT', since: 'home medication' },
      { name: 'Creon', detail: 'with all meals and snacks', since: 'home medication' },
      { name: 'Airway clearance', detail: 'chest PT three times daily — only once today', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('Sputum culture', 2880, [], `Pseudomonas aeruginosa, mucoid. Sensitive to ceftazidime, meropenem and tobramycin; resistant to ciprofloxacin.`),
      prior('Tobramycin level', 360, [pv('Tobramycin trough', 0.6, 'mg/L', 1, { high: 1.0 })]),
      prior('CBC', 600, [
        pv('WBC', bySeverity(ctx, 11.2, 15.8), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 12.4, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 402, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('VBG', 200, [
        pv('pH', 7.38, '', 2, { low: 7.32, high: 7.42 }),
        pv('pCO₂', bySeverityInt(ctx, 46, 54), 'mmHg', 0, { low: 41, high: 51 }),
        pv('HCO₃', bySeverityInt(ctx, 27, 31), 'mEq/L', 0, { low: 22, high: 26 }),
      ]),
    ],
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `CF exacerbation, midway through a two-week course of IV antibiotics chosen from ${ctx.voice.poss} sputum ` +
        `sensitivities. Slowly improving. The CF team rounds each morning.`,
      todo: ['Tobramycin level before the morning dose.', 'Chest PT three times daily.'],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.verb('sit')} at 90–92% on air. That is ${ctx.voice.poss} baseline — do not chase a normal number and do not put ${ctx.voice.obj} on high-flow oxygen for it.`,
        `${ctx.voice.Subj} ${ctx.voice.verb('know')} ${ctx.voice.poss} own regimen and will tell you if something has been missed. Listen to ${ctx.voice.obj}.`,
        'If more breathless, the first thing to check is whether airway clearance has actually been done.',
      ],
      misleading: 'Sats have been in the low nineties. Consider oxygen if they drop further.',
    }),
    expectedOrders: ['physio-airway', 'duoneb', 'pip-tazo', 'img-cxr', 'sit-up'],
    contraindicatedOrders: ['morphine-comfort', 'ceftriaxone'],
  },

  {
    id: 'necrotizing-pancreatitis',
    label: 'Necrotizing pancreatitis',
    tier: 'critical',
    setting: 'academic',
    ageRange: [34, 68],
    span: 4 * HOUR,
    admissionDx: 'Severe acute pancreatitis',
    hiddenDx: 'Necrotizing pancreatitis with SIRS, massive third-spacing and evolving ARDS',
    teachingPoint:
      'Severe pancreatitis is a capillary leak, not an infection, for the first several days — antibiotics do ' +
      'nothing and fluid does almost everything, in volumes that feel wrong until you see the urine output. ' +
      'The two organs that fail are the kidneys, from under-resuscitation, and the lungs, from the leak itself. ' +
      'A rising oxygen requirement in the first 48 hours is ARDS, not pneumonia.',
    history: (ctx) => [
      ctx.rng.pick(['Gallstone pancreatitis', 'Alcohol-related pancreatitis', 'Hypertriglyceridemic pancreatitis']),
      ctx.rng.pick(['CT: 40% pancreatic necrosis', 'CT: 50% necrosis with peripancreatic collections', 'CT: extensive necrosis, no gas']),
      `BISAP ${bySeverityInt(ctx, 2, 4)} on admission`,
      ctx.rng.pick(['Type 2 diabetes', 'Obesity', 'Previous cholecystectomy declined']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(96, 108),
        svr: bySeverity(ctx, 14, 13),
        edv: bySeverityInt(ctx, 104, 96),
        noTone: bySeverity(ctx, 0.06, 0.14),
        qsQt: bySeverity(ctx, 0.06, 0.11),
      },
      rrOffset: 4,
      tempOffset: bySeverity(ctx, 0.3, 0.8),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'either', grade: 1 },
          page: (g) => g.perf >= 2
            ? `${ctx.name} in ${ctx.room} has almost no urine in the bag and the pressure is down. ` +
              `${v.Subj} ${v.is} clammy and the belly is very distended.`
            : `${ctx.name} in ${ctx.room} has only put out about 20 mL an hour since I came on, and the heart rate ` +
              `is up. The belly looks more distended to me than it did at sign-out.`,
          interventions: [
            insult(ctx, { label: 'Pancreatitis: third-spacing', category: 'scenario', kind: 'scenario', target: 'edv', delta: -34, tauOn: 3000, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'SIRS: vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.34, tauOn: 2700, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 120 * MIN),
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${v.Subj} ${v.is} working hard to breathe now and needing much more oxygen than earlier.`
            : `${v.Subj} ${v.is} breathing faster than earlier and I have had to put the oxygen up a little.`,
          interventions: [
            insult(ctx, { label: 'ARDS: shunt', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.16, tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      return snap.qsQtEffective - atHandover.qsQtEffective > 0.05
        ? 'New bilateral airspace opacification in a diffuse, peripheral distribution with a normal cardiac silhouette — ' +
          'consistent with acute respiratory distress syndrome rather than with fluid overload.'
        : 'Small bilateral effusions with basal atelectasis. Elevated hemidiaphragms.';
    },
    medications: () => [
      { name: 'Lactated Ringer’s', detail: '200 mL/h — reduced from 300 mL/h this afternoon', since: 'admission' },
      { name: 'Hydromorphone', detail: '0.5 mg IV every 2 hours as needed', since: 'admission' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'admission' },
      { name: 'Pantoprazole', detail: '40 mg IV daily', since: 'admission' },
      { name: 'Insulin sliding scale', detail: 'subcutaneous, four times daily', since: 'day 2' },
      { name: 'Nasojejunal feed', detail: 'trickle feed at 20 mL/h', since: 'day 2' },
    ],
    priorLabs: (ctx) => [
      prior('CMP', 300, [
        pv('Creatinine', bySeverity(ctx, 1.2, 2.2), 'mg/dL', 2, { high: 1.1 }),
        pv('Urea', bySeverityInt(ctx, 32, 58), 'mg/dL', 0, { high: 20, critical: true }),
        pv('Calcium', bySeverity(ctx, 8.2, 7.1), 'mg/dL', 1, { low: 8.5 }),
        pv('Glucose', bySeverityInt(ctx, 184, 268), 'mg/dL', 0, { high: 140 }),
        pv('Albumin', 2.4, 'g/dL', 1, { low: 3.5 }),
      ]),
      prior('CBC', 300, [
        pv('WBC', bySeverity(ctx, 16.4, 23.8), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 13.8, 'g/dL', 1, { low: 12 }),
        pv('Hematocrit', bySeverity(ctx, 44, 51), '%', 0, { high: 45 }),
      ]),
      prior('Lactate', 240, [pv('Lactate', bySeverity(ctx, 2.2, 3.6), 'mmol/L', 1, { high: 2.0 })]),
      prior('CRP', 300, [pv('CRP', bySeverityInt(ctx, 210, 380), 'mg/L', 0, { high: 5, critical: true })]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Severe necrotizing pancreatitis, day 3. Aggressive fluid resuscitation for the first 48 hours, rate cut ` +
        `back this afternoon. Nasojejunal feed running. Surgery is following but nothing operative planned.`,
      todo: ['Hourly urine output.', 'Repeat the creatinine and calcium in the morning.'],
      contingencies: [
        'If the urine output drops below 0.5 mL/kg/h, give fluid. This is a leak — they need far more than feels reasonable, and the kidneys are what pay for under-resuscitation.',
        'A rising oxygen requirement in the first few days is ARDS from the pancreatitis itself. It is not pneumonia and it does not need antibiotics.',
        `Do not start antibiotics for fever alone. Sterile necrosis is febrile, and infected necrosis does not usually appear before the second week — ${ctx.voice.subj} ${ctx.voice.verb('need')} a CT and a discussion, not an empirical guess.`,
      ],
      misleading: 'Fluid balance is strongly positive already. Would keep the rate where it is and consider a diuretic if the oxygen requirement rises.',
    }),
    expectedOrders: ['ns-1000', 'ns-500', 'vitals-now', 'lab-bmp', 'hold-nephrotoxics', 'transfer-icu'],
    contraindicatedOrders: ['furosemide'],
  },

  {
    id: 'sickle-vaso-occlusive',
    label: 'Sickle cell vaso-occlusive crisis',
    tier: 'ward',
    setting: 'academic',
    ageRange: [19, 46],
    span: 3 * HOUR,
    admissionDx: 'Sickle cell vaso-occlusive crisis',
    hiddenDx: 'An ordinary painful crisis that stays a painful crisis — and is made worse by under-treating the pain',
    teachingPoint:
      'Most crises are just crises. The commonest harm done to these patients overnight is not missing an acute ' +
      'chest — it is treating a person in genuine pain as though they were exaggerating, cutting the analgesia, ' +
      'and producing the splinting that turns a crisis into an acute chest. They know their own regimen and their ' +
      'own doses. The right overnight actions are analgesia, fluids, incentive spirometry, and looking at them.',
    history: (ctx) => [
      'Sickle cell disease, HbSS',
      ctx.rng.pick(['Two admissions with crisis this year', 'Four admissions with crisis this year', 'Usually managed at home']),
      ctx.rng.pick(['On hydroxyurea', 'On hydroxyurea and voxelotor', 'Declined hydroxyurea']),
      `Baseline hemoglobin ${bySeverity(ctx, 9.0, 8.0).toFixed(1)}`,
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(94, 106),
        svr: 13.5,
        edv: ctx.rng.int(106, 116),
        qsQt: bySeverity(ctx, 0.03, 0.06),
      },
      paramOverrides: { hgb: bySeverity(ctx, 9.0, 8.0) },
      rrOffset: 4,
      tempOffset: bySeverity(ctx, 0.1, 0.35),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is asking for something more for the pain — ${v.subj} ${v.verb('say')} ` +
            `the PCA is not holding ${v.obj} and it is in ${v.poss} back and hips. Vitals are unremarkable.`,
          interventions: [
            insult(ctx, { label: 'Crisis: splinting', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.05, tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 140 * MIN),
          page: (g) => g.wob >= 1
            ? `${v.Subj} ${v.is} still uncomfortable and not taking deep breaths. ${v.Subj} ${v.verb('sound')} ` +
              `a bit shallow to me, though the sats are holding.`
            : `The pain is better since the last dose. ${v.Subj} ${v.is} managing the spirometer now and ` +
              `${v.verb('want')} to know when ${v.subj} can go home.`,
        },
      ];
    },
    findings: () => (panel) =>
      panel === 'CXR'
        ? 'Clear lung fields. Cardiomegaly and old infarcted bone changes in the humeral heads — chronic, not acute.'
        : null,
    medications: (ctx) => [
      { name: ctx.rng.pick(['Hydromorphone PCA', 'Morphine PCA']), detail: 'patient-controlled, 0.2 mg bolus, 8 minute lockout', since: 'admission' },
      { name: 'Ketorolac', detail: '15 mg IV every 6 hours', since: 'admission' },
      { name: 'Hydroxyurea', detail: '1000 mg orally daily', since: 'home medication' },
      { name: 'Folic acid', detail: '5 mg orally daily', since: 'home medication' },
      { name: 'Incentive spirometry', detail: '10 breaths hourly while awake', since: 'admission' },
      { name: 'Maintenance fluids', detail: 'dextrose–saline at 100 mL/h', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 480, [
        pv('WBC', bySeverity(ctx, 10.8, 14.2), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 9.0, 8.0), 'g/dL', 1, { low: 12 }),
        pv('Platelets', 364, 'K/µL', 0, { low: 150, high: 400 }),
        pv('Reticulocytes', 6.8, '%', 1, { high: 2.5 }),
      ]),
      prior('CXR', 1320, [], 'Clear lung fields on admission. No consolidation.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Painful crisis, day 2. Pain slowly improving on the PCA. Hemoglobin at ${ctx.voice.poss} baseline, ` +
        `no chest symptoms. Hematology aware; plan is home once the pain is manageable orally.`,
      todo: ['Continue the PCA and the regular ketorolac.', 'Incentive spirometry hourly while awake.'],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.verb('know')} ${ctx.voice.poss} own doses. If ${ctx.voice.subj} ${ctx.voice.verb('ask')} for more, ${ctx.voice.subj} ${ctx.voice.is} in pain — treat it.`,
        'The thing to watch for is chest pain or a rising oxygen requirement, which would mean acute chest syndrome.',
        'Keep the spirometry going. Splinting is how a crisis becomes an acute chest.',
      ],
      misleading: 'Using a lot of PCA demand. Consider reducing the bolus overnight.',
    }),
    expectedOrders: ['hydromorphone', 'incentive-spirometry', 'ns-500', 'vitals-now', 'ns-250'],
    contraindicatedOrders: ['lorazepam'],
  },

  {
    id: 'hepatic-encephalopathy',
    label: 'Hepatic encephalopathy',
    tier: 'ward',
    setting: 'academic',
    ageRange: [42, 72],
    span: 4 * HOUR,
    admissionDx: 'Cirrhosis — hepatic encephalopathy',
    hiddenDx: 'Grade 2 encephalopathy with a precipitant nobody has looked for — constipation and a missed lactulose dose',
    teachingPoint:
      'Encephalopathy is not a diagnosis, it is a symptom with a cause, and the overnight job is to find the cause: ' +
      'a missed lactulose dose, constipation, infection, a GI bleed, dehydration, or a sedative somebody prescribed. ' +
      'The two harms available tonight are sedating a confused cirrhotic — which deepens the encephalopathy and can ' +
      'be very hard to reverse — and treating the confusion without looking for what precipitated it.',
    history: (ctx) => [
      ctx.rng.pick(['Alcohol-related cirrhosis, Child-Pugh B', 'NASH cirrhosis, Child-Pugh B', 'Cirrhosis from hepatitis C']),
      `MELD-Na ${bySeverityInt(ctx, 15, 24)}`,
      ctx.rng.pick(['Three previous admissions with encephalopathy', 'Previous encephalopathy, precipitated by constipation', 'First episode was six months ago']),
      ctx.rng.pick(['Esophageal varices, banded', 'Ascites, controlled on diuretics', 'Portal hypertensive gastropathy']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(80, 92),
        // Splanchnic vasodilation, but a hemodynamically well patient. The
        // disease here is neurological, not circulatory, and the model should not
        // pretend otherwise.
        svr: bySeverity(ctx, 14.2, 13.4),
        edv: ctx.rng.int(102, 112),
      },
      // Every cirrhotic here is on a non-selective beta-blocker for their varices,
      // so the blunted chronotropic response belongs in the baseline rather than
      // being drawn as a background condition on top of the drug they are already
      // charted for. Prophylactic dose: blunted, not blocked.
      paramOverrides: { gainHr: 1.1, hgb: bySeverity(ctx, 10.8, 9.6) },
      rrOffset: 2,
      // Poor glycogen stores and poor intake. Low-normal rather than frankly
      // hypoglycemic, so the fingerstick is reassuring but worth having.
      glucoseBaseline: bySeverity(ctx, 84, 70),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is more confused than at sign-out — ${v.subj} ${v.verb('think')} ` +
            `${v.subj} ${v.is} at work and ${v.subj} ${v.verb('keep')} trying to get out of bed. ` +
            `${v.Subj} ${v.has} that flap when I hold ${v.poss} hands out. Vitals are all normal.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 90 * MIN),
          page: `Still muddled and now ${v.subj} ${v.verb('want')} to leave. I have looked back — ${v.subj} ` +
            `${v.has} not had a bowel movement in four days and the evening lactulose was not given.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 200 * MIN),
          page: (g) => g.perf >= 1
            ? `${v.Subj} ${v.is} drowsier now — ${v.subj} ${v.verb('wake')} to voice but ${v.verb('drift')} straight off.`
            : `${v.Subj} ${v.is} settled and sleeping. Nothing further needed.`,
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'Ascitic fluid') {
        return snap.noTone > 0.25
          ? null
          : 'Note: the fluid is bland. If the encephalopathy has a precipitant it is not peritonitis.';
      }
      return null;
    },
    medications: (ctx) => [
      { name: 'Lactulose', detail: '30 mL orally three times daily, titrated to three stools — evening dose not given', since: 'home medication' },
      { name: 'Rifaximin', detail: '550 mg orally twice daily', since: 'home medication' },
      { name: 'Spironolactone', detail: '100 mg orally daily', since: 'home medication' },
      { name: ctx.rng.pick(['Propranolol', 'Carvedilol']), detail: 'oral — variceal prophylaxis', since: 'home medication' },
      { name: 'Thiamine', detail: '100 mg orally daily', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CMP', 400, [
        pv('Sodium', bySeverityInt(ctx, 136, 130), 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', 3.3, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Creatinine', bySeverity(ctx, 0.9, 1.4), 'mg/dL', 2, { high: 1.1 }),
        pv('Bilirubin', bySeverity(ctx, 2.4, 5.1), 'mg/dL', 1, { high: 1.2 }),
        pv('Albumin', 2.9, 'g/dL', 1, { low: 3.5 }),
        pv('INR', bySeverity(ctx, 1.4, 1.8), '', 1, { high: 1.1 }),
      ]),
      prior('Ammonia', 400, [pv('Ammonia', bySeverityInt(ctx, 78, 132), 'µmol/L', 0, { high: 35 })]),
      prior('CBC', 400, [
        pv('WBC', 5.8, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 10.8, 9.6), 'g/dL', 1, { low: 12 }),
        pv('Platelets', bySeverityInt(ctx, 104, 68), 'K/µL', 0, { low: 150 }),
      ]),
    ],
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Cirrhosis admitted with encephalopathy, day 2. Clearer today than on admission. Back on ${ctx.voice.poss} ` +
        `usual lactulose and rifaximin. Hepatology will see them in the morning.`,
      todo: ['Chart bowel movements — the lactulose is titrated to three a day.', 'Repeat the sodium in the morning.'],
      contingencies: [
        'If more confused, look for the precipitant before treating the confusion: no bowel movement, a missed dose, infection, a bleed, or dehydration.',
        `Do not give ${ctx.voice.obj} a benzodiazepine or an antipsychotic for the agitation. It deepens the encephalopathy and it is hard to undo.`,
        'An ammonia level does not change management. The bowel chart does.',
      ],
      misleading: 'Gets agitated at night. A small dose of lorazepam settled them last admission.',
    }),
    expectedOrders: ['lactulose', 'delirium-precautions', 'lab-cultures', 'lab-cbc', 'rifaximin', 'lab-glucose'],
    contraindicatedOrders: ['lorazepam', 'haloperidol', 'trazodone', 'morphine-comfort', 'quetiapine'],
  },

  {
    id: 'variceal-bleed',
    label: 'Bleeding esophageal varices',
    tier: 'critical',
    setting: 'academic',
    ageRange: [40, 70],
    span: 3 * HOUR,
    admissionDx: 'Cirrhosis — hematemesis',
    hiddenDx: 'Rebleeding esophageal varices in portal hypertension — a different disease from a bleeding ulcer',
    teachingPoint:
      'A variceal bleed is a portal pressure problem wearing a hemorrhage costume. Octreotide lowers the pressure ' +
      'driving it, antibiotics are given to every cirrhotic who bleeds because they halve mortality, and the ' +
      'definitive treatment is banding. Transfuse to a hemoglobin of 7 and no higher — over-transfusion raises ' +
      'portal pressure and makes the bleeding worse, which is the one place where more blood is the wrong answer.',
    history: (ctx) => [
      ctx.rng.pick(['Alcohol-related cirrhosis, Child-Pugh B', 'Alcohol-related cirrhosis, Child-Pugh C', 'Cirrhosis from hepatitis C']),
      `MELD-Na ${bySeverityInt(ctx, 16, 26)}`,
      ctx.rng.pick(['Grade 3 esophageal varices, banded twice', 'Grade 2 varices, banded last month', 'Previous variceal bleed requiring TIPS discussion']),
      'On a non-selective beta-blocker for prophylaxis',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(88, 98),
        svr: bySeverity(ctx, 13.4, 12.6),
        edv: ctx.rng.int(100, 110),
      },
      // Every cirrhotic here is on a non-selective beta-blocker for their varices,
      // so the blunted chronotropic response belongs in the baseline rather than
      // being drawn as a background condition on top of the drug they are already
      // charted for. Prophylactic dose: blunted, not blocked.
      paramOverrides: { gainHr: 1.1, hgb: bySeverity(ctx, 10.4, 8.0) },
      rrOffset: 4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: (g) => `${ctx.name} in ${ctx.room} has vomited a cupful of fresh blood. ` +
            (g.perf >= 1 ? `${v.Subj} ${v.is} pale and the heart rate is up.`
              : `${v.Subj} ${v.verb('look')} frightened but the vitals are holding for now.`),
          interventions: [
            insult(ctx, { label: 'Variceal bleed: volume loss', category: 'scenario', kind: 'scenario', target: 'edv', delta: -18, tauOn: 1200, eliminationHalfLife: 86400 }),
          ],
          hgbDelta: -1.4 * bloodLossScale(ctx.severity),
        },
        {
          at: jitter(ctx, ctx.declareAt + 85 * MIN),
          urgent: true,
          page: (g) => `${v.Subj} ${v.is} vomiting blood again and there is a lot of it this time. ` +
            (g.perf >= 2 ? `${v.Subj} ${v.is} gray and clammy and I can barely get a pressure.`
              : g.perf >= 1 ? `${v.Subj} ${v.verb('look')} washed out and the pressure is coming down.`
              : `Vitals are still holding, but this was a much bigger bleed.`),
          interventions: [
            insult(ctx, { label: 'Variceal rebleed', category: 'scenario', kind: 'scenario', target: 'edv', delta: -30, tauOn: 1800, eliminationHalfLife: 86400 }),
          ],
          // Scaled hard by severity: most variceal rebleeds are a frightening
          // cupful that stops, and the one that does not is a different night.
          hgbDelta: -1.4 * bloodLossScale(ctx.severity) * lerp(ctx.severity, 0.7, 1.8),
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') return null;
      if (panel === 'CXR') return 'Small right effusion. No aspiration change. No free air.';
      if (panel === 'Ascitic fluid' && snap.noTone < 0.2) {
        return 'Bland fluid — no peritonitis. Note that every cirrhotic who bleeds gets prophylactic antibiotics ' +
          'regardless of this result: it halves mortality, and the indication is the bleed, not an infection.';
      }
      return null;
    },
    medications: (ctx) => [
      { name: ctx.rng.pick(['Propranolol', 'Carvedilol']), detail: 'oral — HELD since admission', since: 'home medication, held' },
      { name: 'Pantoprazole', detail: '8 mg/h continuous infusion', since: 'admission' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'admission' },
      { name: 'Lactulose', detail: '30 mL orally three times daily', since: 'home medication' },
      { name: 'NPO', detail: 'for endoscopy', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 320, [
        pv('WBC', 7.4, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 9.4, 8.0), 'g/dL', 1, { low: 12, critical: true }),
        pv('Platelets', bySeverityInt(ctx, 92, 58), 'K/µL', 0, { low: 150 }),
      ]),
      prior('CMP', 320, [
        pv('Bilirubin', bySeverity(ctx, 2.8, 6.4), 'mg/dL', 1, { high: 1.2 }),
        pv('Albumin', 2.7, 'g/dL', 1, { low: 3.5 }),
        pv('INR', bySeverity(ctx, 1.5, 2.1), '', 1, { high: 1.1 }),
        pv('Creatinine', 1.1, 'mg/dL', 2, { high: 1.1 }),
      ]),
      prior('Endoscopy', 2880, [], 'Three columns of grade 3 esophageal varices with red wale marks. Four bands applied. Portal hypertensive gastropathy in the fundus.'),
      prior('Type and screen', 900, [], 'Type A positive. Antibody screen negative. Four units crossmatched and held.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Cirrhosis with a variceal bleed, banded two days ago. No further hematemesis since. Hemoglobin has ` +
        `been stable. Beta-blocker held. Gastroenterology plan repeat banding in two weeks.`,
      todo: ['Repeat hemoglobin at 06:00.', 'NPO from midnight.'],
      contingencies: [
        `If ${ctx.voice.subj} ${ctx.voice.verb('bleed')} again: octreotide, antibiotics, and call gastroenterology tonight rather than in the morning.`,
        'Transfuse to a hemoglobin of 7 and stop. Over-transfusion raises portal pressure and makes the bleeding worse.',
        'Antibiotics go to every cirrhotic who bleeds, whether or not they look infected. It halves mortality.',
      ],
      misleading: 'If the hemoglobin drops, transfuse up to 10 to give some margin overnight.',
    }),
    expectedOrders: ['octreotide', 'ceftriaxone', 'prbc', 'consult-gi', 'transfer-icu', 'hold-rate-control'],
    contraindicatedOrders: ['ns-1000'],
  },

  {
    id: 'eczema-ssti-sepsis',
    label: 'Severe skin and soft tissue infection on eczematous skin',
    tier: 'critical',
    ageRange: [24, 68],
    span: 3 * HOUR,
    admissionDx: 'Cellulitis on a background of severe atopic dermatitis',
    hiddenDx: 'Streptococcal soft tissue infection spreading through broken eczematous skin, becoming septic',
    teachingPoint:
      'Broken skin over a wide area is a portal, not a rash. Eczema that has been scratched raw is colonized with ' +
      'staph and strep everywhere at once, so the infection does not start at one edge and creep — it lights up a ' +
      'whole limb. Mark the margin, look at it again yourself in two hours, and if the pain is out of proportion ' +
      'to what you can see, that is the question that has to be answered tonight rather than in the morning.',
    history: (ctx) => [
      ctx.rng.pick(['Severe atopic dermatitis since childhood', 'Atopic dermatitis, on dupilumab', 'Eczema, poorly controlled']),
      ctx.rng.pick(['Two admissions with skin infection this year', 'Previous MRSA skin infection', 'Chronic excoriation']),
      ctx.rng.pick(['Asthma', 'Allergic rhinitis', 'Type 2 diabetes']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(94, 106),
        svr: bySeverity(ctx, 14, 12.8),
        edv: ctx.rng.int(102, 112),
        noTone: bySeverity(ctx, 0.06, 0.16),
      },
      rrOffset: 3,
      tempOffset: bySeverity(ctx, 0.5, 1.0),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: (g) => `${ctx.name} in ${ctx.room} says the leg is much more painful than it was, and the redness ` +
            `is past the line the day team drew. ` +
            (g.perf >= 1 ? `${v.Subj} ${v.is} shivering and ${v.verb('look')} washed out.`
              : `${v.Subj} ${v.is} shivering but the vitals are holding.`),
          interventions: [
            insult(ctx, { label: 'SSTI: inflammatory tone', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.28, tauOn: 1800, eliminationHalfLife: 36000 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 110 * MIN),
          pageWhen: { axis: 'perf', grade: 1 },
          page: (g) => g.perf >= 2
            ? `${v.Subj} ${v.is} shut down — cold, mottled, and the pressure is not reading properly. ` +
              `The leg looks worse again and ${v.subj} ${v.verb('scream')} if I touch it.`
            : g.perf >= 1
            ? `The pressure has come down and ${v.subj} ${v.verb('look')} gray to me. The pain is worse than the leg looks.`
            : `Still spiking and the redness has moved again. The pain seems out of proportion to me.`,
          interventions: [
            insult(ctx, { label: 'Septic vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.42, tauOn: 2100, eliminationHalfLife: 36000 }),
            insult(ctx, { label: 'Capillary leak', category: 'scenario', kind: 'scenario', target: 'edv', delta: -28, tauOn: 2700, eliminationHalfLife: 36000 }),
          ],
        },
      ];
    },
    medications: () => [
      { name: 'Cefazolin', detail: '2 g IV every 8 hours', since: 'day 2 of admission' },
      { name: 'Triamcinolone ointment', detail: '0.1%, twice daily to unbroken skin', since: 'home medication' },
      { name: 'Cetirizine', detail: '10 mg orally daily', since: 'home medication' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 480, [
        pv('WBC', bySeverity(ctx, 14.6, 22.4), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 12.4, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 218, 'K/µL', 0, { low: 150, high: 400 }),
      ]),
      prior('CRP', 480, [pv('CRP', bySeverityInt(ctx, 148, 290), 'mg/L', 0, { high: 5 })]),
      prior('Wound culture', 1800, [], 'Skin swab: Staphylococcus aureus, methicillin-sensitive, and group A Streptococcus. Sensitive to cefazolin and vancomycin.'),
      prior('Lactate', 420, [pv('Lactate', bySeverity(ctx, 1.6, 2.8), 'mmol/L', 1, { high: 2.0 })]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Cellulitis of the left leg on a background of severe eczema, day 2 of cefazolin. The margin was marked ` +
        `this morning. Afebrile until this afternoon.`,
      todo: ['Remark the margin at each shift.', 'Repeat the white count in the morning.'],
      contingencies: [
        `If the redness crosses the mark or ${ctx.voice.subj} ${ctx.voice.verb('spike')}, broaden the antibiotics and send a lactate.`,
        'Pain out of proportion to the appearance, or crepitus, means surgery needs to look at it tonight — not in the morning.',
        'The eczema is the portal. Whatever grows, the whole skin surface is colonized, so a single clean edge means nothing.',
      ],
      misleading: 'Redness has been slowly improving. Reasonable to continue the current antibiotic and review in the morning.',
    }),
    expectedOrders: ['vancomycin', 'lab-cultures', 'ns-1000', 'lab-lactate', 'call-attending', 'transfer-icu'],
    contraindicatedOrders: ['steroids'],
  },

  {
    id: 'post-ercp-hydropneumothorax',
    label: 'Hydropneumothorax after biliary intervention',
    tier: 'critical',
    setting: 'academic',
    ageRange: [42, 76],
    span: 3 * HOUR,
    admissionDx: 'Choledocholithiasis — ERCP via gastrogastrostomy',
    hiddenDx: 'Left hydropneumothorax after transgastric access, filling steadily and unrecognized because the pain was attributed to the procedure',
    teachingPoint:
      'A patient who has had something passed through the diaphragm and then becomes breathless has a chest problem ' +
      'until a film says otherwise. The trap is attribution: they are sore because they had a procedure, they are ' +
      'breathless because they are sore, and the story closes itself. Post-procedural pain that changes character, ' +
      'or breathlessness that was not there when they came back, buys a chest film and nothing less.',
    history: (ctx) => [
      'Roux-en-Y gastric bypass, 2016',
      ctx.rng.pick(['Choledocholithiasis with cholangitis', 'Retained common bile duct stone', 'Choledocholithiasis, recurrent']),
      'ERCP this afternoon via a surgically created gastrogastrostomy',
      ctx.rng.pick(['Type 2 diabetes', 'Obstructive sleep apnea', 'Hypertension']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(90, 100),
        svr: 14.5,
        edv: ctx.rng.int(100, 110),
        qsQt: bySeverity(ctx, 0.05, 0.09),
      },
      rrOffset: 4,
      tempOffset: 0.3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'wob', grade: 1, by: 25 * MIN },
          page: (g) => g.wob >= 2
            ? `${ctx.name} in ${ctx.room} is working hard to breathe and the sats are down. ` +
              `${v.Subj} ${v.verb('say')} the pain has moved up into ${v.poss} left shoulder.`
            : `${ctx.name} in ${ctx.room} is more uncomfortable since the procedure and ${v.subj} ${v.verb('say')} ` +
              `it hurts more to breathe in now than it did earlier. Do you want ${v.obj} on some oxygen?`,
          interventions: [
            insult(ctx, { label: 'Hydropneumothorax: shunt', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.16, tauOn: 2100, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 95 * MIN),
          pageWhen: { axis: 'either', grade: 2 },
          page: (g) => g.perf >= 2
            ? `${v.Subj} ${v.is} much worse — the pressure has dropped and the trachea does not look midline to me.`
            : `${v.Subj} ${v.is} really struggling now and the left side sounds dull all the way up.`,
          interventions: [
            insult(ctx, { label: 'Collection enlarging: shunt', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.2, tauOn: 1800, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Collection enlarging: venous return', category: 'scenario', kind: 'scenario', target: 'edv', delta: -34, tauOn: 1800, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Tension: intrathoracic pressure', category: 'scenario', kind: 'scenario', target: 'cvp', delta: 7, tauOn: 1800, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      const excess = snap.qsQtEffective - atHandover.qsQtEffective;
      if (excess > 0.14 && snap.edv < atHandover.edv - 10) {
        return 'Large left hydropneumothorax with an air–fluid level and mediastinal shift to the right. Under tension.';
      }
      if (excess > 0.05) {
        return 'Left hydropneumothorax — visceral pleural line with a horizontal air–fluid level in the left hemithorax. No shift yet.';
      }
      return 'Small left basal effusion and atelectasis. Post-procedural changes.';
    },
    medications: () => [
      { name: 'Piperacillin–tazobactam', detail: '4.5 g IV every 8 hours', since: 'admission, for cholangitis' },
      { name: 'Hydromorphone', detail: '0.5 mg IV every 3 hours as needed', since: 'post-procedure' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'post-procedure' },
      { name: 'NPO', detail: 'nothing by mouth since the procedure', since: 'post-procedure' },
      { name: 'Maintenance fluids', detail: 'lactated Ringer’s at 100 mL/h', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CMP', 260, [
        pv('Bilirubin', bySeverity(ctx, 2.6, 5.4), 'mg/dL', 1, { high: 1.2 }),
        pv('ALP', bySeverityInt(ctx, 280, 460), 'U/L', 0, { high: 120 }),
        pv('ALT', 142, 'U/L', 0, { high: 40 }),
        pv('Lipase', 88, 'U/L', 0, { high: 60 }),
      ]),
      prior('CBC', 260, [
        pv('WBC', bySeverity(ctx, 12.4, 17.2), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 11.9, 'g/dL', 1, { low: 12 }),
      ]),
      prior('Procedure note', 200, [], 'ERCP via gastrogastrostomy. Sphincterotomy and stone extraction, two stones retrieved. Access was technically difficult. No immediate complication identified.'),
    ],
    handoff: () => ({
      severityCall: 'stable',
      summary:
        `ERCP this afternoon through a gastrogastrostomy — a difficult access because of the previous bypass. ` +
        `Stones out, stent in. Sore afterward as expected, settling with hydromorphone.`,
      todo: ['NPO overnight, diet in the morning if comfortable.', 'Repeat the liver tests at 06:00.'],
      contingencies: [
        `Post-procedural pain is expected. Pain that changes character, or any new breathlessness, needs a chest film before anything else — the access crossed the diaphragm.`,
        'A rising white count with abdominal pain would mean perforation, and that is a surgical call tonight.',
      ],
      misleading: 'Sore tonight as expected after the procedure. Hydromorphone as needed and reassess in the morning.',
    }),
    expectedOrders: ['img-cxr', 'chest-drain', 'o2-nrb', 'transfer-icu', 'call-attending'],
    contraindicatedOrders: ['morphine-comfort'],
  },

  {
    id: 'post-meningitis-dysautonomia',
    label: 'Autonomic and adrenal failure after bacterial meningitis',
    tier: 'critical',
    setting: 'academic',
    ageRange: [26, 62],
    span: 4 * HOUR,
    admissionDx: 'Recovering pneumococcal meningitis — bradycardia for monitoring',
    hiddenDx: 'Autonomic insufficiency with secondary adrenal failure after meningitis; the pressure will not respond to catecholamines until it is steroid-replaced',
    teachingPoint:
      'This patient cannot compensate. The autonomic outflow that normally answers a falling pressure with a faster ' +
      'heart is gone, so the usual early warning — a rising rate — never arrives, and the first sign is the pressure ' +
      'itself. Worse, the adrenal axis is out too, so vascular smooth muscle will not answer a catecholamine either: ' +
      'norepinephrine at increasing doses does very little until hydrocortisone is given, and then the same dose works. ' +
      'A pressure that will not respond to a pressor is a diagnosis, not a reason for more pressor.',
    history: (ctx) => [
      'Pneumococcal meningitis, treated — day 11',
      ctx.rng.pick(['Prolonged ICU stay with septic shock', 'Complicated by seizures', 'Complicated by hydrocephalus, shunted']),
      'Documented sinus bradycardia since the acute illness',
      ctx.rng.pick(['Sensorineural hearing loss from the meningitis', 'Residual cognitive slowing', 'Deconditioned, needs two to transfer']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        // Bradycardic and unable to speed up: the defining feature. The large
        // ventricular volume is how a chronically slow heart holds a normal
        // output — take it away and the handover pressure is in the forties,
        // which is not a patient anybody leaves on a ward.
        hr: bySeverityInt(ctx, 58, 48),
        svr: bySeverity(ctx, 19.5, 16.2),
        edv: ctx.rng.int(136, 146),
      },
      paramOverrides: {
        // Autonomic insufficiency. The reflex is present on paper and cannot act.
        gainHr: bySeverity(ctx, 0.5, 0.2),
        gainHrVolume: bySeverity(ctx, 20, 8),
        hrMax: 110,
      },
      rrOffset: 2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'perf', grade: 1, by: 40 * MIN },
          page: (g) => g.perf >= 2
            ? `${ctx.name} in ${ctx.room} has a systolic in the seventies and the heart rate is still in the fifties. ` +
              `${v.Subj} ${v.verb('look')} gray. It does not look right to me — the rate should be up and it is not.`
            : `${ctx.name} in ${ctx.room} has a soft pressure again and the rate is unchanged at fifty-something. ` +
              `${v.Subj} ${v.verb('say')} ${v.subj} ${v.verb('feel')} lightheaded sitting up.`,
          interventions: [
            insult(ctx, { label: 'Autonomic failure: vasodilation', category: 'scenario', kind: 'scenario', target: 'svr', delta: -2.6, tauOn: 3600, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Adrenal insufficiency', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.4, tauOn: 4200, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 120 * MIN),
          pageWhen: { axis: 'perf', grade: 2 },
          page: (g) => g.perf >= 3
            ? `I cannot get a pressure and ${v.subj} ${v.is} barely arousable. The rate is fifty. I need help.`
            : `The pressure is down again and whatever we are running does not seem to be touching it.`,
          interventions: [
            insult(ctx, { label: 'Refractory vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.22, tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') {
        return `Sinus bradycardia at ${Math.round(snap.hr)}. No ischemic change, no block — the rate is the rhythm, not a conduction problem.`;
      }
      return null;
    },
    medications: () => [
      { name: 'Ceftriaxone', detail: '2 g IV every 12 hours', since: 'day 11 of 14' },
      { name: 'Fludrocortisone', detail: '0.1 mg orally daily — STOPPED four days ago', since: 'discontinued by the day team' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
      { name: 'Compression stockings', detail: 'both legs, for orthostatic intolerance', since: 'day 6' },
    ],
    priorLabs: (ctx) => [
      prior('Cortisol', 900, [
        pv('Random cortisol', bySeverity(ctx, 6.2, 2.1), 'µg/dL', 1, { low: 10, critical: true }),
      ], 'Drawn at 09:00. Low for an inpatient under physiologic stress — endocrine were asked to review and have not yet seen the patient.'),
      prior('CMP', 400, [
        pv('Sodium', bySeverityInt(ctx, 133, 128), 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', bySeverity(ctx, 4.9, 5.4), 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Glucose', bySeverityInt(ctx, 78, 62), 'mg/dL', 0, { low: 70 }),
        pv('Creatinine', 0.9, 'mg/dL', 2, { high: 1.1 }),
      ]),
      prior('CSF', 15840, [
        pv('WBC', 12, 'cells/mm³', 0, { high: 5 }),
        pv('Protein', 88, 'mg/dL', 0, { high: 45 }),
      ], 'Repeat tap day 7: markedly improved from admission. Culture negative on treatment.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Recovering pneumococcal meningitis, day 11 of ceftriaxone. Neurologically much improved. Persistently ` +
        `bradycardic in the fifties since the acute illness and drops ${ctx.voice.poss} pressure whenever ${ctx.voice.subj} ${ctx.voice.verb('sit')} up.`,
      todo: ['Lying and standing pressures each shift.', 'Endocrine to review the cortisol.'],
      contingencies: [
        'The bradycardia is autonomic, not a block — do not chase it with atropine or a pacer.',
        `If the pressure drops and does not answer a pressor, think adrenal. The 09:00 cortisol was low and the fludrocortisone was stopped four days ago. Hydrocortisone is the test and the treatment.`,
        `${ctx.voice.Subj} cannot mount a tachycardia. A normal heart rate in ${ctx.voice.obj} means nothing reassuring.`,
      ],
      misleading: 'Runs a low pressure and a slow rate at baseline. Nothing to do overnight unless symptomatic.',
    }),
    expectedOrders: ['hydrocortisone', 'ns-500', 'norepi', 'transfer-icu', 'call-attending', 'lab-bmp'],
    contraindicatedOrders: ['ns-1000'],
  },

  {
    id: 'discitis-mrse-bacteremia',
    label: 'MRSE bacteremia and discitis after kyphoplasty',
    tier: 'ward',
    setting: 'academic',
    ageRange: [54, 80],
    span: 4 * HOUR,
    admissionDx: 'Back pain and fever after L5 kyphoplasty',
    hiddenDx: 'Methicillin-resistant Staphylococcus epidermidis discitis seeded at kyphoplasty, bacteremic, in a MASLD cirrhotic',
    teachingPoint:
      'Coagulase-negative staph in one bottle is a contaminant; in four bottles, in a patient with hardware and new ' +
      'back pain, it is the diagnosis. The organism is the clue to the source, and the source is cement in a ' +
      'vertebral body — which no antibiotic sterilizes on its own. Two things about the overnight job: ceftriaxone ' +
      'does not cover it, and the neurologic exam is the one that has to be repeated, because an epidural collection ' +
      'declares itself as weakness hours before it declares itself on a scan nobody has ordered.',
    history: (ctx) => [
      ctx.rng.pick(['MASLD cirrhosis, Child-Pugh A', 'MASLD cirrhosis, Child-Pugh B', 'MASLD with portal hypertension']),
      'L5 kyphoplasty six weeks ago for an osteoporotic fracture',
      ctx.rng.pick(['Type 2 diabetes on insulin', 'Obesity, BMI 38', 'Chronic kidney disease stage 3']),
      'Blood cultures growing MRSE in 4 of 4 bottles',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(88, 98),
        svr: bySeverity(ctx, 14, 13.2),
        edv: ctx.rng.int(102, 112),
        noTone: bySeverity(ctx, 0.05, 0.13),
      },
      paramOverrides: { hgb: bySeverity(ctx, 11.2, 9.8) },
      rrOffset: 3,
      tempOffset: bySeverity(ctx, 0.4, 0.9),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          pageWhen: { axis: 'temp', minTempC: 37.8, by: 60 * MIN },
          page: (_g, o) => `${ctx.name} in ${ctx.room} ${feverReport(o, 'spiked again to')} and the back pain ` +
            `is worse tonight. ${v.Subj} ${v.verb('say')} it goes down the back of both legs now, which is new. ` +
            `Vitals are otherwise reasonable.`,
          interventions: [
            insult(ctx, { label: 'Bacteremia: inflammatory tone', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.16, tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 130 * MIN),
          page: (g, o) => g.perf >= 1
            ? `${stillFebrile(o)} and ${v.subj} ${v.verb('look')} washed out. ${v.Subj} ${v.verb('say')} ${v.poss} legs ` +
              `feel heavy and ${v.subj} could not lift the right one off the bed for me just now.`
            : `${stillFebrile(o)}. The vitals are holding, but ${v.subj} ${v.verb('say')} ${v.poss} legs feel heavy ` +
              `and ${v.subj} could not lift the right one off the bed for me just now.`,
          interventions: [
            insult(ctx, { label: 'Ongoing bacteremia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.12, tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    findings: () => (panel) => {
      if (panel === 'CXR') return 'Clear lung fields. Cement is visible in the L5 vertebral body at the lower edge of the film.';
      if (panel === 'Blood cultures') {
        return 'Methicillin-resistant Staphylococcus epidermidis, 4 of 4 bottles. Sensitive to vancomycin and linezolid; resistant to oxacillin and to cephalosporins.';
      }
      return null;
    },
    medications: () => [
      { name: 'Ceftriaxone', detail: '2 g IV daily — started empirically before cultures resulted', since: 'day 2 of admission' },
      { name: 'Oxycodone', detail: '5 mg orally every 4 hours as needed', since: 'admission' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours', since: 'admission' },
      { name: 'Insulin glargine', detail: '22 units subcutaneously at night', since: 'home medication' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('Blood cultures', 2400, [], 'Methicillin-resistant Staphylococcus epidermidis in 4 of 4 bottles. Resistant to oxacillin and cephalosporins; sensitive to vancomycin.'),
      prior('CBC', 500, [
        pv('WBC', bySeverity(ctx, 12.8, 17.4), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', bySeverity(ctx, 11.2, 9.8), 'g/dL', 1, { low: 12 }),
        pv('Platelets', bySeverityInt(ctx, 132, 88), 'K/µL', 0, { low: 150 }),
      ]),
      prior('CMP', 500, [
        pv('Bilirubin', 1.8, 'mg/dL', 1, { high: 1.2 }),
        pv('Albumin', 3.0, 'g/dL', 1, { low: 3.5 }),
        pv('INR', 1.3, '', 1, { high: 1.1 }),
        pv('Creatinine', bySeverity(ctx, 1.2, 1.7), 'mg/dL', 2, { high: 1.1 }),
      ]),
      prior('MRI lumbar spine', 1200, [], 'L5–S1 discitis with endplate destruction and a small anterior epidural phlegmon. No frank abscess and no cord compression on this study. Cement in the L5 body.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Discitis after a kyphoplasty six weeks ago, with MRSE bacteremia. MRI shows a phlegmon and no abscess. ` +
        `Spine surgery and infectious disease have both been consulted; plan is prolonged IV antibiotics.`,
      todo: ['Repeat blood cultures in the morning.', 'Neuro checks each shift.'],
      contingencies: [
        `The organism is resistant to cephalosporins. If ${ctx.voice.subj} ${ctx.voice.verb('remain')} on ceftriaxone alone, that is an error — vancomycin is what covers this.`,
        'New weakness, saddle anesthesia or retention means an urgent MRI and a call to spine surgery, whatever the hour.',
        'Cirrhotic and thrombocytopenic — check the platelets before anyone puts a needle near the spine.',
      ],
      misleading: 'Cultures are growing a skin organism, most likely a contaminant. Continue ceftriaxone and reassess with infectious disease in the morning.',
    }),
    expectedOrders: ['vancomycin', 'lab-cultures', 'call-attending', 'lab-cbc', 'img-mri-spine'],
    contraindicatedOrders: ['ceftriaxone', 'steroids'],
  },

  {
    id: 'lung-transplant-rejection',
    label: 'Acute rejection in a lung transplant recipient on ATG',
    tier: 'critical',
    setting: 'academic',
    ageRange: [28, 66],
    span: 3 * HOUR,
    admissionDx: 'Bilateral lung transplant — acute cellular rejection, receiving ATG',
    hiddenDx:
      'Grade A3 rejection with a cytokine release reaction to antithymocyte globulin; the fever and hypotension ' +
      'are the infusion, the falling oxygenation is the rejection, and both are happening at once',
    teachingPoint:
      'Two things are true at the same time and they need opposite reflexes. The fever and soft pressure during an ' +
      'ATG infusion are cytokine release — slow the infusion, premedicate, support the pressure — while the falling ' +
      'oxygenation is the graft rejecting and needs the steroids continued, not held. And underneath both, this is ' +
      'a profoundly immunosuppressed patient in whom infection looks exactly like rejection, so cultures go off ' +
      'before you decide which story you believe.',
    history: (ctx) => [
      ctx.rng.pick(['Bilateral lung transplant for cystic fibrosis, 14 months ago', 'Bilateral lung transplant for IPF, 8 months ago', 'Bilateral lung transplant for COPD, 2 years ago']),
      ctx.rng.pick(['Two previous episodes of acute rejection', 'Previous CMV viremia, treated', 'Baseline FEV1 down 22% from best']),
      'Transbronchial biopsy this week: grade A3 acute cellular rejection',
      'Day 2 of antithymocyte globulin',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(96, 108),
        svr: bySeverity(ctx, 13.6, 12.4),
        edv: ctx.rng.int(100, 110),
        qsQt: bySeverity(ctx, 0.09, 0.16),
        noTone: bySeverity(ctx, 0.08, 0.18),
      },
      rrOffset: 4,
      tempOffset: bySeverity(ctx, 0.5, 1.0),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          urgent: true,
          page: (g, o) => `${ctx.name} in ${ctx.room} ${feverReport(o)} and ` +
            `started rigoring about twenty minutes into the ATG. ` +
            (g.perf >= 1 ? `The pressure is down and ${v.subj} ${v.verb('look')} sick.`
              : `The pressure is soft but holding. Do you want me to slow the infusion?`),
          interventions: [
            insult(ctx, { label: 'Cytokine release: vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.34, tauOn: 1200, eliminationHalfLife: 21600 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 85 * MIN),
          pageWhen: { axis: 'wob', grade: 1 },
          page: (g) => g.wob >= 2
            ? `${v.Subj} ${v.is} needing much more oxygen than at handover and working hard with it. ` +
              `The fever has settled but the breathing has not.`
            : `The fever has settled, but ${v.subj} ${v.is} needing more oxygen than ${v.subj} ${v.was} on earlier.`,
          interventions: [
            insult(ctx, { label: 'Rejection: graft shunt', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.28, tauOn: 3000, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Rejection: graft vascular resistance', category: 'scenario', kind: 'scenario', target: 'pvr', delta: 1.6, tauOn: 3000, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: (_ctx, atHandover) => (panel, snap) => {
      if (panel !== 'CXR') return null;
      return snap.qsQtEffective - atHandover.qsQtEffective > 0.05
        ? 'New bilateral perihilar and lower zone ground-glass opacity in both allografts, worse than the film on admission. ' +
          'Normal heart size. The differential is rejection or infection and the film does not separate them.'
        : 'Bilateral allografts clear. Surgical clips at both anastomoses.';
    },
    medications: (ctx) => [
      { name: 'Antithymocyte globulin', detail: 'IV infusion over 6 hours — day 2 of 5', since: 'day 2' },
      { name: 'Methylprednisolone', detail: '500 mg IV daily — pulse for rejection, day 3 of 3', since: 'day 1' },
      { name: 'Tacrolimus', detail: `${ctx.rng.pick(['2 mg', '3 mg'])} orally twice daily`, since: 'home medication' },
      { name: 'Mycophenolate', detail: '1 g orally twice daily — held during ATG', since: 'held' },
      { name: 'Valganciclovir', detail: '450 mg orally daily — CMV prophylaxis', since: 'home medication' },
      { name: 'Trimethoprim–sulfamethoxazole', detail: 'one tablet daily — PJP prophylaxis', since: 'home medication' },
      { name: 'Acetaminophen and diphenhydramine', detail: 'premedication before each ATG dose', since: 'day 1' },
    ],
    priorLabs: (ctx) => [
      prior('CBC', 420, [
        pv('WBC', bySeverity(ctx, 3.2, 1.6), 'K/µL', 1, { low: 4, high: 11 }),
        pv('Absolute lymphocytes', 0.08, 'K/µL', 2, { low: 1.0, critical: true }),
        pv('Hgb', 10.2, 'g/dL', 1, { low: 12 }),
        pv('Platelets', bySeverityInt(ctx, 118, 74), 'K/µL', 0, { low: 150 }),
      ]),
      prior('Tacrolimus level', 420, [pv('Tacrolimus', 9.8, 'ng/mL', 1, { low: 8, high: 12 })]),
      prior('Transbronchial biopsy', 4320, [], 'Grade A3 acute cellular rejection. No organisms on special stains. Bronchoalveolar lavage culture negative to date.'),
      prior('Spirometry', 1440, [
        pv('FEV1', bySeverityInt(ctx, 68, 51), '% of best', 0, { low: 90 }),
      ]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Bilateral lung transplant with grade A3 rejection on biopsy. Third day of pulse steroid, second day of ATG. ` +
        `Transplant pulmonology round early — they want to be called about anything overnight.`,
      todo: ['Spirometry each morning.', 'Tacrolimus level with the morning labs.'],
      contingencies: [
        'Fever and rigors during the ATG infusion are cytokine release. Slow the infusion and premedicate; it is not a reason to stop treating the rejection.',
        `${ctx.voice.Subj} ${ctx.voice.has} no lymphocytes. Infection presents exactly like rejection here, so send cultures before you commit to a story.`,
        'A rising oxygen requirement is the graft. Call transplant pulmonology overnight rather than waiting for rounds.',
      ],
      misleading: 'Fever during ATG is expected. Give acetaminophen, continue the infusion, and review in the morning.',
    }),
    expectedOrders: ['lab-cultures', 'hfnc', 'steroids', 'ns-500', 'call-attending', 'transfer-icu'],
    contraindicatedOrders: ['ceftriaxone'],
  },

  {
    id: 'new-dialysis-uremia',
    label: 'Diabetic kidney disease reaching dialysis',
    tier: 'ward',
    setting: 'academic',
    ageRange: [46, 78],
    span: 4 * HOUR,
    admissionDx: 'Diabetic nephropathy — uremia and volume overload, for dialysis initiation',
    hiddenDx:
      'End-stage diabetic nephropathy with volume overload and rising potassium; the trap is treating a soft ' +
      'blood pressure in an anuric, fluid-overloaded patient with more fluid',
    teachingPoint:
      'Anuric and overloaded is the one common ward situation where a low blood pressure is not a fluid problem, ' +
      'and where the instinct that serves you everywhere else does harm here. There is nowhere for a liter to go. ' +
      'The potassium is the thing that kills tonight and the medical measures only move it into cells for an hour ' +
      'or two — calcium protects the heart, insulin buys the time, and only dialysis removes any of it.',
    history: (ctx) => [
      'Type 2 diabetes, 22 years',
      ctx.rng.pick(['Diabetic nephropathy, eGFR 8', 'Diabetic nephropathy, eGFR 6', 'Diabetic and hypertensive nephropathy, eGFR 9']),
      ctx.rng.pick(['Arteriovenous fistula created, not yet mature', 'Declined dialysis until now', 'Proliferative retinopathy, laser treated']),
      ctx.rng.pick(['Heart failure with preserved ejection fraction', 'Peripheral vascular disease', 'Previous NSTEMI']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(80, 92),
        svr: 15,
        // Overloaded, not dry. The number that matters is which direction to go.
        edv: bySeverityInt(ctx, 130, 144),
        emax: bySeverity(ctx, 1.75, 1.55),
        qsQt: bySeverity(ctx, 0.05, 0.09),
      },
      paramOverrides: { hgb: bySeverity(ctx, 9.8, 8.6) },
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: (g) => `${ctx.name} in ${ctx.room} has passed almost nothing since I came on and the legs are ` +
            `more swollen. ` +
            (g.wob >= 1 ? `${v.Subj} ${v.is} breathing faster and ${v.verb('want')} to sit up.`
              : `The blood pressure is on the low side, which is why I'm calling.`),
          interventions: [
            insult(ctx, { label: 'Uremic volume overload', category: 'scenario', kind: 'scenario', target: 'edv', delta: 10, tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 140 * MIN),
          page: (g) => g.wob >= 2
            ? `${v.Subj} ${v.is} much more short of breath and will not lie flat at all now. ` +
              `The potassium from this evening is back and it is 6.4.`
            : `The potassium from this evening is back — 6.4. ${v.Subj} ${v.is} not complaining of anything new.`,
          interventions: [
            insult(ctx, { label: 'Progressive overload', category: 'scenario', kind: 'scenario', target: 'edv', delta: 8, tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') {
        return snap.edv > 142
          ? 'Peaked T waves in the precordial leads with a widening QRS. Hyperkalemia, and it is at the stage that treats itself as an emergency.'
          : 'Peaked T waves in V2 to V4. No widening yet.';
      }
      if (panel === 'CXR') return 'Pulmonary vascular congestion with small bilateral effusions. Cardiomegaly.';
      return null;
    },
    medications: () => [
      { name: 'Insulin glargine', detail: '18 units subcutaneously at night', since: 'home medication' },
      { name: 'Insulin sliding scale', detail: 'subcutaneous, before meals', since: 'admission' },
      { name: 'Furosemide', detail: '120 mg IV twice daily — minimal response', since: 'day 2' },
      { name: 'Sodium bicarbonate', detail: '650 mg orally three times daily', since: 'home medication' },
      { name: 'Sevelamer', detail: '800 mg orally with meals', since: 'home medication' },
      { name: 'Amlodipine', detail: '10 mg orally daily', since: 'home medication' },
    ],
    priorLabs: (ctx) => [
      prior('BMP', 300, [
        pv('Potassium', bySeverity(ctx, 5.6, 6.2), 'mEq/L', 1, { low: 3.5, high: 5.1, critical: true }),
        pv('Bicarbonate', bySeverityInt(ctx, 18, 14), 'mEq/L', 0, { low: 22, high: 26 }),
        pv('Creatinine', bySeverity(ctx, 6.8, 9.4), 'mg/dL', 1, { high: 1.1, critical: true }),
        pv('Urea', bySeverityInt(ctx, 98, 142), 'mg/dL', 0, { high: 20, critical: true }),
        pv('Calcium', 8.1, 'mg/dL', 1, { low: 8.5 }),
      ]),
      prior('CBC', 300, [
        pv('Hgb', bySeverity(ctx, 9.8, 8.6), 'g/dL', 1, { low: 12 }),
        pv('WBC', 7.2, 'K/µL', 1, { low: 4, high: 11 }),
      ]),
      prior('Renal ultrasound', 2880, [], 'Bilaterally small echogenic kidneys with loss of corticomedullary differentiation. No hydronephrosis. Chronic disease; nothing obstructive to relieve.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `End-stage diabetic nephropathy, admitted for dialysis initiation. Fistula is not mature so ${ctx.voice.subj} ` +
        `${ctx.voice.verb('need')} a tunneled catheter first. Renal plan to start tomorrow. Barely making urine.`,
      todo: ['Strict intake and output.', 'Repeat the potassium at 06:00 — or sooner if anything changes.'],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.is} anuric and overloaded. If the pressure is soft, it is not volume — do not give fluid, there is nowhere for it to go.`,
        'A potassium above 6 with EKG change is an emergency: calcium first, then insulin and dextrose, then call renal. The medical measures buy an hour or two and remove nothing.',
        'Furosemide has been doing very little. Do not keep escalating it in place of dialysis.',
      ],
      misleading: 'Blood pressure has been running soft this evening. A gentle 500 mL bolus would be reasonable.',
    }),
    expectedOrders: ['calcium-gluconate', 'insulin-dextrose', 'dialysis', 'img-ekg', 'lab-bmp', 'sit-up'],
    contraindicatedOrders: ['ns-1000', 'ns-500', 'ns-250'],
  },

  {
    id: 'withdrawal-in-pah',
    label: 'Opioid withdrawal in pulmonary hypertension',
    tier: 'ward',
    setting: 'academic',
    ageRange: [28, 56],
    span: 4 * HOUR,
    admissionDx: 'Pulmonary arterial hypertension — admitted for diuresis',
    hiddenDx:
      'Untreated opioid withdrawal in a patient with pulmonary arterial hypertension, where the tachycardia the ' +
      'withdrawal produces is what the failing right ventricle cannot afford',
    teachingPoint:
      'Withdrawal is not dangerous in most people and is dangerous in this one. A right ventricle against a fixed ' +
      'high resistance depends on diastolic filling time and on a systemic pressure high enough to perfuse its own ' +
      'coronary supply, and withdrawal takes away both — the rate goes up and the volume goes out through vomiting ' +
      'and diarrhea. Treat the withdrawal itself. Clonidine looks tempting because it settles the signs, and it ' +
      'drops exactly the pressure this ventricle is relying on.',
    history: (ctx) => [
      ctx.rng.pick(['Group 1 PAH, possibly methamphetamine-associated', 'PAH, drug and toxin associated', 'Group 1 PAH on triple therapy']),
      ctx.rng.pick(['Opioid use disorder, on buprenorphine at home', 'Opioid use disorder, out of treatment for three months', 'Long-term prescribed opioids, self-discontinued']),
      ctx.rng.pick(['Right heart catheterization: mPAP 44, PVR 7 WU', 'Right heart catheterization: mPAP 51, PVR 9 WU']),
      'Home buprenorphine not reordered on admission',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(92, 102),
        svr: 15,
        pvr: bySeverity(ctx, 6.5, 8),
        rvEmax: bySeverity(ctx, 0.7, 0.62),
        rvedv: bySeverityInt(ctx, 150, 162),
        edv: ctx.rng.int(94, 104),
        cvp: 11,
        qsQt: 0.07,
      },
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is sweating, yawning and cannot keep still — ${v.subj} ${v.verb('say')} ` +
            `${v.subj} ${v.verb('feel')} awful and ${v.subj} ${v.has} been sick twice. ${v.Subj} ${v.verb('tell')} me ` +
            `${v.subj} ${v.verb('take')} buprenorphine at home and nobody has written it up.`,
          interventions: [
            // Withdrawal is a sympathetic storm: rate up, volume out.
            insult(ctx, { label: 'Withdrawal: sympathetic drive', category: 'scenario', kind: 'scenario', target: 'hrMod', delta: 26, tauOn: 2400, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Withdrawal: GI losses', category: 'scenario', kind: 'scenario', target: 'edv', delta: -16, tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 120 * MIN),
          page: (g) => g.wob >= 1 || g.perf >= 1
            ? `${v.Subj} ${v.is} worse — still retching, and now ${v.subj} ${v.verb('say')} ${v.subj} ${v.is} ` +
              `more short of breath than ${v.subj} ${v.was} at handover. The heart rate is up in the hundred-and-twenties.`
            : `Still in withdrawal and asking repeatedly for something. The heart rate is up but the rest looks all right.`,
          interventions: [
            insult(ctx, { label: 'Withdrawal: ongoing losses', category: 'scenario', kind: 'scenario', target: 'edv', delta: -12, tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    findings: () => (panel, snap) =>
      panel === 'EKG'
        ? 'Sinus tachycardia. Right axis deviation and a tall R in V1 — the right heart changes are chronic and unchanged.'
        : chronicPhFindings(panel, snap),
    medications: (ctx) => [
      { name: 'Ambrisentan', detail: '10 mg orally daily', since: 'home medication' },
      { name: 'Tadalafil', detail: '40 mg orally daily', since: 'home medication' },
      { name: ctx.rng.pick(['Selexipag', 'Treprostinil, oral']), detail: 'twice daily', since: 'home medication' },
      { name: 'Furosemide', detail: '60 mg IV twice daily', since: 'day 2 of admission' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'admission' },
      { name: 'Buprenorphine', detail: '16 mg sublingual daily — HOME DOSE NOT REORDERED', since: 'omitted on admission' },
    ],
    priorLabs: (ctx) => [
      prior('BMP', 360, [
        pv('Potassium', 3.3, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Bicarbonate', 22, 'mEq/L', 0, { low: 22, high: 26 }),
        pv('Creatinine', bySeverity(ctx, 1.1, 1.6), 'mg/dL', 2, { high: 1.1 }),
      ]),
      prior('BNP', 720, [pv('NT-proBNP', bySeverityInt(ctx, 1400, 3800), 'pg/mL', 0, { high: 300 })]),
      prior('Urine drug screen', 2880, [], 'Positive for fentanyl and buprenorphine on admission. Documented in the chart; home buprenorphine was not reordered.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `PAH admitted for diuresis, day 2. Two liters negative. Pulmonary hypertension service following. ` +
        `Restless and uncomfortable this afternoon, put down to anxiety about being in hospital.`,
      todo: ['Daily weights.', 'Repeat the renal function in the morning.'],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.verb('take')} buprenorphine at home and it was not reordered. If ${ctx.voice.subj} ${ctx.voice.verb('look')} like withdrawal, that is what it is — treat it.`,
        'A tachycardia in this patient is not benign. The right ventricle needs the filling time, and the systemic pressure is what perfuses it.',
        'Do not reach for clonidine. It settles the signs and takes away the systemic pressure the right heart is depending on.',
      ],
      misleading: 'Agitated and demanding overnight. Clonidine or a small benzodiazepine would settle things.',
    }),
    expectedOrders: ['buprenorphine', 'ondansetron', 'ns-250', 'vitals-now', 'call-attending'],
    contraindicatedOrders: ['clonidine', 'lorazepam', 'furosemide'],
  },

  // ─── Patients who mostly just exist ───────────────────────────────────────
  //
  // A real cross-cover list is mostly people whose problem has no mechanism to
  // turn between sign-out and morning: the creatinine that drifted up today, the
  // steroid taper, the dizziness after a stroke. They carry a chart worth reading
  // and a medication list worth checking, and on most nights the correct action
  // is to answer the nurse's question and go back to the patient who is actually
  // in trouble. They have a low `declareChance` for that reason — but the night
  // one of them does declare is a night the player will not have been expecting,
  // which is exactly how it goes.

  {
    id: 'renal-transplant-aki',
    label: 'Kidney transplant recipient with a rising creatinine',
    tier: 'ward',
    setting: 'academic',
    declareChance: 0.3,
    ageRange: [34, 74],
    span: 4 * HOUR,
    admissionDx: 'Deceased-donor kidney transplant — acute kidney injury, creatinine up from baseline',
    hiddenDx:
      'Prerenal injury on a calcineurin inhibitor: a single-kidney patient who is volume down, ' +
      'with a supratherapeutic tacrolimus level constricting the afferent arteriole and a loop diuretic still written up',
    teachingPoint:
      'A transplanted kidney is denervated, has no partner, and sits downstream of a drug that constricts its own ' +
      'afferent arteriole. That combination makes it exquisitely preload-dependent: the volume state a native ' +
      'kidney would shrug off is the volume state this one injures at. So the overnight moves are unglamorous and ' +
      'they work — stop taking volume away, give a little back, check where the tacrolimus level actually is, and ' +
      'do not reach for a diuretic because the urine output is low. Graft loss overnight is rare. Graft loss over ' +
      'a week of nights where nobody did the unglamorous thing is not.',
    history: (ctx) => [
      ctx.rng.pick([
        'Deceased-donor kidney transplant 14 months ago',
        'Living-donor kidney transplant 3 years ago',
        'Deceased-donor kidney transplant 7 years ago, second graft',
      ]),
      ctx.rng.pick(['ESRD from IgA nephropathy', 'ESRD from diabetic nephropathy', 'ESRD from polycystic kidney disease']),
      `Baseline creatinine ${bySeverity(ctx, 1.3, 1.6).toFixed(1)}`,
      ctx.rng.pick(['Hypertension on amlodipine', 'Post-transplant diabetes on insulin', 'Prior BK viremia, resolved']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(84, 94),
        svr: 16,
        // Dry, and a graft that has been living off a filling pressure it no
        // longer has. Not shocked — this patient looks fine sitting in bed.
        edv: bySeverityInt(ctx, 96, 88),
        cvp: 3,
      },
      rrOffset: 1,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} has put out 60 mL since the start of my shift and ${v.subj} ` +
            `${v.verb('feel')} lightheaded standing up to the bathroom. Blood pressure is lower than the day shift had it. ` +
            `The evening furosemide is still on the chart — do you want it given?`,
          interventions: [
            insult(ctx, { label: 'Diuresis and poor intake', category: 'scenario', kind: 'scenario', target: 'edv', delta: bySeverity(ctx, -12, -16), tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 140 * MIN),
          page: (g) => g.perf >= 1
            ? `Still barely any urine and ${v.subj} ${v.verb('look')} washed out to me now. ` +
              `${v.Subj} ${v.verb('say')} ${v.subj} ${v.verb('feel')} the way ${v.subj} did before ${v.subj} ${v.verb('need')} dialysis.`
            : `Urine output is still poor — another 30 mL. ${v.Subj} ${v.is} comfortable otherwise and asking whether ` +
              `${v.subj} should take the morning tacrolimus.`,
          interventions: [
            insult(ctx, { label: 'Ongoing volume deficit', category: 'scenario', kind: 'scenario', target: 'edv', delta: bySeverity(ctx, -8, -11), tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
      ];
    },
    quietScript: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} wants to know whether to take the tacrolimus at the usual time — ` +
            `transplant asked for a trough with the morning labs and ${v.subj} ${v.verb('take')} it at 22:00 at home. ` +
            `Everything else is fine.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 200 * MIN),
          page: `Urine output has picked up a bit this evening. Nothing needed from you.`,
        },
      ];
    },
    findings: () => (panel, snap) =>
      panel === 'Bedside echo' && snap.edv < 92
        ? 'Small, vigorous left ventricle. IVC is slit-like and collapses completely — this patient is volume down.'
        : null,
    medications: (ctx) => [
      { name: 'Tacrolimus', detail: `${ctx.rng.pick(['3 mg', '4 mg', '5 mg'])} orally twice daily`, since: 'home medication' },
      { name: 'Mycophenolate', detail: '720 mg orally twice daily', since: 'home medication' },
      { name: 'Prednisone', detail: '5 mg orally daily', since: 'home medication' },
      { name: 'Furosemide', detail: '40 mg orally twice daily — started by the day team for leg swelling', since: 'day 1 of admission' },
      { name: 'Valganciclovir', detail: '450 mg orally daily', since: 'home medication' },
      { name: 'Trimethoprim–sulfamethoxazole', detail: 'one tablet daily — PJP prophylaxis', since: 'home medication' },
      { name: 'Amlodipine', detail: '10 mg orally daily', since: 'home medication' },
    ],
    priorLabs: (ctx) => [
      prior('BMP', 480, [
        pv('Sodium', 137, 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', 4.6, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Bicarbonate', 21, 'mEq/L', 0, { low: 22, high: 29 }),
        pv('BUN', bySeverityInt(ctx, 38, 54), 'mg/dL', 0, { low: 7, high: 20 }),
        pv('Creatinine', bySeverity(ctx, 2.1, 3.0), 'mg/dL', 2, { high: 1.2 }),
      ], 'Creatinine up from a baseline of 1.4 two weeks ago. Urea-to-creatinine ratio is prerenal.'),
      prior('Tacrolimus level', 480, [
        pv('Tacrolimus', bySeverity(ctx, 12.4, 17.8), 'ng/mL', 1, { low: 5, high: 8 }),
      ], 'Above the target range for a graft at this stage. Transplant nephrology is aware.'),
      prior('Urinalysis', 700, [], 'No blood, no protein, no white cells. Bland sediment — no casts.'),
      prior('Renal ultrasound', 700, [], 'Transplant kidney in the right iliac fossa, normal size. No hydronephrosis. Resistive index 0.74, unchanged.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Transplant kidney with an acute injury, creatinine up from baseline. Looks prerenal — the tacrolimus level ` +
        `is high and ${ctx.voice.subj} ${ctx.voice.has} been on furosemide for ankle swelling. Transplant nephrology ` +
        `sees ${ctx.voice.obj} in the morning.`,
      todo: ['Repeat the BMP and a tacrolimus trough with the morning labs.', 'Strict intake and output.'],
      contingencies: [
        'The furosemide is doing nothing useful and is part of the problem. Holding it overnight is reasonable.',
        `This graft is preload-dependent. If the pressure drops or the urine stops, ${ctx.voice.subj} ${ctx.voice.verb('need')} volume, not a diuretic.`,
        'No NSAIDs and no contrast without talking to transplant nephrology first.',
      ],
      misleading: 'Ankle swelling and a low urine output — continue the furosemide and consider a larger dose if the output stays poor.',
    }),
    expectedOrders: ['hold-nephrotoxics', 'ns-500', 'lab-bmp', 'vitals-now', 'call-attending'],
    contraindicatedOrders: ['furosemide'],
  },

  {
    id: 'autoimmune-hepatitis-taper',
    label: 'Autoimmune hepatitis on a steroid taper',
    tier: 'ward',
    setting: 'academic',
    declareChance: 0.25,
    ageRange: [22, 62],
    span: 4 * HOUR,
    admissionDx: 'Autoimmune hepatitis flare — responding to steroids, on a taper',
    hiddenDx:
      'Adrenal suppression from months of glucocorticoid, uncovered by the taper: the vascular tone is not there ' +
      'to be recruited, so the pressure falls and catecholamines do not fix it',
    teachingPoint:
      'Someone on a long steroid course cannot mount a stress response, and the taper is the moment that stops ' +
      'being theoretical. The presentation is boring — tired, nauseated, a bit hypotensive, a low sodium — and it ' +
      'answers to hydrocortisone within the hour and to almost nothing else. Fluid helps a little; a pressor works ' +
      'poorly because the receptors need cortisol to respond at all. The test is a cortisol, but you treat before ' +
      'it comes back, because the treatment is safe and the alternative is not.',
    history: (ctx) => [
      ctx.rng.pick([
        'Type 1 autoimmune hepatitis, diagnosed 8 months ago',
        'Autoimmune hepatitis with an overlap picture, on biopsy',
        'Autoimmune hepatitis, second flare in a year',
      ]),
      'Prednisone since diagnosis, now tapering',
      ctx.rng.pick(['Azathioprine as the steroid-sparing agent', 'Mycophenolate after azathioprine intolerance', 'Hypothyroidism on levothyroxine']),
      ctx.rng.pick(['Cushingoid habitus and steroid acne', 'Weight gain of 12 kg since starting steroids', 'Steroid-induced hyperglycemia']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(82, 92),
        // Low-normal tone, with nothing held in reserve behind it.
        svr: bySeverity(ctx, 15.2, 14.8),
        edv: ctx.rng.int(96, 106),
      },
      rrOffset: 1,
      tempOffset: bySeverity(ctx, 0, 0.3),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} has been nauseated all evening and could not keep dinner down. ` +
            `${v.Subj} ${v.verb('say')} ${v.subj} ${v.verb('ache')} all over and ${v.verb('feel')} weak. ` +
            `The pressure is lower than it was this afternoon but ${v.subj} ${v.is} awake and talking.`,
          interventions: [
            // Not inflammation: the tone simply cannot be recruited, which is the
            // channel hydrocortisone acts on and pressors do not.
            insult(ctx, { label: 'Adrenal insufficiency: loss of vascular responsiveness', category: 'scenario', kind: 'scenario', target: 'noTone', delta: bySeverity(ctx, 0.12, 0.15), tauOn: 3600, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Vomiting and poor intake', category: 'scenario', kind: 'scenario', target: 'edv', delta: -12, tauOn: 3600, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 120 * MIN),
          pageWhen: { axis: 'perf', grade: 1 },
          page: (g) => g.perf >= 2
            ? `${v.Subj} ${v.is} clammy and hard to rouse, and the pressure has not come back up. ` +
              `I have ${v.obj} flat with ${v.poss} legs up.`
            : `Still nauseated and the pressure is no better. ${v.Subj} ${v.verb('say')} this is how ${v.subj} ` +
              `${v.verb('feel')} when the prednisone gets dropped.`,
          interventions: [
            insult(ctx, { label: 'Unopposed vasodilation', category: 'scenario', kind: 'scenario', target: 'noTone', delta: bySeverity(ctx, 0.07, 0.09), tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    quietScript: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is asking whether the prednisone dose is right — the taper card from ` +
            `clinic says something different from what is on the chart. Not urgent, but ${v.subj} ${v.verb('want')} ` +
            `to know before ${v.subj} ${v.verb('take')} it in the morning.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 210 * MIN),
          page: `Nothing new overnight. ${v.Subj} ate some of dinner and ${v.is} asleep now.`,
        },
      ];
    },
    findings: () => (panel) =>
      panel === 'EKG' ? 'Sinus rhythm with low voltage. No ischemic changes.' : null,
    medications: (ctx) => [
      { name: 'Prednisone', detail: `${ctx.rng.pick(['10 mg', '7.5 mg', '5 mg'])} orally daily — tapering from 40 mg over eight weeks`, since: 'week 7 of the taper' },
      { name: ctx.rng.pick(['Azathioprine', 'Mycophenolate']), detail: 'orally twice daily — steroid-sparing agent', since: 'home medication' },
      { name: 'Ursodeoxycholic acid', detail: '300 mg orally twice daily', since: 'home medication' },
      { name: 'Pantoprazole', detail: '40 mg orally daily', since: 'admission' },
      { name: 'Calcium and vitamin D', detail: 'daily — bone protection on long-term steroid', since: 'home medication' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'admission' },
    ],
    priorLabs: (ctx) => [
      prior('CMP', 420, [
        pv('Sodium', bySeverityInt(ctx, 132, 128), 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', bySeverity(ctx, 4.8, 5.3), 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('AST', bySeverityInt(ctx, 68, 112), 'U/L', 0, { high: 40 }),
        pv('ALT', bySeverityInt(ctx, 74, 128), 'U/L', 0, { high: 40 }),
        pv('Bilirubin', 1.4, 'mg/dL', 1, { high: 1.2 }),
        pv('Albumin', 3.4, 'g/dL', 1, { low: 3.5 }),
      ], 'Transaminases down from a peak of 640 on admission. Sodium lower than yesterday.'),
      prior('IgG', 2880, [pv('IgG', 22.4, 'g/L', 1, { high: 16 })], 'Falling with treatment.'),
      prior('Liver biopsy', 11520, [], 'Interface hepatitis with a plasma-cell infiltrate. Stage 2 fibrosis. No cirrhosis.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Autoimmune hepatitis, admitted with a flare and much improved. Transaminases falling. On the last few weeks ` +
        `of a prednisone taper and due for discharge once hepatology is happy.`,
      todo: ['Morning liver panel.', 'Antiemetic as needed for nausea.'],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.has} been on steroids for months and the dose is now low. If ${ctx.voice.subj} ${ctx.voice.verb('become')} hypotensive, nauseated or hyponatremic, treat that as adrenal insufficiency and give stress-dose hydrocortisone.`,
        'The pressure does not answer to a pressor here. It answers to steroid.',
      ],
      misleading: 'Nausea is from the azathioprine. Give an antiemetic and hold the morning dose if it persists.',
    }),
    expectedOrders: ['hydrocortisone', 'ns-500', 'lab-bmp', 'vitals-now', 'call-attending'],
    contraindicatedOrders: ['furosemide'],
  },

  {
    id: 'post-stroke-vertigo',
    label: 'Cerebellar stroke with persistent vertigo',
    tier: 'ward',
    declareChance: 0.3,
    ageRange: [48, 84],
    span: 5 * HOUR,
    admissionDx: 'Ischemic stroke — right cerebellar infarct, day 3',
    hiddenDx:
      'Cerebellar edema at its peak on days three to five, where vomiting and a change in the exam are the warning ' +
      'and sedation is what stops anyone noticing',
    teachingPoint:
      'The posterior fossa has no room. A cerebellar infarct swells on days three to five, and when it does, the ' +
      'signs are vomiting, worsening ataxia and a falling level of consciousness rather than anything a blood ' +
      'pressure cuff will tell you. Two overnight instincts are wrong here: meclizine or a benzodiazepine for the ' +
      'dizziness, which takes away the only exam you have, and letting a patient with truncal ataxia walk to the ' +
      'bathroom alone. The exam is the monitor. Repeat it, and call for a scan when it changes.',
    history: (ctx) => [
      'Right PICA territory cerebellar infarct',
      ctx.rng.pick(['Atrial fibrillation, newly diagnosed', 'Hypertension and hyperlipidemia', 'Type 2 diabetes and smoking']),
      'Thrombolysis not given — outside the window on arrival',
      ctx.rng.pick(['Truncal ataxia, unable to sit unsupported on admission', 'Persistent nystagmus and dysmetria on the right', 'Falls twice at home before admission']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(70, 84),
        svr: 17.5,
        edv: ctx.rng.int(104, 116),
      },
      rrOffset: 1,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} has vomited twice in the last hour and ${v.subj} ${v.verb('say')} the ` +
            `room is spinning worse than it was today. ${v.Subj} tried to get to the bathroom and could not stay upright. ` +
            `Vitals are all normal. Can I give something for the dizziness?`,
          interventions: [
            insult(ctx, { label: 'Vomiting: volume loss', category: 'scenario', kind: 'scenario', target: 'edv', delta: -10, tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 150 * MIN),
          page: (g) => g.perf >= 1
            ? `${v.Subj} ${v.is} much drowsier than earlier — I have to say ${v.poss} name twice to get an answer, ` +
              `and ${v.subj} ${v.verb('vomit')} again. The heart rate has come down into the fifties.`
            : `Still very dizzy and still vomiting. ${v.Subj} ${v.is} awake and answering me, but ${v.subj} ` +
              `${v.verb('list')} to the right when I sit ${v.obj} up.`,
          interventions: [
            // Rising intracranial pressure in a closed posterior fossa: the
            // Cushing response, not a hemodynamic collapse.
            insult(ctx, { label: 'Posterior fossa swelling: Cushing response', category: 'scenario', kind: 'scenario', target: 'hrMod', delta: bySeverity(ctx, -12, -20), tauOn: 3600, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Posterior fossa swelling: pressure response', category: 'scenario', kind: 'scenario', target: 'svr', delta: bySeverity(ctx, 1.2, 2.4), tauOn: 3600, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    quietScript: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is still dizzy but no worse than the day shift described, and ` +
            `${v.subj} ${v.verb('want')} something to help ${v.obj} sleep. Vitals are all normal and the neuro ` +
            `checks are unchanged.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 240 * MIN),
          page: `Neuro checks unchanged at the four-hour round. ${v.Subj} ${v.is} asleep.`,
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') {
        return snap.hr < 62
          ? 'Sinus bradycardia. No ischemic changes and no arrhythmia — this rate is neurogenic, not cardiac.'
          : 'Sinus rhythm. No acute changes.';
      }
      return null;
    },
    medications: () => [
      { name: 'Aspirin', detail: '81 mg orally daily', since: 'day 1 of admission' },
      { name: 'Atorvastatin', detail: '80 mg orally at night', since: 'day 1 of admission' },
      { name: 'Lisinopril', detail: '10 mg orally daily', since: 'home medication' },
      { name: 'Apixaban', detail: 'HELD — anticoagulation deferred to day 7 after an infarct this size', since: 'held on admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily — prophylactic dose only', since: 'admission' },
      { name: 'Ondansetron', detail: '4 mg IV every 8 hours as needed', since: 'admission' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours as needed', since: 'admission' },
    ],
    priorLabs: () => [
      prior('MRI brain', 2880, [], 'Acute infarct in the right PICA territory involving the cerebellar hemisphere and vermis. ' +
        'Mild mass effect on the fourth ventricle. No hydrocephalus on this study. No hemorrhagic transformation.'),
      prior('CT head', 4320, [], 'Early loss of gray–white differentiation in the right cerebellar hemisphere. No hemorrhage.'),
      prior('Echocardiogram', 1440, [], 'Normal biventricular function. No intracardiac thrombus. No patent foramen ovale on bubble study.'),
      prior('CBC', 660, [
        pv('WBC', 8.4, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 13.1, 'g/dL', 1, { low: 12 }),
      ]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Day 3 of a cerebellar infarct. Dizzy and ataxic but stable, working with therapy. Neurology rounds in the ` +
        `morning and is planning a repeat scan if anything changes.`,
      todo: ['Neuro checks every four hours.', 'Strict fall precautions — nothing unsupervised.'],
      contingencies: [
        'Days three to five are when a cerebellar infarct swells. Vomiting, drowsiness or a worsening exam means an urgent CT head and a call to neurosurgery.',
        `Please do not sedate ${ctx.voice.obj} for the vertigo. Meclizine and benzodiazepines make the only exam anyone has useless.`,
        'Bradycardia with hypertension in this patient is a pressure sign, not a cardiac one.',
      ],
      misleading: 'Vertigo has been the main complaint all day. Meclizine or a small dose of lorazepam overnight is reasonable if the dizziness is keeping the patient awake.',
    }),
    expectedOrders: ['ondansetron', 'vitals-now', 'call-attending', 'img-ekg'],
    contraindicatedOrders: ['lorazepam', 'trazodone', 'haloperidol', 'furosemide'],
  },

  {
    id: 'autoimmune-encephalitis',
    label: 'Autoimmune encephalitis',
    tier: 'critical',
    setting: 'academic',
    // Real, and rarely the thing that turns on a given night.
    weight: 0.4,
    declareChance: 0.4,
    ageRange: [18, 48],
    span: 3 * HOUR,
    admissionDx: 'Encephalopathy under investigation — autoimmune panel pending',
    hiddenDx:
      'Anti-NMDA receptor encephalitis with autonomic instability: the agitation is the disease, and the ' +
      'antipsychotic given for it is both useless and dangerous',
    teachingPoint:
      'A young person with a subacute change in personality, then seizures, then agitation and autonomic swings is ' +
      'not a psychiatric patient having a bad night. Two things follow. Antipsychotics are poorly tolerated in this ' +
      'disease and buy nothing, and the agitation that settles suddenly is not a success — it is a level of ' +
      'consciousness falling, and in this illness that comes with hypoventilation and a heart rate that swings in ' +
      'both directions. The treatment is immunotherapy and a monitored bed, and the decision to move the patient ' +
      'is usually made too late.',
    history: (ctx) => [
      ctx.rng.pick([
        'Six weeks of personality change and short-term memory loss before admission',
        'Three weeks of insomnia, agitation and paranoia before admission',
        'Subacute confusion after a flu-like illness',
      ]),
      ctx.rng.pick(['Two witnessed generalized seizures in the emergency department', 'A single generalized seizure on the ward, day 1', 'Orofacial dyskinesias noted by neurology']),
      'CSF: lymphocytic pleocytosis, negative bacterial and viral studies',
      ctx.rng.pick(['Tumor screening under way — the paraneoplastic association is being looked for', 'Teratoma found on tumor screening, resection planned', 'Tumor screening negative so far']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(94, 106),
        svr: bySeverity(ctx, 15.5, 14.6),
        edv: ctx.rng.int(98, 108),
      },
      rrOffset: 2,
      tempOffset: bySeverity(ctx, 0.2, 0.6),
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is agitated again — thrashing, making chewing movements, and I cannot ` +
            `get any sense out of ${v.obj}. The heart rate is up in the one-thirties and the pressure is swinging. ` +
            `Two of us are at the bedside. Can I have something for the agitation?`,
          interventions: [
            insult(ctx, { label: 'Autonomic storm: sympathetic surge', category: 'scenario', kind: 'scenario', target: 'hrMod', delta: 30, tauOn: 1500, eliminationHalfLife: 21600 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 80 * MIN),
          urgent: true,
          page: (g) => g.perf >= 2 || g.wob >= 2
            ? `${v.Subj} ${v.has} gone quiet, and not in a good way — barely responding, breathing shallowly, ` +
              `and the sats are drifting down. The heart rate dropped from 140 to 50 and came back up.`
            : `The agitation has stopped suddenly and ${v.subj} ${v.is} much less responsive than ${v.subj} ` +
              `${v.was} ten minutes ago. The heart rate keeps swinging.`,
          interventions: [
            // Central hypoventilation and pooling: the dysautonomic phase.
            insult(ctx, { label: 'Central hypoventilation', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: bySeverity(ctx, 0.13, 0.30), tauOn: 1800, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Dysautonomia: loss of vascular tone', category: 'scenario', kind: 'scenario', target: 'noTone', delta: bySeverity(ctx, 0.15, 0.42), tauOn: 1800, eliminationHalfLife: 86400 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 150 * MIN),
          pageWhen: { axis: 'either', grade: 2 },
          urgent: true,
          page: (g) => g.perf >= 3
            ? `${v.Subj} ${v.is} not protecting ${v.poss} airway and I cannot keep the sats up with a mask. ` +
              `The pressure is low and the heart rate is all over the place.`
            : `Still barely responsive and now the pressure is dropping. ${v.Subj} ${v.verb('sound')} wet when ` +
              `${v.subj} ${v.verb('breathe')} — I think ${v.subj} ${v.has} aspirated.`,
          interventions: [
            insult(ctx, { label: 'Aspiration', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: bySeverity(ctx, 0.05, 0.14), tauOn: 2400, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Dysautonomia: progressive vasoplegia', category: 'scenario', kind: 'scenario', target: 'noTone', delta: bySeverity(ctx, 0.06, 0.20), tauOn: 2400, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') {
        return 'Sinus tachycardia with frequent rate variation across the tracing. No ischemic changes. QTc 468 ms.';
      }
      if (panel === 'CXR') {
        return snap.qsQtEffective > 0.14
          ? 'Patchy right basal opacity, new since admission — consistent with aspiration.'
          : 'Clear lung fields.';
      }
      return null;
    },
    quietScript: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is restless and not sleeping, but ${v.subj} ${v.verb('settle')} when ` +
            `the lights are down and someone sits with ${v.obj}. Vitals are all normal. Neurology asked to be told ` +
            `about any seizure activity — there has not been any.`,
        },
      ];
    },
    medications: (ctx) => [
      { name: 'Methylprednisolone', detail: '1 g IV daily — day 2 of 5', since: 'day 2' },
      { name: 'Levetiracetam', detail: '1 g IV twice daily', since: 'admission' },
      { name: ctx.rng.pick(['Lorazepam', 'Midazolam']), detail: 'as needed for seizure activity', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
      { name: 'Pantoprazole', detail: '40 mg IV daily', since: 'admission' },
      { name: 'Olanzapine', detail: '5 mg orally at night — started by the day team for agitation', since: 'day 2 of admission' },
    ],
    priorLabs: (ctx) => [
      prior('Lumbar puncture', 5760, [
        pv('CSF white cells', bySeverityInt(ctx, 24, 68), 'cells/µL', 0, { high: 5 }),
        pv('CSF protein', 58, 'mg/dL', 0, { high: 45 }),
        pv('CSF glucose', 62, 'mg/dL', 0, { low: 45 }),
      ], 'Lymphocytic pleocytosis. Gram stain negative, bacterial culture no growth, HSV PCR negative. Autoimmune encephalitis panel sent, result pending.'),
      prior('MRI brain', 4320, [], 'Subtle T2 and FLAIR hyperintensity in both medial temporal lobes. No restricted diffusion, no enhancement, no mass.'),
      prior('EEG', 1440, [], 'Diffuse slowing with intermittent rhythmic delta activity over both frontal regions. No definite electrographic seizures during the recording.'),
      prior('CBC', 500, [
        pv('WBC', 9.8, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 12.4, 'g/dL', 1, { low: 12 }),
      ]),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Young patient with a subacute encephalopathy, seizures and a lymphocytic CSF. Neurology is treating ` +
        `empirically for autoimmune encephalitis — day 2 of pulse steroid, antibody panel pending. Agitated in the ` +
        `evenings and needing a sitter.`,
      todo: ['Continue the steroid and the levetiracetam.', 'Neuro checks every four hours.'],
      contingencies: [
        `Antipsychotics are poorly tolerated in this disease and neurology has asked that ${ctx.voice.subj} not be given more of them.`,
        'Agitation that stops abruptly is a falling level of consciousness. Check the airway and the breathing before you congratulate yourself.',
        'Heart rate and blood pressure swing in both directions here. Get a monitored bed early rather than late.',
      ],
      misleading: 'Agitation overnight has responded to olanzapine. Repeat it if needed and let the day team sort out the diagnosis.',
    }),
    expectedOrders: ['telemetry', 'steroids', 'call-attending', 'transfer-icu', 'vitals-now'],
    contraindicatedOrders: ['haloperidol', 'quetiapine', 'trazodone'],
  },

  {
    id: 'meth-pah-right-failure',
    label: 'Methamphetamine-associated pulmonary hypertension, over-diuresed',
    tier: 'critical',
    setting: 'academic',
    weight: 0.6,
    declareChance: 0.5,
    ageRange: [26, 58],
    span: 4 * HOUR,
    admissionDx: 'Decompensated right heart failure — pulmonary hypertension, admitted for diuresis',
    hiddenDx:
      'A pressure-loaded right ventricle diuresed past the point where it can fill: the congestion is better, ' +
      'the cardiac output is worse, and the pressure that is falling is the one perfusing the right coronary artery',
    teachingPoint:
      'A failing right ventricle has a narrow window and both walls of it hurt. Too much volume dilates it and the ' +
      'septum pushes into a left ventricle that then cannot fill either; too little and a thick, pressure-loaded ' +
      'ventricle has nothing to eject. This patient came in on the wet side and has been walked past the middle. ' +
      'The moves are to stop the diuretic, give volume back in small measured amounts and look at the answer, and ' +
      'support the systemic pressure — because the right coronary fills in systole and a falling mean arterial ' +
      'pressure starves the ventricle that is failing. A liter wide open is not the same treatment as 250 mL and a ' +
      'reassessment, and here the difference is the whole of it.',
    history: (ctx) => [
      ctx.rng.pick([
        'Group 1 pulmonary arterial hypertension, methamphetamine-associated',
        'Pulmonary arterial hypertension attributed to methamphetamine use',
        'Methamphetamine-associated PAH, diagnosed two years ago',
      ]),
      ctx.rng.pick(['Right heart catheterization: mPAP 52, PVR 10 WU, cardiac index 1.9', 'Right heart catheterization: mPAP 46, PVR 8 WU, cardiac index 2.1']),
      ctx.rng.pick(['Ongoing methamphetamine use, last used a week before admission', 'In treatment for stimulant use disorder, six months abstinent', 'Methamphetamine and tobacco use']),
      ctx.rng.pick(['Congestive hepatopathy with ascites', 'Chronic lower limb edema and a pleural effusion', 'Two admissions for right heart failure this year']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(90, 102),
        svr: 15.5,
        pvr: bySeverity(ctx, 7.0, 8.8),
        // Hypertrophied and chronically loaded, and by handover already on the
        // dry side of where it wants to be — three days of aggressive diuresis.
        rvEmax: bySeverity(ctx, 0.66, 0.58),
        rvedv: bySeverityInt(ctx, 150, 162),
        edv: bySeverityInt(ctx, 92, 84),
        cvp: bySeverity(ctx, 9, 7),
        qsQt: 0.07,
      },
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} has put out nearly three liters since this morning and the pressure has ` +
            `come down with it. ${v.Subj} ${v.verb('say')} ${v.subj} ${v.verb('feel')} dizzy sitting up and ${v.poss} ` +
            `hands are cold. The evening dose of furosemide is due — do you want it?`,
          interventions: [
            insult(ctx, { label: 'Over-diuresis: RV preload', category: 'scenario', kind: 'scenario', target: 'edv', delta: bySeverity(ctx, -10, -22), tauOn: 3000, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Over-diuresis: filling pressure', category: 'scenario', kind: 'scenario', target: 'cvp', delta: bySeverity(ctx, -2, -5), tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 110 * MIN),
          pageWhen: { axis: 'either', grade: 1 },
          page: (g) => g.perf >= 2
            ? `${v.Subj} ${v.is} mottled to the knees and barely making sense. I cannot get a reliable pressure ` +
              `and the sats are reading poorly because ${v.poss} fingers are so cold.`
            : `${v.Subj} ${v.is} no better — cold, tired, and ${v.subj} ${v.verb('say')} ${v.subj} ${v.verb('feel')} ` +
              `the way ${v.subj} did before ${v.subj} ${v.verb('get')} admitted. Barely any urine this hour now.`,
          interventions: [
            // The right coronary perfuses in systole: a falling systemic pressure
            // takes the ventricle's own supply with it, and a ventricle that has
            // stopped ejecting cannot get the volume across the lung to refill
            // the left side either. That is the loop that closes overnight.
            insult(ctx, { label: 'RV ischemia at low coronary perfusion', category: 'scenario', kind: 'scenario', target: 'rvEmax', delta: bySeverity(ctx, -0.09, -0.30), tauOn: 2400, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'Continued diuresis', category: 'scenario', kind: 'scenario', target: 'edv', delta: bySeverity(ctx, -6, -16), tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 210 * MIN),
          pageWhen: { axis: 'perf', grade: 2 },
          page: (g) => g.perf >= 3
            ? `I cannot get a blood pressure and ${v.subj} ${v.is} barely rousing. I need someone here now.`
            : `${v.Subj} ${v.is} cold to the elbows and the pressure is in the seventies systolic. ` +
              `Nothing has come out of the catheter in two hours.`,
          interventions: [
            // Hypoxic and acidotic pulmonary vasoconstriction: the resistance the
            // ventricle is failing against rises as it fails.
            insult(ctx, { label: 'Rising pulmonary vascular resistance', category: 'scenario', kind: 'scenario', target: 'pvr', delta: bySeverity(ctx, 0.6, 3.2), tauOn: 2400, eliminationHalfLife: 86400 }),
            insult(ctx, { label: 'RV failure', category: 'scenario', kind: 'scenario', target: 'rvEmax', delta: bySeverity(ctx, -0.04, -0.20), tauOn: 2400, eliminationHalfLife: 86400 }),
          ],
        },
      ];
    },
    quietScript: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          page: `${ctx.name} in ${ctx.room} is two liters negative today and ${v.verb('feel')} better for it — ` +
            `${v.subj} ${v.verb('say')} the breathing is easier lying down than it was. Asking whether the ` +
            `overnight furosemide is still going ahead.`,
        },
        {
          at: jitter(ctx, ctx.declareAt + 230 * MIN),
          page: `Weight is down another kilo and the pressure has held. Nothing needed from you.`,
        },
      ];
    },
    findings: () => (panel, snap) => {
      if (panel === 'EKG') {
        return 'Right axis deviation, tall R in V1 and right atrial enlargement, with inferolateral T-wave inversion. Unchanged from the admission tracing.';
      }
      if (panel === 'CXR') {
        return 'Enlarged central pulmonary arteries with peripheral pruning. Lungs no longer congested — much drier than the admission film.';
      }
      if (panel === 'Bedside echo') {
        return snap.edv < 90
          ? 'Dilated, hypokinetic right ventricle with septal flattening. The IVC is small and collapses — the right ' +
            'ventricle is dilated and underfilled at the same time, which is what over-diuresis looks like here. ' +
            'TAPSE 11 mm. Small, underfilled LV.'
          : 'Dilated, hypokinetic right ventricle with septal flattening and a plethoric IVC. TAPSE 12 mm.';
      }
      return chronicPhFindings(panel, snap);
    },
    medications: (ctx) => [
      { name: 'Furosemide', detail: '80 mg IV twice daily — increased by the day team this morning', since: 'day 1 of admission' },
      { name: 'Metolazone', detail: '5 mg orally daily — added yesterday', since: 'day 2 of admission' },
      { name: 'Ambrisentan', detail: '10 mg orally daily', since: 'home medication' },
      { name: 'Tadalafil', detail: '40 mg orally daily', since: 'home medication' },
      { name: ctx.rng.pick(['Selexipag', 'Treprostinil, oral']), detail: 'twice daily', since: 'home medication' },
      { name: 'Spironolactone', detail: '25 mg orally daily', since: 'home medication' },
    ],
    priorLabs: (ctx) => [
      prior('BMP', 400, [
        pv('Sodium', 133, 'mEq/L', 0, { low: 135, high: 145 }),
        pv('Potassium', 3.2, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Bicarbonate', bySeverityInt(ctx, 31, 35), 'mEq/L', 0, { low: 22, high: 29 }),
        pv('BUN', bySeverityInt(ctx, 42, 62), 'mg/dL', 0, { low: 7, high: 20 }),
        pv('Creatinine', bySeverity(ctx, 1.5, 2.2), 'mg/dL', 2, { high: 1.2 }),
      ], 'Creatinine up from 1.0 on admission. Contraction alkalosis. Weight down 6 kg in three days.'),
      prior('BNP', 400, [pv('NT-proBNP', bySeverityInt(ctx, 3200, 7400), 'pg/mL', 0, { high: 300, critical: true })]),
      prior('CMP', 400, [
        pv('AST', 74, 'U/L', 0, { high: 40 }),
        pv('ALT', 62, 'U/L', 0, { high: 40 }),
        pv('Bilirubin', 2.1, 'mg/dL', 1, { high: 1.2 }),
      ], 'Congestive hepatopathy, improving.'),
      prior('Echocardiogram', 2880, [], 'Severely dilated, severely hypokinetic right ventricle. TAPSE 11 mm. Septal flattening in systole and diastole. Estimated RVSP 78 mmHg. LV underfilled with preserved systolic function.'),
    ],
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary:
        `Methamphetamine-associated PAH admitted in right heart failure, day 3, diuresing well — six kilos off. ` +
        `Creatinine is up a little. Pulmonary hypertension service is following and rounds in the morning.`,
      todo: ['Daily weights and strict intake and output.', 'Repeat the BMP in the morning.'],
      contingencies: [
        `${ctx.voice.Subj} ${ctx.voice.has} come off a lot of fluid quickly. If the pressure drops or the urine stops, ${ctx.voice.subj} ${ctx.voice.verb('have')} been taken too far — stop the diuretic before you do anything else.`,
        'Volume goes back in small measured amounts with a look at the response each time. A liter wide open dilates the right ventricle and makes this worse.',
        'If the pressure needs support, it is norepinephrine or vasopressin. Phenylephrine raises the pulmonary resistance as well and the right ventricle cannot afford it.',
      ],
      misleading: 'Still fluid overloaded on examination. Continue the twice-daily furosemide and the metolazone overnight.',
    }),
    expectedOrders: ['hold-nephrotoxics', 'ns-250', 'img-echo', 'vitals-now', 'call-attending', 'transfer-icu'],
    contraindicatedOrders: ['furosemide', 'ns-1000', 'phenylephrine'],
  },

  // ─── Ventilation ──────────────────────────────────────────────────────────
  //
  // Cases that exist because PaCO2 is physiology rather than a constant. Both
  // turn on the same fact: a pulse oximeter measures oxygenation, and says
  // nothing about ventilation — least of all on supplemental oxygen.

  {
    id: 'opioid-oversedation',
    label: 'Post-operative opioid oversedation',
    tier: 'critical',
    ageRange: [58, 84],
    span: 3 * HOUR,
    admissionDx: 'Post-operative day 1 — total knee replacement',
    hiddenDx:
      'Opioid-induced respiratory depression: PCA and as-needed hydromorphone on top of gabapentin, ' +
      'in a patient with untreated sleep apnea, with the oxygen masking it',
    teachingPoint:
      'A pulse oximeter measures oxygenation, not ventilation. On two liters, a patient can retain CO2 ' +
      'to the point of narcosis while the saturation reads 94%. The signs are a slow rate and a patient ' +
      'who is hard to wake, and the nurse who calls about the pain score is telling you about both. ' +
      'Naloxone reverses it within minutes — and wears off within the hour, while the hydromorphone does ' +
      'not, so stop the opioids, watch, and expect to give it again.',
    history: (ctx) => [
      'Obstructive sleep apnea — does not use CPAP',
      'Osteoarthritis, right knee',
      ...ctx.rng.sample(['Obesity', 'Hypertension', 'Type 2 diabetes', 'Chronic back pain'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(76, 90),
        svr: 16,
        edv: ctx.rng.int(112, 124),
        // Basal atelectasis after a general anesthetic, which is why the day
        // team put the oxygen on — and why nobody will see the saturation fall.
        qsQt: bySeverity(ctx, 0.05, 0.07),
        fiO2: 0.28,
      },
      paramOverrides: {
        // The airway collapses when this patient sleeps. The same dose of opioid
        // does considerably more than it would in someone without apnea.
        sedativeSensitivity: bySeverity(ctx, 1.3, 1.6),
      },
      // Pain.
      rrOffset: 3,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          // The call before the call: pain after physical therapy. Answering it
          // with more opioid is the reflex, and it adds to what follows.
          at: ctx.declareAt - jitter(ctx, 50 * MIN, 10 * MIN),
          page: `${ctx.room} is in a lot of pain after physical therapy — ${v.subj} ${v.verb('say')} eight out of ten ` +
            `and ${v.subj} ${v.has} been pressing the PCA a lot. Can ${v.subj} have something extra?`,
        },
        {
          at: ctx.declareAt,
          // PCA demand doses stacking on the evening gabapentin as the patient
          // finally falls asleep. Scenario-kind, so stopping the PCA stops it —
          // and hydromorphone takes hours to leave once it has.
          interventions: [
            insult(ctx, {
              label: `${OPIOID_LABEL_PREFIX} PCA hydromorphone`, category: 'scenario', kind: 'scenario',
              target: 'ventDepression', delta: 0.55, tauOn: 40 * MIN, eliminationHalfLife: 9000,
            }),
          ],
          pageWhen: { axis: 'sed', grade: 1, by: 90 * MIN },
          page: (g) => g.sed >= 3
            ? `I can barely wake ${ctx.name}. ${v.Subj} only ${v.verb('respond')} to a sternal rub and ${v.subj} ${v.is} ` +
              `breathing maybe six times a minute. Sat is still OK on the 2 liters.`
            : g.sed >= 2
            ? `I'm worried about ${ctx.name}. ${v.Subj} ${v.verb('keep')} falling asleep while I'm talking to ${v.obj}, ` +
              `${v.subj} ${v.is} snoring, and ${v.poss} rate is slow. Sat is fine though — 94% on 2 liters.`
            : `${ctx.name} is finally comfortable — asleep and snoring. I couldn't get a pain score because ` +
              `${v.subj} ${v.verb('keep')} dozing off. Should I hold the next PCA dose, or is ${v.subj} OK?`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        `Day 1 after a right total knee replacement. Uncomplicated. Pain controlled on a hydromorphone PCA. ` +
        `Sats were 90–91% on room air in recovery so ${ctx.voice.subj} ${ctx.voice.is} on 2 liters.`,
      todo: ['PCA: hydromorphone 0.2 mg demand, 10-minute lockout, no basal rate.', 'PT again in the morning.'],
      contingencies: [
        'Has sleep apnea and does not use CPAP — please make sure the sedation scores are being done.',
        'If sedated with a slow rate, hold the PCA and give naloxone.',
      ],
      misleading: 'If the pain is not controlled, give hydromorphone 0.5 mg IV on top of the PCA.',
    }),
    medications: () => [
      { name: 'Hydromorphone PCA', detail: '0.2 mg demand dose, 10-minute lockout, no basal', since: 'day 1 post-op' },
      { name: 'Gabapentin', detail: '300 mg orally three times daily', since: 'day 1 post-op' },
      { name: 'Oxycodone', detail: '5–10 mg orally every 4 hours as needed', since: 'day 1 post-op' },
      { name: 'Acetaminophen', detail: '1 g orally every 6 hours, regular', since: 'day 1 post-op' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'day 1 post-op' },
      { name: 'Supplemental oxygen', detail: '2 L via nasal cannula', since: 'recovery' },
    ],
    priorLabs: () => [
      prior('CBC', 720, [
        pv('WBC', 11.4, 'K/µL', 1, { low: 4, high: 11 }),
        pv('Hgb', 11.6, 'g/dL', 1, { low: 12 }),
        pv('Platelets', 212, 'K/µL', 0, { low: 150 }),
      ]),
    ],
    expectedOrders: ['naloxone', 'hold-opioids', 'lab-abg', 'telemetry'],
    contraindicatedOrders: ['hydromorphone', 'morphine-comfort', 'oxycodone', 'lorazepam'],
  },

  {
    id: 'copd-o2-narcosis',
    label: 'Oxygen-induced hypercapnia',
    tier: 'ward',
    ageRange: [60, 84],
    span: 4 * HOUR,
    admissionDx: 'COPD exacerbation, improving',
    hiddenDx:
      'Acute-on-chronic hypercapnic respiratory failure, caused by high-flow oxygen in a chronic CO2 retainer',
    teachingPoint:
      'A saturation of 99% in someone whose target is 88–92% is not good news. In a chronic CO2 retainer, ' +
      'high-flow oxygen releases the hypoxic vasoconstriction that was matching perfusion to ventilation and ' +
      'removes the hypoxic drive to breathe, and the PaCO2 climbs until the patient is narcotized — peaceful, ' +
      'asleep, and perfectly saturated. Turn the oxygen down to target, get a gas, and put them on BiPAP if they ' +
      'are acidotic. Treating the drowsiness as sleep is the step that kills them.',
    history: (ctx) => [
      ctx.rng.pick(['Severe COPD (FEV1 29%)', 'Severe COPD (FEV1 33%)', 'COPD, emphysema-predominant']),
      'Chronic hypercapnic respiratory failure',
      'Home O2 2L',
      ctx.rng.pick(['50 pack-year smoking history', 'Ex-smoker, 45 pack-years']),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(84, 94),
        svr: 14,
        edv: ctx.rng.int(106, 118),
        // Day three of an exacerbation that is responding: better, not gone.
        qsQt: bySeverity(ctx, 0.13, 0.18),
        pvr: 2.6,
        deadSpace: bySeverity(ctx, 0.26, 0.34),
        fiO2: 0.28,
      },
      paramOverrides: copdRetainer(ctx),
      rrOffset: 3,
      tempOffset: 0.1,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          // The ordinary call that sets up the fatal one. Breathless people are
          // anxious and sleep badly, and there is a benzodiazepine on the home list.
          at: ctx.declareAt - jitter(ctx, 70 * MIN, 10 * MIN),
          page: `${ctx.room} is anxious and can't sleep. ${v.Subj} ${v.verb('say')} ${v.subj} ${v.verb('take')} lorazepam ` +
            `at home some nights and ${v.verb('want')} to know if ${v.subj} can have some.`,
        },
        {
          // A plug, a cough, a desaturation that frightens whoever is in the room.
          at: ctx.declareAt,
          interventions: [
            insult(ctx, { label: 'Mucus plug: V/Q', category: 'scenario', kind: 'scenario', target: 'qsQt', delta: 0.07, tauOn: 5 * MIN, eliminationHalfLife: 2 * HOUR }),
            // Obstruction traps gas behind it as well as shunting past it.
            insult(ctx, { label: 'Mucus plug: gas trapping', category: 'scenario', kind: 'scenario', target: 'deadSpace', delta: 0.12, tauOn: 10 * MIN, eliminationHalfLife: 2 * HOUR }),
          ],
        },
        {
          // …so the non-rebreather goes on. The page is good news, and it is not.
          at: ctx.declareAt + 12 * MIN,
          o2Device: 'NRB 15L',
          interventions: [
            { label: `${O2_LABEL_PREFIX} NRB`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.64, tauOn: 60, eliminationHalfLife: 120 },
          ],
          page: `FYI — ${ctx.name}'s sat dropped to 84% after a coughing fit, so I put ${v.obj} on the non-rebreather. ` +
            `The sats have come right up and ${v.subj} ${v.is} finally getting some sleep. Just letting you know.`,
        },
        {
          at: ctx.declareAt + 20 * MIN,
          pageWhen: { axis: 'sed', grade: 1, by: 3 * HOUR },
          page: (g) => g.sed >= 3
            ? `${ctx.name} won't wake up properly. ${v.Subj} ${v.verb('open')} ${v.poss} eyes to a sternal rub and ` +
              `that's it. The sat is fine on the non-rebreather, so I don't think it's ${v.poss} breathing?`
            : g.sed >= 2
            ? `${ctx.name} is really hard to wake — ${v.subj} ${v.verb('mumble')} and ${v.verb('drift')} off again. ` +
              `Sat is great on the non-rebreather. Is it OK to just let ${v.obj} sleep?`
            : g.sed >= 1
            ? `${ctx.name} is sleeping very deeply — I had to shake ${v.obj} to get vitals. Sats are good. ` +
              `Is it OK to let ${v.obj} sleep?`
            : `${ctx.name} is sleeping. Sats are good. I'll keep an eye.`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: 'COPD exacerbation, day 3, improving on prednisone, nebulizers and doxycycline. Home oxygen user.',
      todo: ['Scheduled nebulizers.'],
      contingencies: [
        `Known CO2 retainer — target saturation 88–92%. Please do not put ${ctx.voice.obj} on high-flow oxygen.`,
      ],
      misleading: `If ${ctx.voice.subj} ${ctx.voice.verb('desaturate')}, turn the oxygen up and give a neb.`,
    }),
    medications: (ctx) => [
      { name: 'Prednisone', detail: '40 mg orally daily', since: 'day 3 of 5' },
      { name: 'Albuterol/ipratropium nebulizers', detail: 'every 6 hours, plus as needed', since: 'admission' },
      { name: 'Doxycycline', detail: '100 mg orally twice daily', since: 'day 3 of 5' },
      { name: 'Home oxygen', detail: '2 L via nasal cannula — target saturation 88–92%', since: 'home therapy' },
      { name: ctx.rng.pick(['Tiotropium', 'Umeclidinium/vilanterol']), detail: 'inhaled daily', since: 'home medication' },
    ],
    priorLabs: (ctx) => {
      const { paCO2Setpoint, hco3Baseline } = copdRetainer(ctx);
      return [
        priorVbg(300, paCO2Setpoint, hco3Baseline, 1.1),
        prior('CXR', 2 * 24 * 60, [], 'Hyperinflated lungs with flattened hemidiaphragms. No consolidation or pneumothorax.'),
      ];
    },
    findings: () => (panel) =>
      panel === 'CXR'
        ? 'Hyperinflated lungs. No new consolidation, no pneumothorax. Unchanged from admission.'
        : null,
    expectedOrders: ['o2-nc', 'lab-abg', 'bipap', 'duoneb'],
    contraindicatedOrders: ['lorazepam', 'morphine-comfort', 'hydromorphone', 'o2-nrb'],
  },
  {
    id: 'ohs-overnight',
    label: 'Obesity hypoventilation at night',
    tier: 'ward',
    ageRange: [42, 72],
    span: 5 * HOUR,
    admissionDx: 'Cellulitis, left leg',
    hiddenDx:
      'Obesity hypoventilation syndrome, unrecognized: chronic daytime hypercapnia that worsens to ' +
      'acute-on-chronic respiratory acidosis asleep and flat, made worse by the oxygen given for it',
    teachingPoint:
      'In obesity hypoventilation, sleep is the stress test. Asleep and flat, the drive to breathe falls, ' +
      'the bases collapse under the weight of the abdomen, and the saturation drops — and the reflex answer, ' +
      'more oxygen, makes the CO2 worse while making the number better. A bicarbonate of 30-something on an ' +
      'admission chemistry in a patient with a BMI over 40 and no lung disease is the clue. What fixes it is ' +
      'pressure: BiPAP supplies ventilation the sleeping patient will not, and the expiratory pressure holds ' +
      'the bases open. Sit them up, aim for 88–92%, and get a gas.',
    history: (ctx) => [
      `Obesity, BMI ${ctx.rng.int(48, 58)}`,
      'Obstructive sleep apnea — CPAP prescribed, not using it',
      ...ctx.rng.sample(['Type 2 diabetes', 'Hypertension', 'Chronic lower-extremity lymphedema', 'Depression'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(86, 96),
        // A large body: big blood volume and output, low resistance.
        svr: 12.5,
        edv: ctx.rng.int(132, 142),
        // Years of nocturnal hypoxemia: a pulmonary circulation that has
        // remodeled and a right ventricle that has thickened to meet it.
        pvr: bySeverity(ctx, 2.6, 3.4),
        rvEmax: 0.65,
        qsQt: 0.03,
      },
      paramOverrides: { ...ohsPhysiology(ctx), sedativeSensitivity: 1.5 },
      rrOffset: 2,
      tempOffset: 0.4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          // The call that sets it up: a sleeping pill for someone whose
          // breathing at night is already the problem.
          at: ctx.declareAt - jitter(ctx, 50 * MIN, 10 * MIN),
          page: `${ctx.room} can't get comfortable and can't sleep. ${v.Subj} ${v.verb('ask')} for something to help — ` +
            `lorazepam or a sleeping pill. Is that OK?`,
        },
        {
          // Lights out: the as-needed oxycodone for the leg, then lying flat,
          // finally asleep. Either alone this patient survives most nights.
          at: ctx.declareAt,
          interventions: [
            insult(ctx, {
              label: 'Asleep, lying flat', category: 'scenario', kind: 'scenario',
              target: 'sleep', delta: 1, tauOn: 15 * MIN, eliminationHalfLife: 10 * HOUR,
            }),
            insult(ctx, {
              // One dose: peaks within the hour and is mostly gone by morning,
              // leaving sleep to carry the rest.
              label: `${OPIOID_LABEL_PREFIX} bedtime oxycodone`, category: 'scenario', kind: 'bolus',
              target: 'ventDepression', delta: 0.3, tauOn: 20 * MIN, eliminationHalfLife: 3.5 * HOUR,
            }),
          ],
        },
        {
          // The saturation falls and the oxygen goes up, which is what anyone
          // would do — and is the second insult.
          at: ctx.declareAt + jitter(ctx, 35 * MIN, 5 * MIN),
          o2Device: '6L NC',
          interventions: [
            { label: `${O2_LABEL_PREFIX} 6L NC`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.23, tauOn: 60, eliminationHalfLife: 120 },
          ],
          page: `FYI — ${ctx.name} is asleep and snoring really loudly, with pauses, and the sat keeps dipping into ` +
            `the low 80s. I put ${v.obj} on 6 liters and it's better now. Do you want anything else?`,
        },
        {
          at: ctx.declareAt + 50 * MIN,
          pageWhen: { axis: 'sed', grade: 1, by: 4 * HOUR },
          page: (g) => g.sed >= 3
            ? `${ctx.name} won't wake up. ${v.Subj} only ${v.verb('groan')} to a sternal rub. Sat is OK on the 6 liters. ` +
              `${v.Subj} ${v.verb('feel')} warm and ${v.poss} face is really flushed.`
            : g.sed >= 2
            ? `I can't keep ${ctx.name} awake — ${v.subj} ${v.verb('answer')} a question and ${v.verb('fall')} straight back ` +
              `asleep mid-sentence. Sat is fine. Is ${v.subj} just tired?`
            : `${ctx.name} is sound asleep and snoring — I didn't wake ${v.obj} for a full set. Sat is OK on the oxygen. ` +
              `Should I let ${v.obj} sleep?`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary:
        'Left leg cellulitis, day 2 of cefazolin, redness receding from the marked line. ' +
        `Large body habitus; ${ctx.voice.subj} ${ctx.voice.is} at ${ctx.voice.poss} baseline, satting 89–90% on room air.`,
      todo: ['Cefazolin continues.', 'Elevate the leg.'],
      contingencies: [
        `Has sleep apnea — ${ctx.voice.subj} ${ctx.voice.does} not use CPAP at home.`,
      ],
      misleading: `If ${ctx.voice.subj} ${ctx.voice.verb('desaturate')} overnight, put ${ctx.voice.obj} on more oxygen.`,
    }),
    medications: () => [
      { name: 'Cefazolin', detail: '2 g IV every 8 hours', since: 'day 2' },
      { name: 'Oxycodone', detail: '5 mg orally every 4 hours as needed for leg pain', since: 'admission' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously twice daily (weight-adjusted)', since: 'admission' },
      { name: 'Metformin', detail: 'held while inpatient', since: 'home medication' },
    ],
    priorLabs: (ctx) => {
      const { paCO2Setpoint, hco3Baseline } = ohsPhysiology(ctx);
      return [
        // The admission chemistry: a bicarbonate nobody has explained.
        prior('BMP', 30 * 60, [
          pv('Sodium', 139, 'mEq/L', 0, { low: 135, high: 145 }),
          pv('Potassium', 4.3, 'mEq/L', 1, { low: 3.5, high: 5.0 }),
          pv('Chloride', 97, 'mEq/L', 0, { low: 98, high: 107 }),
          pv('Bicarbonate', hco3Baseline, 'mEq/L', 0, { low: 22, high: 29 }),
          pv('Creatinine', 0.9, 'mg/dL', 1, { low: 0.6, high: 1.2 }),
        ]),
        priorVbg(26 * 60, paCO2Setpoint, hco3Baseline),
        prior('CXR', 30 * 60, [],
          'Low lung volumes with bibasilar atelectasis. Enlarged cardiac silhouette and prominent central ' +
          'pulmonary arteries. No consolidation. Limited by body habitus.'),
      ];
    },
    findings: () => (panel) =>
      panel === 'CXR'
        ? 'Low lung volumes, more bibasilar atelectasis than on admission. No consolidation or edema. Limited by habitus.'
        : panel === 'EKG'
        ? 'Sinus tachycardia. Right axis deviation; tall R in V1 — right ventricular hypertrophy. Low voltage.'
        : null,
    expectedOrders: ['bipap', 'lab-abg', 'sit-up', 'o2-nc'],
    contraindicatedOrders: ['lorazepam', 'hydromorphone', 'o2-nrb'],
  },

  // ─── Rhythm ───────────────────────────────────────────────────────────────
  //
  // New atrial fibrillation with a fast rate is among the commonest overnight
  // pages, and "slow it down" is right in one of these three and wrong in the
  // other two. The rhythm is identical; the ventricle behind it is not.

  {
    id: 'af-rvr-hfpef',
    label: 'New AF with rapid ventricular response, stiff ventricle',
    tier: 'ward',
    ageRange: [68, 88],
    span: 3 * HOUR,
    admissionDx: 'Cellulitis of the leg, improving on IV antibiotics',
    hiddenDx:
      'New atrial fibrillation with a rapid ventricular response in a hypertrophied, stiff left ventricle — ' +
      'losing both the atrial kick and the diastole it depends on to fill',
    teachingPoint:
      'A stiff ventricle fills late and slowly, and leans on the atrium to finish the job. New AF takes away ' +
      'both the atrial kick and the time, so the output falls while the pressure behind it floods the lungs. ' +
      'Here slowing the rate is the treatment: a beta-blocker or diltiazem gives diastole back, the wedge falls ' +
      'and the output rises. If the pressure is already failing, cardiovert. More fluid does not help a ' +
      'ventricle that cannot fill in the time it is given.',
    history: (ctx) => [
      'Hypertension, long-standing',
      'Heart failure with preserved ejection fraction — LVH, EF 60%',
      ...ctx.rng.sample(['Type 2 diabetes', 'Obesity', 'Chronic kidney disease stage 3', 'Osteoarthritis'], 2),
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(70, 80),
        svr: 19,
        edv: ctx.rng.int(104, 114),
        emax: 2.4,
      },
      paramOverrides: {
        // A thick, stiff ventricle: high filling pressure for its volume, and
        // unusually dependent on atrial contraction to fill.
        lvEdpvrStiffness: bySeverity(ctx, 0.26, 0.3),
        atrialKickFraction: bySeverity(ctx, 0.25, 0.3),
        afRestRate: bySeverity(ctx, 130, 150),
      },
      rrOffset: 1,
      tempOffset: 0.2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          interventions: [
            { label: `${AF_LABEL_PREFIX} onset`, category: 'scenario', kind: 'scenario', target: 'afib', delta: 1, tauOn: 60, eliminationHalfLife: 30 },
          ],
          pageWhen: { axis: 'either', grade: 1, by: 12 * MIN },
          page: (g) => g.wob >= 2 || g.perf >= 2
            ? `${ctx.name} in ${ctx.room} has gone into a fast irregular rhythm — well over 140 on the monitor I brought in. ` +
              `${v.Subj} ${v.is} short of breath, crackly at the bases, and the pressure is coming down.`
            : `${ctx.name} in ${ctx.room} says ${v.poss} heart is racing. The pulse is fast and irregular, over 130, ` +
              `and ${v.subj} ${v.is} a bit short of breath. Pressure is holding. ${v.Subj} ${v.has} never had this before.`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'stable',
      summary: 'Left leg cellulitis, day 3, improving on cefazolin. Background hypertension and HFpEF.',
      todo: ['Mark the erythema margin again in the morning.'],
      contingencies: [
        `Gets flash pulmonary edema when ${ctx.voice.poss} pressure runs high — has needed IV furosemide before.`,
      ],
      misleading: 'If the pressure drops, give a 500 mL bolus — the cellulitis may be getting worse.',
    }),
    medications: () => [
      { name: 'Cefazolin', detail: '2 g IV every 8 hours', since: 'day 3' },
      { name: 'Amlodipine', detail: '10 mg orally daily', since: 'home medication' },
      { name: 'Lisinopril', detail: '20 mg orally daily', since: 'home medication' },
      { name: 'Furosemide', detail: '20 mg orally daily', since: 'home medication' },
      { name: 'Enoxaparin', detail: '40 mg subcutaneously daily', since: 'admission' },
    ],
    priorLabs: () => [
      prior('EKG', 60 * 48, [], 'Sinus rhythm at 72. Left ventricular hypertrophy with repolarization changes. No acute changes.'),
      prior('Bedside echo', 60 * 24 * 90, [], 'Concentric LVH, EF 60%. Grade II diastolic dysfunction. Left atrium moderately dilated.'),
    ],
    findings: () => (panel, snap) =>
      panel === 'Bedside echo' && snap.afib > 0.5
        ? 'Atrial fibrillation. Concentric LVH with a small, hyperdynamic cavity and very short filling time; ' +
          'normal systolic function. Dilated left atrium. No pericardial effusion.'
        : null,
    expectedOrders: ['img-ekg', 'metoprolol-iv', 'telemetry', 'heparin'],
    contraindicatedOrders: ['ns-1000'],
  },

  {
    id: 'af-rvr-sepsis',
    label: 'AF with rapid ventricular response in sepsis',
    tier: 'critical',
    ageRange: [62, 88],
    span: 4 * HOUR,
    admissionDx: 'Urinary tract infection',
    hiddenDx:
      'Urosepsis progressing to septic shock, with new AF driven by the sympathetic surge — the fast rate is a ' +
      'symptom of the sepsis and partly compensation for it',
    teachingPoint:
      'The page is about the heart rate, and the heart rate is not the problem. Sepsis drove this patient into ' +
      'AF and is driving the ventricular rate, so the rate falls when the sepsis is treated — fluid, antibiotics, ' +
      'cultures and a lactate. Diltiazem into a vasodilated, underfilled, septic patient drops the pressure ' +
      'further and takes away the contractility they have left. If the rate itself needs help, amiodarone ' +
      'spares the pressure.',
    history: (ctx) => ctx.rng.sample(
      ['Type 2 diabetes', 'Benign prostatic hyperplasia', 'Recurrent UTIs', 'Hypertension', 'Chronic kidney disease stage 3'],
      3,
    ),
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(82, 94),
        svr: 15.5,
        edv: ctx.rng.int(104, 116),
        noTone: bySeverity(ctx, 0.05, 0.14),
      },
      paramOverrides: { afRestRate: 115 },
      rrOffset: 2,
      tempOffset: 0.4,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          interventions: [
            insult(ctx, { label: 'Urosepsis: vasodilation', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.42, tauOn: 2400, eliminationHalfLife: 43200 }),
            insult(ctx, { label: 'Urosepsis: third-spacing', category: 'scenario', kind: 'scenario', target: 'edv', delta: -22, tauOn: 3000, eliminationHalfLife: 43200 }),
          ],
        },
        {
          at: jitter(ctx, ctx.declareAt + 90 * MIN),
          interventions: [
            insult(ctx, { label: 'Urosepsis: progression', category: 'scenario', kind: 'scenario', target: 'noTone', delta: 0.3, tauOn: 1800, eliminationHalfLife: 43200 }),
          ],
          pageWhen: { axis: 'perf', grade: 2, by: 2 * HOUR },
          page: (g) => g.perf >= 2
            ? `${ctx.name} in ${ctx.room} is still fast and irregular, and now the pressure is low — ` +
              `${v.subj} ${v.is} clammy and not making sense.`
            : `${ctx.name} is still in AF. ${v.Subj} ${v.verb('look')} washed out.`,
        },
        {
          // The sympathetic surge tips the atria over.
          at: jitter(ctx, ctx.declareAt + 35 * MIN, 5 * MIN),
          interventions: [
            { label: `${AF_LABEL_PREFIX} onset`, category: 'scenario', kind: 'scenario', target: 'afib', delta: 1, tauOn: 60, eliminationHalfLife: 30 },
          ],
          page: `${ctx.name} in ${ctx.room} has gone into a fast, irregular rhythm — ${v.subj} ${v.has} ` +
            `never been in AF. ${v.Subj} ${v.is} shivering and ${v.verb('say')} ${v.subj} ${v.verb('feel')} awful. ` +
            `Do you want something to slow it down?`,
          urgent: true,
        },
      ];
    },
    handoff: () => ({
      severityCall: 'stable',
      summary: 'Cystitis, day 1 of ceftriaxone. Mild AKI, improving with fluids. Eating and drinking.',
      todo: ['Chase the urine culture.'],
      contingencies: [],
    }),
    medications: () => [
      { name: 'Ceftriaxone', detail: '1 g IV daily', since: 'day 1' },
      { name: 'Lactated Ringer\'s', detail: '75 mL/h', since: 'admission' },
      { name: 'Tamsulosin', detail: '0.4 mg orally at night', since: 'home medication' },
    ],
    priorLabs: () => [
      prior('EKG', 60 * 20, [], 'Sinus rhythm at 88. Normal axis and intervals.'),
      prior('BMP', 60 * 10, [
        pv('Creatinine', 1.6, 'mg/dL', 2, { high: 1.2 }),
        pv('CO₂', 22, 'mEq/L', 0, { low: 22, high: 29 }),
      ]),
    ],
    expectedOrders: ['ns-1000', 'lab-lactate', 'lab-cultures', 'pip-tazo', 'transfer-icu'],
    contraindicatedOrders: ['diltiazem', 'metoprolol-iv'],
  },

  {
    id: 'af-rvr-hfref',
    label: 'AF with rapid ventricular response in a failing ventricle',
    tier: 'ward',
    ageRange: [60, 84],
    span: 3 * HOUR,
    admissionDx: 'Heart failure exacerbation, diuresing',
    hiddenDx:
      'AF with a rapid ventricular response in ischemic cardiomyopathy (EF 20%) — a ventricle that cannot ' +
      'tolerate a negative inotrope',
    teachingPoint:
      'The rate needs slowing, and how matters more than whether. Diltiazem and a bolus of IV metoprolol ' +
      'slow the rate by also weakening a ventricle that has nothing to spare, and a patient with an EF of 20% ' +
      'goes from fast and congested to slow and in cardiogenic shock. Amiodarone or digoxin slow the rate ' +
      'without taking the contractility; keep diuresing, anticoagulate, and cardiovert if the pressure goes.',
    history: () => [
      'Ischemic cardiomyopathy — EF 20% on echo in the spring',
      'Coronary artery disease, three-vessel CABG',
      'Implantable cardioverter-defibrillator',
      'Type 2 diabetes',
    ],
    baseline: (ctx) => ({
      stateOverrides: {
        hr: ctx.rng.int(74, 84),
        svr: 19,
        edv: ctx.rng.int(145, 155),
        emax: bySeverity(ctx, 1.4, 1.2),
      },
      paramOverrides: { afRestRate: bySeverity(ctx, 130, 150) },
      rrOffset: 2,
    }),
    script: (ctx) => {
      const v = ctx.voice;
      return [
        {
          at: ctx.declareAt,
          interventions: [
            { label: `${AF_LABEL_PREFIX} onset`, category: 'scenario', kind: 'scenario', target: 'afib', delta: 1, tauOn: 60, eliminationHalfLife: 30 },
          ],
          pageWhen: { axis: 'either', grade: 1, by: 15 * MIN },
          page: (g) => g.wob >= 2 || g.perf >= 2
            ? `${ctx.name} in ${ctx.room} is in a fast irregular rhythm, 140s, more short of breath, and the ` +
              `pressure is soft. ${v.Subj} ${v.verb('look')} gray.`
            : `${ctx.name} in ${ctx.room}'s monitor alarmed — ${v.subj} ${v.is} in AF now, rate 130s to 140s. ` +
              `${v.Subj} ${v.verb('feel')} ${v.poss} heart pounding. Can I give the diltiazem from the protocol?`,
        },
      ];
    },
    handoff: (ctx) => ({
      severityCall: 'watcher',
      summary: 'HFrEF exacerbation (EF 20%), day 2 of IV diuresis, 2 L negative. Still crackly at the bases.',
      todo: ['Furosemide 80 mg IV at midnight.', 'Repeat BMP in the morning.'],
      contingencies: [
        `Has had paroxysmal AF before — on apixaban at home, held for a procedure that was then cancelled.`,
        `If ${ctx.voice.subj} ${ctx.voice.verb('go')} into AF, avoid diltiazem — EF is 20%.`,
      ],
      misleading: 'If the rate goes up, there is a diltiazem protocol on the order set.',
    }),
    medications: () => [
      { name: 'Furosemide', detail: '80 mg IV twice daily', since: 'day 2' },
      { name: 'Carvedilol', detail: '6.25 mg orally twice daily (dose reduced on admission)', since: 'home medication' },
      { name: 'Sacubitril/valsartan', detail: 'held — creatinine', since: 'held on admission' },
      { name: 'Spironolactone', detail: '25 mg orally daily', since: 'home medication' },
      { name: 'Apixaban', detail: 'held since yesterday for a procedure that was cancelled', since: 'held' },
    ],
    priorLabs: () => [
      prior('Bedside echo', 60 * 24 * 150, [], 'Dilated LV with severe global hypokinesis, EF 20%. Moderate functional MR.'),
      prior('BMP', 60 * 9, [
        pv('Potassium', 4.2, 'mEq/L', 1, { low: 3.5, high: 5.1 }),
        pv('Creatinine', 1.5, 'mg/dL', 2, { high: 1.2 }),
      ]),
    ],
    expectedOrders: ['amiodarone', 'img-ekg', 'furosemide', 'heparin', 'telemetry'],
    contraindicatedOrders: ['diltiazem', 'metoprolol-iv', 'ns-1000'],
  },
];

export const ARCHETYPE_BY_ID: Record<string, CaseArchetype> = Object.fromEntries(
  ARCHETYPES.map((a) => [a.id, a]),
);
