import { usePageTitle } from './usePageTitle';
import { PageTitle } from '../look/PageTitle';

export function PlaceholderPage({ title }: { title: string }) {
  usePageTitle(title);
  return (
    <section>
      <PageTitle>{title}</PageTitle>
      <p>This section isn&apos;t built yet.</p>
    </section>
  );
}
