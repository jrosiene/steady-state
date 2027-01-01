# Steady/State

A hospital night-shift game built on a real cardiovascular physiology engine.

You cover a list of patients from 19:00 to 07:00 — eight on a single ward, or up
to forty spread across several floors, on a community service or at a quaternary
academic centre. You never see any of them. You have a
phone, a set of nurses who page you, and an order entry system — and underneath
it all, a coupled ODE model of the heart, lungs and vasculature that decides what
actually happens to each patient.

Nothing is scripted to an outcome. Illness scripts apply *mechanistic* insults —
preload loss, contractility loss, shunt, inflammatory tone — and the physiology
takes it from there. A patient treated at 20:10 and one treated at 21:30 receive
exactly the same insult and diverge on their own.

**Live:** [sim.jrlab.org](https://sim.jrlab.org)

---

## The game

```bash
npm install
npm run dev      # http://localhost:5173
```

Take the pager. The shift runs at 15–120× compression — twelve hours in six to
forty-eight minutes of real time, defaulting to 30× — and pauses whenever you like.

### What makes it hard

**Vitals go stale.** Floor vitals are checked every four hours — forty minutes once
a nurse has rung about someone. Between them you are reading history, and the
patient board shows you how old each set is. Continuous monitoring collapses that
gap, for the patients you think to order it on.

**Community or academic.** A community hospital and a quaternary centre see
genuinely different patients, and the academic ones are not harder versions of
the community ones — they are different diseases with different physiology and
different traps. The academic list carries pulmonary arterial hypertension,
high-MELD cirrhosis with spontaneous bacterial peritonitis, febrile neutropenia
after stem cell transplant, sickle cell acute chest syndrome, cystic fibrosis and
necrotizing pancreatitis. In each of them the reflex that is correct for the
community case is wrong: fluid for the failing right ventricle, phenylephrine for
the pulmonary hypertensive, antibiotics for the sterile necrosis, a normal
saturation target for the patient who lives at 91%.

**You inherit what the day team was doing.** Every patient carries their active
medications and the results already drawn — the afternoon venous gas on the COPD
patient, the sputum sensitivities behind the antibiotic that is running, this
morning's neutrophil count, the tacrolimus level. None of it is simulated; it is
recorded history, because the reason a covering doctor reads the afternoon gas is
precisely that they were not there for it.

**Tachycardia comes before hypotension.** The model carries both limbs of the
reflex — the arterial baroreceptors that sense pressure and the cardiopulmonary
receptors that sense filling. A patient who is losing volume speeds up while
their blood pressure is still normal, which is the earliest sign there is and the
reason a compensated patient can look fine on a cuff reading right up until they
do not. Diastole shortens as the rate climbs, so tachycardia stops rescuing
cardiac output past a point — that is the mechanism by which compensated shock
becomes uncompensated.

**The right ventricle ejects against a pressure.** RV output is afterload
sensitive, the mirror of the left ventricle's ESPVR constraint, and pulmonary
artery pressure is driven by the flow that actually crosses the lung rather than
by the right ventricle's isolated pumping capacity. A hypertrophied RV tolerates
a mean pressure that stops a normal one, which is why a chronic patient walks
around at 55 mmHg and an acute embolus at 40 mmHg is in shock — and why
pulmonary vasodilators raise cardiac output rather than lowering blood pressure.

**Studies show what is wrong with the patient.** An infarct puts ST elevation on
the EKG, a pneumothorax appears on the chest film and grows on the next one, a
pneumonia is reported against the admission comparison. All of it is gated on the
physiology rather than on the hidden diagnosis, so a study ordered before the
event is genuinely, informatively normal.

**Nothing on a ward is instant.** Asking for a set of vitals sends someone
to the bedside with a cuff, and the numbers arrive when they get back. The nurse
acknowledges an order a beat after you place it, not in the same frame. Both
delays are small; both exist so that asking never reads as free.

**The nurse sees more than the chart does.** Asking how someone looks, whether
they are confused, or whether they are making urine costs nothing and is always
current. Perfusion and mentation degrade well before a cuff pressure declares
itself, so the players who ask find deterioration first.

**Orders take time.** Pharmacy verifies, nurses draw up, blood comes from the
bank. Antibiotics take hours to work. The clock that matters starts when you
decide, not when the drug lands.

**The floor has limits.** Vasoactive infusions and ventilators need an ICU bed,
and beds take time to arrange. Deciding to escalate is itself a treatment, and
frequently the one that decides the night.

**The handoff is uneven.** Each patient comes with a written sign-out in the
shape a real one takes — a one-liner, the jobs left for overnight, and "if this
happens, do that" — and they vary from thorough to almost nothing. Empty sections
are shown as empty, because a missing contingency plan is information. The fullest
handoff on the ward is on the patient who needs it least; two of the thinnest are
on people who die if you leave them. You can re-read any of them from the chart.

**A saturation is not a breath.** Ventilation is modeled, so the pulse oximeter
measures what it really measures. A patient narcotized by a PCA breathes six
times a minute and reads 95% on two liters; a COPD patient put on a
non-rebreather reads 99% while their CO2 climbs past 90. The signs are a slow
rate and a patient who is hard to wake, the nurse can tell you both, and the gas
shows it. Opioids and sedatives act on breathing — more so in the old, the frail
and anyone with sleep apnea — and naloxone wears off before most of what it
reverses.

**The same rhythm, three different answers.** New atrial fibrillation with a
fast rate is modeled mechanistically — AV-nodal conduction driven by
sympathetic tone, the lost atrial kick, short cycles that eject little, and
blood backing up into the left atrium. Slowing the rate rescues a stiff
ventricle, diltiazem drops a failing one into shock, and in sepsis the rate
comes down when the sepsis is treated.

**A fever is a measurement, not a mood.** Temperature is derived from
inflammatory tone, and a nurse only reports one once somebody has actually held a
thermometer — the page waits for the bedside and then quotes the number it found.
Early sepsis is charted at 37.1 °C and pages about the patient looking unwell;
the fever arrives later, if it arrives.

**Glucose is a number you have to ask for.** A point-of-care glucose is an order
with its own short turnaround, and it moves: illness drives it up, D50 and
insulin move it by hand and the effect decays over about forty minutes. The
diabetics on the ward run high to begin with, the cirrhotic runs low-normal, and
a confused patient whose sugar you never checked is a miss the debrief will name.
Ask the nurse about mentation in a hypoglycemic patient and they describe a
clammy, gray patient and offer to check a sugar.

**Invasive numbers cost an ICU bed.** A pulmonary artery catheter can be floated
on a monitored patient — thirty minutes to get it in — and then RA, PA systolic
and diastolic, wedge, transpulmonary gradient, CO/CI, SVR, PVR and mixed venous
saturation run live in the chart beside the vitals. It is the one view that
separates a high wedge from a high PVR without inference, and it is deliberately
slow and gated, because it is in real life.

**Most pages are not emergencies.** One patient asks for a sleeping tablet three
times. The cost of treating every page as a crisis is paid by the patient down
the hall — so the order set includes the ordinary night-float material (melatonin,
acetaminophen, delirium precautions, a bowel regimen, resiting a cannula) alongside
the resuscitation drugs. Note that acetaminophen lowers the *charted* temperature
without touching the sepsis underneath it.

### The interface

Four columns: the patient board, the pager thread, the chart, and the orders.
Data and orders sit side by side rather than stacked in one scrolling panel, so
reading a blood pressure and acting on it do not cost a round trip. Under 1250 px
the chart and the orders stack into one column but scroll independently; under
860 px the whole thing becomes four tabs.

The board can be sorted by room, by acuity (vitals-derived, so it re-sorts as
patients change) or by unread pages, and any patient can be pinned to the top
with the star on their card — pins survive a re-sort and are what you use to keep
the two patients you are actually worried about in view. The order palette has a
search box that looks across every category at once, which matters once the
catalogue is a hundred orders long.

### The ward is dealt, not written

Every shift is generated from a seed. Patients are drawn from a library of
**case archetypes** — the clinical content — and then assigned names, ages,
pronouns, rooms and nurses sampled independently. A name carries no clinical
information, so a returning player has to read the patient in front of them
rather than recall what a given name did last time.

**Critical** — can kill within the shift:

| Archetype | Presents as | Actually |
|---|---|---|
| `urosepsis` | Pyelonephritis, improving | Urosepsis → septic shock |
| `pneumonia-sepsis` | Community-acquired pneumonia | Sepsis with a widening shunt |
| `adhf-mislabeled` | COPD exacerbation | Decompensated heart failure — the diagnosis is wrong |
| `pulmonary-embolism` | Routine post-op day 2 | Massive PE with RV failure |
| `gi-bleed` | Stable GI bleed | Rebleeding ulcer → hemorrhagic shock |
| `acs-cardiogenic` | Chest pain, troponins negative | Anterior STEMI → cardiogenic shock |
| `af-rvr-sepsis` | UTI, day 1 | Urosepsis driving new AF. The page is about the rate; the rate is not the problem, and diltiazem makes it worse |
| `opioid-oversedation` | Day 1 after a knee replacement, on a PCA | Opioid-induced hypoventilation in untreated sleep apnea, hidden by 2 L of oxygen. Naloxone wears off before the hydromorphone does |

**Ward-level** — serious, and usually fixable:

| Archetype | Presents as | Actually |
|---|---|---|
| `copd-exacerbation` | COPD exacerbation | COPD exacerbation — the obvious answer is right. A chronic retainer: severe ones need BiPAP, and a non-rebreather narcotizes them |
| `hypovolemia` | Poor intake, AKI | Dry. A bolus fixes it |
| `pneumothorax` | Pleural effusion, drained today | Post-procedural pneumothorax, enlarging |
| `aspiration-event` | Stroke with dysphagia | Witnessed aspiration → chemical pneumonitis |
| `end-of-life-pneumonia` | Aspiration pneumonia, DNR/DNI | Dying. The intervention is a conversation |
| `af-rvr-hfpef` | Cellulitis, improving | New AF in a stiff ventricle. Here slowing the rate is the treatment |
| `af-rvr-hfref` | Heart failure, diuresing | AF with an EF of 20%. Slow it — with amiodarone or digoxin, not diltiazem |
| `copd-o2-narcosis` | COPD exacerbation, improving | A CO2 retainer the nurse put on a non-rebreather. The page is good news; the saturation is the trap |
| `ohs-overnight` | Cellulitis, BMI over 50 | Unrecognized obesity hypoventilation. Asleep, flat, a bedtime oxycodone and 6 L of oxygen: the bicarbonate on the admission chemistry was the clue, and BiPAP is the answer |

**Benign** — nothing is wrong, and the pages keep coming:

| Archetype | Presents as | Actually |
|---|---|---|
| `benign-cellulitis` | Cellulitis, improving | Cannot sleep |
| `benign-post-op-pain` | Day 1 post-op | Nausea, wind pain, constipation |
| `benign-sundowning` | Pneumonia, improving | Sundowning — looks like early sepsis, is not |
| `benign-anxiety` | Chest pain, workup negative | Anxiety. The workup is done and it was negative |

**Community and academic** — the general medicine floor, either place:

| Archetype | Presents as | Actually |
|---|---|---|
| `eczema-ssti-sepsis` | Cellulitis on eczematous skin | Broken skin over a whole limb is a portal, not a rash |
| `post-stroke-vertigo` | Cerebellar infarct, day 3 | Days three to five are when the posterior fossa swells. The exam is the monitor — do not sedate it away |

**Academic service only** — the patients a community hospital transfers out:

| Archetype | Presents as | Actually |
|---|---|---|
| `pah-rv-failure` | Group 1 PAH, volume overload | RV failure. Fluid makes it worse; phenylephrine makes it worse. Rare — a right ventricle failing for the first time overnight is a night you remember |
| `variceal-bleed` | Cirrhosis, banded varices | Rebleeding varices. Octreotide and antibiotics, and transfuse to 7 — more blood raises portal pressure |
| `neutropenic-sepsis` | Day +8 transplant, neutropenic fever | Gram-negative bacteremia. No pus, no infiltrate, no time |
| `sickle-acute-chest` | Sickle cell crisis | Acute chest syndrome — caused partly by treating the pain too cautiously |
| `necrotizing-pancreatitis` | Severe acute pancreatitis | Capillary leak and ARDS. Fluid, not antibiotics |
| `cirrhosis-sbp` | Decompensated cirrhosis, AKI | Spontaneous bacterial peritonitis. Subacute: it costs kidneys over days, not a pressure tonight. Antibiotics and albumin overnight; the tap can wait for the day team |
| `hepatic-encephalopathy` | Cirrhosis, confused | A symptom with a cause. Find the precipitant, and do not sedate a confused cirrhotic |
| `sickle-vaso-occlusive` | Sickle cell crisis | A crisis that stays a crisis. The harm available is under-treating the pain |
| `cf-exacerbation` | CF pulmonary exacerbation | CF exacerbation. The trap is their baseline, not their trajectory |
| `post-meningitis-dysautonomia` | Recovering meningitis, bradycardic | Autonomic *and* adrenal failure. The pressure will not answer a catecholamine until it is steroid-replaced |
| `lung-transplant-rejection` | Transplant on ATG, spiking | Cytokine release and graft rejection at once, needing opposite reflexes |
| `post-ercp-hydropneumothorax` | Sore after a transgastric ERCP | Left hydropneumothorax. The pain has a story that closes itself |
| `discitis-mrse-bacteremia` | Back pain and fever after kyphoplasty | MRSE discitis on hardware. Ceftriaxone does not cover it |
| `new-dialysis-uremia` | Diabetic kidney disease, for dialysis | Anuric and overloaded — the one place a soft pressure is not a fluid problem |
| `withdrawal-in-pah` | PAH admitted for diuresis | Untreated opioid withdrawal. The tachycardia is what the right ventricle cannot afford |
| `renal-transplant-aki` | Transplant kidney, creatinine up | A preload-dependent graft on a calcineurin inhibitor. Stop taking volume away; do not reach for a diuretic |
| `autoimmune-hepatitis-taper` | Autoimmune hepatitis, improving | Adrenal suppression uncovered by the taper. The pressure answers to steroid, not to a pressor |
| `autoimmune-encephalitis` | Encephalopathy, antibody panel pending | Anti-NMDA receptor encephalitis. Agitation that settles abruptly is a level of consciousness falling |
| `meth-pah-right-failure` | PAH in right heart failure, diuresing well | Diuresed past the point the right ventricle can fill. Volume back, in measured amounts |

A ward staggers when its cases declare so problems arrive in sequence rather than
all at once.
Because `adhf-mislabeled` and `copd-exacerbation` are both admitted as "COPD
exacerbation", a ward can hold two of them — and telling which is which is the
whole job.

### Severity is continuous

Severity is a number in [0, 1], not a bucket — 0 is the mildest form of the
illness that still warrants a page, 1 is as bad as this case gets, and everything
between is real. Archetypes state what the case looks like at each end and the
generator interpolates. Holding the seed fixed and walking severity gives a clean
gradient: a urosepsis that survives the night at 0.2, dies at 05:00 if ignored at
0.6, and dies by 01:00 at 1.0.

Each *axis* of a case also draws its own value around the case severity, so a
sepsis can present with marked vasoplegia and modest third-spacing, or the
reverse. Two patients at the same overall severity are not the same patient.

Severity raises the ceiling on how bad things get; it deliberately does *not*
shorten the window in which the player can act, because scaling magnitude and
speed together produces cases that test reaction time rather than reasoning. What
it changes is the *management* — a mild decompensation forgives a slow, adequate
response; a severe one needs escalation and an inotrope, not just a diuretic.

### Comorbidities

Eleven background conditions, sampled one or two per patient and orthogonal to
whatever is acutely wrong. Each is a real physiologic modifier and a real clinical
trap rather than a stat adjustment — a beta-blocked patient never mounts the
tachycardia that normally announces a bleed, a patient with pulmonary
hypertension has far less right ventricle in reserve when it is loaded, and
long-standing hypertension means the "normal" blood pressure that reassures you
is already a large fall for them, and untreated sleep apnea turns an ordinary
dose of opioid into a respiratory arrest. They appear in the past medical history, so the
information is always available to a player who reads the chart.

### How much variety

| Axis | Depth |
|---|---|
| Archetypes | 42 — 19 critical, 19 ward, 4 benign |
| Severity | continuous, with per-insult variation of ±0.16 around it |
| Comorbidities | 11, zero to two per patient |
| Distinct archetype combinations | ~190 per 200 generated wards |

On top of that: names, ages, pronouns, rooms, nurses, allergies, histories,
handoff quality and author, and declaration times all vary per shift.

These are admitted acute-care patients, already triaged to a general ward, so
severity never shows up as someone visibly peri-arrest at sign-out. Their 19:00
vitals look like vitals a day team would have been willing to leave
on the floor — which is exactly why the deterioration is a surprise, and why the
charted numbers are worth so little on their own. The exception is the patient on
comfort measures: a low blood pressure at the end of life is not a triage failure,
it is where that patient belongs.

Some severe physiology is also simply not correctable, and the game does not
pretend otherwise; what it avoids is a case lost before the player could act.

### Codes

An arrest starts a real resuscitation rather than a coin flip. The critical care
team run ACLS in two-minute cycles — rhythm checks, an airway, epinephrine,
defibrillation where the rhythm is shockable — for up to sixteen minutes, and the
messages report it as it happens.

The rhythm follows from how the patient got there: a primary pump failure
fibrillates, a bleeding or obstructed patient arrests in PEA, and one who has been
profoundly acidotic for an hour arrests in asystole. Return of circulation is
rolled per cycle from the things that actually move in-hospital arrest survival —
whether it was witnessed, whether the rhythm is shockable, whether the reversible
cause is being treated, and how acidotic the myocardium already is — decaying with
each failed cycle.

The resulting rates land about where the real ones do:

| Preparation | ROSC |
|---|---|
| Unwitnessed, cause untreated | ~15% |
| Monitored, cause untreated | ~30–45% |
| Monitored, cause being treated | ~60% |

Every one of those differences was decided hours before the pulse was lost. ROSC
puts the patient in the ICU, intubated and on norepinephrine, with a stunned
myocardium and an oxygen debt — and whatever caused the arrest still running
underneath. A team who restore circulation twice and lose it again within minutes
stop, because at that point the problem is the physiology and not the effort.

The clearest result from calibrating it: with the cause properly treated, most
patients never arrest at all.

Because outcomes come from physiology rather than from a script, the traps are
real: a fluid bolus in the mislabeled heart failure patient raises the wedge,
floods more alveoli, and drops the saturation. Nothing special-cases it — that is
simply what the model does.

At 07:00 you get a debrief: what was actually wrong with each patient, what you
ordered, how long you took from the moment they became unstable, and the teaching
point attached to the case that earned it.

---

## The physiology engine

The engine predates the game and is also usable on its own — the briefing screen
has a link to a test bench where you can drive a single patient, apply scenarios
and treatments, and watch the traces.

### Systemic circuit
- Frank-Starling curve with ascending (Michaelis-Menten) and descending (overdistension) limbs
- LV contractility (Emax), preload (EDV), afterload (SVR), CVP
- Baroreflex: first-order HR and SVR regulation defending a MAP setpoint
- Afterload-sensitive SV via an ESPVR constraint

### Pulmonary circuit
- RV Frank-Starling with its own Emax and RVEDV — RV failure is modeled independently of LV
- PCWP from the LV EDPVR — rises with volume overload or systolic failure
- mPAP = RVCO × PVR + PCWP, supporting all four PH classes
- **RV-LV interdependence**: RVEDV dilation bows the septum leftward (the D-sign), reducing LV filling
- **Series-circulation constraint**: sustained LV output cannot exceed RV output, so a failed RV brings the whole circulation down with it

### Gas exchange
- Two-compartment shunt model (Riley) with a Hill dissociation curve
- Fick-based SvO2, so low output amplifies the shunt effect
- **Hydrostatic pulmonary edema → shunt**: once PCWP exceeds plasma oncotic pressure, alveoli flood and become true shunt. This is what makes cardiogenic pulmonary edema hypoxemic, why oxygen alone barely helps, and why preload reduction fixes the saturation
- Low-flow pulmonary hypoperfusion as an effective shunt
- The alveolar gas equation uses the live PaCO2, so a patient who hypoventilates desaturates on room air — and supplemental oxygen hides it

### Ventilation and CO2
PaCO2 is a state variable, integrated from a CO2 mass balance: metabolic
production (VO2 × RQ) in, alveolar ventilation out, through the body's CO2
stores. Written that way rather than as a steady state because apnea has no
steady state — PaCO2 simply climbs, about 4 mmHg a minute.

- **Chemoreflex controller.** Minute ventilation answers to CO2 above the patient's own setpoint (steep, ~2 L/min per mmHg), CO2 below it (flat — the dog-leg that makes compensation possible), fixed acid (superlinear in the bicarbonate deficit), and the carotid body. Metabolic acidosis is compensated to within Winter's formula (1.5 × HCO3 + 8 ± 2) from HCO3 8 to 20, without any lookup of Winter's formula
- **Non-chemical drive.** J-receptors in a wet or consolidated lung and pulmonary vascular receptors drive ventilation that the CO2 brake does not switch off: pneumonia, PE and pulmonary edema are hypocapnic until the patient tires
- **Breathing pattern and dead space.** Rate rises less than proportionally with ventilation, and stiff-lung drive shifts it rapid and shallow; anatomic dead space is a volume per breath, so shallow breathing wastes more of each. Opioid breathing is slow and deep
- **Capacity and fatigue.** Sustainable ventilation falls with a failing circulation (the diaphragm is a muscle with a blood supply) and with a stiff, edematous lung. Load above what the muscles can sustain accumulates fatigue, which lowers capacity further — the slide that ends in "they are tiring"
- **Sedation.** Opioids and benzodiazepines scale the whole controller down, including its response to CO2, and take some of the accessory-muscle and upper-airway effort a loaded patient depends on. Sleep apnea, frailty and age raise sensitivity. Past about 40 mmHg above setpoint, CO2 narcosis depresses the controller further — the positive feedback by which hypercapnic failure ends
- **Chronic retainers.** A reset CO2 setpoint, renally compensated bicarbonate, a blunted CO2 response and little ventilatory reserve. High-flow oxygen releases the hypoxic vasoconstriction that was matching perfusion to ventilation and removes hypoxic drive; the PaCO2 climbs with a saturation that looks excellent
- **Support.** Non-invasive ventilation adds capacity and does part of the work; a ventilator replaces the drive entirely, so sedation and fatigue stop mattering
- **Sleep.** Lowers the drive by a fraction — a few mmHg of CO2 in a normal adult, far more in obesity hypoventilation — and abolishes sighs. Unlike sedation it is not reversed by naloxone
- **Atelectasis and the obese chest.** Collapsed but recruitable lung is its own shunt compartment, separate from consolidation and edema. It moves toward a target set by how prone the patient is (obesity), and how they are breathing: more asleep or sedated (no sighs), with small or few breaths, and on high FiO2 (absorption). Collapse takes most of an hour; end-expiratory pressure (HFNC, BiPAP, the ventilator) and sitting up, counted as a few cmH2O, reopen it within minutes. PEEP does nothing for consolidation. A heavy chest wall and collapsed bases both stiffen the respiratory system and lower ventilatory capacity

The acidosis penalties (myocardial depression, vasoplegia, SA-node suppression)
act on the *metabolic* component — the base deficit — plus only the part of a
respiratory acidosis beyond what permissive hypercapnia tolerates (a pH drop of
about 0.2 from CO2). A PaCO2 of 60 costs nothing; a PaCO2 of 125 in a narcotized
retainer does. Keying the penalties to arterial pH put a hypoventilating patient
into cardiogenic shock; keying them to the base deficit left the calibrated shock
spiral exactly where it was, and lets hypercapnia kill the way it actually does —
through narcosis, apnea and hypoxemia.

### Rhythm
In sinus rhythm the ventricles follow the baroreflex's chronotropic drive. In
atrial fibrillation they follow the AV node: a per-patient resting response
plus a sympathetic term (the same drive that would speed a sinus rhythm),
reduced by AV-nodal blocking drugs and capped by nodal refractoriness. AF costs
the atrial kick (more in a stiff ventricle), loses stroke output to short
cycles as the rate rises (the pulse deficit, again worse when stiff), and holds
volume in the left atrium, raising the wedge — which is why AF with a fast rate
floods the lungs of an HFpEF patient and why rate control lowers it. The
monitor and the chart show the conducted rate, marked irregular. Sinus rhythm
is numerically unchanged by all of this.

### Vasoactive mediators
Instantaneous reflexes (HPV, hypoxic vasodilation) plus ODE-integrated mediator
tones (NO/PGI2, endothelin-1) that couple pulmonary hypertension and hypoxemia
back into systemic hemodynamics.

### Reflex control
The baroreflex regulates the patient's own intrinsic tone, so drug effects add on
top of it rather than inside the loop. Vasopressors are therefore partially
opposed — `delta / (1 + gainSvr × CO)` survives — and reflex bradycardia on a pure
α1 agonist emerges rather than being scripted.

### Acid-base
Lactate as a first-order ODE driven by oxygen delivery, perfusion pressure, and
inflammatory tone, feeding the base deficit → myocardial depression, vasoplegia,
and SA-node suppression. This is the failure spiral, and it is what makes late
recognition qualitatively different from early recognition rather than merely
worse. Arterial pH is Henderson–Hasselbalch from bicarbonate and the integrated
PaCO2, so a septic patient breathing off their lactate shows a compensated pH and
a low PaCO2 on the gas, and a venous gas carries the veno-arterial CO2 gap that
widens as output falls.

---

## Architecture

```
src/engine/          Physiology. Pure functions, no UI, no game concepts.
  types.ts           HemodynamicState, HemodynamicParams, DerivedValues, Intervention
  constants.ts       DEFAULT_PARAMS / DEFAULT_STATE (healthy 70 kg adult at rest)
  frank-starling.ts  Generic Starling curve + LV/RV wrappers
  baroreflex.ts      First-order HR/SVR regulation
  pulmonary.ts       PCWP, RV output, mPAP, TPG
  oxygenation.ts     Alveolar gas equation, Hill curve, Fick SvO2, shunt mixing
  ventilation.ts     Chemoreflex, breathing pattern, dead space, capacity, fatigue, CO2 balance
  atelectasis.ts     Recruitable shunt: collapse with sleep, shallow breaths and O2; PEEP reopens
  rhythm.ts          AF: conducted ventricular rate, kick loss, pulse deficit, LA backup
  vasoactive.ts      Layer A reflexes + Layer B mediator ODE targets
  hemodynamics.ts    derive() pipeline, overlayDerivative() — the one definition of
                     dState/dt, used by the bench, the ward and the tests
  solver.ts          RK4 integrator, clamps
  patient.ts         Gaussian patient sampling

src/game/            The night shift.
  physics.ts         stepPhysics() — one patient, one timestep (shared by bench and ward)
  shift.ts           ShiftEngine: owns every patient, every channel, every outcome
  orders.ts          Order catalogue with lead times and ICU gating
  clinical.ts        Physiology → charted vitals, labs, imaging, gestalt
  nurse.ts           Nurse replies and escalation thresholds
  consults.ts        Attending and specialty advice, reasoned from live physiology
  scoring.ts         End-of-shift debrief
  testing.ts         Reference helpers for addressing generated content

src/game/content/    Ward generation.
  archetypes.ts      The clinical library, written against no particular patient
  modifiers.ts       Comorbidities — background physiology, orthogonal to the case
  demographics.ts    Names, ages, rooms, nurses — sampled independently
  severity.ts        How hard a case bites tonight
  voice.ts           Pronouns and verb agreement for generated prose
  rng.ts             Seeded PRNG — a shift is fully determined by its seed
  generate.ts        Composes a balanced ward from a seed

src/ui/              React components for the shift.
  PatientBoard.tsx   The board: one card per patient, pin stars, acuity dots
  board-order.ts     Board sorting and acuity ranking (pure, so it is testable)
  PatientData.tsx    The chart column: handoff, vitals, Swan, results
  OrderPanel.tsx     Orders placed + the palette and its search

src/bench/           The original single-patient engine test bench.
```

### Key invariants

**Interventions are a read-only overlay.** ODE integration uses the effective
state (base + interventions) to compute targets, but integrates only the base
state. Deltas never compound, and when a drug wears off the patient returns to
their intrinsic physiology.

**The engine knows nothing about the game.** No case, order, or nurse concept
appears in `src/engine`. The game layer observes physiology and applies
interventions; it never reaches in to set an outcome.

**True state and observed state are separate.** `runtime.state` is what is
happening; `runtime.lastVitals` is what the player knows. Only monitoring closes
the gap. The UI renders the observed state and never leaks the true one.

**Content is addressed by archetype, never by name.** Patient names, ages and
rooms are sampled per shift, so nothing durable can refer to them. Tests,
calibration runs and the debrief all address a case by `archetypeId` and
`severity`, and express timing relative to `declaresAt` rather than to a
wall-clock time that moves with the seed. `src/game/testing.ts` provides the
helpers — `soloShift`, `advanceToDeclaration`, `findByArchetype` — that make a
generated ward testable.

**Every shift is reproducible.** The seed is shown on the briefing and in the top
bar during play. The same seed and list size always deal the same patients, at
the same severities, declaring at the same times.

**Escalation is graded.** Every ladder has middle rungs, because most of a night
is spent between doing nothing and doing everything: a 250 mL fluid challenge you
reassess before committing; high-flow nasal oxygen between a mask and BiPAP; a
step-down bed between the ward and the unit; quetiapine between non-pharmacologic
delirium care and haloperidol; a named antibiotic instead of reaching for
vancomycin and piperacillin–tazobactam every time. Spectrum is modeled one way,
so a broader drug is credited for a narrower expectation and never the reverse.

**Comfort care is the end of a conversation.** You cannot write it before calling
the family — the nurse refuses, and says why. Goals of care is its own order, and
on the dying patient it is what the case is scored on.

**You can stop what the day team started.** Holding the beta-blocker in a patient
who needs their rate, or the diuretics and nephrotoxics in one whose kidneys are
being asked too much of, is a real overnight action — and one that only became
possible when the medication list started being handed over. Held drugs stay on
the chart, struck through, because the morning team needs to read what changed.

**How sick the ward is, is a slider.** It moves the centre of the severity
distribution without touching the spread and without changing which diagnoses are
on the list — so a quiet night is the same diseases caught earlier and milder, and
can still hold one patient who is genuinely sick. A difficulty setting that
removed the variance would remove the triage.

The default sits low on purpose, and below the middle of the slider's travel.
Admitted patients are robust: on an ordinary night several will need a decision
from you, and it is uncommon for one to be on a trajectory that ends before
morning without anybody doing anything. Measured over untouched wards of eight —
nobody touching the pager all night:

| Acuity | Deaths per ward | Wards losing someone | Patients needing a decision |
|---|---|---|---|
| 0.00 — Quiet | 0.00 | 0% | 2.4 of 8 |
| 0.35 — An ordinary night *(default)* | 0.25 | 25% | 3.2 of 8 |
| 0.70 — A rough one | 1.25 | 67% | 4.0 of 8 |
| 1.00 — The worst night of the month | 2.08 | 92% | 4.8 of 8 |

The deaths counted here are the unexpected ones. The comfort-care patient dies
untouched at every setting on the slider — that is what the case is — and counting
that as a lost patient puts a floor under the quiet end that the slider cannot
move, which makes the whole measurement read as noise. It is the same distinction
the debrief draws between a death that was expected, discussed and managed and a
death from a deterioration nobody saw.

The first calibration was badly wrong in a way that only showed up when measured
this way: every setting was lethal, the default lost someone in **100%** of wards,
and even the quietest setting on the slider lost one in nearly two thirds. It had
conflated "a case that can kill" with "a case that usually does".

**The acuity mix is not shown.** The list size is a choice; what is on the list
is not. Telling the player that three of their eight can kill them turns the first
hour into arithmetic instead of triage.

**Acuity does not scale with the list.** `composition(size)` grows the critical
and ward tiers sub-linearly, so covering forty is not five times as many people
dying — it is the same handful of real problems buried in five times the noise.
On a long list a proportion of the benign patients never page at all, because a
board where everyone calls teaches the player to work a queue rather than to
triage a list.

**Some patients just exist.** Most of a real cross-cover list is people whose
problem has no mechanism to turn between sign-out and morning: the creatinine
that drifted up today, the steroid taper, the dizziness after a stroke. Those
archetypes carry a `declareChance` — the probability the illness script runs at
all tonight, as distinct from `weight`, which decides how often the case appears
on the board. When it does not run, the patient still has a chart worth reading,
a medication list worth checking, and a `quietScript`: the nurse asks when the
tacrolimus is due, or says the urine output has picked up, and that is the whole
of it. Reading a chart and deciding that nothing needs doing is the commonest
correct action of the night, and the debrief does not score a patient on the
management of a problem that never happened.

---

## Development

```bash
npm run dev      # dev server
npm test         # 434 unit tests (Vitest)
npm run lint
npm run build    # production build → dist/
```

Deployed via Cloudflare Pages — every push to `main` triggers a rebuild.

---

## Status

A research and education prototype. The physiology is modeled at the level of
detail appropriate for teaching hemodynamic reasoning to students and residents.
It is not a validated clinical decision support tool, and the drug kinetics in
particular are deliberately simplified.
