import type { OrderDef, OrderCategory } from './types';

/**
 * Prefix marking an intervention as an oxygen-delivery device.
 *
 * Devices replace each other rather than stacking: putting a patient on a
 * non-rebreather after nasal cannula should deliver an FiO2 of ~0.80, not the
 * sum of both. The shift engine stops any intervention carrying this prefix
 * when a new device is ordered.
 */
export const O2_LABEL_PREFIX = 'O2:';

/**
 * Prefix marking an intervention as an opioid effect, whether it came from an
 * order or from a case script (a PCA the day team started). Holding opioids
 * stops every running infusion carrying it; a bolus already given cannot be
 * taken back, which is what naloxone is for.
 */
export const OPIOID_LABEL_PREFIX = 'Opioid:';

/**
 * Prefix marking a case's atrial fibrillation. Cardioversion stops every
 * running intervention carrying it — the rhythm reverts; whatever drove it
 * into AF is another matter.
 */
export const AF_LABEL_PREFIX = 'Rhythm: AF';

/**
 * The order set available on a night shift.
 *
 * Lead times are the real latency between placing an order and the drug reaching
 * the patient — nursing acknowledgement, pharmacy verification, and administration.
 * They are the reason a late order and a timely order produce different outcomes
 * even when the drug is identical.
 */
export const ORDERS: OrderDef[] = [
  // ─── Comfort and routine ──────────────────────────────────────────────────
  //
  // The bulk of a real night shift. Most of these do nothing to the physiology,
  // and that is the point: a covering doctor spends most of the night on sleep,
  // pain, nausea, bowels and lines, and has to keep answering those pages while
  // staying alert to the one patient who is actually deteriorating.
  {
    id: 'melatonin',
    label: 'Melatonin 3 mg PO',
    category: 'comfort',
    detail: 'Sleep aid with no hemodynamic effect. The safe choice in the elderly and the delirious.',
    leadTimeSec: 900,
    ack: (v) => `I'll give it with ${v.poss} evening meds.`,
  },
  {
    id: 'trazodone',
    label: 'Trazodone 50 mg PO',
    category: 'comfort',
    detail: 'Sedating antidepressant used for sleep. Blocks α1 — drops the blood pressure a little.',
    leadTimeSec: 900,
    ack: 'Trazodone given.',
    interventions: [
      // Mild α1 antagonism. Harmless in someone well-perfused, unhelpful in
      // someone who is quietly compensating a falling blood pressure.
      { label: 'Trazodone (α1 block)', category: 'treatment', kind: 'bolus', target: 'svr', delta: -1.3, tauOn: 1800, eliminationHalfLife: 25200 },
    ],
  },
  {
    id: 'acetaminophen',
    label: 'Acetaminophen 650 mg PO',
    category: 'comfort',
    detail: 'Analgesic and antipyretic. Lowers the recorded temperature without touching the cause.',
    leadTimeSec: 600,
    antipyreticHours: 5,
    ack: (v) => `Given. I'll recheck ${v.poss} temp in a bit.`,
  },
  {
    id: 'delirium-precautions',
    label: 'Delirium precautions',
    category: 'comfort',
    detail: 'Lights down, reorientation, hearing aids and glasses on, mobilise, remove unnecessary lines.',
    leadTimeSec: 600,
    once: true,
    ack: (v) => `Good — I'll get ${v.poss} glasses in and turn the lights down. I'll take the telemetry leads off if you don't need them.`,
  },
  {
    id: 'quetiapine',
    label: 'Quetiapine 12.5 mg',
    category: 'comfort',
    detail: 'Low-dose atypical at night for agitated delirium. Less extrapyramidal risk than haloperidol, and it helps them sleep.',
    leadTimeSec: 900,
    ack: (v) => `Quetiapine given. I'll stay with ${v.obj} while it settles.`,
  },
  {
    id: 'haloperidol',
    label: 'Haloperidol 0.5 mg',
    category: 'comfort',
    detail: 'Low-dose antipsychotic for agitated delirium. A last resort after non-pharmacologic measures.',
    leadTimeSec: 900,
    ack: (v) => `I'll hold it unless ${v.subj} ${v.is} a danger to ${v.obj}self — I'll try redirecting first.`,
  },
  {
    id: 'ondansetron',
    label: 'Ondansetron 4 mg IV',
    category: 'comfort',
    detail: 'Antiemetic for nausea.',
    leadTimeSec: 600,
    ack: 'Zofran given.',
  },
  {
    id: 'bowel-regimen',
    label: 'Senna and docusate',
    category: 'comfort',
    detail: 'Standing bowel regimen. Overdue on anyone taking opioids.',
    leadTimeSec: 900,
    once: true,
    ack: "Added to the MAR, I'll give it tonight.",
  },
  {
    id: 'iv-restart',
    label: 'Restart the peripheral IV',
    category: 'comfort',
    detail: 'Replace an infiltrated or positional cannula. Needed before anything can run reliably.',
    leadTimeSec: 900,
    ack: "I'll get a fresh 20 in the other arm.",
  },
  {
    id: 'incentive-spirometry',
    label: 'Incentive spirometry',
    category: 'comfort',
    detail: 'Hourly while awake. Recruits basal atelectasis and improves V/Q matching a little.',
    leadTimeSec: 600,
    once: true,
    ack: (v) => `I'll set ${v.obj} up with it and coach ${v.obj}.`,
    interventions: [
      { label: 'Incentive spirometry', category: 'treatment', kind: 'infusion', target: 'qsQt', delta: -0.03, tauOn: 1800, eliminationHalfLife: 10800 },
    ],
  },
  {
    id: 'morphine-comfort',
    label: 'Morphine 2 mg IV for air hunger',
    category: 'comfort',
    detail: 'Relieves the sensation of breathlessness. Blunts respiratory drive — appropriate when comfort is the goal, harmful when it is not.',
    leadTimeSec: 600,
    // Either parenteral opioid does the other's work: this one relieves severe
    // pain and hydromorphone relieves air hunger. The debrief should not report a
    // miss against whichever of the two the case happened to be written with.
    covers: ['hydromorphone'],
    // Air hunger is a symptom of a patient who is breathing. Once they are on a
    // ventilator the question the order answers no longer exists, and a debrief
    // that recommends it anyway is reading a checklist rather than the night.
    supersededBy: ['intubate'],
    ack: (v) => `I'll give it and stay with ${v.obj}.`,
    interventions: [
      // Depresses the ventilatory controller. Hypoventilation, CO2 retention and
      // the desaturation that follows on room air all emerge from that — an
      // accepted trade when the goal is comfort, and a harm when it is not.
      { label: `${OPIOID_LABEL_PREFIX} morphine`, category: 'treatment', kind: 'bolus', target: 'ventDepression', delta: 0.3, tauOn: 600, eliminationHalfLife: 10800 },
    ],
  },
  {
    id: 'oxycodone',
    label: 'Oxycodone 5 mg PO',
    category: 'comfort',
    detail: 'Oral opioid for moderate pain. Slower on, gentler peak than IV.',
    leadTimeSec: 900,
    ack: (v) => `Given. I'll reassess ${v.poss} pain in an hour.`,
    interventions: [
      { label: `${OPIOID_LABEL_PREFIX} oxycodone`, category: 'treatment', kind: 'bolus', target: 'ventDepression', delta: 0.18, tauOn: 1800, eliminationHalfLife: 12600 },
    ],
  },
  {
    id: 'hydromorphone',
    label: 'Hydromorphone 0.5 mg IV',
    category: 'comfort',
    detail: 'IV opioid for severe pain. Works in minutes. Depresses breathing more than the oral dose does, and more again in someone old, frail or with sleep apnea.',
    leadTimeSec: 600,
    // Relieves air hunger as well as pain, so it satisfies a case written around
    // the comfort dose. Not superseded by intubation the way that one is: the
    // lesson in a sickle crisis is that the analgesia itself was owed.
    covers: ['morphine-comfort'],
    ack: (v) => `Pushed it. I'll check ${v.poss} sedation score in half an hour.`,
    interventions: [
      { label: `${OPIOID_LABEL_PREFIX} hydromorphone`, category: 'treatment', kind: 'bolus', target: 'ventDepression', delta: 0.3, tauOn: 480, eliminationHalfLife: 9000 },
    ],
  },

  {
    id: 'lorazepam',
    label: 'Lorazepam 0.5 mg',
    category: 'comfort',
    detail: 'Short-acting benzodiazepine for acute anxiety or withdrawal. Sedating, deliriogenic in the elderly, and additive with any opioid on board.',
    leadTimeSec: 600,
    ack: 'Given.',
    interventions: [
      // Mild on its own. The danger is the patient who already has an opioid
      // depressing the same controller — the effects add.
      { label: 'Sedative: lorazepam', category: 'treatment', kind: 'bolus', target: 'ventDepression', delta: 0.15, tauOn: 600, eliminationHalfLife: 43200 },
    ],
  },

  // ─── Fluids / blood ───────────────────────────────────────────────────────
  {
    id: 'ns-250',
    label: '250 mL fluid challenge',
    category: 'fluids',
    detail: 'A small bolus given to see what happens. Safe to repeat, and safe in a patient you are not yet sure about.',
    leadTimeSec: 180,
    ack: (v) => `Running 250 over twenty minutes — I'll recheck ${v.poss} pressure after.`,
    interventions: [
      { label: '250 mL NS', category: 'treatment', kind: 'bolus', target: 'edv', delta: 10, tauOn: 480, eliminationHalfLife: 5400 },
    ],
  },
  {
    id: 'ns-500',
    label: '500 mL NS bolus',
    category: 'fluids',
    detail: 'Crystalloid bolus over 30 min. Raises preload.',
    leadTimeSec: 300,
    ack: "Got it — hanging 500 of saline now.",
    interventions: [
      { label: '500 mL NS', category: 'treatment', kind: 'bolus', target: 'edv', delta: 20, tauOn: 600, eliminationHalfLife: 5400 },
    ],
  },
  {
    id: 'ns-1000',
    label: '1 L NS bolus',
    category: 'fluids',
    detail: 'Crystalloid bolus wide open. Raises preload substantially.',
    leadTimeSec: 300,
    ack: "Starting a liter wide open.",
    interventions: [
      { label: '1 L NS', category: 'treatment', kind: 'bolus', target: 'edv', delta: 40, tauOn: 600, eliminationHalfLife: 5400 },
    ],
  },
  {
    id: 'albumin',
    label: 'Albumin 25%',
    category: 'fluids',
    detail: 'Oncotic volume expansion. In spontaneous bacterial peritonitis it is what prevents hepatorenal syndrome.',
    leadTimeSec: 900,
    ack: "Albumin ordered from pharmacy — I'll run it once it's up.",
    interventions: [
      // Stays intravascular in a way crystalloid does not, which is the point.
      { label: 'Albumin: volume', category: 'treatment', kind: 'bolus', target: 'edv', delta: 20, tauOn: 900, eliminationHalfLife: 28800 },
      { label: 'Albumin: oncotic', category: 'treatment', kind: 'bolus', target: 'svr', delta: 1.2, tauOn: 1200, eliminationHalfLife: 28800 },
    ],
  },
  {
    id: 'prbc',
    label: 'Transfuse 2 units PRBC',
    category: 'fluids',
    detail: 'Packed red cells. Restores volume and oxygen-carrying capacity.',
    leadTimeSec: 1800,
    ack: "Type and screen is back — I'll get the blood from the bank and start it.",
    raisesHgb: 2.4,
    interventions: [
      // Blood stays intravascular far longer than crystalloid.
      { label: '2u PRBC', category: 'treatment', kind: 'bolus', target: 'edv', delta: 42, tauOn: 1200, eliminationHalfLife: 43200 },
    ],
  },

  // ─── Vasoactives (ICU only) ───────────────────────────────────────────────
  {
    id: 'norepi',
    label: 'Norepinephrine infusion',
    category: 'pressors',
    detail: 'α1 vasoconstriction with mild β1 support. First-line for vasodilatory shock.',
    leadTimeSec: 600,
    requiresIcu: true,
    ack: "Levophed is up and titrating to a MAP of 65.",
    interventions: [
      { label: 'Norepinephrine (SVR)', category: 'treatment', kind: 'infusion', target: 'svr', delta: 8, tauOn: 120, eliminationHalfLife: 150 },
      { label: 'Norepinephrine (chrono)', category: 'treatment', kind: 'infusion', target: 'hrMod', delta: 5, tauOn: 120, eliminationHalfLife: 150 },
    ],
  },
  {
    id: 'phenylephrine',
    label: 'Phenylephrine infusion',
    category: 'pressors',
    detail: 'Pure α1 vasoconstrictor. Raises systemic pressure — and pulmonary vascular resistance with it.',
    leadTimeSec: 600,
    requiresIcu: true,
    ack: "Phenylephrine is running.",
    interventions: [
      { label: 'Phenylephrine: SVR', category: 'treatment', kind: 'infusion', target: 'svr', delta: 9, tauOn: 240, eliminationHalfLife: 600 },
      // The reason it is the wrong pressor for a failing right ventricle.
      { label: 'Phenylephrine: PVR', category: 'treatment', kind: 'infusion', target: 'pvr', delta: 1.1, tauOn: 300, eliminationHalfLife: 600 },
    ],
  },
  {
    id: 'vasopressin',
    label: 'Vasopressin infusion',
    category: 'pressors',
    detail: 'V1 agonist. Catecholamine-sparing second agent in septic shock.',
    leadTimeSec: 600,
    requiresIcu: true,
    ack: "Vasopressin running at 0.03 units a minute, fixed dose.",
    interventions: [
      { label: 'Vasopressin', category: 'treatment', kind: 'infusion', target: 'svr', delta: 6, tauOn: 30, eliminationHalfLife: 1080 },
    ],
  },
  {
    id: 'dobutamine',
    label: 'Dobutamine infusion',
    category: 'pressors',
    detail: 'β1 inotrope. Raises contractility and heart rate; can drop SVR.',
    leadTimeSec: 600,
    requiresIcu: true,
    ack: "Dobutamine started at 5 mics.",
    interventions: [
      { label: 'Dobutamine (inotropy)', category: 'treatment', kind: 'infusion', target: 'emax', delta: 1.0, tauOn: 120, eliminationHalfLife: 150 },
      { label: 'Dobutamine (chrono)', category: 'treatment', kind: 'infusion', target: 'hrMod', delta: 25, tauOn: 120, eliminationHalfLife: 150 },
      { label: 'Dobutamine (vasodil)', category: 'treatment', kind: 'infusion', target: 'svr', delta: -1.5, tauOn: 120, eliminationHalfLife: 150 },
    ],
  },
  {
    id: 'epinephrine',
    label: 'Epinephrine infusion',
    category: 'pressors',
    detail: 'α1 + β1. Potent inopressor for refractory shock.',
    leadTimeSec: 600,
    requiresIcu: true,
    ack: "Epi drip is up.",
    interventions: [
      { label: 'Epinephrine (SVR)', category: 'treatment', kind: 'infusion', target: 'svr', delta: 6, tauOn: 120, eliminationHalfLife: 120 },
      { label: 'Epinephrine (inotropy)', category: 'treatment', kind: 'infusion', target: 'emax', delta: 1.5, tauOn: 120, eliminationHalfLife: 120 },
      { label: 'Epinephrine (chrono)', category: 'treatment', kind: 'infusion', target: 'hrMod', delta: 40, tauOn: 120, eliminationHalfLife: 120 },
    ],
  },

  // ─── Respiratory ──────────────────────────────────────────────────────────
  {
    id: 'o2-nc',
    label: 'Nasal cannula 2 L',
    category: 'respiratory',
    detail: 'Low-flow oxygen, FiO2 ≈ 0.28.',
    leadTimeSec: 120,
    o2Device: '2L NC',
    ack: (v) => `${v.Subj} ${v.is} on 2 liters.`,
    interventions: [
      { label: `${O2_LABEL_PREFIX} 2L NC`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.07, tauOn: 60, eliminationHalfLife: 120 },
    ],
  },
  {
    id: 'o2-nc6',
    label: 'Nasal cannula 6 L',
    category: 'respiratory',
    detail: 'High-flow nasal oxygen, FiO2 ≈ 0.44.',
    leadTimeSec: 120,
    o2Device: '6L NC',
    ack: (v) => `Turned ${v.obj} up to 6 liters.`,
    interventions: [
      { label: `${O2_LABEL_PREFIX} 6L NC`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.23, tauOn: 60, eliminationHalfLife: 120 },
    ],
  },
  {
    id: 'o2-nrb',
    label: 'Non-rebreather mask',
    category: 'respiratory',
    detail: 'FiO2 ≈ 0.85. Does little for a large shunt.',
    leadTimeSec: 120,
    o2Device: 'NRB 15L',
    ack: "Non-rebreather is on at 15 liters.",
    interventions: [
      { label: `${O2_LABEL_PREFIX} NRB`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.64, tauOn: 60, eliminationHalfLife: 120 },
    ],
  },
  {
    id: 'hfnc',
    label: 'High-flow nasal oxygen',
    category: 'respiratory',
    detail: 'Heated humidified high-flow, FiO2 up to 1.0 with a little positive pressure and dead-space washout. The step between a mask and BiPAP.',
    leadTimeSec: 600,
    o2Device: 'HFNC 50L',
    covers: ['o2-nrb', 'o2-nc6'],
    ack: "Respiratory is setting up the high-flow now.",
    interventions: [
      // Both carry the O2 prefix so that ordering a different device stops them.
      // Without it high-flow would stack on top of whatever mask was already on.
      { label: `${O2_LABEL_PREFIX} HFNC`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.79, tauOn: 300, eliminationHalfLife: 600 },
      // A few centimetres of PEEP: less than BiPAP, more than a mask.
      { label: `${O2_LABEL_PREFIX} HFNC recruitment`, category: 'treatment', kind: 'infusion', target: 'qsQt', delta: -0.05, tauOn: 900, eliminationHalfLife: 1800 },
      { label: `${O2_LABEL_PREFIX} HFNC PEEP`, category: 'treatment', kind: 'infusion', target: 'peep', delta: 3, tauOn: 120, eliminationHalfLife: 300 },
      // Flow flushes the nasopharynx of expired gas: a little less dead space.
      { label: `${O2_LABEL_PREFIX} HFNC washout`, category: 'treatment', kind: 'infusion', target: 'deadSpace', delta: -0.04, tauOn: 300, eliminationHalfLife: 600 },
    ],
  },
  {
    id: 'bipap',
    label: 'BiPAP',
    category: 'respiratory',
    detail: 'Positive pressure recruits alveoli, unloads the LV by dropping preload, and does part of the work of breathing — the treatment for a patient who is retaining CO2.',
    leadTimeSec: 600,
    o2Device: 'BiPAP',
    ack: "Respiratory is at the bedside setting up BiPAP.",
    interventions: [
      // Every component carries the O2 prefix, so taking the mask off (ordering
      // any other device) takes all of it off — not just the oxygen.
      { label: `${O2_LABEL_PREFIX} BiPAP`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.29, tauOn: 120, eliminationHalfLife: 180 },
      // PEEP recruits flooded alveoli — the mechanism that makes NIV work in edema.
      { label: `${O2_LABEL_PREFIX} BiPAP recruitment`, category: 'treatment', kind: 'infusion', target: 'qsQt', delta: -0.08, tauOn: 300, eliminationHalfLife: 300 },
      // EPAP: holds collapsed bases open, which is most of what it does in obesity.
      { label: `${O2_LABEL_PREFIX} BiPAP EPAP`, category: 'treatment', kind: 'infusion', target: 'peep', delta: 8, tauOn: 60, eliminationHalfLife: 120 },
      // Raised intrathoracic pressure reduces venous return.
      { label: `${O2_LABEL_PREFIX} BiPAP preload↓`, category: 'treatment', kind: 'infusion', target: 'edv', delta: -12, tauOn: 300, eliminationHalfLife: 300 },
      // Inspiratory pressure does part of the work of breathing: the reason NIV
      // is the treatment for hypercapnic failure and not just an oxygen mask.
      { label: `${O2_LABEL_PREFIX} BiPAP ventilation`, category: 'treatment', kind: 'infusion', target: 'ventSupport', delta: 0.6, tauOn: 300, eliminationHalfLife: 180 },
    ],
  },
  {
    id: 'intubate',
    label: 'Intubate and ventilate',
    category: 'respiratory',
    detail: 'Definitive airway. Sedation and positive pressure both drop preload and SVR.',
    leadTimeSec: 600,
    once: true,
    o2Device: 'Vent',
    requiresIcu: true,
    ack: "Anaesthesia is on the way for the tube.",
    interventions: [
      { label: `${O2_LABEL_PREFIX} Vent`, category: 'treatment', kind: 'infusion', target: 'fiO2', delta: 0.79, tauOn: 120, eliminationHalfLife: 300 },
      { label: `${O2_LABEL_PREFIX} Vent recruitment`, category: 'treatment', kind: 'infusion', target: 'qsQt', delta: -0.10, tauOn: 300, eliminationHalfLife: 600 },
      { label: `${O2_LABEL_PREFIX} Vent PEEP`, category: 'treatment', kind: 'infusion', target: 'peep', delta: 10, tauOn: 60, eliminationHalfLife: 120 },
      // The ventilator breathes: sedation and a tiring diaphragm stop mattering.
      { label: `${O2_LABEL_PREFIX} Vent ventilation`, category: 'treatment', kind: 'infusion', target: 'ventSupport', delta: 1, tauOn: 120, eliminationHalfLife: 300 },
      // Peri-intubation hypotension: sedation vasodilates, PPV drops venous return.
      { label: 'Induction vasodilation', category: 'treatment', kind: 'bolus', target: 'svr', delta: -4, tauOn: 120, eliminationHalfLife: 1800 },
      { label: `${O2_LABEL_PREFIX} PPV preload↓`, category: 'treatment', kind: 'infusion', target: 'edv', delta: -15, tauOn: 300, eliminationHalfLife: 600 },
    ],
  },
  {
    id: 'duoneb',
    label: 'Duonebs (albuterol/ipratropium)',
    category: 'respiratory',
    detail: 'Bronchodilation improves V/Q matching. Mild tachycardia.',
    leadTimeSec: 300,
    ack: "Starting nebs now.",
    interventions: [
      { label: 'Duonebs (V/Q)', category: 'treatment', kind: 'bolus', target: 'qsQt', delta: -0.10, tauOn: 600, eliminationHalfLife: 7200 },
      // Opening the airways empties trapped gas: less dead space, less CO2.
      { label: 'Duonebs (gas trapping)', category: 'treatment', kind: 'bolus', target: 'deadSpace', delta: -0.07, tauOn: 600, eliminationHalfLife: 7200 },
      { label: 'Duonebs (chrono)', category: 'treatment', kind: 'bolus', target: 'hrMod', delta: 12, tauOn: 600, eliminationHalfLife: 5400 },
    ],
  },

  {
    id: 'physio-airway',
    label: 'Airway clearance and chest PT',
    category: 'respiratory',
    detail: 'Nebulized hypertonic saline, then percussion and assisted clearance. The treatment for a plugged airway.',
    leadTimeSec: 1500,
    ack: (v) => `I'll get respiratory up to ${v.obj} — and I'll do the saline neb before they come.`,
    interventions: [
      { label: 'Airway clearance: V/Q', category: 'treatment', kind: 'bolus', target: 'qsQt', delta: -0.09, tauOn: 1800, eliminationHalfLife: 14400 },
    ],
  },
  {
    id: 'chest-drain',
    label: 'Insert chest drain',
    category: 'respiratory',
    detail: 'Definitive treatment for a pneumothorax. Re-expands the lung and relieves any tension.',
    leadTimeSec: 1200,
    once: true,
    ack: "I'll get the chest drain cart and page the resident to put it in.",
    interventions: [
      { label: 'Chest drain: re-expansion', category: 'treatment', kind: 'bolus', target: 'qsQt', delta: -0.13, tauOn: 900, eliminationHalfLife: 86400 },
      { label: 'Chest drain: decompression', category: 'treatment', kind: 'bolus', target: 'cvp', delta: -9, tauOn: 300, eliminationHalfLife: 86400 },
      { label: 'Chest drain: venous return', category: 'treatment', kind: 'bolus', target: 'edv', delta: 26, tauOn: 600, eliminationHalfLife: 86400 },
    ],
  },

  // ─── Medications ──────────────────────────────────────────────────────────
  {
    id: 'ceftriaxone',
    label: 'Ceftriaxone 2 g IV',
    category: 'meds',
    detail: 'Covers the community organisms — pneumonia, urinary sepsis, spontaneous bacterial peritonitis. No pseudomonal or MRSA cover.',
    leadTimeSec: 900,
    ack: "Ceftriaxone ordered — I'll get it up as soon as pharmacy release it.",
    interventions: [
      // Narrower, and a little slower to bite than the full-court press — but the
      // right drug for the right bug works, and the wrong one does not.
      { label: 'Ceftriaxone', category: 'treatment', kind: 'bolus', target: 'noTone', delta: -0.45, tauOn: 6000, eliminationHalfLife: 43200 },
    ],
  },
  {
    id: 'pip-tazo',
    label: 'Piperacillin–tazobactam 4.5 g IV',
    category: 'meds',
    detail: 'Broad Gram-negative and pseudomonal cover. The neutropenic and hospital-acquired choice; no MRSA cover.',
    leadTimeSec: 1200,
    covers: ['ceftriaxone'],
    ack: "Zosyn ordered, first dose as soon as it's up.",
    interventions: [
      { label: 'Piperacillin–tazobactam', category: 'treatment', kind: 'bolus', target: 'noTone', delta: -0.5, tauOn: 5400, eliminationHalfLife: 43200 },
    ],
  },
  {
    id: 'abx',
    label: 'Broad-spectrum antibiotics',
    category: 'meds',
    detail: 'Vancomycin and piperacillin–tazobactam together. Covers everything, and reaches for everything.',
    leadTimeSec: 1200,
    covers: ['ceftriaxone', 'pip-tazo'],
    ack: "Pharmacy is verifying — I'll run the vanc and zosyn as soon as they're up.",
    interventions: [
      // Source control is slow: the inflammatory tone falls over hours, not minutes.
      { label: 'Antibiotics', category: 'treatment', kind: 'bolus', target: 'noTone', delta: -0.55, tauOn: 5400, eliminationHalfLife: 43200 },
    ],
  },
  {
    id: 'hydrocortisone',
    label: 'Hydrocortisone 100 mg IV',
    category: 'meds',
    detail: 'Stress-dose steroid. In adrenal insufficiency it restores the vascular tone that catecholamines cannot, and the response is fast.',
    leadTimeSec: 600,
    ack: "Hydrocortisone is in.",
    interventions: [
      // Restores vascular responsiveness rather than adding tone of its own,
      // which is why it works where a pressor alone does not.
      { label: 'Hydrocortisone: vascular tone', category: 'treatment', kind: 'bolus', target: 'svr', delta: 5.5, tauOn: 1500, eliminationHalfLife: 28800 },
      { label: 'Hydrocortisone: inflammatory tone', category: 'treatment', kind: 'bolus', target: 'noTone', delta: -0.22, tauOn: 2400, eliminationHalfLife: 28800 },
    ],
  },
  {
    id: 'vancomycin',
    label: 'Vancomycin IV',
    category: 'meds',
    detail: 'Gram-positive cover including MRSA and coagulase-negative staph. The drug for line, hardware and skin infections; useless against Gram-negatives.',
    leadTimeSec: 1500,
    ack: "Vanc ordered — pharmacy is dosing it by weight.",
    interventions: [
      { label: 'Vancomycin', category: 'treatment', kind: 'bolus', target: 'noTone', delta: -0.42, tauOn: 6000, eliminationHalfLife: 43200 },
    ],
  },
  {
    id: 'insulin-dextrose',
    label: 'Insulin and dextrose for hyperkalemia',
    category: 'meds',
    detail: 'Shifts potassium into cells within minutes. Buys time; it does not remove any potassium from the body.',
    leadTimeSec: 480,
    // Net effect on the glucose is the dextrose, which outlasts nothing: the
    // insulin is still working when the amp has gone, which is why it is the
    // recheck that matters rather than the order.
    glucoseDelta: 35,
    ack: "Ten of regular with an amp of D50, and I'll recheck the glucose in an hour.",
  },
  {
    id: 'dextrose-50',
    label: 'Dextrose 50% — one amp IV',
    category: 'meds',
    detail: 'Treats a documented hypoglycemia in minutes. Buys a number, not a fix: recheck, and find out why it was low.',
    leadTimeSec: 300,
    glucoseDelta: 115,
    ack: (v) => `Pushing the amp now. I'll recheck ${v.poss} sugar in fifteen minutes.`,
  },
  {
    id: 'insulin-correction',
    label: 'Insulin — correction scale',
    category: 'meds',
    detail: 'Subcutaneous correction for hyperglycemia. Acts over hours, and on a patient who was not hyperglycemic it is a cause of hypoglycemia rather than a treatment for anything.',
    leadTimeSec: 900,
    glucoseDelta: -70,
    ack: "I'll cover it on the scale and recheck before breakfast.",
  },
  {
    id: 'calcium-gluconate',
    label: 'Calcium gluconate',
    category: 'meds',
    detail: 'Stabilizes the myocardium against hyperkalemia. Does nothing to the potassium — it buys you the minutes to do something that does.',
    leadTimeSec: 300,
    ack: "Calcium is going in now.",
  },
  {
    id: 'dialysis',
    label: 'Urgent hemodialysis',
    category: 'disposition',
    detail: 'Removes potassium, acid and volume. The definitive answer when the kidneys have stopped and the medical measures are only buying time.',
    leadTimeSec: 3600,
    once: true,
    ack: (v) => `I'll call the renal fellow and the dialysis nurse — they'll want a line before they can start on ${v.obj}.`,
    interventions: [
      { label: 'Hemodialysis: volume removal', category: 'treatment', kind: 'bolus', target: 'edv', delta: -22, tauOn: 3600, eliminationHalfLife: 86400 },
    ],
  },
  {
    id: 'naloxone',
    label: 'Naloxone 0.4 mg IV',
    category: 'meds',
    detail: 'Opioid antagonist. Reverses sedation and respiratory depression within minutes — and wears off in about an hour, which is sooner than most of the opioids it is reversing.',
    leadTimeSec: 120,
    ack: (v) => `Pushing it now. I'll stay in the room with ${v.obj}.`,
    interventions: [
      // Short-acting on purpose: the Bateman curve peaks at ~5 minutes and is
      // largely gone in two hours, while hydromorphone and morphine are not.
      // Re-sedation after a single dose is the lesson, not a bug.
      { label: 'Naloxone: reversal', category: 'treatment', kind: 'bolus', target: 'ventDepression', delta: -0.9, tauOn: 60, eliminationHalfLife: 3000 },
      // Abrupt reversal of analgesia is a sympathetic event.
      { label: 'Naloxone: sympathetic surge', category: 'treatment', kind: 'bolus', target: 'hrMod', delta: 14, tauOn: 60, eliminationHalfLife: 2400 },
    ],
  },
  {
    id: 'hold-opioids',
    label: 'Hold opioids and sedatives',
    category: 'meds',
    detail: 'Stop the PCA, the as-needed opioids and anything else sedating. What is already in the body still has to wear off.',
    leadTimeSec: 300,
    once: true,
    holds: ['hydromorphone', 'morphine', 'oxycodone', 'fentanyl', 'pca', 'gabapentin', 'pregabalin', 'lorazepam', 'zolpidem'],
    stops: [OPIOID_LABEL_PREFIX],
    ack: "PCA is off and I've taken the as-needed opioids off the MAR.",
  },
  {
    id: 'buprenorphine',
    label: 'Buprenorphine',
    category: 'meds',
    detail: 'Treats opioid withdrawal at its cause. Settles the autonomic storm — the tachycardia, the sweating, the vomiting — rather than sedating around it.',
    leadTimeSec: 900,
    ack: (v) => `Buprenorphine given. I'll score ${v.obj} again in an hour.`,
    interventions: [
      // The withdrawal drive is sympathetic; treating it takes the drive away.
      { label: 'Buprenorphine: withdrawal', category: 'treatment', kind: 'bolus', target: 'hrMod', delta: -22, tauOn: 1800, eliminationHalfLife: 43200 },
    ],
  },
  {
    id: 'clonidine',
    label: 'Clonidine',
    category: 'meds',
    detail: 'Central α2 agonist. Blunts the autonomic signs of withdrawal, and drops the systemic pressure while it does it.',
    leadTimeSec: 600,
    ack: "Clonidine given.",
    interventions: [
      { label: 'Clonidine: sympatholysis', category: 'treatment', kind: 'bolus', target: 'hrMod', delta: -14, tauOn: 1200, eliminationHalfLife: 21600 },
      // The half that matters in a patient whose right ventricle needs the
      // systemic pressure to perfuse its own coronary supply.
      { label: 'Clonidine: SVR', category: 'treatment', kind: 'bolus', target: 'svr', delta: -3.2, tauOn: 1200, eliminationHalfLife: 21600 },
    ],
  },
  {
    id: 'steroids',
    label: 'Methylprednisolone IV',
    category: 'meds',
    detail: 'Anti-inflammatory. Reduces airway edema and vasodilatory tone.',
    leadTimeSec: 600,
    ack: "Solu-Medrol given.",
    interventions: [
      { label: 'Steroids (NO↓)', category: 'treatment', kind: 'bolus', target: 'noTone', delta: -0.3, tauOn: 1800, eliminationHalfLife: 14400 },
      { label: 'Steroids (V/Q)', category: 'treatment', kind: 'bolus', target: 'qsQt', delta: -0.06, tauOn: 3600, eliminationHalfLife: 14400 },
      { label: 'Steroids (gas trapping)', category: 'treatment', kind: 'bolus', target: 'deadSpace', delta: -0.04, tauOn: 3600, eliminationHalfLife: 14400 },
    ],
  },
  {
    id: 'furosemide',
    label: 'Furosemide 40 mg IV',
    category: 'meds',
    detail: 'Loop diuretic. Offloads preload — helps congestion, harms hypovolemia.',
    leadTimeSec: 300,
    ack: (v) => `Lasix in. I'll watch ${v.poss} urine output.`,
    interventions: [
      { label: 'Furosemide (preload↓)', category: 'treatment', kind: 'bolus', target: 'edv', delta: -38, tauOn: 900, eliminationHalfLife: 10800 },
      { label: 'Furosemide (CVP↓)', category: 'treatment', kind: 'bolus', target: 'cvp', delta: -4, tauOn: 900, eliminationHalfLife: 10800 },
    ],
  },
  {
    id: 'nitro',
    label: 'Nitroglycerin infusion',
    category: 'meds',
    detail: 'Venodilator. Drops preload and afterload — the fast fix for flash pulmonary edema.',
    leadTimeSec: 420,
    ack: "Nitro drip is on, titrating up.",
    interventions: [
      { label: 'Nitroglycerin (preload↓)', category: 'treatment', kind: 'infusion', target: 'edv', delta: -22, tauOn: 180, eliminationHalfLife: 240 },
      { label: 'Nitroglycerin (afterload↓)', category: 'treatment', kind: 'infusion', target: 'svr', delta: -3.5, tauOn: 180, eliminationHalfLife: 240 },
    ],
  },
  {
    id: 'heparin',
    label: 'Heparin infusion',
    category: 'meds',
    detail: 'Anticoagulation stops clot propagation. It does not dissolve existing clot.',
    leadTimeSec: 900,
    ack: "Heparin bolus given, drip running per protocol.",
    interventions: [
      { label: 'Heparin', category: 'treatment', kind: 'infusion', target: 'pvr', delta: -1.2, tauOn: 10800, eliminationHalfLife: 43200 },
    ],
  },
  {
    id: 'thrombolysis',
    label: 'Systemic thrombolysis (tPA)',
    category: 'meds',
    detail: 'Lyses clot and unloads the RV. Reserved for hemodynamically unstable PE.',
    leadTimeSec: 900,
    once: true,
    ack: "tPA is drawn up — confirming the dose with pharmacy now.",
    interventions: [
      // Lysis unloads the RV over the following hour — the only treatment that
      // reverses the obstruction fast enough to matter in a crashing patient.
      { label: 'tPA (clot lysis)', category: 'treatment', kind: 'bolus', target: 'pvr', delta: -6.0, tauOn: 1800, eliminationHalfLife: 86400 },
      { label: 'tPA (shunt↓)', category: 'treatment', kind: 'bolus', target: 'qsQt', delta: -0.14, tauOn: 1800, eliminationHalfLife: 86400 },
    ],
  },
  {
    id: 'octreotide',
    label: 'Octreotide infusion',
    category: 'meds',
    detail: 'Splanchnic vasoconstriction. Lowers portal pressure and slows variceal bleeding while endoscopy is arranged.',
    leadTimeSec: 900,
    ack: "Octreotide bolus given, infusion running.",
    interventions: [
      // Reduces portal inflow, which slows the bleed rather than replacing volume.
      { label: 'Octreotide: portal pressure', category: 'treatment', kind: 'infusion', target: 'edv', delta: 9, tauOn: 1800, eliminationHalfLife: 21600 },
    ],
  },
  {
    id: 'lactulose',
    label: 'Lactulose',
    category: 'meds',
    detail: 'Titrated to three soft stools daily. First-line for hepatic encephalopathy, and it works by being taken.',
    leadTimeSec: 1200,
    ack: (v) => `Lactulose given — I'll chart what ${v.subj} ${v.verb('pass')}.`,
  },
  {
    id: 'ppi',
    label: 'Pantoprazole infusion',
    category: 'meds',
    detail: 'Acid suppression to stabilize clot over an upper GI bleeding source.',
    leadTimeSec: 600,
    ack: "Protonix drip started.",
  },
  {
    id: 'rifaximin',
    label: 'Rifaximin',
    category: 'meds',
    detail: 'Non-absorbed antibiotic for hepatic encephalopathy. Added to lactulose, never instead of it.',
    leadTimeSec: 1200,
    ack: "Rifaximin charted.",
  },
  {
    id: 'aspirin',
    label: 'Aspirin 325 mg',
    category: 'meds',
    detail: 'Antiplatelet therapy for suspected acute coronary syndrome.',
    leadTimeSec: 300,
    ack: "Chewed the aspirin.",
  },

  // ─── Labs / imaging ───────────────────────────────────────────────────────
  {
    id: 'lab-glucose',
    label: 'Point-of-care glucose',
    category: 'labs',
    detail: 'Fingerstick at the bedside. The first test on anyone confused, drowsy, sweaty or newly off — and the fastest result on the ward.',
    leadTimeSec: 0,
    lab: { panel: 'Glucose', turnaroundSec: 300 },
    ack: "I'll do a fingerstick now.",
  },
  { id: 'lab-lactate', label: 'Lactate', category: 'labs', detail: 'Marker of tissue hypoperfusion.', leadTimeSec: 0, lab: { panel: 'Lactate', turnaroundSec: 1500 }, ack: "Drawing a lactate." },
  { id: 'lab-vbg', label: 'Venous blood gas', category: 'labs', detail: 'pH, pCO₂, bicarbonate, lactate.', leadTimeSec: 0, lab: { panel: 'VBG', turnaroundSec: 1200 }, ack: "Sending a VBG." },
  { id: 'lab-abg', label: 'Arterial blood gas', category: 'labs', detail: 'Oxygenation and ventilation.', leadTimeSec: 0, lab: { panel: 'ABG', turnaroundSec: 1500 }, ack: "I'll call respiratory for an ABG." },
  { id: 'lab-cbc', label: 'CBC', category: 'labs', detail: 'Hemoglobin, white count, platelets.', leadTimeSec: 0, lab: { panel: 'CBC', turnaroundSec: 2400 }, ack: "CBC sent." },
  { id: 'lab-bmp', label: 'Basic metabolic panel', category: 'labs', detail: 'Renal function and electrolytes.', leadTimeSec: 0, lab: { panel: 'BMP', turnaroundSec: 2700 }, ack: "BMP sent." },
  { id: 'lab-trop', label: 'Troponin', category: 'labs', detail: 'Myocardial injury marker.', leadTimeSec: 0, lab: { panel: 'Troponin', turnaroundSec: 2700 }, ack: "Troponin sent." },
  {
    id: 'paracentesis',
    label: 'Diagnostic paracentesis',
    category: 'labs',
    detail: 'Ascitic fluid cell count, culture and albumin. The only test that diagnoses spontaneous bacterial peritonitis.',
    leadTimeSec: 1200,
    lab: { panel: 'Ascitic fluid', turnaroundSec: 1800 },
    ack: (v) => `I'll set up for the tap and get ${v.obj} positioned.`,
  },
  {
    id: 'img-mri-spine',
    label: 'MRI lumbar spine, urgent',
    category: 'imaging',
    detail: 'The study that separates a phlegmon from an abscess compressing the cord. New weakness does not wait for the morning.',
    leadTimeSec: 2400,
    lab: { panel: 'MRI spine', turnaroundSec: 2700 },
    ack: (v) => `I'll call MRI and see how soon they can take ${v.obj}.`,
  },
  { id: 'lab-cultures', label: 'Blood cultures ×2', category: 'labs', detail: 'Draw before antibiotics when feasible.', leadTimeSec: 0, lab: { panel: 'Blood cultures', turnaroundSec: 1800 }, ack: "Getting two sets from separate sites." },
  { id: 'img-ekg', label: '12-lead EKG', category: 'imaging', detail: 'Rhythm, ischemia, strain pattern.', leadTimeSec: 0, lab: { panel: 'EKG', turnaroundSec: 600 }, ack: "Doing the EKG now." },
  { id: 'img-cxr', label: 'Portable chest X-ray', category: 'imaging', detail: 'Edema, consolidation, pneumothorax.', leadTimeSec: 0, lab: { panel: 'CXR', turnaroundSec: 2100 }, ack: "Ordered the portable film." },
  { id: 'img-ctpe', label: 'CT pulmonary angiogram', category: 'imaging', detail: 'Definitive test for pulmonary embolism. Requires transport.', leadTimeSec: 0, lab: { panel: 'CT PE protocol', turnaroundSec: 3000 }, ack: (v) => `Calling CT — ${v.subj} will need a nurse to travel with ${v.obj}.` },
  { id: 'img-echo', label: 'Bedside echo', category: 'imaging', detail: 'Ventricular function, filling, RV strain. Fast and at the bedside.', leadTimeSec: 0, lab: { panel: 'Bedside echo', turnaroundSec: 1500 }, ack: "I'll get the ultrasound machine." },

  // ─── Nursing ──────────────────────────────────────────────────────────────
  {
    id: 'vitals-now',
    label: 'Full set of vitals now',
    category: 'nursing',
    detail: 'A current, complete set of vitals.',
    // Someone has to walk to the bedside, wrap a cuff and wait for it to cycle.
    // Instant vitals quietly taught the player that asking is free, which
    // is the one thing about a night shift that is never true.
    leadTimeSec: 150,
    ack: "Going in to get them.",
  },
  {
    id: 'swan',
    label: 'Pulmonary artery catheter',
    category: 'nursing',
    detail: 'Floats a Swan–Ganz. Gives continuous right atrial and pulmonary artery pressures, a wedge, a thermodilution output and a mixed venous saturation. Measures; treats nothing.',
    leadTimeSec: 1800,
    once: true,
    requiresIcu: true,
    startsMonitoring: true,
    startsSwan: true,
    ack: (v) => `I'll set up for a Swan and get the kit — we'll float it from the right IJ. Give us half an hour with ${v.obj}.`,
  },
  {
    id: 'telemetry',
    label: 'Continuous monitoring',
    category: 'nursing',
    detail: 'Telemetry and continuous pulse oximetry — gives you live vitals.',
    leadTimeSec: 300,
    once: true,
    startsMonitoring: true,
    ack: (v) => `Putting ${v.obj} on the monitor and pulse ox.`,
  },
  {
    id: 'sit-up',
    label: 'Sit upright',
    category: 'nursing',
    detail: 'Upright positioning improves V/Q matching and work of breathing.',
    leadTimeSec: 60,
    ack: (v) => `Sat ${v.obj} all the way up.`,
    interventions: [
      { label: 'Upright positioning', category: 'treatment', kind: 'infusion', target: 'qsQt', delta: -0.03, tauOn: 300, eliminationHalfLife: 1800 },
      // The diaphragm falls when the abdomen is no longer pushing it up: worth a
      // few cmH2O of PEEP to collapsed bases, and more the heavier the patient.
      { label: 'Upright positioning (lung volume)', category: 'treatment', kind: 'infusion', target: 'peep', delta: 4, tauOn: 120, eliminationHalfLife: 1800 },
    ],
  },

  // ─── Disposition ──────────────────────────────────────────────────────────
  {
    id: 'rapid-response',
    label: 'Call rapid response',
    category: 'disposition',
    detail: 'Brings the RRT nurse and respiratory to the bedside with a monitor.',
    leadTimeSec: 180,
    once: true,
    startsMonitoring: true,
    ack: "Calling it overhead now.",
  },
  {
    id: 'transfer-icu',
    label: 'Transfer to ICU',
    category: 'disposition',
    detail: 'Higher level of care. Required before vasoactive infusions can run.',
    leadTimeSec: 900,
    once: true,
    startsMonitoring: true,
    ack: (v) => `ICU has a bed — I'll get report and we'll move ${v.obj}.`,
  },
  {
    id: 'call-attending',
    label: 'Call the attending',
    category: 'disposition',
    detail: 'Curbside the on-call attending for their read on the case.',
    leadTimeSec: 240,
    ack: "I'll page them for you.",
  },
  {
    id: 'consult-gi',
    label: 'Consult GI',
    category: 'disposition',
    detail: 'Gastroenterology for endoscopic evaluation and hemostasis.',
    leadTimeSec: 600,
    // Repeatable. A attending's advice is a read on the patient in front of
    // them, not a token you spend — and the patient you called about at 21:00 is
    // not the patient you have at 23:00. Marking it `once` meant the one moment
    // a call-back is most worth making was the one moment it was refused.
    ack: "Paging the GI fellow.",
  },
  {
    id: 'consult-cards',
    label: 'Consult cardiology',
    category: 'disposition',
    detail: 'Cardiology for ischemia and pump failure.',
    leadTimeSec: 600,
    ack: "Paging cardiology.",
  },
  {
    id: 'hold-rate-control',
    label: 'Hold the beta-blocker',
    category: 'meds',
    detail: 'Stop the negative chronotrope in a patient who needs their heart rate to compensate.',
    leadTimeSec: 300,
    once: true,
    holds: ['beta-blocker', 'metoprolol', 'bisoprolol', 'carvedilol', 'propranolol'],
    ack: "Held — it's not due again until the morning anyway.",
    interventions: [
      // Restores some of the chronotropic reserve the drug was taking away.
      { label: 'Beta-blocker held', category: 'treatment', kind: 'infusion', target: 'hrMod', delta: 10, tauOn: 3600, eliminationHalfLife: 86400 },
    ],
  },
  // ─── Rate and rhythm ──────────────────────────────────────────────────────
  //
  // Each AV-nodal blocker carries the rest of its pharmacology with it, because
  // that is where the harm lives: diltiazem's negative inotropy and vasodilation
  // in a failing or septic heart, metoprolol's in a patient whose rate is the
  // only thing holding their output up.
  {
    id: 'diltiazem',
    label: 'Diltiazem 10 mg IV',
    category: 'meds',
    detail: 'Calcium channel blocker. Fast, effective AV-nodal rate control — and a negative inotrope and vasodilator, which is the problem in a failing or hypotensive heart.',
    leadTimeSec: 300,
    ack: "Pushing it slowly now. I'll stay and watch the pressure.",
    // Interchangeable for rate control in a heart that can tolerate either.
    covers: ['metoprolol-iv'],
    interventions: [
      { label: 'Diltiazem: AV block', category: 'treatment', kind: 'bolus', target: 'avBlock', delta: 0.35, tauOn: 180, eliminationHalfLife: 10800 },
      { label: 'Diltiazem: sinus', category: 'treatment', kind: 'bolus', target: 'hrMod', delta: -8, tauOn: 180, eliminationHalfLife: 10800 },
      { label: 'Diltiazem: inotropy', category: 'treatment', kind: 'bolus', target: 'emax', delta: -0.25, tauOn: 180, eliminationHalfLife: 10800 },
      { label: 'Diltiazem: vasodilation', category: 'treatment', kind: 'bolus', target: 'svr', delta: -2.5, tauOn: 180, eliminationHalfLife: 10800 },
    ],
  },
  {
    id: 'metoprolol-iv',
    label: 'Metoprolol 5 mg IV',
    category: 'meds',
    detail: 'Beta-blocker. Slows AV conduction and sinus rate. Negatively inotropic, less vasodilating than diltiazem. Takes away compensation in a patient who needs their rate.',
    leadTimeSec: 300,
    ack: 'Giving it over two minutes.',
    covers: ['diltiazem'],
    interventions: [
      { label: 'Metoprolol IV: AV block', category: 'treatment', kind: 'bolus', target: 'avBlock', delta: 0.3, tauOn: 300, eliminationHalfLife: 12600 },
      { label: 'Metoprolol IV: sinus', category: 'treatment', kind: 'bolus', target: 'hrMod', delta: -12, tauOn: 300, eliminationHalfLife: 12600 },
      { label: 'Metoprolol IV: inotropy', category: 'treatment', kind: 'bolus', target: 'emax', delta: -0.2, tauOn: 300, eliminationHalfLife: 12600 },
    ],
  },
  {
    id: 'amiodarone',
    label: 'Amiodarone 150 mg IV load',
    category: 'meds',
    detail: 'Slower, gentler rate control that spares the contractility — the usual choice in a failing heart or a soft pressure. The IV load vasodilates a little.',
    leadTimeSec: 900,
    ack: "Pharmacy is sending it up — I'll run the load over ten minutes.",
    // The two rate-control options that spare a failing ventricle.
    covers: ['digoxin'],
    interventions: [
      { label: 'Amiodarone: AV block', category: 'treatment', kind: 'bolus', target: 'avBlock', delta: 0.28, tauOn: 1200, eliminationHalfLife: 43200 },
      { label: 'Amiodarone: vasodilation', category: 'treatment', kind: 'bolus', target: 'svr', delta: -1.2, tauOn: 600, eliminationHalfLife: 7200 },
    ],
  },
  {
    id: 'digoxin',
    label: 'Digoxin 0.25 mg IV',
    category: 'meds',
    detail: 'Vagotonic AV-nodal slowing with a little inotropy. Safe in a failing ventricle, slow to work, and weak against a high sympathetic drive.',
    leadTimeSec: 900,
    ack: "I'll get it from pharmacy.",
    covers: ['amiodarone'],
    interventions: [
      { label: 'Digoxin: AV block', category: 'treatment', kind: 'bolus', target: 'avBlock', delta: 0.2, tauOn: 3600, eliminationHalfLife: 129600 },
      { label: 'Digoxin: inotropy', category: 'treatment', kind: 'bolus', target: 'emax', delta: 0.12, tauOn: 3600, eliminationHalfLife: 129600 },
    ],
  },
  {
    id: 'cardioversion',
    label: 'Synchronized cardioversion',
    category: 'meds',
    detail: 'Electrical reversion to sinus rhythm under brief sedation. The answer for AF that is causing instability — and it does nothing about whatever drove the patient into AF.',
    leadTimeSec: 1200,
    stops: [AF_LABEL_PREFIX],
    ack: "Calling the rapid response team for pads and sedation — they'll do it at the bedside.",
    interventions: [
      // Procedural sedation, briefly: it depresses breathing like any other.
      { label: 'Cardioversion: sedation', category: 'treatment', kind: 'bolus', target: 'ventDepression', delta: 0.3, tauOn: 60, eliminationHalfLife: 600 },
    ],
  },
  {
    id: 'hold-nephrotoxics',
    label: 'Hold diuretics and nephrotoxics',
    category: 'meds',
    detail: 'Stop the ACE inhibitor, the diuretic and any NSAID in a patient whose kidneys are being asked too much of.',
    leadTimeSec: 300,
    once: true,
    holds: ['furosemide', 'spironolactone', 'lisinopril', 'ramipril', 'ketorolac', 'nsaid'],
    ack: "All held and crossed off the chart.",
  },
  {
    id: 'goals-of-care',
    label: 'Call the family — goals of care',
    category: 'disposition',
    detail: 'Ring the next of kin and find out what this person would have wanted. A real intervention, and the one that has to come first.',
    leadTimeSec: 900,
    once: true,
    ack: (v) => `I'll find the number and get them on the phone for you — ${v.poss} daughter has been in every day.`,
  },
  {
    id: 'step-down',
    label: 'Transfer to step-down',
    category: 'disposition',
    detail: 'Continuous monitoring and one-to-two nursing, without the ventilator or the infusions. The bed between a ward and the unit.',
    leadTimeSec: 1800,
    once: true,
    covers: ['telemetry'],
    startsMonitoring: true,
    ack: (v) => `Step-down has a bed and will take ${v.obj}. I'll get report ready.`,
  },
  {
    id: 'comfort-care',
    label: 'Transition to comfort care',
    category: 'disposition',
    detail: 'Symptom-directed treatment only. The end of a conversation, not a substitute for one.',
    leadTimeSec: 600,
    once: true,
    requires: {
      orderId: 'goals-of-care',
      refusal: 'Not without speaking to the family first — call them, and then we can talk about what to do overnight.',
    },
    ack: "Understood. I'll set up a morphine drip for comfort and stop the vitals checks.",
  },
];

export const ORDER_BY_ID: Record<string, OrderDef> = Object.fromEntries(
  ORDERS.map((o) => [o.id, o]),
);

export const ORDER_CATEGORIES: { id: OrderCategory; label: string }[] = [
  { id: 'nursing', label: 'Nursing' },
  { id: 'comfort', label: 'Comfort & routine' },
  { id: 'labs', label: 'Labs' },
  { id: 'imaging', label: 'Imaging' },
  { id: 'fluids', label: 'Fluids' },
  { id: 'respiratory', label: 'Respiratory' },
  { id: 'meds', label: 'Medications' },
  { id: 'pressors', label: 'Vasoactives' },
  { id: 'disposition', label: 'Disposition' },
];
