import { catalogKey, loadCatalog } from '@rampart/catalog';
import { scoreFloor, scoreMax, type ObjectiveStatus } from '@rampart/rules';
import { REGULATION } from '@rampart/rules/poam';
import { useState } from 'react';
import { Alert } from './Alert';
import { AnswerBlock } from './AnswerBlock';
import { Button } from './Button';
import { Checkbox } from './Checkbox';
import { ChoiceList, type Choice } from './ChoiceList';
import { DimensionRuler } from './DimensionRuler';
import { FeatureControlFrame } from './FeatureControlFrame';
import { BODY_TEXT_PAIRS, contrastRatio, LARGE_TEXT_PAIRS, type TextPair } from './contrast';
import { FileField } from './FileField';
import { GaugeGrid, GaugeTile, type GaugeState } from './GaugeTile';
import { GraduatedBar } from './GraduatedBar';
import { InspectionStamp, type ScanStampKind, type StampVerdict } from './InspectionStamp';
import { InspectionStrip } from './InspectionStrip';
import { ITDetails } from './ITDetails';
import { RadioGroup, type RadioOption } from './RadioGroup';
import { SectionLabel } from './SectionLabel';
import { Select } from './Select';
import { StatusChip } from './StatusChip';
import { StepsList } from './StepsList';
import styles from './Specimen.module.css';
import { TextArea } from './TextArea';
import { TextField } from './TextField';
import type { UploadTrackerState } from './UploadTracker';
import { COLORS, colorVar, FONT_FAMILIES, TEXT_SIZES_PX, type ColorToken } from './tokens';
import { WizardFrame } from './WizardFrame';

const STATUSES: readonly ObjectiveStatus[] = ['met', 'not_met', 'na', 'not_assessed'];
const BARS = [
  { value: 0, label: '0' },
  { value: 35, label: '35' },
  { value: 72, label: '72' },
  { value: 100, label: '100' },
  { value: 150, label: '150 (clamped)' },
  { value: Number.NaN, label: 'NaN (shown as 0)' },
];

const STATUS_OPTIONS: readonly RadioOption<ObjectiveStatus>[] = [
  { value: 'met', label: 'Met', status: 'met' },
  { value: 'not_met', label: 'Not Met', status: 'not_met' },
  { value: 'na', label: 'N/A', status: 'na' },
  { value: 'not_assessed', label: 'Not Assessed', status: 'not_assessed' },
];
const TYPE_OPTIONS: readonly RadioOption[] = [
  { value: 'self', label: 'Self-assessment' },
  { value: 'c3pao', label: 'C3PAO certification' },
];

// The ruler's scale comes from the catalog's scoring and the Conditional line from REGULATION.
const catalog = loadCatalog();
const SCALE = {
  floor: scoreFloor(catalog),
  max: scoreMax(catalog),
  threshold: REGULATION.conditionalMinScore.value,
};
const READINGS: readonly {
  title: string;
  value: number | null;
  verdict: StampVerdict;
  detail: string;
}[] = [
  { title: 'HOLD at 72', value: 72, verdict: 'hold', detail: '2 BLOCKERS' },
  { title: 'ACCEPT at 107', value: 107, verdict: 'accept', detail: 'CONDITIONAL' },
  { title: 'Incomplete (no SSP)', value: null, verdict: 'hold', detail: '1 BLOCKER' },
];
/** The scan form of the same stamp, as uploads and file versions show it. */
const SCANS: readonly ScanStampKind[] = ['clean', 'not_checked', 'threat', 'blocked'];
const STRIP = [
  { label: 'IR', value: 'IR-3F9A0C21' },
  { label: 'Part', value: 'Engineering enclave' },
  { label: 'Spec', value: catalogKey(catalog) },
  {
    label: 'Characteristics',
    value: String(catalog.requirements.flatMap((r) => r.objectives).length),
  },
  { label: 'Inspector', value: 'Ada Lovelace' },
  { label: 'Date', value: '2026-11-24' },
];

function Inspection() {
  return (
    <div className={styles.stack}>
      {READINGS.map((reading) => (
        // Stretch past the stack's start alignment, so the ruler gets the full width.
        <div
          key={reading.title}
          className={[styles.sheet, styles.stack].filter(Boolean).join(' ')}
          style={{ justifySelf: 'stretch' }}
        >
          <p className={styles.meta}>{reading.title}</p>
          <DimensionRuler value={reading.value} {...SCALE} />
          <div className={styles.row}>
            <FeatureControlFrame measured={reading.value} lsl={SCALE.threshold} usl={SCALE.max} />
            <InspectionStamp verdict={reading.verdict} detail={reading.detail} />
          </div>
        </div>
      ))}
      <p className={styles.meta}>The same stamp for a file&apos;s virus check</p>
      <div className={styles.row}>
        {SCANS.map((scan) => (
          <InspectionStamp key={scan} scan={scan} />
        ))}
      </div>
      <InspectionStrip entries={STRIP} />
    </div>
  );
}

// ---- Look B · Gauge panel -------------------------------------------------------------------

const TODAY_CHECKS: readonly { state: GaugeState; line: string }[] = [
  { state: 'go', line: 'Rampart is running' },
  { state: 'nogo', line: 'Other computers can reach Rampart' },
  { state: 'na', line: "Disk is encrypted: couldn't check" },
];
const DRAFT_CHECKS: readonly { state: GaugeState; line: string }[] = [
  { state: 'go', line: 'Rampart is running' },
  { state: 'nogo', line: 'Last good backup: 3 days ago' },
  { state: 'go', line: 'Backup test passed Sunday' },
  { state: 'go', line: 'Disk is encrypted' },
  { state: 'go', line: 'Recovery Sheet checked in March' },
  { state: 'na', line: 'Updates: checked by hand' },
];
const NETWORK_STEPS = [
  'Open Start, then Settings.',
  'Choose Network & internet, then the network you are on.',
  'Under Network profile type, choose Private network.',
  'Come back here and press "I did it. Check again".',
];
const HELPER_CHOICES: readonly Choice<'someone' | 'nobody'>[] = [
  {
    value: 'someone',
    label: 'Someone helps us',
    description: 'A person or company you call when a computer stops working.',
    recommended: true,
  },
  { value: 'nobody', label: 'No one yet', description: 'You can add someone later.' },
];
const COMPUTER_CHOICES: readonly Choice[] = [
  { value: 'windows', label: 'Windows', recommended: true },
  { value: 'mac', label: 'Mac' },
  { value: 'iphone', label: 'iPhone or iPad' },
  { value: 'android', label: 'Android' },
  { value: 'only-this', label: 'Only this computer' },
];

function LiveAnswer() {
  const [busy, setBusy] = useState(false);
  return (
    <AnswerBlock
      kind="todo"
      title="Make this network private"
      text="Other computers in the shop can't reach Rampart until this network is marked private."
      action={{
        label: busy ? 'Checking…' : 'I did it. Check again',
        disabled: busy,
        onClick: () => {
          setBusy(true);
          window.setTimeout(() => {
            setBusy(false);
          }, 1500);
        },
      }}
    />
  );
}

function LiveHelperStep() {
  const [value, setValue] = useState<'someone' | 'nobody' | undefined>('someone');
  const [sent, setSent] = useState('nothing yet');
  return (
    <WizardFrame
      progress={{ step: 3, of: 4 }}
      title="Does someone help you with your computers?"
      headingLevel={2}
      primary={{ label: 'Next' }}
      onSubmit={() => {
        setSent(value ?? 'none');
      }}
    >
      <ChoiceList
        legend="Does someone help you with your computers?"
        legendHidden
        choices={HELPER_CHOICES}
        value={value}
        onChange={setValue}
      />
      <p className={styles.meta}>onSubmit: {sent}</p>
    </WizardFrame>
  );
}

function LiveTrustStep() {
  const [value, setValue] = useState<string | undefined>(undefined);
  return (
    <WizardFrame
      title="Which other computers will use Rampart?"
      headingLevel={2}
      primary={{ label: 'Finish', tone: 'finish' }}
      onSubmit={() => undefined}
    >
      <ChoiceList
        legend="Which other computers will use Rampart?"
        legendHidden
        choices={COMPUTER_CHOICES}
        value={value}
        onChange={setValue}
      />
    </WizardFrame>
  );
}

function GaugePanel() {
  return (
    <div className={styles.stack}>
      <p className={styles.meta}>Answer · 1 thing to do (press it: busy, still one button)</p>
      <LiveAnswer />
      <p className={styles.meta}>Answer · all OK</p>
      <AnswerBlock
        kind="ok"
        title="Rampart is looking after your data"
        text="Nothing to do today."
      />
      <p className={styles.meta}>Gauge tiles · the three checks today</p>
      <GaugeGrid label="Checks today">
        {TODAY_CHECKS.map((check) => (
          <GaugeTile key={check.line} state={check.state} line={check.line} />
        ))}
      </GaugeGrid>
      <p className={styles.meta}>Gauge tiles · a warning and a button inside a tile</p>
      <GaugeGrid label="Checks with more">
        <GaugeTile state="go" line="Uploads are checked by your antivirus">
          <p className={styles.meta}>Set it to send no sample files automatically.</p>
        </GaugeTile>
        <GaugeTile state="go" line="Stored files were re-checked">
          <Button>Check all files now</Button>
        </GaugeTile>
        <GaugeTile state="na" line="Couldn't check the disk" />
      </GaugeGrid>
      <p className={styles.meta}>Gauge tiles · draft B&apos;s six</p>
      <GaugeGrid label="Draft checks">
        {DRAFT_CHECKS.map((check) => (
          <GaugeTile key={check.line} state={check.state} line={check.line} />
        ))}
      </GaugeGrid>
      <p className={styles.meta}>Show me how · numbered steps</p>
      <StepsList label="How to make this network private" steps={NETWORK_STEPS} />
      <ITDetails>
        <ul>
          <li>Version 1.0.0 · installed</li>
          <li>HTTPS port 443 · app port 41080 · Postgres port 41180</li>
          <li>Names SHOP-PC, shop-pc.local, 192.168.1.20</li>
          <li>Data folder C:\ProgramData\Rampart</li>
        </ul>
      </ITDetails>
      <p className={styles.meta}>Wizard · step 3 of 4, one question, one primary button</p>
      <LiveHelperStep />
      <p className={styles.meta}>Wizard · a step outside the wizard: no counter, blue Finish</p>
      <LiveTrustStep />
      <p className={styles.meta}>Choices · locked, and a busy primary</p>
      <WizardFrame
        progress={{ step: 4, of: 4 }}
        title="Saving your answer"
        headingLevel={2}
        primary={{ label: 'Saving…', tone: 'finish', disabled: true }}
        onSubmit={() => undefined}
      >
        <ChoiceList
          legend="Who helps you?"
          choices={HELPER_CHOICES}
          value="someone"
          onChange={() => undefined}
          disabled
        />
      </WizardFrame>
    </div>
  );
}

const TEXT_CLASS: Record<keyof typeof TEXT_SIZES_PX, string | undefined> = {
  'display-1': styles.display1,
  'display-2': styles.display2,
  'display-3': styles.display3,
  answer: styles.answer,
  'answer-lg': styles.answerLg,
  'body-lg': styles.bodyLg,
  body: styles.body,
  label: styles.labelText,
  mono: styles.mono,
};

function pairRows(pairs: readonly TextPair[], sampleClass?: string) {
  return pairs.map((pair) => (
    <tr key={`${pair.fg}-${pair.bg}`}>
      <td>
        <span
          className={[styles.pairSample, sampleClass].filter(Boolean).join(' ')}
          style={{ color: colorVar(pair.fg), background: colorVar(pair.bg) }}
        >
          {pair.fg} on {pair.bg}
        </span>
      </td>
      <td className={styles.num}>{contrastRatio(COLORS[pair.fg], COLORS[pair.bg]).toFixed(2)}</td>
    </tr>
  ));
}

function StatusRadio({
  legend,
  initial,
  disabled,
}: {
  legend: string;
  initial?: ObjectiveStatus;
  disabled?: boolean;
}) {
  const [value, setValue] = useState(initial);
  return (
    <RadioGroup
      legend={legend}
      options={STATUS_OPTIONS}
      value={value}
      onChange={setValue}
      disabled={disabled}
    />
  );
}

function TypeRadio() {
  const [value, setValue] = useState('self');
  return (
    <RadioGroup legend="Assessment type" options={TYPE_OPTIONS} value={value} onChange={setValue} />
  );
}

/** The upload tracker in each of its states, under a FileField. */
const TRACKERS: readonly (readonly [string, UploadTrackerState])[] = [
  ['Uploading', { kind: 'sending' }],
  ['Saved, checked', { kind: 'saved', antivirus: 'Norton Antivirus' }],
  ['Saved, not checked', { kind: 'not_checked' }],
  ['Refused, threat', { kind: 'threat', fileName: 'invoice.pdf' }],
  ['Refused, not checked', { kind: 'unchecked_refused' }],
  ['Saved, blocked', { kind: 'blocked' }],
];

/** A FileField that shows what onFileChange last received, with a Reset that bumps `reset`. */
function LiveFileField() {
  const [last, setLast] = useState('nothing yet');
  const [reset, setReset] = useState(0);
  return (
    <div className={styles.stack}>
      <FileField
        label="Evidence file"
        accept=".pdf,.docx,.png,.txt"
        reset={reset}
        onFileChange={(file) => {
          setLast(file ? `${file.name} (${String(file.size)} bytes)` : 'null');
        }}
      />
      <p className={styles.meta}>onFileChange: {last}</p>
      <Button
        onClick={() => {
          setReset((n) => n + 1);
          setLast('reset');
        }}
      >
        Reset
      </Button>
    </div>
  );
}

function FileControls() {
  return (
    <div className={styles.stack}>
      <div className={styles.stack}>
        <Checkbox label="Contains CUI" />
        <Checkbox label="Contains CUI" defaultChecked />
        <Checkbox
          label="Contains CUI"
          description="Files are refused; store a reference to where it lives instead."
        />
        <Checkbox label="Locked, unchecked" disabled />
        <Checkbox label="Locked, checked" defaultChecked disabled />
      </div>
      <div className={styles.fields}>
        <LiveFileField />
        <FileField label="Policy file" accept=".pdf,.docx" onFileChange={() => undefined} />
        <FileField
          label="Policy file"
          error="report.exe isn't an allowed file type."
          onFileChange={() => undefined}
        />
        <FileField label="Locked file" disabled onFileChange={() => undefined} />
      </div>
      <div className={styles.fields}>
        {TRACKERS.map(([label, tracker]) => (
          <FileField key={label} label={label} tracker={tracker} onFileChange={() => undefined} />
        ))}
      </div>
    </div>
  );
}

function FormControls() {
  return (
    <div className={styles.stack}>
      <div className={styles.fields}>
        <TextArea label="Note" placeholder="What you checked, and where." />
        <TextArea
          label="Implementation statement"
          maxLength={120}
          defaultValue="MFA is enforced for all privileged accounts through the IdP."
        />
        <TextArea
          label="Note at its limit"
          maxLength={24}
          defaultValue="Exactly at the limit now"
        />
        <TextArea
          label="Implementation statement"
          maxLength={120}
          defaultValue=""
          error="Enter an implementation statement."
        />
        <TextArea label="Locked note" defaultValue="Read-only while exported." disabled />
      </div>
      <div className={styles.fields}>
        <Select label="Owner" defaultValue="ada">
          <option value="">Unassigned</option>
          <option value="ada">Ada Lovelace</option>
          <option value="grace">Grace Hopper (inactive)</option>
        </Select>
        <Select label="Assessment type" defaultValue="c3pao">
          <option value="self">Self-assessment</option>
          <option value="c3pao">C3PAO certification, with a long label to show truncation</option>
        </Select>
        <Select label="Level" defaultValue="" error="Choose a level for 3.13.11.">
          <option value="">Not set (worst case)</option>
          <option value="none">Not implemented</option>
        </Select>
        <Select label="Family" defaultValue="AC" disabled>
          <option value="AC">AC · Access Control</option>
        </Select>
      </div>
      <div className={styles.stack}>
        <StatusRadio legend="AC.L2-3.1.1[a] · none selected" />
        <StatusRadio legend="AC.L2-3.1.1[b] · Met" initial="met" />
        <StatusRadio legend="AC.L2-3.1.2[a] · Not Met" initial="not_met" />
        <StatusRadio legend="AC.L2-3.1.3[a] · disabled" initial="na" disabled />
        <TypeRadio />
      </div>
      <FileControls />
      <div className={styles.fields}>
        <Alert tone="error" title="Conditional status not possible">
          Score 72 is below 88.
        </Alert>
        <Alert tone="info" title="SSP exported">
          <span className={styles.mono}>Rampart-SSP-2026-11-23.docx</span>
        </Alert>
        <Alert tone="info">What-if — not saved</Alert>
      </div>
    </div>
  );
}

function Controls() {
  return (
    <div className={styles.stack}>
      <div className={styles.row}>
        <Button variant="primary">Start assessment</Button>
        <Button>Export SSP</Button>
        <Button variant="primary" disabled>
          Disabled primary
        </Button>
        <Button disabled>Disabled</Button>
      </div>
      <div className={styles.fields}>
        <TextField label="System name" placeholder="e.g. Engineering enclave" />
        <TextField label="Owner" defaultValue="Ada Lovelace" />
        <TextField
          label="Asset count"
          defaultValue="-3"
          error="Enter a whole number of 0 or more."
        />
        <TextField label="Organization ID" defaultValue="ORG-0001" disabled />
      </div>
      <FormControls />
      <div className={styles.row}>
        {STATUSES.map((status) => (
          <StatusChip key={status} status={status} />
        ))}
      </div>
      <div className={styles.bars}>
        {BARS.map((bar) => (
          <div key={bar.label} className={styles.barRow}>
            <span className={styles.mono}>{bar.label}</span>
            <GraduatedBar value={bar.value} label={`Bar at ${bar.label}`} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Dev-only specimen of every look token and control state, served at /look.html. */
export function Specimen() {
  return (
    <main className={styles.page}>
      <header className={styles.head}>
        <h1 className={styles.display2}>Look specimen</h1>
        <p className={styles.muted}>C · Inspection. Dev only, not in the build.</p>
      </header>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={1}>Palette</SectionLabel>
        </h2>
        <div className={styles.swatches}>
          {(Object.keys(COLORS) as ColorToken[]).map((token) => (
            <figure key={token} className={styles.swatch}>
              <div className={styles.chipColour} style={{ background: colorVar(token) }} />
              <figcaption className={styles.mono}>
                --rp-{token}
                <span className={styles.muted}>{COLORS[token]}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={2}>Type scale</SectionLabel>
        </h2>
        <div className={styles.types}>
          {(Object.keys(TEXT_SIZES_PX) as (keyof typeof TEXT_SIZES_PX)[]).map((token) => (
            <div key={token} className={styles.typeRow}>
              <span className={TEXT_CLASS[token]}>
                {token.startsWith('display')
                  ? 'SPRS 72'
                  : token.startsWith('answer')
                    ? 'Plug in the backup drive'
                    : 'Readiness, measured like a part.'}
              </span>
              <span className={styles.meta}>
                --rp-text-{token} · {TEXT_SIZES_PX[token]} px
              </span>
            </div>
          ))}
          <p className={styles.meta}>Display: {FONT_FAMILIES.display}</p>
          <p className={styles.meta}>Body: {FONT_FAMILIES.body}</p>
          <p className={styles.meta}>Mono: {FONT_FAMILIES.mono}</p>
        </div>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={3}>Controls on Vellum</SectionLabel>
        </h2>
        <Controls />
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={4}>Controls on Sheet</SectionLabel>
        </h2>
        <div className={styles.sheet}>
          <Controls />
        </div>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={5}>Section labels</SectionLabel>
        </h2>
        <div className={styles.stack}>
          <SectionLabel number={1}>SPRS score</SectionLabel>
          <SectionLabel number={2}>Conditional check</SectionLabel>
          <SectionLabel number={12}>Needs attention</SectionLabel>
        </div>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={6}>Text pairs</SectionLabel>
        </h2>
        <p className={styles.meta}>Body size, 4.5:1 or better</p>
        <table className={styles.pairs} aria-label="Body text pairs">
          <tbody>{pairRows(BODY_TEXT_PAIRS)}</tbody>
        </table>
        <p className={styles.meta}>Large text only (24 px+), 3:1 or better</p>
        <table className={styles.pairs} aria-label="Large text pairs">
          <tbody>{pairRows(LARGE_TEXT_PAIRS, styles.display3)}</tbody>
        </table>
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={7}>Inspection</SectionLabel>
        </h2>
        <Inspection />
      </section>

      <section className={styles.section}>
        <h2 className={styles.sectionHead}>
          <SectionLabel number={8}>Gauge panel</SectionLabel>
        </h2>
        <GaugePanel />
      </section>
    </main>
  );
}
