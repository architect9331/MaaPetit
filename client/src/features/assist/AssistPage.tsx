import { useDialogueHotkey } from '@/hooks/useDialogueHotkey';
import { ResidentAssistModal } from './ResidentAssistModal';

export default function AssistPage({ onClose }: { onClose: () => void }) {
  return <ResidentAssistModal open variant="page" onClose={onClose} hotkeyLabel={useDialogueHotkey()} />;
}
