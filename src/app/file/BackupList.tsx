import { Button } from '@mantine/core';
import { useState } from 'react';
import { displayFileName, formatRelativeTime } from '@/lib/format';
import { session, useSession, type Backup } from '@/store/sessionStore';
import styles from './BackupList.module.scss';

/** Unsaved edits this browser still holds for files that aren't open. */
export function BackupList() {
  const backups = useSession((s) => s.backups);
  if (backups.length === 0) return null;
  return (
    <section className={styles.root} aria-label="Unsaved changes">
      <h3 className={styles.title}>Unsaved changes in this browser</h3>
      <ul className={styles.list}>
        {backups.map((backup) => (
          <BackupRow key={`${backup.fileId}:${String(backup.unreadable)}`} backup={backup} />
        ))}
      </ul>
    </section>
  );
}

function BackupRow({ backup }: { backup: Backup }) {
  const [confirming, setConfirming] = useState(false);
  return (
    <li className={styles.row}>
      <span className={styles.name}>
        {displayFileName(backup.fileName)}
        <span className={styles.meta}>
          {backup.unreadable
            ? 'Damaged: can only be downloaded'
            : `Edited ${formatRelativeTime(backup.updatedAt)}`}
        </span>
      </span>
      {confirming ? (
        <>
          <Button
            size="compact-sm"
            color="red"
            onClick={() => void session.discardBackup(backup)}
            autoFocus
          >
            Discard changes
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            onClick={() => {
              setConfirming(false);
            }}
          >
            Keep
          </Button>
        </>
      ) : (
        <>
          {backup.unreadable ? (
            <Button size="compact-sm" onClick={() => void session.downloadBackup(backup)}>
              Download
            </Button>
          ) : (
            <Button size="compact-sm" onClick={() => void session.restoreBackup(backup.fileId)}>
              Restore
            </Button>
          )}
          <Button
            size="compact-sm"
            variant="default"
            onClick={() => {
              setConfirming(true);
            }}
          >
            Discard…
          </Button>
        </>
      )}
    </li>
  );
}
