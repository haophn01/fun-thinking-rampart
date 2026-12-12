import { AI_SETTING_URL, aiSettingResponseSchema } from '@rampart/api/contract';
import { useEffect, useId, useState, type ComponentType, type KeyboardEvent } from 'react';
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
 * The SSP workspace: one tab per SSP section, chosen by `?tab=`. A panel mounts on its first
 * visit and stays mounted while hidden, so a draft survives a tab switch. Each later visit,
 * and the browser tab coming back, bumps the panel's `PanelVisit`, so its reads run again.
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
    setParams({ tab: id }, { replace });
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const target = keyTarget(event.key, selected, tabs);
    if (target === null) return;
    event.preventDefault();
    // Arrow keys replace the entry, so Back doesn't step through every tab the keys passed.
    select(target, true);
    document.getElementById(tabId(target))?.focus();
  }

  return (
    <section className={styles.page}>
      <h1>SSP</h1>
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
              onKeyDown={onKeyDown}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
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
    </section>
  );
}
