import {
  AI_CHECK_LABELS,
  AI_DRAFTS_URL,
  AI_FALLBACK_MODEL,
  AI_SETTING_URL,
  aiDraftListResponseSchema,
  aiDraftMissingResponseSchema,
  aiDraftResponseSchema,
  aiDraftRunNowResponseSchema,
  aiSettingResponseSchema,
  type AiDraft,
  type AiSettingResponse,
} from '@rampart/api/contract';
import { useId, useState } from 'react';
import { ApiError, apiSend } from '../../../api/client';
import { Alert, Button, ITDetails, TextArea } from '../../../look';
import { LoadError, Section, SspTable, errorText, useLoad, type SspColumn } from '../kit';
import { plainFailure } from '../tabs';
import styles from './AiDraftsTab.module.css';
import { DraftChip } from './DraftChip';

/** 0 is "12 am", 13 is "1 pm". */
function hourLabel(hour: number): string {
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)} ${hour < 12 ? 'am' : 'pm'}`;
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? `1 ${one}` : `${String(n)} ${many}`;
}

function minutes(low: number, high: number): string {
  return low === high
    ? `about ${plural(high, 'minute', 'minutes')}`
    : `about ${String(low)} to ${String(high)} minutes`;
}

const FIRST_LINE_LIMIT = 160;

/** The first line with words on it, cut short. */
function firstLine(text: string): string {
  const line =
    text
      .split('\n')
      .find((l) => l.trim() !== '')
      ?.trim() ?? '';
  return line.length > FIRST_LINE_LIMIT ? `${line.slice(0, FIRST_LINE_LIMIT)}…` : line;
}

function when(iso: string): string {
  return new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

const CHANGED = 'This draft changed — look again.';

/** The plain sentence for a failed accept, discard or queue. */
function failureText(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.code === 'ai_draft_not_waiting') return CHANGED;
    if (error.code === 'ai_off') return 'AI drafts are off. Turn them on in Settings first.';
  }
  return errorText(error, fallback);
}

function ollamaLine(setting: AiSettingResponse): string | null {
  const { ollama } = setting;
  switch (ollama.state) {
    case 'not_checked':
      return null;
    case 'not_running':
      return "Ollama isn't running on this computer. Drafts wait until it is.";
    case 'unexpected':
      return "Something other than Ollama answered where Ollama should be. Drafts wait until that's sorted out.";
    case 'running':
      return ollama.model.present
        ? null
        : "Ollama is running, but Ollama doesn't have the model yet. Your IT helper can add it: the details are below.";
  }
}

/** What to look at: each check that failed, in plain words with its detail. */
function FailedChecks({ draft }: { draft: AiDraft }) {
  const failed = (draft.checks ?? []).filter((check) => !check.ok);
  if (failed.length === 0) return null;
  return (
    <ul className={styles.checks} aria-label="What to look at">
      {failed.map((check) => (
        <li key={check.key}>
          {check.detail === ''
            ? AI_CHECK_LABELS[check.key]
            : `${AI_CHECK_LABELS[check.key]}: ${check.detail}`}
        </li>
      ))}
    </ul>
  );
}

function FailedDraft({ draft }: { draft: AiDraft }) {
  const { text, tags } = plainFailure(draft.failure ?? '');
  return (
    <div className={styles.cell}>
      <p className={styles.line}>{text}</p>
      {tags.length > 0 && (
        <ITDetails>
          <ul>
            {tags.map((tag) => (
              <li key={tag}>Model: {tag}</li>
            ))}
            {tags.map((tag) => (
              <li key={`pull-${tag}`} className={styles.mono}>
                To add the model: ollama pull {tag}
              </li>
            ))}
            <li className={styles.mono}>
              If this PC is too slow for it: ollama pull {AI_FALLBACK_MODEL}
            </li>
          </ul>
        </ITDetails>
      )}
    </div>
  );
}

function DraftCell({ draft }: { draft: AiDraft }) {
  switch (draft.state) {
    case 'queued':
      return (
        <p className={styles.line}>
          {draft.runNow ? 'Waiting to run now' : 'Waiting for its turn'}
        </p>
      );
    case 'running':
      return <p className={styles.line}>Being drafted now</p>;
    case 'failed':
      return <FailedDraft draft={draft} />;
    default:
      return (
        <div className={styles.cell}>
          <p className={styles.line}>{firstLine(draft.text ?? '')}</p>
          <DraftChip />
          <FailedChecks draft={draft} />
        </div>
      );
  }
}

interface SheetProps {
  draft: AiDraft;
  busy: boolean;
  failure: string | null;
  onAccept: (text: string) => void;
  onDiscard: () => void;
  onClose: () => void;
}

/** One draft in full: its text to edit, what to look at, Accept and Discard. */
function DraftSheet({ draft, busy, failure, onAccept, onDiscard, onClose }: SheetProps) {
  const headingId = useId();
  const [text, setText] = useState(draft.text ?? '');
  return (
    <section className={styles.sheet} aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.sheetTitle}>
        Draft for {draft.requirementId}
      </h3>
      <DraftChip />
      <FailedChecks draft={draft} />
      {failure !== null && <Alert tone="error">{failure}</Alert>}
      <TextArea
        label="Implementation statement (edit it before you accept)"
        value={text}
        maxLength={20000}
        rows={10}
        disabled={busy}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <div className={styles.actions}>
        <Button
          variant="primary"
          disabled={busy || text.trim() === ''}
          onClick={() => {
            onAccept(text.trim());
          }}
        >
          Accept
        </Button>
        <Button disabled={busy} onClick={onDiscard}>
          Discard
        </Button>
        <Button disabled={busy} onClick={onClose}>
          Close
        </Button>
      </div>
      <ITDetails>
        <ul>
          <li>Model: {draft.model ?? 'not known'}</li>
          <li>Prompt version: {draft.promptVersion ?? 'not known'}</li>
        </ul>
      </ITDetails>
    </section>
  );
}

type Note = { tone: 'info' | 'error'; text: string };

/** The SSP tab "AI drafts": queue drafts, then read, edit and accept or discard each one. */
export function AiDraftsTab() {
  const setting = useLoad(AI_SETTING_URL, aiSettingResponseSchema);
  const list = useLoad(AI_DRAFTS_URL, aiDraftListResponseSchema);
  const [opened, setOpened] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [sheetFailure, setSheetFailure] = useState<string | null>(null);

  const drafts = list.data?.drafts ?? [];
  const open = drafts.find((d) => d.id === opened && d.state === 'drafted') ?? null;
  const waiting = drafts.some((d) => d.state === 'queued');
  const hours = setting.data?.quietHours;
  const ollama = setting.data === null ? null : ollamaLine(setting.data);

  async function run(key: string, work: () => Promise<Note | null>, fallback: string) {
    setBusy(key);
    setNote(null);
    try {
      setNote(await work());
    } catch (error) {
      setNote({ tone: 'error', text: failureText(error, fallback) });
    } finally {
      setBusy(null);
    }
  }

  async function draftMissing() {
    await run(
      'missing',
      async () => {
        const answer = await apiSend(
          'POST',
          `${AI_DRAFTS_URL}/draft-missing`,
          undefined,
          aiDraftMissingResponseSchema,
        );
        await list.reload();
        const already =
          answer.alreadyOpen > 0 ? ` ${String(answer.alreadyOpen)} already have a draft.` : '';
        if (answer.queued === 0) {
          return { tone: 'info', text: `Nothing to queue.${already}` };
        }
        return {
          tone: 'info',
          text: `Queued ${plural(answer.queued, 'requirement', 'requirements')}. Drafting takes ${minutes(answer.estimate.low, answer.estimate.high)}.${already}`,
        };
      },
      "Couldn't queue the drafts. Try again.",
    );
  }

  async function runNow() {
    await run(
      'now',
      async () => {
        const answer = await apiSend(
          'POST',
          `${AI_DRAFTS_URL}/run-now`,
          undefined,
          aiDraftRunNowResponseSchema,
        );
        await list.reload();
        return {
          tone: 'info',
          text:
            answer.queued === 0
              ? 'No drafts were waiting.'
              : `${plural(answer.queued, 'draft', 'drafts')} will run now.`,
        };
      },
      "Couldn't start the drafts. Try again.",
    );
  }

  async function decide(draft: AiDraft, how: 'accept' | 'discard', text?: string) {
    setBusy(draft.id);
    setNote(null);
    setSheetFailure(null);
    const fallback =
      how === 'accept'
        ? "Couldn't accept the draft. Try again."
        : "Couldn't discard the draft. Try again.";
    try {
      await apiSend(
        'POST',
        `${AI_DRAFTS_URL}/${draft.id}/${how}`,
        text === undefined ? undefined : { text },
        aiDraftResponseSchema,
      );
      setOpened(null);
      setNote({
        tone: 'info',
        text:
          how === 'accept'
            ? `The statement for ${draft.requirementId} is saved.`
            : `The draft for ${draft.requirementId} is discarded.`,
      });
      await list.reload();
    } catch (error) {
      const changed = error instanceof ApiError && error.code === 'ai_draft_not_waiting';
      if (changed) {
        setOpened(null);
        setNote({ tone: 'error', text: CHANGED });
        await list.reload();
      } else if (opened === draft.id) {
        setSheetFailure(failureText(error, fallback));
      } else {
        setNote({ tone: 'error', text: failureText(error, fallback) });
      }
    } finally {
      setBusy(null);
    }
  }

  const columns: SspColumn<AiDraft>[] = [
    {
      header: 'Requirement',
      cell: (d) => <span className={[styles.mono, styles.id].join(' ')}>{d.requirementId}</span>,
    },
    { header: 'Draft', cell: (d) => <DraftCell draft={d} /> },
    {
      header: 'When',
      cell: (d) => <span className={styles.mono}>{when(d.finishedAt ?? d.queuedAt)}</span>,
    },
    {
      header: 'Actions',
      cell: (d) =>
        d.state === 'drafted' ? (
          <Button
            className={styles.rowButton}
            aria-label={`Review the draft for ${d.requirementId}`}
            disabled={busy !== null}
            onClick={() => {
              setSheetFailure(null);
              setOpened(d.id);
            }}
          >
            Review
          </Button>
        ) : d.state === 'running' ? null : (
          <Button
            className={styles.rowButton}
            aria-label={`Discard the draft for ${d.requirementId}`}
            disabled={busy !== null}
            onClick={() => {
              void decide(d, 'discard');
            }}
          >
            Discard
          </Button>
        ),
    },
  ];

  return (
    <div className={styles.tab}>
      <Section number={1} title="Draft the missing statements">
        <p>
          Rampart can draft an implementation statement for each requirement that has an objective
          marked Met and no statement yet. You read every draft, and nothing is saved until you
          accept it.
        </p>
        {hours !== undefined && (
          <p className={styles.hint}>
            Drafts start on their own between {hourLabel(hours.startHour)} and{' '}
            {hourLabel(hours.endHour)}, by this computer's clock. Run now starts the waiting drafts
            at once.
          </p>
        )}
        {ollama !== null && <Alert tone="info">{ollama}</Alert>}
        <div className={styles.actions}>
          <Button
            variant="primary"
            disabled={busy !== null}
            onClick={() => {
              void draftMissing();
            }}
          >
            Draft the missing statements
          </Button>
          <Button
            disabled={busy !== null || !waiting}
            onClick={() => {
              void runNow();
            }}
          >
            Run now
          </Button>
        </div>
        <div aria-live="polite">{note !== null && <Alert tone={note.tone}>{note.text}</Alert>}</div>
      </Section>
      <Section number={2} title="Drafts to review">
        {list.data === null ? (
          list.failed ? (
            <LoadError
              title="Couldn't load the drafts"
              onRetry={() => {
                void list.reload();
              }}
            />
          ) : (
            <p className={styles.hint}>Loading…</p>
          )
        ) : (
          <SspTable
            caption="Drafts waiting for you"
            columns={columns}
            rows={drafts}
            rowKey={(d) => d.id}
            empty="No drafts are waiting."
          />
        )}
        {open !== null && (
          <DraftSheet
            key={open.id}
            draft={open}
            busy={busy !== null}
            failure={sheetFailure}
            onAccept={(text) => {
              void decide(open, 'accept', text);
            }}
            onDiscard={() => {
              void decide(open, 'discard');
            }}
            onClose={() => {
              setOpened(null);
            }}
          />
        )}
      </Section>
    </div>
  );
}
