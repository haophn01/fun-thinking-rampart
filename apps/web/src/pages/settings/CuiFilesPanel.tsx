import {
  CUI_ASSET_NOTE,
  CUI_CHECKLIST,
  CUI_FILES_URL,
  cuiFilesResponseSchema,
  type CuiFilesRequest,
  type CuiFilesResponse,
} from '@rampart/api/contract';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiGet, apiSend } from '../../api/client';
import { Alert, Button, Checkbox } from '../../look';
import { InlineMessage } from '../../look/InlineMessage';
import { useInlineMessage } from '../../look/messages';
import { Placeholder } from '../../look/Placeholder';
import styles from './CuiFilesPanel.module.css';
import settings from './settings.module.css';

type Load =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; setting: CuiFilesResponse };

function saveFailure(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'forbidden':
        return 'Only admins can change this setting.';
      case 'csrf_failed':
        return 'The security check failed. Reload the page and try again.';
      case 'network_error':
        return "Can't reach Rampart. Check your connection and try again.";
      case 'cui_files_unavailable':
        return 'CUI files work only on an installed Rampart.';
    }
  }
  return "Couldn't change the setting. Try again.";
}

function Checklist() {
  return (
    <ul className={styles.checklist} aria-label="The stricter checklist">
      {CUI_CHECKLIST.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

/** Settings › CUI files (admin): whether Rampart keeps CUI files, and what that asks of this computer. */
export function CuiFilesPanel() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [asking, setAsking] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const [pending, setPending] = useState(false);
  const inline = useInlineMessage('Settings · CUI files');

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const setting = await apiGet(CUI_FILES_URL, cuiFilesResponseSchema);
        if (live.on) setLoad({ status: 'ready', setting });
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

  async function send(body: CuiFilesRequest) {
    if (pending) return;
    setPending(true);
    inline.clear();
    try {
      const setting = await apiSend('PUT', CUI_FILES_URL, body, cuiFilesResponseSchema);
      setLoad({ status: 'ready', setting });
      setAsking(false);
      setUnderstood(false);
    } catch (caught) {
      inline.show('problem', saveFailure(caught));
    } finally {
      setPending(false);
    }
  }

  if (load.status === 'loading') return <Placeholder label="Loading…" rows={3} />;
  if (load.status === 'error') {
    return (
      <Alert tone="error" title="The CUI files setting could not be loaded">
        <p>Couldn't load the CUI files setting. Check your connection, then try again.</p>
        <div className={settings.retry}>
          <Button onClick={retry}>Retry</Button>
        </div>
      </Alert>
    );
  }
  const { setting } = load;
  if (!setting.available) {
    return (
      <div className={[settings.panel, styles.body].join(' ')}>
        <p>
          CUI files work only on an installed Rampart. This copy isn't one, so CUI items here hold
          no file and you record where each file lives.
        </p>
      </div>
    );
  }

  return (
    <div className={[settings.panel, styles.body].join(' ')}>
      <InlineMessage message={inline.message} />
      {setting.on ? (
        <>
          <p>
            CUI files are on. CUI items can hold files, which Rampart keeps locked. Keep to this
            checklist while they stay on:
          </p>
          <Checklist />
          <p className={styles.hint} id="cui-files-off-hint">
            Turning CUI files off stops new CUI files. Files already kept stay readable.
          </p>
          <div className={settings.actions}>
            <Button
              disabled={pending}
              aria-describedby="cui-files-off-hint"
              onClick={() => {
                void send({ on: false });
              }}
            >
              Turn off
            </Button>
          </div>
        </>
      ) : asking ? (
        <>
          <p>{CUI_ASSET_NOTE}</p>
          <p>Before you turn it on, check this list:</p>
          <Checklist />
          <Checkbox
            label="I understand"
            checked={understood}
            disabled={pending}
            onChange={setUnderstood}
          />
          <div className={settings.actions}>
            <Button
              variant="primary"
              disabled={pending || !understood}
              onClick={() => {
                void send({ on: true, understood: true });
              }}
            >
              Turn on CUI files
            </Button>
            <Button
              disabled={pending}
              onClick={() => {
                setAsking(false);
                setUnderstood(false);
                inline.clear();
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          <p>
            CUI files are off. A CUI item takes no new file: you record where the file lives. An
            admin can turn CUI files on.
          </p>
          <div className={settings.actions}>
            <Button
              onClick={() => {
                setAsking(true);
              }}
            >
              Turn on
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
