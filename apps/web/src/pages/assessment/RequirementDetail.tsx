import {
  AI_DRAFTS_URL,
  AI_SETTING_URL,
  NIST_STATUS_LABELS,
  aiDraftListResponseSchema,
  aiDraftResponseSchema,
  aiSettingResponseSchema,
  nistImplementationStatus,
  type RequirementState,
} from '@rampart/api/contract';
import { getHelp, isOftenFailed, loadHelp, type Requirement } from '@rampart/catalog';
import type { ImplementationLevel, ObjectiveStatus, RequirementOutcome } from '@rampart/rules';
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Link, NavigationType, useNavigationType } from 'react-router';
import { ApiError, apiSend } from '../../api/client';
import { Button, InspectionStamp, Select, TextArea } from '../../look';
import { InlineMessage } from '../../look/InlineMessage';
import { Morph, morphName } from '../../look/Morph';
import { useInstantSave } from '../../look/instant';
import { useInlineMessage } from '../../look/messages';
import { SaveMark } from '../../look/SaveMark';
import { useLoad } from '../ssp/kit';
import { plainFailure } from '../ssp/tabs';
import { ObjectiveRow } from './ObjectiveRow';
import { PlainWords } from './PlainWords';
import styles from './assessment.module.css';
import { problemOf } from './useAssessment';

/** Only these two have partial credit, so only these get a level control. */
function partialCredit(requirement: Requirement) {
  return requirement.scoring.kind === 'points' ? requirement.scoring.partialCredit : null;
}

function pointsLabel(requirement: Requirement): string {
  if (requirement.scoring.kind === 'prerequisite') return 'Prerequisite — no points';
  const { points } = requirement.scoring;
  return points === 1 ? '1 point' : `${String(points)} points`;
}

export interface OwnerChoice {
  id: string;
  displayName: string;
  active: boolean;
}

export interface RequirementDetailProps {
  requirement: Requirement;
  state: RequirementState | null;
  /** Active users, for the owner Select. */
  users: readonly OwnerChoice[];
  /** What-if mode: status and level go to the what-if; everything else is off. */
  whatIf: boolean;
  /** The stored status of an objective. */
  statusOf: (objectiveId: string) => ObjectiveStatus;
  /** An objective's what-if status, only while what-if is on. */
  whatIfStatusOf: (objectiveId: string) => ObjectiveStatus;
  noteOf: (objectiveId: string) => string | null;
  isNoteSaving: (objectiveId: string) => boolean;
  /** The level as the what-if has it, only while what-if is on. */
  whatIfLevel: ImplementationLevel | null;
  /** The saved outcome (never the what-if's); null when there is none. */
  outcome: Pick<RequirementOutcome, 'status' | 'allNa'> | null;
  /** True while a text or owner save for this requirement is out. */
  patching: boolean;
  backTo: string;
  /** Instant saves: they resolve with the stored value, or reject when nothing was saved. */
  sendStatus: (
    objectiveId: string,
    status: ObjectiveStatus,
    note: string | null,
  ) => Promise<ObjectiveStatus>;
  sendLevel: (
    requirementId: string,
    level: ImplementationLevel | null,
  ) => Promise<ImplementationLevel | null>;
  /** What the controls on screen show, for the score. */
  onShownStatus: (objectiveId: string, status: ObjectiveStatus | undefined) => void;
  onShownLevel: (requirementId: string, level: ImplementationLevel | null | undefined) => void;
  /** What-if changes: nothing is saved. */
  onWhatIfStatus: (objectiveId: string, status: ObjectiveStatus) => void;
  onWhatIfLevel: (level: ImplementationLevel | null) => void;
  /** Saves that wait for the server; each rejects when nothing was saved. */
  onSaveNote: (objectiveId: string, note: string | null) => Promise<void>;
  onStatement: (statement: string | null) => Promise<void>;
  onOwner: (ownerId: string | null) => Promise<void>;
  onPlanned: (text: string | null) => Promise<void>;
  onNaRationale: (text: string | null) => Promise<void>;
}

/** What a text, note or owner save that failed says by the detail and in Recent. */
export function notSavedText(error: unknown): string {
  const problem = problemOf(error);
  const id = problem.requestId === undefined ? '' : ` (Request ID: ${problem.requestId})`;
  return `That change was not saved. ${problem.message}${id}`;
}

const PLANNED_HINT = 'What will be done, and when. The SSP prints it for Not Met requirements.';
const NA_HINT = "Why the objectives marked N/A don't apply.";

/** The plain sentence for a draft that could not be queued. */
function queueFailure(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === 'ai_off') return 'AI drafts are off. Turn them on in Settings first.';
    if (error.code === 'ai_nothing_to_say') {
      return 'There is nothing to draft from yet: mark an objective Met first.';
    }
  }
  return "Couldn't start the draft. Try again.";
}

/** With AI drafts on: this requirement's draft, waiting for review or on its way, or a way to ask. */
function AiDraftLineOn({ requirementId }: { requirementId: string }) {
  const url = `${AI_DRAFTS_URL}?requirement=${encodeURIComponent(requirementId)}`;
  const list = useLoad(url, aiDraftListResponseSchema);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  if (list.data === null) return null;
  const drafts = list.data.drafts;
  const waiting = drafts.some((d) => d.state === 'drafted');
  const onItsWay = drafts.some((d) => d.state === 'queued' || d.state === 'running');
  const lastFailed = drafts.findLast((d) => d.state === 'failed');

  async function draftThisOne() {
    setBusy(true);
    setFailure(null);
    try {
      const answer = await apiSend(
        'POST',
        `${AI_DRAFTS_URL}/requirements/${encodeURIComponent(requirementId)}`,
        undefined,
        aiDraftResponseSchema,
      );
      list.replace({ drafts: [answer.draft] });
    } catch (error) {
      if (error instanceof ApiError && error.code === 'ai_draft_waiting') await list.reload();
      else setFailure(queueFailure(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.block} aria-live="polite">
      {waiting ? (
        <p>
          <Link to="/ssp?tab=ai-drafts">AI draft waiting</Link>
        </p>
      ) : onItsWay ? (
        <p>A draft is on its way.</p>
      ) : (
        <>
          {lastFailed?.failure != null && (
            <p className={styles.hint}>
              The last draft didn't work. {plainFailure(lastFailed.failure).text}
            </p>
          )}
          <div>
            <Button
              disabled={busy}
              onClick={() => {
                void draftThisOne();
              }}
            >
              Draft this one
            </Button>
          </div>
        </>
      )}
      {failure !== null && <p role="alert">{failure}</p>}
    </div>
  );
}

/** The detail's AI draft line, only while AI drafts are on. A failed or unanswered read is off. */
function AiDraftLine({ requirementId }: { requirementId: string }) {
  const setting = useLoad(AI_SETTING_URL, aiSettingResponseSchema);
  if (setting.data?.on !== true) return null;
  return <AiDraftLineOn requirementId={requirementId} />;
}

/** A text field that saves on its own button; drafts follow the stored value. */
function SavedText(props: {
  label: string;
  saveLabel: string;
  hint: string;
  hintId: string;
  maxLength: number;
  stored: string;
  disabled: boolean;
  onSave: (text: string | null) => void;
}) {
  const { stored } = props;
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setDraft(stored);
  }
  return (
    <div className={styles.block}>
      <TextArea
        label={props.label}
        value={draft}
        maxLength={props.maxLength}
        rows={5}
        disabled={props.disabled}
        aria-describedby={props.hintId}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
      />
      <p id={props.hintId} className={styles.hint}>
        {props.hint}
      </p>
      <div>
        <Button
          disabled={props.disabled || draft.trim() === stored.trim()}
          onClick={() => {
            props.onSave(draft.trim() === '' ? null : draft);
          }}
        >
          {props.saveLabel}
        </Button>
      </div>
    </div>
  );
}

/** True when the element is laid out (not `display: none`, nor inside a hidden parent). */
export function isDisplayed(element: Element | null): boolean {
  return element !== null && element.getClientRects().length > 0;
}

/** True when the element has a box and no part of it is inside the window. */
export function isOutOfView(element: Element): boolean {
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return false;
  return rect.bottom <= 0 || rect.top >= window.innerHeight;
}

/**
 * One requirement: facts, objectives, implementation statement, level and owner. Statuses and
 * the level save the moment they change; text, notes and the owner wait for the server, and a
 * failure of theirs is said by the detail.
 */
export function RequirementDetail(props: RequirementDetailProps) {
  const { requirement, state, users, whatIf, patching, outcome, sendLevel, onShownLevel } = props;
  const hintBase = useId();
  const credit = partialCredit(requirement);
  const where = `Assessment · ${requirement.id}`;
  const inline = useInlineMessage(where);

  /** Runs a save that waits: clears the last message, and says a failure by the detail. */
  async function saveAndSay(save: Promise<void>) {
    inline.clear();
    try {
      await save;
    } catch (error) {
      inline.show('problem', notSavedText(error));
    }
  }

  const id = requirement.id;
  const oftenFailed = isOftenFailed(id);
  const help = getHelp(id);
  // A row chosen low in the list was reached by scrolling the page, so the title can sit far
  // above the screen: at phone width the detail takes the list's place, and at desktop width the
  // detail starts at the top of its column. Bring the detail's top to the top of the screen in the
  // commit that shows it, before the browser's new snapshot, so the row's morph pairs with the
  // title (a view transition pairs only ends that are in view): the Back link where it shows
  // (phone width), else the detail itself. A Back or Forward (POP) leaves the scroll to the
  // shell's restore.
  const sectionRef = useRef<HTMLElement>(null);
  const backRef = useRef<HTMLAnchorElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const navigationType = useNavigationType();
  useLayoutEffect(() => {
    const section = sectionRef.current;
    const back = backRef.current;
    const title = titleRef.current;
    if (navigationType === NavigationType.Pop) return;
    if (section === null || title === null) return;
    if (title.getBoundingClientRect().top >= 0) return;
    (back !== null && isDisplayed(back) ? back : section).scrollIntoView({ block: 'start' });
    // Only a change of requirement moves the page; the navigation type is read with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const sendThisLevel = useCallback(
    (next: ImplementationLevel | null) => sendLevel(id, next),
    [sendLevel, id],
  );
  const level = useInstantSave(state?.implementationLevel ?? null, sendThisLevel, where);
  const levelSaving = level.state === 'saving';
  // The score counts what the control shows, in the same frame. Only a requirement with partial
  // credit has a level to count.
  const counted = credit !== null;
  useLayoutEffect(() => {
    if (counted) onShownLevel(id, level.value);
  }, [counted, onShownLevel, id, level.value]);
  useLayoutEffect(
    () => () => {
      onShownLevel(id, undefined);
    },
    [onShownLevel, id],
  );
  // Text and the owner wait while the level is out, so no answer overwrites a newer one.
  const waiting = whatIf || patching || levelSaving;
  const stored = state?.implementationStatement ?? '';
  const [draft, setDraft] = useState(stored);
  const [seen, setSeen] = useState(stored);
  if (seen !== stored) {
    setSeen(stored);
    setDraft(stored);
  }

  const owner = state?.owner ?? null;
  const choices: OwnerChoice[] = users.filter((u) => u.active);
  const ownerMissing = owner !== null && !choices.some((u) => u.id === owner.id);
  const ownerChoices = ownerMissing ? [owner, ...choices] : choices;

  return (
    <section ref={sectionRef} aria-label="Requirement detail" className={styles.detail}>
      <Link ref={backRef} to={props.backTo} className={styles.back}>
        Back to requirements
      </Link>
      {/* Shares its name with the requirement's row ID, which carries none while this shows. */}
      <div className={styles.titleRow}>
        <Morph name={morphName('req', requirement.id)}>
          <h2 ref={titleRef} className={styles.detailTitle}>
            {requirement.id}
          </h2>
        </Morph>
        {oftenFailed && <InspectionStamp mark="often_failed" />}
      </div>
      {oftenFailed && <p className={styles.oftenFailedSource}>{loadHelp().oftenFailed.source}</p>}
      <p className={styles.facts}>
        <span className={styles.code}>NIST {requirement.nistId}</span>
        <span>{requirement.type === 'basic' ? 'Basic' : 'Derived'}</span>
        <span>{pointsLabel(requirement)}</span>
        {credit && <span>{credit.label}</span>}
      </p>
      <p>{requirement.text}</p>

      {help !== undefined && <PlainWords help={help} />}

      <InlineMessage message={inline.message} />

      <ul className={styles.objectives} aria-label="Objectives">
        {requirement.objectives.map((objective) => (
          <ObjectiveRow
            key={objective.id}
            objective={objective}
            status={props.statusOf(objective.id)}
            whatIfStatus={whatIf ? props.whatIfStatusOf(objective.id) : null}
            note={props.noteOf(objective.id)}
            noteSaving={props.isNoteSaving(objective.id)}
            send={props.sendStatus}
            onShown={props.onShownStatus}
            onWhatIf={(status) => {
              props.onWhatIfStatus(objective.id, status);
            }}
            onSaveNote={(note) => {
              void saveAndSay(props.onSaveNote(objective.id, note));
            }}
          />
        ))}
      </ul>

      <div className={styles.block}>
        <TextArea
          label="Implementation statement"
          value={draft}
          maxLength={20000}
          rows={6}
          disabled={waiting}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
        />
        <div>
          <Button
            disabled={waiting || draft.trim() === stored.trim()}
            onClick={() => {
              void saveAndSay(props.onStatement(draft.trim() === '' ? null : draft));
            }}
          >
            Save statement
          </Button>
        </div>
      </div>

      <AiDraftLine requirementId={requirement.id} />

      <p className={styles.sspStatus}>
        SSP status:{' '}
        {outcome === null
          ? NIST_STATUS_LABELS.not_assessed
          : NIST_STATUS_LABELS[nistImplementationStatus(outcome)]}
      </p>

      <SavedText
        label="Planned implementation"
        saveLabel="Save planned implementation"
        hint={PLANNED_HINT}
        hintId={`${hintBase}-planned`}
        maxLength={20000}
        stored={state?.plannedImplementation ?? ''}
        disabled={waiting}
        onSave={(text) => {
          void saveAndSay(props.onPlanned(text));
        }}
      />

      <SavedText
        label="N/A rationale"
        saveLabel="Save N/A rationale"
        hint={NA_HINT}
        hintId={`${hintBase}-na`}
        maxLength={4000}
        stored={state?.naRationale ?? ''}
        disabled={waiting}
        onSave={(text) => {
          void saveAndSay(props.onNaRationale(text));
        }}
      />

      {credit && (
        <div className={styles.instant} data-instant="">
          <Select
            label="Implementation level"
            value={(whatIf ? props.whatIfLevel : level.value) ?? ''}
            disabled={patching}
            onChange={(event) => {
              const value = event.target.value;
              const next = value === '' ? null : (value as ImplementationLevel);
              if (whatIf) props.onWhatIfLevel(next);
              else level.change(next);
            }}
          >
            <option value="">Not set (worst case)</option>
            <option value="none">Not implemented</option>
            <option value="partial">{credit.label}</option>
          </Select>
          {!whatIf && <SaveMark state={level.state} problem={level.problem} />}
        </div>
      )}

      <Select
        label="Owner"
        value={owner?.id ?? ''}
        disabled={waiting}
        onChange={(event) => {
          void saveAndSay(props.onOwner(event.target.value === '' ? null : event.target.value));
        }}
      >
        <option value="">Unassigned</option>
        {ownerChoices.map((u) => (
          <option key={u.id} value={u.id}>
            {u.active ? u.displayName : `${u.displayName} (inactive)`}
          </option>
        ))}
      </Select>
    </section>
  );
}
