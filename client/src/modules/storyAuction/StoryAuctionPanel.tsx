import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpenText, ChevronRight } from 'lucide-react';
import { isTauri, isWindowsOS } from '@/utils/paths';
import { Button } from '@/components/ui/Button';
import { DialogFrame } from '@/components/ui/DialogFrame';
import { PromptCard } from './components/PromptCard';
import { StoryEditor } from './components/StoryEditor';
import { SessionControls, SessionFooter } from './components/SessionControls';
import { storyWords } from './locales';
import { useStory } from './store';

export function StoryAuctionPanel() {
  if (!isTauri() || !isWindowsOS()) return null;
  return <StoryLauncher />;
}

function StoryLauncher() {
  useTranslation();
  const words = storyWords();
  const [open, setOpen] = useState(false);
  const { phase, cursor, lines, error } = useStory();
  return (
    <>
      <div className="flex items-center justify-between gap-4 border-t border-border px-4 py-3">
        <div className="flex items-center gap-3">
          <span className="mp-accent-tint rounded-lg p-2"><BookOpenText size={17} /></span>
          <div>
            <h3 className="text-sm font-medium text-text-primary">{words.title}</h3>
            <p className="mt-0.5 text-xs text-text-secondary">
              {phase === 'idle' ? words.entry : words[phase] + ' · ' + cursor + ' / ' + lines.length}
            </p>
          </div>
        </div>
        <Button variant="secondary" size="sm" trailing={<ChevronRight size={14} />} onClick={() => setOpen(true)}>
          {words.open}
        </Button>
      </div>
      <DialogFrame open={open} onClose={() => setOpen(false)} title={words.title} width={580}
        closeLabel={words.close} description={words.intro} footer={<SessionFooter words={words} />}>
        <div className="space-y-4 text-text-primary">
          {phase === 'idle' && <><PromptCard words={words} /><StoryEditor words={words} /></>}
          <SessionControls words={words} />
          <p className="text-xs leading-5 text-text-muted">{words.warning}</p>
          {error && <p role="alert" className="text-sm text-warning">{words[error]}</p>}
        </div>
      </DialogFrame>
    </>
  );
}
