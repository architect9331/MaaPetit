import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import { SwitchButton } from '@/components/FormControls';
import { isTauri } from '@/utils/paths';

/** Connection details for the user's own AI tool; this app never calls a model. */
export function AiAssistantSection({ compact = false }: { compact?: boolean }) {
  const { t } = useTranslation();
  const basePath = useAppStore((state) => state.basePath);
  const [allowWrite, setAllowWrite] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  if (!isTauri()) return null;

  const root = (basePath || 'D:\\MaaPetit').replace(/[\\/]+$/, '').replace(/\//g, '\\');
  const python = `${root}\\python\\python.exe`;
  const server = `${root}\\ai\\mcp_server.py`;
  const flag = allowWrite ? ' --allow-write' : '';
  const toml = (value: string) => value.replace(/\\/g, '\\\\');
  const codex = [
    `[mcp_servers.maapetit]`,
    `command = "${toml(python)}"`,
    `args = ["${toml(server)}"${allowWrite ? ', "--allow-write"' : ''}]`,
  ].join('\n');

  const copyItems = [
    {
      id: 'claude',
      label: '复制 Claude Code 命令',
      aria: t('aiAssistantSection.copyAria', { title: 'Claude Code' }),
      text: `claude mcp add maapetit -- "${python}" "${server}"${flag}`,
    },
    {
      id: 'codex',
      label: '复制 Codex TOML',
      aria: t('aiAssistantSection.copyAria', { title: t('aiAssistantSection.codexTitle') }),
      text: codex,
    },
    {
      id: 'skill',
      label: '复制 Skill 路径',
      aria: t('aiAssistantSection.copyAria', { title: t('aiAssistantSection.skillTitle') }),
      text: `${root}\\ai\\skills\\maapetit-setup`,
    },
    {
      id: 'prompt',
      label: '复制示例提示词',
      aria: t('aiAssistantSection.copyAria', { title: t('aiAssistantSection.promptTitle') }),
      text: t('aiAssistantSection.promptSample'),
    },
  ];

  const handleCopy = (id: string, text: string) => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopiedId(id);
        toast.success(t('aiAssistantSection.copied'));
        window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
      })
      .catch(() => toast.error(t('aiAssistantSection.copyFailed')));
  };

  return (
    <section id="section-ai-assistant" className="scroll-mt-4">
      {!compact && (
        <h2 className="text-[15px] font-semibold text-text-primary pb-1">
          {t('aiAssistantSection.title')}
        </h2>
      )}
      <div className="py-2.5 border-b border-border space-y-2.5">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="mp-s-label">{t('aiAssistantSection.allowWrite')}</div>
            <p className="mp-s-desc">{t('aiAssistantSection.allowWriteHint')}</p>
          </div>
          <div className="mp-s-ctrl">
            <SwitchButton value={allowWrite} onChange={setAllowWrite} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {copyItems.map((item) => {
            const isCopied = copiedId === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleCopy(item.id, item.text)}
                aria-label={item.aria}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-[7px] border border-border bg-bg-panel hover:bg-bg-hover text-[12px] text-text-secondary hover:text-text-primary transition-colors"
              >
                {isCopied ? (
                  <Check className="w-3.5 h-3.5 text-success shrink-0" />
                ) : (
                  <Copy className="w-3.5 h-3.5 text-text-muted shrink-0" />
                )}
                <span>{isCopied ? t('aiAssistantSection.copied') : item.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
