import { ActionIcon } from '@mantine/core';
import { IconPlusMinus } from '@tabler/icons-react';

interface SignToggleProps {
  onToggle: () => void;
}

/**
 * A ± button for an amount field's right section. Phone number pads have no minus key; this
 * flips the sign without taking focus from the field (so its keyboard stays up).
 */
export function SignToggle({ onToggle }: SignToggleProps) {
  return (
    <ActionIcon
      variant="subtle"
      color="gray"
      size="sm"
      aria-label="Toggle negative"
      tabIndex={-1}
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      onClick={onToggle}
    >
      <IconPlusMinus size={14} />
    </ActionIcon>
  );
}
