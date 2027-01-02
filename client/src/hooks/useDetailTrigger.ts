import { useRef } from 'react';

/** 卡片里的示例图、数值等也能点。让它们激活同一个标题按钮，展开位置、返回焦点和键盘入口就只有一个。 */
export function useDetailTrigger() {
  const trigger = useRef<HTMLButtonElement>(null);
  const openFromContent = () => {
    const button = trigger.current;
    if (!button || button.disabled) return;
    button.focus({ preventScroll: true });
    button.click();
  };
  return { trigger, openFromContent };
}
