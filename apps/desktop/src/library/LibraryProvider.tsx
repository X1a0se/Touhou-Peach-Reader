import { createContext, type ReactNode, useContext, useEffect } from 'react';
import { useServices } from '../context.js';
import { onTauriDrop } from '../platform/files.js';
import { type LibraryState, useLibrary } from './useLibrary.js';

const LibraryContext = createContext<LibraryState | null>(null);

/** 全应用共用一份库状态：只在这里 restore 一次，页面消费结果。 */
export function LibraryProvider({ children }: { children: ReactNode }) {
  const services = useServices();
  const state = useLibrary(services);
  const { guardOverwrite, importPath, dispatchDrop } = state;

  // 拖拽是全局能力（Goal 18）：若当前页面注册了专属接管器（如 /merge），优先交由该页面处理；
  // 否则经过未导出改动护栏后再覆盖导入当前书库。
  useEffect(() => {
    return onTauriDrop((paths) => {
      const first = paths[0];
      if (!first) return;
      if (dispatchDrop(paths)) return;
      guardOverwrite({
        sourceLabel: '拖入本地 .tpr 文件覆盖当前书库',
        onProceed: () => importPath(first),
      });
    });
  }, [dispatchDrop, guardOverwrite, importPath]);

  return <LibraryContext.Provider value={state}>{children}</LibraryContext.Provider>;
}

export function useLibraryContext(): LibraryState {
  const state = useContext(LibraryContext);
  if (!state) throw new Error('useLibraryContext 必须在 <LibraryProvider> 内使用');
  return state;
}
