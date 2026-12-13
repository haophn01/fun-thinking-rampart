import { Link } from 'react-router';
import { usePageTitle } from './usePageTitle';
import { PageTitle } from '../look/PageTitle';

export function NotFound() {
  usePageTitle('Page not found');
  return (
    <section>
      <PageTitle>Page not found</PageTitle>
      <p>
        <Link to="/">Back to the Dashboard</Link>
      </p>
    </section>
  );
}
