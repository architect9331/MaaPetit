import { stripInlineRichText } from '@/utils/richText';
import clsx from 'clsx';

/** 选项预览标签组件 */
export function OptionPreviewTag({
  label,
  value,
  type,
}: {
  label: string;
  value: string;
  type: 'select' | 'checkbox' | 'switch' | 'input';
}) {
  // 摘要保留完整文字；空间不足时按项换行。
  const plainLabel = stripInlineRichText(label);
  const plainValue = stripInlineRichText(value);

  return (
    <span
      className={clsx(
        'inline-flex min-w-0 max-w-full shrink-0 items-center gap-1 px-1.5 py-0.5 text-xs rounded-lg',
        'text-text-tertiary',
      )}
      data-mp-tooltip={`${plainLabel}: ${plainValue}`}
    >
      {type === 'switch' ? (
        // Switch 类型：显示选项名 + 状态圆点
        <>
          <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{plainLabel}</span>
          <span
            className={clsx(
              'w-1.5 h-1.5 rounded-full flex-shrink-0',
              value === 'ON' ? 'bg-success/70' : 'bg-text-muted/50',
            )}
          />
        </>
      ) : (
        // 名称和值作为完整的一项排布，较长内容可在本项内换行。
        <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">
          {plainLabel}: {plainValue}
        </span>
      )}
    </span>
  );
}
