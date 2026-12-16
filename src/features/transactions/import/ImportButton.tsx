import { ActionIcon, Tooltip } from '@mantine/core';
import { IconFileImport } from '@tabler/icons-react';
import { useRef, useState } from 'react';
import { parseCsv } from '@/domain/import/csv';
import type { Id } from '@/domain/schema/types';
import { useCommandHandlers } from '@/keyboard/useCommandHandlers';
import { toast } from '@/store/toastStore';
import { ImportDialog } from './ImportDialog';

interface ImportButtonProps {
  /** Account the register is filtered to, preselected as the import's account. */
  defaultAccountId: Id | null;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/** Icon button that picks a CSV file and opens the import dialog for it. */
export function ImportButton({ defaultAccountId, disabled, className }: ImportButtonProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<{ name: string; rows: string[][] } | null>(null);

  useCommandHandlers({
    'txn.import': {
      run: () => inputRef.current?.click(),
      enabled: () => !disabled,
    },
  });

  const open = async (picked: File | undefined) => {
    if (!picked) return;
    const rows = parseCsv(await picked.text());
    if (rows.length === 0) {
      toast(`${picked.name} has no rows to import.`, { kind: 'error' });
      return;
    }
    setFile({ name: picked.name, rows });
  };

  return (
    <>
      <Tooltip label="Import CSV">
        <ActionIcon
          className={className}
          variant="default"
          size="input-xs"
          aria-label="Import CSV"
          disabled={disabled ?? false}
          onClick={() => inputRef.current?.click()}
        >
          <IconFileImport size={16} />
        </ActionIcon>
      </Tooltip>
      <input
        ref={inputRef}
        type="file"
        accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
        hidden
        onChange={(e) => {
          const input = e.currentTarget;
          void open(input.files?.[0]).finally(() => {
            // Picking the same file again should still fire a change.
            input.value = '';
          });
        }}
      />
      {file && (
        <ImportDialog
          fileName={file.name}
          rows={file.rows}
          defaultAccountId={defaultAccountId}
          onClose={() => {
            setFile(null);
          }}
        />
      )}
    </>
  );
}
