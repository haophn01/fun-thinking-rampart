import { loadCatalog } from '@rampart/catalog';
import {
  AI_DEFAULT_MODEL,
  AI_FALLBACK_MODEL,
  AI_PREVIEW_URL,
  AI_SENT_NOTE,
  AI_SESSION_NOTE,
  AI_SETTING_URL,
  aiPreviewResponseSchema,
  aiSettingResponseSchema,
  type AiPreviewResponse,
  type AiSettingRequest,
  type AiSettingResponse,
} from '@rampart/api/contract';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiGet, apiSend } from '../../api/client';
import { Alert, Button, ITDetails, Select } from '../../look';
import { useInstantSave } from '../../look/instant';
import { InlineMessage } from '../../look/InlineMessage';
import { useInlineMessage } from '../../look/messages';
import { Placeholder } from '../../look/Placeholder';
import { SaveMark } from '../../look/SaveMark';
import styles from './AiDraftsPanel.module.css';
import settings from './settings.module.css';

const catalog = loadCatalog();
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

type Load =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; value: AiSettingResponse };
type Preview =
  | { status: 'none' }
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; answer: AiPreviewResponse };

/** 0 is "12 am", 13 is "1 pm". */
function hourLabel(hour: number): string {
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return `${String(twelve)} ${hour < 12 ? 'am' : 'pm'}`;
}

function sizeLabel(bytes: number | null): string {
  return bytes === null ? 'not known' : `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

const CHANGED_WHILE_CHECKING =
  'The AI drafts setting changed while Rampart was checking Ollama. Look at it again, then retry.';

function saveFailure(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'forbidden':
        return 'Only admins can change this setting.';
      case 'csrf_failed':
        return 'The security check failed. Reload the page and try again.';
      case 'network_error':
        return "Can't reach Rampart. Check your connection and try again.";
      case 'ai_unavailable':
        return 'AI drafts work only on an installed Rampart.';
      case 'ai_ollama_not_running':
        return "Ollama isn't running on this computer. Start it, then try again.";
      case 'ai_model_missing':
        return "Ollama doesn't have the model yet. Your IT helper can add it: the details are below.";
      case 'ai_setting_changed':
        return CHANGED_WHILE_CHECKING;
    }
  }
  return "Couldn't change the setting. Try again.";
}

function ollamaLine(value: AiSettingResponse): string | null {
  const { ollama } = value;
  switch (ollama.state) {
    case 'not_checked':
      return null;
    case 'not_running':
      return "Ollama isn't running on this computer. Drafts wait until it is.";
    case 'unexpected':
      return "Something other than Ollama answered where Ollama should be. Drafts wait until that's sorted out.";
    case 'running':
      return ollama.model.present
        ? 'Ollama is running on this computer.'
        : "Ollama is running, but Ollama doesn't have the model yet. Your IT helper can add it: the details are below.";
  }
}

function Details({
  value,
  pending,
  onModel,
}: {
  value: AiSettingResponse;
  pending: boolean;
  onModel: (model: string) => void;
}) {
  const { ollama } = value;
  const known = value.model === AI_DEFAULT_MODEL || value.model === AI_FALLBACK_MODEL;
  return (
    <ITDetails>
      <ul>
        <li>
          <Select
            label="Model"
            value={value.model}
            disabled={pending}
            onChange={(event) => {
              onModel(event.target.value);
            }}
          >
            <option value={AI_DEFAULT_MODEL}>{AI_DEFAULT_MODEL} (recommended)</option>
            <option value={AI_FALLBACK_MODEL}>
              {AI_FALLBACK_MODEL} (if the recommended one is too slow)
            </option>
            {!known && <option value={value.model}>{value.model}</option>}
          </Select>
        </li>
        <li>Ollama version: {ollama.state === 'running' ? ollama.version : 'not known'}</li>
        <li>
          Model size on disk:{' '}
          {ollama.state === 'running' ? sizeLabel(ollama.model.sizeBytes) : 'not known'}
        </li>
        <li className={styles.pull}>To add the model: ollama pull {value.model}</li>
        <li className={styles.pull}>
          If this PC is too slow for it: ollama pull {AI_FALLBACK_MODEL}
        </li>
      </ul>
    </ITDetails>
  );
}

function WhatIsSent() {
  const [requirementId, setRequirementId] = useState('');
  const [preview, setPreview] = useState<Preview>({ status: 'none' });
  const latest = useRef(0);

  function choose(id: string) {
    setRequirementId(id);
    const mine = ++latest.current;
    if (id === '') {
      setPreview({ status: 'none' });
      return;
    }
    setPreview({ status: 'loading' });
    void (async () => {
      try {
        const answer = await apiGet(
          `${AI_PREVIEW_URL}/${encodeURIComponent(id)}`,
          aiPreviewResponseSchema,
        );
        if (latest.current === mine) setPreview({ status: 'ready', answer });
      } catch {
        if (latest.current === mine) setPreview({ status: 'error' });
      }
    })();
  }

  return (
    <div className={styles.preview}>
      <Select
        className={styles.previewChoice}
        label="Show exactly what is sent for"
        value={requirementId}
        onChange={(event) => {
          choose(event.target.value);
        }}
      >
        <option value="">Choose a requirement</option>
        {catalog.requirements.map((requirement) => (
          <option key={requirement.id} value={requirement.id}>
            {requirement.id}
          </option>
        ))}
      </Select>
      <div aria-live="polite">
        {preview.status === 'loading' && <p className={settings.muted}>Loading…</p>}
        {preview.status === 'error' && (
          <Alert tone="error">Couldn't load what would be sent. Try again.</Alert>
        )}
        {preview.status === 'ready' &&
          (preview.answer.kind === 'prompt' ? (
            <pre className={styles.prompt} data-testid="ai-preview">
              {preview.answer.text}
            </pre>
          ) : (
            <p>
              Nothing would be sent for this requirement yet: no objective is Met and there is no
              statement.
            </p>
          ))}
      </div>
    </div>
  );
}

const WHERE = 'Settings · AI drafts';

/**
 * The on/off button. It flips at once and saves behind the scenes; a refusal puts it back with
 * the reason (and, when someone else changed the setting, reads the setting again).
 */
function DraftsSwitch({
  value,
  onAnswer,
  onChanged,
}: {
  value: AiSettingResponse;
  onAnswer: (value: AiSettingResponse) => void;
  onChanged: () => void;
}) {
  const send = useCallback(
    async (next: boolean) => {
      try {
        const answer = await apiSend('PUT', AI_SETTING_URL, { on: next }, aiSettingResponseSchema);
        onAnswer(answer);
        return answer.on;
      } catch (caught) {
        if (caught instanceof ApiError && caught.code === 'ai_setting_changed') onChanged();
        // Carry the plain reason for the hook to show after its own sentence.
        throw caught instanceof ApiError
          ? new ApiError({
              status: caught.status,
              code: caught.code,
              message: saveFailure(caught),
              ...(caught.requestId === undefined ? {} : { requestId: caught.requestId }),
            })
          : caught;
      }
    },
    [onAnswer, onChanged],
  );
  const drafts = useInstantSave(value.on, send, WHERE);
  return (
    <>
      <p>
        {drafts.value
          ? 'AI drafts are on. A model on this computer drafts implementation statements for you to review.'
          : 'AI drafts are off. When they are on, a model on this computer drafts implementation statements for you to review.'}
      </p>
      {ollamaLine(value) !== null && <p>{ollamaLine(value)}</p>}
      <div className={settings.actions}>
        <Button
          variant={drafts.value ? 'secondary' : 'primary'}
          onClick={() => {
            drafts.change(!drafts.value);
          }}
        >
          {drafts.value ? 'Turn off' : 'Turn on'}
        </Button>
        <SaveMark state={drafts.state} problem={drafts.problem} />
      </div>
    </>
  );
}

/** Settings › AI drafts (admin): on or off, the quiet hours, and what is sent to Ollama. */
export function AiDraftsPanel() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const inline = useInlineMessage(WHERE);
  const [hoursProblem, setHoursProblem] = useState<string | null>(null);

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const value = await apiGet(AI_SETTING_URL, aiSettingResponseSchema);
        if (live.on) setLoad({ status: 'ready', value });
      } catch {
        if (live.on) setLoad({ status: 'error' });
      }
    })();
    return () => {
      live.on = false;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setLoad({ status: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  const answered = useCallback((value: AiSettingResponse) => {
    setLoad({ status: 'ready', value });
  }, []);
  const readAgain = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  /** The quiet hours and the model save as forms: they wait for the server. */
  async function send(body: AiSettingRequest) {
    setPending(true);
    inline.clear();
    setHoursProblem(null);
    try {
      const value = await apiSend('PUT', AI_SETTING_URL, body, aiSettingResponseSchema);
      setLoad({ status: 'ready', value });
    } catch (caught) {
      inline.show('problem', saveFailure(caught));
      // Someone else changed it: show what it is now, keeping the sentence.
      if (caught instanceof ApiError && caught.code === 'ai_setting_changed') {
        setAttempt((n) => n + 1);
      }
    } finally {
      setPending(false);
    }
  }

  if (load.status === 'loading') return <Placeholder label="Loading…" rows={3} />;
  if (load.status === 'error') {
    return (
      <Alert tone="error" title="The AI drafts setting could not be loaded">
        <p>Couldn't load the AI drafts setting. Check your connection, then try again.</p>
        <div className={settings.retry}>
          <Button onClick={retry}>Retry</Button>
        </div>
      </Alert>
    );
  }
  const { value } = load;
  if (!value.available) {
    return (
      <div className={[settings.panel, styles.body].join(' ')}>
        <p>
          AI drafts work only on an installed Rampart. This copy isn't one, so there are no AI
          drafts here.
        </p>
      </div>
    );
  }

  const { startHour, endHour } = value.quietHours;
  function changeHours(next: { startHour: number; endHour: number }) {
    if (next.startHour === next.endHour) {
      inline.clear();
      setHoursProblem('Pick a start and an end that differ.');
      return;
    }
    void send({ quietHours: next });
  }

  return (
    <div className={[settings.panel, styles.body].join(' ')}>
      <InlineMessage message={inline.message} />
      <DraftsSwitch value={value} onAnswer={answered} onChanged={readAgain} />
      <div className={styles.hours}>
        <Select
          label="Drafts start at"
          value={String(startHour)}
          disabled={pending}
          onChange={(event) => {
            changeHours({ startHour: Number(event.target.value), endHour });
          }}
        >
          {HOURS.map((hour) => (
            <option key={hour} value={hour}>
              {hourLabel(hour)}
            </option>
          ))}
        </Select>
        <Select
          label="Drafts stop at"
          value={String(endHour)}
          disabled={pending}
          error={hoursProblem ?? undefined}
          onChange={(event) => {
            changeHours({ startHour, endHour: Number(event.target.value) });
          }}
        >
          {HOURS.map((hour) => (
            <option key={hour} value={hour}>
              {hourLabel(hour)}
            </option>
          ))}
        </Select>
      </div>
      <p className={styles.hint}>
        Drafts start on their own only between these hours, by this computer's clock.
      </p>
      <p>{AI_SENT_NOTE}</p>
      <p>{AI_SESSION_NOTE}</p>
      <WhatIsSent />
      <Details
        value={value}
        pending={pending}
        onModel={(model) => {
          if (model !== value.model) void send({ model });
        }}
      />
    </div>
  );
}
