import { helpResponseSchema, type HelpResponse } from '@rampart/api/contract';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { apiGet } from '../api/client';
import styles from './help.module.css';

export const NO_HELPER_LINE = 'No helper is set up yet. Ask the person who set up Rampart.';
export const HELP_FAILED_LINE = "Couldn't load help just now. Ask the person who set up Rampart.";

type Loaded = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; help: HelpResponse };

/** A `tel:` link's number: digits and a leading plus only. */
function telHref(phone: string): string {
  return `tel:${phone.replace(/[^\d+]/g, '')}`;
}

function HelpBody({ loaded }: { loaded: Loaded }) {
  if (loaded.state === 'loading') return <p role="status">Loading…</p>;
  if (loaded.state === 'failed') return <p>{HELP_FAILED_LINE}</p>;
  const { helper, links } = loaded.help;
  return (
    <>
      {helper === null ? (
        <p>{NO_HELPER_LINE}</p>
      ) : (
        <div className={styles.helper}>
          {helper.name === null ? <p>Your helper</p> : <p className={styles.name}>{helper.name}</p>}
          {helper.phone === null ? null : (
            <a className={styles.link} href={telHref(helper.phone)}>
              {helper.phone}
            </a>
          )}
          {helper.email === null ? null : (
            <a className={styles.link} href={`mailto:${helper.email}`}>
              {helper.email}
            </a>
          )}
        </div>
      )}
      {links.length === 0 ? null : (
        <ul className={styles.links} role="list">
          {links.map((link) => (
            <li key={link.url}>
              <a className={styles.link} href={link.url} rel="noreferrer">
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * "Get help": a button that opens the shop's helper (name, phone and email as links) and the
 * project's help links. Public, so it works signed out. It asks the api each time it opens.
 * `corner`: held in the bottom right of the window (the signed-in shell), its sheet opening
 * upward; otherwise it sits where it is placed (the sign-in and setup screens).
 */
export function GetHelp({ corner = false }: { corner?: boolean } = {}) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' });
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    let current = true;
    // Each opening asks again: the loading state is set as the request begins.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoaded({ state: 'loading' });
    apiGet('/api/ops/help', helpResponseSchema).then(
      (help) => {
        if (current) setLoaded({ state: 'ready', help });
      },
      () => {
        if (current) setLoaded({ state: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [open]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
      button.current?.focus();
    }
  }

  return (
    <div
      className={corner ? `${styles.help ?? ''} ${styles.corner ?? ''}` : styles.help}
      onKeyDown={onKeyDown}
    >
      <button
        ref={button}
        type="button"
        className={styles.toggle}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((was) => !was);
        }}
      >
        Get help
      </button>
      <div id={panelId} className={styles.panel} hidden={!open}>
        {open ? (
          <>
            <p className={styles.title}>Who to call</p>
            <HelpBody loaded={loaded} />
          </>
        ) : null}
      </div>
    </div>
  );
}
