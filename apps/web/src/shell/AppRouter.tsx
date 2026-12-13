import { useLayoutEffect, useState, type ReactNode } from 'react';
import {
  unstable_HistoryRouter as HistoryRouter,
  useLocation,
  useNavigationType,
} from 'react-router';
import { createTransitionHistory, type TransitionHistory } from './transition-history';

let appHistory: TransitionHistory | null = null;

/** The one history of the page: made once, so StrictMode's second render makes no other. */
function theAppHistory(): TransitionHistory {
  appHistory ??= createTransitionHistory(window);
  return appHistory;
}

/** After each commit, a Back or Forward puts the entry's scroll position back. */
function ScrollKeeper({ history }: { history: TransitionHistory }) {
  const { key } = useLocation();
  const action = useNavigationType();
  useLayoutEffect(() => {
    history.restoreScroll(key, action);
  }, [history, key, action]);
  return null;
}

/**
 * The app's router: react-router over the transition history, so browser Back and Forward run
 * as transitions like a link, with scroll positions kept. Tests may pass their own history.
 */
export function AppRouter({
  children,
  history: given,
}: {
  children: ReactNode;
  history?: TransitionHistory;
}) {
  const [history] = useState(() => given ?? theAppHistory());
  return (
    <HistoryRouter history={history}>
      <ScrollKeeper history={history} />
      {children}
    </HistoryRouter>
  );
}
