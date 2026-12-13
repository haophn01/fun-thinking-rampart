import { useId, type ReactNode } from 'react';
import { useSession } from '../../auth/session';
import { SectionLabel } from '../../look';
import { usePageTitle } from '../usePageTitle';
import styles from './settings.module.css';
import { AiDraftsPanel } from './AiDraftsPanel';
import { AssessmentSettings } from './AssessmentSettings';
import { AuditLog } from './AuditLog';
import { CuiFilesPanel } from './CuiFilesPanel';
import { SignInNoticeSettings } from './SignInNoticeSettings';
import { UsersPanel } from './UsersPanel';
import { VirusCheckPanel } from './VirusCheckPanel';
import { PageTitle } from '../../look/PageTitle';

interface SettingsSection {
  key: string;
  title: string;
  body: ReactNode;
}

function Section({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <section className={styles.section} aria-labelledby={headingId}>
      <h2 id={headingId} className={styles.sectionHead}>
        <SectionLabel number={number}>{title}</SectionLabel>
      </h2>
      {children}
    </section>
  );
}

/**
 * Settings, in the order Assessment, Users (admin only), Sign-in notice (admin only), CUI files
 * (admin only), Virus check (admin only), AI drafts (admin only), Audit log. Sections are numbered in the
 * order they show, so a contributor's numbers have no gaps.
 */
export function SettingsPage() {
  usePageTitle('Settings');
  const { user } = useSession();
  const sections: SettingsSection[] = [
    { key: 'assessment', title: 'Assessment', body: <AssessmentSettings /> },
    ...(user?.role === 'admin' ? [{ key: 'users', title: 'Users', body: <UsersPanel /> }] : []),
    ...(user?.role === 'admin'
      ? [{ key: 'notice', title: 'Sign-in notice', body: <SignInNoticeSettings /> }]
      : []),
    ...(user?.role === 'admin'
      ? [{ key: 'cui', title: 'CUI files', body: <CuiFilesPanel /> }]
      : []),
    ...(user?.role === 'admin'
      ? [{ key: 'virus', title: 'Virus check', body: <VirusCheckPanel /> }]
      : []),
    ...(user?.role === 'admin' ? [{ key: 'ai', title: 'AI drafts', body: <AiDraftsPanel /> }] : []),
    { key: 'audit', title: 'Audit log', body: <AuditLog /> },
  ];

  return (
    <section className={styles.page}>
      <PageTitle>Settings</PageTitle>
      {sections.map((section, index) => (
        <Section key={section.key} number={index + 1} title={section.title}>
          {section.body}
        </Section>
      ))}
    </section>
  );
}
