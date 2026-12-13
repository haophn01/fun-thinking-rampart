import { AI_SETTING_URL, aiSettingResponseSchema } from '@rampart/api/contract';
import {
  startTransition,
  useEffect,
  useId,
  useState,
  ViewTransition,
  type ComponentType,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useSearchParams } from 'react-router';
import { usePageTitle } from '../usePageTitle';
import { PanelVisit, useLoad } from './kit';
import styles from './ssp.module.css';
import { shownTabs, stepTab, tabFromParam, type SspTab, type SspTabId } from './tabs';
import { AiDraftsTab } from './tabs/AiDraftsTab';
import { AssetsTab } from './tabs/AssetsTab';
import { DocumentControlTab } from './tabs/DocumentControlTab';
import { EnvironmentTab } from './tabs/EnvironmentTab';
import { ExportTab } from './tabs/ExportTab';
import { IdentificationTab } from './tabs/IdentificationTab';
import { ProvidersTab } from './tabs/ProvidersTab';
import { PageTitle } from '../../look/PageTitle';

const PANELS: Record<SspTabId, ComponentType> = {
  identification: IdentificationTab,
  environment: EnvironmentTab,
  assets: AssetsTab,
  providers: ProvidersTab,
  'document-control': DocumentControlTab,
  export: ExportTab,
  'ai-drafts': AiDraftsTab,
};

/** The keys that move between tabs, and where each goes from `from`. */
function keyTarget(key: string, from: SspTabId, tabs: readonly SspTab[]): SspTabId | null {
  switch (key) {
    case 'ArrowRight':
      return stepTab(from, 1, tabs);
    case 'ArrowLeft':
      return stepTab(from, -1, tabs);
    case 'Home':
      return tabs[0]?.id ?? from;
    case 'End':
      return tabs[tabs.length - 1]?.id ?? from;
    default:
      return null;
  }
}

/**
 * The panels' one view-transition boundary. It is `rp-tab` only on the render that changes the
 * tab, so that commit cross-fades the content as one; after it, it settles to `none`, so a save
 * inside a panel never cross-fades it. The panels come from the parent, so settling re-renders
 * nothing but the boundary.
 */
function TabPanels({ tab, children }: { tab: SspTabId; children: ReactNode }) {
  const [shown, setShown] = useState<{ tab: SspTabId; cls: 'rp-tab' | 'none' }>({
    tab,
    cls: 'none',
  });
  let cls = shown.cls;
  if (shown.tab !== tab) {
    cls = 'rp-tab';
    setShown({ tab, cls });
  }
  useEffect(() => {
    if (shown.cls === 'none') return;
    // Settling after the commit is the point: the cross-fade belongs to that commit alone.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown((now) => ({ ...now, cls: 'none' }));
  }, [shown]);
  return <ViewTransition default={cls}>{children}</ViewTransition>;
}

/**
 * The SSP workspace: one tab per SSP section, chosen by `?tab=`. A panel mounts on its first
 * visit and stays mounted while hidden, so a draft survives a tab switch. Each later visit,
 * and the browser tab coming back, bumps the panel's `PanelVisit`, so its reads run again.
 * A tab change is a transition: the selected tab's underline glides (`rp-ssp-tab`) and the
 * panels cross-fade as one (`rp-tab`).
 */
export function SspPage() {
  usePageTitle('SSP');
  const baseId = useId();
  const [params, setParams] = useSearchParams();
  // The AI drafts tab shows only while the setting says on; no answer, or a failed one, is off.
  const aiSetting = useLoad(AI_SETTING_URL, aiSettingResponseSchema);
  const tabs = shownTabs(aiSetting.data?.on === true);
  const selected = tabFromParam(params.get('tab'), tabs);
  const [visited, setVisited] = useState<ReadonlySet<SspTabId>>(() => new Set([selected]));
  // Adjusting state while rendering: the newly selected panel joins the mounted ones.
  if (!visited.has(selected)) setVisited(new Set([...visited, selected]));
  const [visits, setVisits] = useState<Partial<Record<SspTabId, number>>>({});
  const [shown, setShown] = useState(selected);
  // Adjusting state while rendering: a mounted panel selected again counts one more visit.
  if (shown !== selected) {
    setShown(selected);
    if (visited.has(selected)) setVisits({ ...visits, [selected]: (visits[selected] ?? 0) + 1 });
  }
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState !== 'visible') return;
      setVisits((all) => ({ ...all, [selected]: (all[selected] ?? 0) + 1 }));
    }
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [selected]);

  const tabId = (id: SspTabId) => `${baseId}-tab-${id}`;
  const panelId = (id: SspTabId) => `${baseId}-panel-${id}`;

  function select(id: SspTabId, replace: boolean) {
    if (id === selected) return;
    startTransition(() => {
      setParams({ tab: id }, { replace });
    });
  }

  // From the tab that has the key, which a key pressed before the last change landed has
  // already moved focus to, while `selected` still names the one before.
  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, from: SspTabId) {
    const target = keyTarget(event.key, from, tabs);
    if (target === null) return;
    event.preventDefault();
    // Arrow keys replace the entry, so Back doesn't step through every tab the keys passed.
    select(target, true);
    document.getElementById(tabId(target))?.focus();
  }

  return (
    <section className={styles.page}>
      <PageTitle>SSP</PageTitle>
      <div className={styles.tabs} role="tablist" aria-label="SSP sections">
        {tabs.map((tab) => {
          const isSelected = tab.id === selected;
          return (
            <button
              key={tab.id}
              id={tabId(tab.id)}
              type="button"
              role="tab"
              className={styles.tab}
              aria-selected={isSelected}
              aria-controls={visited.has(tab.id) ? panelId(tab.id) : undefined}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => {
                select(tab.id, false);
              }}
              onKeyDown={(event) => {
                onKeyDown(event, tab.id);
              }}
            >
              {tab.label}
              {isSelected && (
                <ViewTransition name="rp-ssp-tab" share="rp-ssp-tab" default="none">
                  <span className={styles.underline} aria-hidden="true" />
                </ViewTransition>
              )}
            </button>
          );
        })}
      </div>
      <TabPanels tab={selected}>
        {tabs
          .filter((tab) => visited.has(tab.id))
          .map((tab) => {
            const Panel = PANELS[tab.id];
            return (
              <div
                key={tab.id}
                id={panelId(tab.id)}
                role="tabpanel"
                aria-labelledby={tabId(tab.id)}
                className={styles.panel}
                hidden={tab.id !== selected}
              >
                <PanelVisit value={visits[tab.id] ?? 0}>
                  <Panel />
                </PanelVisit>
              </div>
            );
          })}
      </TabPanels>
    </section>
  );
}
