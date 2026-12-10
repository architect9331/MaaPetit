import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Info, Mail, FileText, Loader2, Sparkles, Star, ExternalLink, ShieldCheck } from 'lucide-react';
import clsx from 'clsx';
import { openUrl } from '@tauri-apps/plugin-opener';

import { useAppStore } from '@/stores/appStore';
import { useShallow } from 'zustand/react/shallow';
import { ManualWelcomeDialog } from '@/components/WelcomeDialog';
import { getInterfaceLangKey } from '@/i18n';
import { isTauri, loggers } from '@/utils';
import {
  resolveContent,
  loadIconAsDataUrl,
  simpleMarkdownToHtml,
  resolveI18nText,
} from '@/services/contentResolver';

interface ResolvedContent {
  description: string;
  license: string;
  contact: string;
  iconPath: string | undefined;
}

export function AboutSection() {
  const { t } = useTranslation();
  const { projectInterface, interfaceTranslations, basePath, language } = useAppStore(
    useShallow((state) => ({
      projectInterface: state.projectInterface,
      interfaceTranslations: state.interfaceTranslations,
      basePath: state.basePath,
      language: state.language,
    })),
  );

  const [resolvedContent, setResolvedContent] = useState<ResolvedContent>({
    description: '',
    license: '',
    contact: '',
    iconPath: undefined,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [showWelcomeDialog, setShowWelcomeDialog] = useState(false);
  const closeWelcomeDialog = useCallback(() => setShowWelcomeDialog(false), []);

  const langKey = getInterfaceLangKey(language);
  const translations = interfaceTranslations[langKey];

  const projectName =
    resolveI18nText(projectInterface?.label, translations) || projectInterface?.name || 'MXU';
  const officialRepositoryUrl = 'https://github.com/architect9331/MaaPetit';
  const repositoryUrl = projectInterface?.github || officialRepositoryUrl;
  //   const version = projectInterface?.version || '0.1.0';

  // 解析内容（支持文件路径、URL、国际化）
  useEffect(() => {
    if (!projectInterface) return;

    const loadContent = async () => {
      setIsLoading(true);

      const options = { translations, basePath };

      const [description, license, contact, iconPath] = await Promise.all([
        resolveContent(projectInterface.description, options),
        resolveContent(projectInterface.license, options),
        resolveContent(projectInterface.contact, options),
        loadIconAsDataUrl(projectInterface.icon, basePath, translations),
      ]);

      setResolvedContent({ description, license, contact, iconPath });
      setIsLoading(false);
    };

    loadContent();
  }, [projectInterface, langKey, basePath, translations]);

  // 渲染 Markdown 内容
  const renderMarkdown = (content: string) => {
    if (!content) return null;
    return (
      <div
        className="text-sm text-text-secondary prose prose-sm max-w-none"
        dangerouslySetInnerHTML={{ __html: simpleMarkdownToHtml(content) }}
      />
    );
  };

  return (
    <section id="section-about" className="space-y-4 scroll-mt-4">
      <h2 className="text-[14px] font-semibold text-text-primary flex items-center gap-2">
        <Info className="w-4 h-4 text-text-muted md:hidden" />
        {t('about.title')}
      </h2>

      <div className="bg-bg-secondary rounded-xl p-5 border border-border">
        {/* Compact Artideck 05g header row */}
        <div className="flex items-center gap-3.5 pb-4 border-b border-border">
          {resolvedContent.iconPath ? (
            <img
              src={resolvedContent.iconPath}
              alt={projectName}
              className="w-11 h-11 rounded-[10px] object-contain shrink-0"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
                e.currentTarget.nextElementSibling?.classList.remove('hidden');
              }}
            />
          ) : null}
          <div
            className={clsx(
              'w-11 h-11 rounded-[10px] bg-gradient-to-br from-accent to-accent-hover flex items-center justify-center shrink-0',
              resolvedContent.iconPath && 'hidden',
            )}
          >
            <span className="text-lg font-bold text-on-accent">
              {projectName.charAt(0).toUpperCase()}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-[16px] font-semibold text-text-primary">{projectName}</h3>
            {resolvedContent.description && (
              <div className="mt-0.5 text-[12.5px] text-text-secondary">
                {renderMarkdown(resolvedContent.description)}
              </div>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={repositoryUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={t('about.supportProjectHint', { projectName })}
              onClick={(event) => {
                if (isTauri()) {
                  event.preventDefault();
                  void openUrl(repositoryUrl).catch((error) => {
                    loggers.ui.error('打开项目仓库失败:', error);
                  });
                }
              }}
              className="mp-btn mp-btn-sm"
            >
              <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500/15" aria-hidden="true" />
              <span>{t('about.supportProject')}</span>
              <ExternalLink className="w-3 h-3 text-text-muted" aria-hidden="true" />
            </a>
            {projectInterface?.welcome && (
              <button
                type="button"
                onClick={() => setShowWelcomeDialog(true)}
                className="mp-btn mp-btn-sm"
              >
                <Sparkles className="w-3.5 h-3.5 text-accent" />
                <span>{t('welcome.viewAgain')}</span>
              </button>
            )}
          </div>
        </div>

        {/* 内容加载中 */}
        {isLoading ? (
          <div className="flex items-center justify-center py-4">
            <Loader2 className="w-5 h-5 animate-spin text-accent" />
          </div>
        ) : (
          <div className="divide-y divide-border">
            {/* 联系方式 */}
            {resolvedContent.contact && (
              <div className="py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-[13.5px] font-medium text-text-primary shrink-0">
                  <Mail className="w-4 h-4 text-text-muted" />
                  <span>{t('about.contact')}</span>
                </div>
                <div className="sm:text-right">{renderMarkdown(resolvedContent.contact)}</div>
              </div>
            )}

            {/* 许可证 */}
            {resolvedContent.license && (
              <div className="py-3.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-[13.5px] font-medium text-text-primary shrink-0">
                  <FileText className="w-4 h-4 text-text-muted" />
                  <span>{t('about.license')}</span>
                </div>
                <div className="sm:text-right">{renderMarkdown(resolvedContent.license)}</div>
              </div>
            )}

            {/* 免费开源防骗声明（内置于客户端，避免配置文件被篡改抹去） */}
            <div className="pt-4">
              <div className="rounded-[10px] border border-border bg-bg-panel p-3.5 text-[12.5px] leading-relaxed">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-error" aria-hidden="true" />
                  <div className="min-w-0 space-y-1">
                    <p className="font-semibold text-error">{t('about.freeNoticeTitle')}</p>
                    <p className="text-text-primary">{t('about.freeNoticeBody')}</p>
                    <p className="text-xs text-text-secondary">
                      {t('about.freeNoticeChannels')}{' '}
                      <a
                        href={officialRepositoryUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(event) => {
                          if (isTauri()) {
                            event.preventDefault();
                            void openUrl(officialRepositoryUrl).catch((error) => {
                              loggers.ui.error('打开项目仓库失败:', error);
                            });
                          }
                        }}
                        className="text-accent hover:underline break-all"
                      >
                        {officialRepositoryUrl}
                      </a>
                    </p>
                    <p className="text-xs text-text-muted">{t('about.freeNoticeMirrorNote')}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* 底部信息 */}
        <div className="pt-4 mt-4 border-t border-border flex items-center justify-between text-xs text-text-muted">
          <p>
            Powered by{' '}
            <a
              href="https://maafw.xyz"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              MaaFramework
            </a>
            {' & '}
            <a
              href="https://github.com/MistEO/MXU"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              MXU
            </a>
          </p>
        </div>
      </div>

      {showWelcomeDialog && projectInterface?.welcome && (
        <ManualWelcomeDialog onClose={closeWelcomeDialog} />
      )}
    </section>
  );
}
