import { Modal } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useMemo, useState } from 'react';
import type { CsvFile } from '@/domain/import/csv';
import { findCounterparts, findDuplicates } from '@/domain/import/duplicates';
import { buildRows, inferMapping, type ImportMapping } from '@/domain/import/mapping';
import { pairTransfers, planImport } from '@/domain/import/transfers';
import type { Id } from '@/domain/schema/types';
import { tryDispatch, toastWithUndo } from '@/store/actions';
import { useDocStore } from '@/store/docStore';
import { PHONE_QUERY } from '../media';
import { MappingStep } from './MappingStep';
import { ReviewStep } from './ReviewStep';

interface ImportDialogProps {
  fileName: string;
  csv: CsvFile;
  defaultAccountId: Id | null;
  onClose: () => void;
}

/** CSV import: map the columns, then review (duplicates, unmatched categories) and import. */
export function ImportDialog({ fileName, csv, defaultAccountId, onClose }: ImportDialogProps) {
  const { rows, lines } = csv;
  const phone = useMediaQuery(PHONE_QUERY);
  const doc = useDocStore((s) => s.doc);
  const index = useDocStore((s) => s.index);
  const [mapping, setMapping] = useState<ImportMapping>(() => inferMapping(rows));
  const [accountId, setAccountId] = useState<Id | null>(defaultAccountId);
  const [step, setStep] = useState<'columns' | 'review'>('columns');
  /** Row positions the person chose not to import (duplicates start here). */
  const [skipped, setSkipped] = useState<ReadonlySet<number>>(new Set());
  /** Matched transfers (by their first row) the person chose to import as separate rows. */
  const [unpaired, setUnpaired] = useState<ReadonlySet<number>>(new Set());

  const built = useMemo(
    () => (doc ? buildRows(rows, mapping, accountId, doc, lines) : []),
    [rows, lines, mapping, accountId, doc],
  );
  const duplicates = useMemo(
    () =>
      step === 'review' && doc && index ? findDuplicates(doc, index, built) : new Map<number, Id>(),
    [step, doc, index, built],
  );
  const counterparts = useMemo(
    () =>
      step === 'review' && doc && index
        ? findCounterparts(doc, index, built)
        : new Map<number, Id>(),
    [step, doc, index, built],
  );

  const pairs = useMemo(() => pairTransfers(built), [built]);
  // A pair imports as one transfer only while both sides are imported and it's not unpaired.
  const linked = useMemo(
    () => pairs.filter(([a, b]) => !unpaired.has(a) && !skipped.has(a) && !skipped.has(b)),
    [pairs, unpaired, skipped],
  );

  const review = () => {
    if (!doc || !index) return;
    setSkipped(new Set(findDuplicates(doc, index, built).keys()));
    setStep('review');
  };

  const importRows = () => {
    const plan = planImport(built, { skipped, pairs, linked, unpaired, counterparts });
    const ids = tryDispatch('importTransactions', plan);
    if (ids) {
      toastWithUndo(`Imported ${ids.length} transaction${ids.length === 1 ? '' : 's'}`);
      onClose();
    }
  };

  return (
    <Modal
      opened
      onClose={onClose}
      title={`Import ${fileName}`}
      size={1000}
      fullScreen={phone}
      closeOnClickOutside={false}
    >
      {step === 'columns' ? (
        <MappingStep
          rows={rows}
          built={built}
          mapping={mapping}
          onMappingChange={setMapping}
          accountId={accountId}
          onAccountChange={setAccountId}
          onCancel={onClose}
          onNext={review}
        />
      ) : (
        <ReviewStep
          rows={built}
          duplicates={duplicates}
          pairs={pairs}
          linked={linked}
          counterparts={counterparts}
          unpaired={unpaired}
          onUnpairedChange={setUnpaired}
          skipped={skipped}
          onSkippedChange={setSkipped}
          onBack={() => {
            setStep('columns');
          }}
          onImport={importRows}
        />
      )}
    </Modal>
  );
}
