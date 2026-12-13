import {
  VIRUS_CHECK_URL,
  virusCheckResponseSchema,
  type VirusCheckRequest,
  type VirusCheckResponse,
} from '@rampart/api/contract';
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { apiGet, apiSend } from '../../api/client';
import { Alert, Button, Checkbox } from '../../look';
import { useInstantSave } from '../../look/instant';
import { Placeholder } from '../../look/Placeholder';
import { SaveMark } from '../../look/SaveMark';
import styles from './VirusCheckPanel.module.css';
import settings from './settings.module.css';

/** The review screen this section links to (also the Status page's stored-files "Review them"). */
export const VIRUS_CHECK_PAGE = '/settings/virus-check';

type Load =
  { status: 'loading' } | { status: 'error' } | { status: 'ready'; setting: VirusCheckResponse };

/** Says where a failed save of this switch is named in Recent. */
const WHERE = 'Settings · Virus check';

/** Saves the switch's answer; resolves with the value the server now holds. */
async function saveRefuse(next: boolean): Promise<boolean> {
  const body: VirusCheckRequest = { refuseUnavailable: next };
  const setting = await apiSend('PUT', VIRUS_CHECK_URL, body, virusCheckResponseSchema);
  return setting.refuseUnavailable;
}

/** The tick: moves at once, "Saved ✓" follows the answer, a failure undoes it with plain words. */
function RefuseSwitch({ confirmed }: { confirmed: boolean }) {
  const refuse = useInstantSave(confirmed, saveRefuse, WHERE);
  return (
    <div className={styles.choice}>
      <Checkbox
        label="Refuse files no antivirus can check"
        description={
          refuse.value
            ? "On: when no antivirus answers, Rampart doesn't save the file."
            : 'Off: when no antivirus answers, Rampart saves the file and marks it Not checked.'
        }
        checked={refuse.value}
        onChange={(checked) => {
          refuse.change(checked);
        }}
      />
      <SaveMark state={refuse.state} problem={refuse.problem} />
    </div>
  );
}

/**
 * Settings › Virus check (admin): whether an upload no antivirus could check is refused, and the
 * way to the refused uploads and blocked files.
 */
export function VirusCheckPanel() {
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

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

  if (load.status === 'loading') return <Placeholder label="Loading…" rows={2} />;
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

  return (
    <div className={[settings.panel, styles.body].join(' ')}>
      <p>
        Rampart asks the antivirus already on this computer to check every file before saving it. It
        never changes your antivirus or its settings.
      </p>
      <RefuseSwitch confirmed={load.setting.refuseUnavailable} />
      <p>
        <Link className={styles.link} to={VIRUS_CHECK_PAGE}>
          See refused uploads and blocked files
        </Link>
      </p>
    </div>
  );
}
