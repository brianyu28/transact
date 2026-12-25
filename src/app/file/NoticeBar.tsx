import { Alert, Anchor } from '@mantine/core';
import {
  IconAlertTriangle,
  IconCloud,
  IconGitMerge,
  IconHistory,
  IconInfoCircle,
  IconLock,
  IconRefresh,
} from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { formatRelativeTime, pluralize } from '@/lib/format';
import { downloadAdapter } from '@/persistence/adapters/download';
import { session, useSession, type Notice } from '@/store/sessionStore';
import { ConflictList } from './ConflictList';
import styles from './NoticeBar.module.scss';

function render(notice: Notice): {
  color: string;
  icon: ReactNode;
  title: string;
  body: ReactNode;
} {
  switch (notice.kind) {
    case 'restored':
      return {
        color: 'accent',
        icon: <IconHistory size={16} />,
        title: 'Restored unsaved changes',
        body: `Your edits from ${formatRelativeTime(notice.updatedAt)} were kept in this browser. Save to write them to your file.`,
      };
    case 'migrated': {
      const backupName =
        notice.fileName.replace(/\.json$/i, '') + `.v${notice.fromVersion}-backup.json`;
      return {
        color: 'accent',
        icon: <IconInfoCircle size={16} />,
        title: 'File upgraded',
        body: (
          <>
            This file was upgraded from an older file format (version {notice.fromVersion}). Saving
            will write the new format.{' '}
            <Anchor
              component="button"
              size="sm"
              onClick={() => void downloadAdapter.saveAs(notice.originalBytes, backupName)}
            >
              Download a backup of the original
            </Anchor>
          </>
        ),
      };
    }
    case 'repaired': {
      const originalName = notice.fileName.replace(/\.json$/i, '') + '.original.json';
      return {
        color: 'yellow',
        icon: <IconAlertTriangle size={16} />,
        title: `Repaired ${pluralize(notice.repairs.length, 'value')} to open this file`,
        body: (
          <>
            <ul className={styles.list}>
              {notice.repairs.slice(0, 5).map((repair, i) => (
                <li key={i}>{repair.message}</li>
              ))}
              {notice.repairs.length > 5 && <li>…and {notice.repairs.length - 5} more</li>}
            </ul>
            Saving will write the repaired version.{' '}
            <Anchor
              component="button"
              size="sm"
              onClick={() => void downloadAdapter.saveAs(notice.originalBytes, originalName)}
            >
              Download the original
            </Anchor>
          </>
        ),
      };
    }
    case 'integrity':
      return {
        color: 'yellow',
        icon: <IconAlertTriangle size={16} />,
        title: `This file has ${pluralize(notice.issues.length, 'data issue')}`,
        body: (
          <ul className={styles.list}>
            {notice.issues.slice(0, 5).map((issue, i) => (
              <li key={i}>
                {issue.entityId}: {issue.message}
              </li>
            ))}
            {notice.issues.length > 5 && <li>…and {notice.issues.length - 5} more</li>}
          </ul>
        ),
      };
    case 'merged': {
      return {
        color: notice.conflicts.length > 0 ? 'yellow' : 'accent',
        icon: <IconGitMerge size={16} />,
        title: `Merged ${pluralize(notice.fromRemote, 'change')} from the other copy`,
        body:
          notice.conflicts.length === 0 ? (
            'Both sets of edits were combined and saved.'
          ) : (
            <>
              {pluralize(notice.conflicts.length, 'item')} changed on both copies:
              <ConflictList conflicts={notice.conflicts} />
            </>
          ),
      };
    }
    case 'reloaded':
      return {
        color: 'accent',
        icon: <IconRefresh size={16} />,
        title: 'Loaded the latest version',
        body: `The file was saved elsewhere${notice.savedAt ? ` ${formatRelativeTime(notice.savedAt)}` : ''}; you had no unsaved changes, so it was reloaded.`,
      };
    case 'encryption':
      return {
        color: 'accent',
        icon: <IconLock size={16} />,
        title: 'Encryption changed',
        body: notice.message,
      };
    case 'dropbox-connected':
      return {
        color: 'accent',
        icon: <IconCloud size={16} />,
        title: 'Connected to Dropbox',
        body: 'Open a file from Dropbox or save this one there from the file menu.',
      };
    case 'backup-failed':
      return {
        color: 'red',
        icon: <IconAlertTriangle size={16} />,
        title: 'Changes aren’t being kept in this browser',
        body: `Save the file before closing this tab, or recent edits will be lost. (${notice.message})`,
      };
    case 'error':
      return {
        color: 'red',
        icon: <IconAlertTriangle size={16} />,
        title: notice.title,
        body: <span className={styles.preLine}>{notice.message}</span>,
      };
  }
}

/** Dismissible notices about the open file (restored edits, upgrades, errors). */
export function NoticeBar() {
  const notices = useSession((s) => s.notices);
  if (notices.length === 0) return null;
  return (
    <div className={styles.root}>
      {notices.map((notice) => {
        const { color, icon, title, body } = render(notice);
        return (
          <Alert
            key={notice.kind}
            color={color}
            variant="light"
            icon={icon}
            title={title}
            withCloseButton
            onClose={() => {
              session.dismissNotice(notice.kind);
            }}
            classNames={{ root: styles.alert }}
          >
            {body}
          </Alert>
        );
      })}
    </div>
  );
}
