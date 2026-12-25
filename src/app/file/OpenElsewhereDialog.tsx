import { Button, Group, Modal, Stack, Text } from '@mantine/core';
import { displayFileName } from '@/lib/format';
import { useSession } from '@/store/sessionStore';

/** Shown when the file being opened is open in another tab. */
export function OpenElsewhereDialog() {
  const pending = useSession((s) => s.openElsewhere);
  return (
    <Modal
      opened={pending !== null}
      onClose={() => pending?.resolve(false)}
      title="Open in another tab"
      size="sm"
      centered
    >
      <Stack gap="sm">
        <Text size="sm">
          {displayFileName(pending?.fileName ?? '')} is open in another tab. Using it here closes it
          there, and brings along any unsaved changes.
        </Text>
        <Group justify="flex-end" gap="xs">
          <Button variant="default" onClick={() => pending?.resolve(false)}>
            Cancel
          </Button>
          <Button onClick={() => pending?.resolve(true)} data-autofocus>
            Use it here
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
