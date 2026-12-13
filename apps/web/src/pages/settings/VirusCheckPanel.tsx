import {
  VIRUS_CHECK_URL,
  virusCheckResponseSchema,
  type VirusCheckRequest,
  type VirusCheckResponse,
} from '@rampart/api/contract';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ApiError, apiGet, apiSend } from '../../api/client';
import { Alert, Button, Checkbox } from '../../look';
import styles from './VirusCheckPanel.module.css';
import settings from './settings.module.css';

/** The review screen this section links to (also the Status page's stored-files "Review them"). */
export const VIRUS_CHECK_PAGE = '/settings/virus-check';

type Load =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; setting: VirusCheckResponse };

function saveFailure(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.code) {
      case 'forbidden':
        return 'Only admins can change this setting.';
      case 'csrf_failed':
        return 'The security check failed. Reload the page and try again.';
      case 'network_error':
        return "Can't reach Rampart. Check your connection and try again.";
    }
  }
  return "Couldn't change the setting. Try again.";
}

/**
 * Settings › Virus check (admin): whether an upload no antivirus could check is refused, and the
 * way to the refused uploads and blocked files. The tick moves at once; "Saved ✓" follows the
 * answer, and a failure undoes the tick with plain words.
 */
export function VirusCheckPanel() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const live = { on: true };
    void (async () => {
      try {
        const setting = await apiGet(VIRUS_CHECK_URL, virusCheckResponseSchema);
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

  async function change(before: VirusCheckResponse, body: VirusCheckRequest) {
    setPending(true);
    setSaved(false);
    setFailure(null);
    setLoad({ status: 'ready', setting: { ...before, refuseUnavailable: body.refuseUnavailable } });
    try {
      const setting = await apiSend('PUT', VIRUS_CHECK_URL, body, virusCheckResponseSchema);
      setLoad({ status: 'ready', setting });
      setSaved(true);
    } catch (caught) {
      setLoad({ status: 'ready', setting: before });
      setFailure(saveFailure(caught));
    } finally {
      setPending(false);
    }
  }

  if (load.status === 'loading') return <p className={settings.muted}>Loading…</p>;
  if (load.status === 'error') {
    return (
      <Alert tone="error" title="The virus check setting could not be loaded">
        <p>Couldn't load the virus check setting. Check your connection, then try again.</p>
        <div className={settings.retry}>
          <Button onClick={retry}>Retry</Button>
        </div>
      </Alert>
    );
  }
  const { setting } = load;

  return (
    <div className={[settings.panel, styles.body].join(' ')}>
      <p>
        Rampart asks the antivirus already on this computer to check every file before saving it. It
        never changes your antivirus or its settings.
      </p>
      {failure !== null && <Alert tone="error">{failure}</Alert>}
      <div className={styles.choice}>
        <Checkbox
          label="Refuse files no antivirus can check"
          description={
            setting.refuseUnavailable
              ? "On: when no antivirus answers, Rampart doesn't save the file."
              : 'Off: when no antivirus answers, Rampart saves the file and marks it Not checked.'
          }
          checked={setting.refuseUnavailable}
          disabled={pending}
          onChange={(checked) => {
            void change(setting, { refuseUnavailable: checked });
          }}
        />
        <p className={styles.saved} aria-live="polite">
          {saved ? 'Saved ✓' : ''}
        </p>
      </div>
      <p>
        <Link className={styles.link} to={VIRUS_CHECK_PAGE}>
          See refused uploads and blocked files
        </Link>
      </p>
    </div>
  );
}
