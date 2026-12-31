import { useTranslation } from 'react-i18next';
import { Loader2, FileText, Link, AlertCircle } from 'lucide-react';

/** 描述内容组件：显示从文件/URL/直接文本解析的内容 */
export function DescriptionContent({
  html,
  loading,
  type,
  loaded,
  error,
}: {
  html: string;
  loading: boolean;
  type: 'url' | 'file' | 'text';
  loaded: boolean;
  error?: string;
}) {
  const { t } = useTranslation();

  if (loading) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-text-muted">
        <Loader2 className="w-3 h-3 animate-spin" />
        <span>{t('taskItem.loadingDescription')}</span>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      {/* 来源提示 */}
      {loaded && type !== 'text' && (
        <div className="flex items-center gap-1 text-micro text-text-muted">
          {type === 'file' ? <FileText className="w-3 h-3" /> : <Link className="w-3 h-3" />}
          <span>{t(type === 'file' ? 'taskItem.loadedFromFile' : 'taskItem.loadedFromUrl')}</span>
        </div>
      )}
      {/* 加载错误提示 */}
      {error && type !== 'text' && (
        <div className="flex items-center gap-1 text-micro text-warning">
          <AlertCircle className="w-3 h-3" />
          <span>
            {t('taskItem.loadDescriptionFailed')}: {error}
          </span>
        </div>
      )}
      {/* 内容 */}
      {html && (
        <div
          className="break-words text-text-secondary [&_p]:my-0.5 [&_a]:text-accent [&_a]:hover:underline [&_img]:max-w-full"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
    </div>
  );
}
