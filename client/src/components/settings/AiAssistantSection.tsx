import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Bot, Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import { SwitchButton } from '@/components/FormControls';
import { isTauri } from '@/utils/paths';

export function buildAiAssistantPaths(
  basePath: string,
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : '',
) {
  const isPosix =
    basePath.startsWith('/') ||
    (!/windows|win32|win64/i.test(userAgent) && /linux|mac/i.test(userAgent));
  const root = isPosix
    ? basePath.replace(/\/+$/, '')
    : basePath.replace(/[\\/]+$/, '').replace(/\//g, '\\');
  const python = isPosix ? `${root}/python/bin/python3` : `${root}\\python\\python.exe`;
  const skillPath = isPosix
    ? `${root}/ai/skills/maapetit-setup`
    : `${root}\\ai\\skills\\maapetit-setup`;
  return { isPosix, root, python, skillPath };
}

function CopyBlock({ title, text }: { title: string; text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard.writeText(text).then(() => {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }).catch(() => toast.error(t('aiAssistantSection.copyFailed')));
  return <div>
    <div className="mb-1 flex items-center justify-between gap-2">
      <span className="text-xs font-medium text-text-secondary">{title}</span>
      <button type="button" onClick={copy} aria-label={t('aiAssistantSection.copyAria', { title })}
        className="flex items-center gap-1 rounded-lg px-2 py-0.5 text-xs text-text-secondary hover:bg-bg-hover">
        {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}{copied ? t('aiAssistantSection.copied') : t('aiAssistantSection.copy')}
      </button>
    </div>
    <pre className="overflow-x-auto whitespace-pre rounded-lg bg-bg-primary p-2.5 text-xs leading-5 text-text-primary">{text}</pre>
  </div>;
}

/** Connection details for the user's own AI tool; this app never calls a model. */
export function AiAssistantSection() {
  const { t } = useTranslation();
  const basePath = useAppStore((state) => state.basePath);
  const [allowWrite, setAllowWrite] = useState(false);
  if (!isTauri()) return null;

  const { python, skillPath } = buildAiAssistantPaths(basePath);
  const flag = allowWrite ? ' --allow-write' : '';
  const toml = (value: string) => value.replace(/\\/g, '\\\\');
  const codex = [`[mcp_servers.maapetit]`, `command = "${toml(python)}"`,
    `args = ["-m", "maapetit.mcp"${allowWrite ? ', "--allow-write"' : ''}]`].join('\n');

  return <section id="section-ai-assistant" className="space-y-4 scroll-mt-4">
    <h2 className="flex items-center gap-2 text-lg font-semibold text-text-primary"><Bot className="h-5 w-5 text-accent" />{t('aiAssistantSection.title')}</h2>
    <div className="space-y-3 rounded-xl border border-border bg-bg-secondary p-4">
      <p className="text-xs leading-5 text-text-muted">
        {t('aiAssistantSection.description')}
      </p>
      <div className="flex items-center justify-between gap-3">
        <div>
          <span className="text-sm font-medium text-text-primary">{t('aiAssistantSection.allowWrite')}</span>
          <p className="mt-0.5 text-xs leading-5 text-text-muted">
            {t('aiAssistantSection.allowWriteHint')}
          </p>
        </div>
        <SwitchButton value={allowWrite} onChange={setAllowWrite} />
      </div>
      <CopyBlock title="Claude Code" text={`claude mcp add maapetit -- "${python}" -m maapetit.mcp${flag}`} />
      <CopyBlock title={t('aiAssistantSection.codexTitle')} text={codex} />
      <CopyBlock title={t('aiAssistantSection.skillTitle')} text={skillPath} />
      <CopyBlock title={t('aiAssistantSection.promptTitle')} text={t('aiAssistantSection.promptSample')} />
    </div>
  </section>;
}
