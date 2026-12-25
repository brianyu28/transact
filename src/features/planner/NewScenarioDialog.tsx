import {
  Button,
  Checkbox,
  Group,
  Modal,
  NumberInput,
  SegmentedControl,
  Text,
  TextInput,
} from '@mantine/core';
import { useState } from 'react';
import { useLocation } from 'wouter';
import { focusInvalidField } from '@/components/focusInvalidField';
import { PercentInput } from '@/components/PercentInput/PercentInput';
import { usTaxYearFor, type FilingStatus } from '@/domain/planner/taxYears';
import { dateParts, today } from '@/lib/date';
import { tryDispatch } from '@/store/actions';
import { MAX_YEAR, MIN_YEAR } from './years';

export function NewScenarioDialog({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  return (
    <Modal opened={opened} onClose={onClose} title="New scenario" size="sm">
      {opened && <NewScenarioForm onClose={onClose} />}
    </Modal>
  );
}

function NewScenarioForm({ onClose }: { onClose: () => void }) {
  const [, navigate] = useLocation();
  const [name, setName] = useState('My income');
  const [year, setYear] = useState<number | string>(dateParts(today()).year);
  const [template, setTemplate] = useState<'us' | 'blank'>('us');
  const [filing, setFiling] = useState<FilingStatus>('single');
  const [selfEmployment, setSelfEmployment] = useState(false);
  const [stateRate, setStateRate] = useState(0.05);
  const validYear =
    typeof year === 'number' && year >= MIN_YEAR && year <= MAX_YEAR ? year : undefined;

  const create = () => {
    if (validYear === undefined) return;
    const id = tryDispatch('createScenario', {
      name,
      year: validYear,
      template: template === 'us' ? { filing, selfEmployment, stateRate } : null,
    });
    if (id) {
      onClose();
      navigate(`/planner/${id}`);
    }
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!focusInvalidField(e.currentTarget)) create();
      }}
    >
      <TextInput
        data-autofocus
        label="Name"
        value={name}
        onChange={(e) => {
          setName(e.currentTarget.value);
        }}
        mb="sm"
      />
      <NumberInput
        label="Tax year"
        value={year}
        onChange={setYear}
        min={MIN_YEAR}
        max={MAX_YEAR}
        clampBehavior="none"
        error={validYear === undefined ? 'Enter a year' : undefined}
        allowDecimal={false}
        mb="sm"
      />
      <Text size="sm" fw={500} mb={4}>
        Start from
      </Text>
      <SegmentedControl
        fullWidth
        data={[
          {
            value: 'us',
            label: `US tax rules (${String(usTaxYearFor(validYear ?? dateParts(today()).year).year)})`,
          },
          { value: 'blank', label: 'Blank' },
        ]}
        value={template}
        onChange={(v) => {
          setTemplate(v === 'blank' ? 'blank' : 'us');
        }}
        mb="sm"
      />
      {template === 'us' && (
        <>
          <SegmentedControl
            fullWidth
            size="xs"
            data={[
              { value: 'single', label: 'Single' },
              { value: 'mfj', label: 'Married filing jointly' },
            ]}
            value={filing}
            onChange={(v) => {
              setFiling(v === 'mfj' ? 'mfj' : 'single');
            }}
            mb="sm"
          />
          <Checkbox
            label="Include self-employment tax (1099 income)"
            checked={selfEmployment}
            onChange={(e) => {
              setSelfEmployment(e.currentTarget.checked);
            }}
            mb="sm"
          />
          <PercentInput
            label="State income tax (flat rate)"
            description="Use 0 for no state income tax. You can replace it with brackets later."
            value={stateRate}
            onChange={setStateRate}
            max={20}
            mb="sm"
          />
          <Text size="xs" c="dimmed" mb="sm">
            Templates are a starting point, not tax advice.
          </Text>
        </>
      )}
      <Group justify="flex-end" gap="xs">
        <Button variant="default" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit">Create</Button>
      </Group>
    </form>
  );
}
