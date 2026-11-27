/**
 * 新手引导两章步骤数据（文案见计划「引导步骤」两张表）。
 * 锚点是侧边栏条目的 data-tour 值，null 表示居中显示、不高亮任何控件。
 * link 是「去看看」链接，指向对应功能页。
 */
export type TutorialChapter = 'basic' | 'advanced';

export interface TutorialStep {
  id: string;
  anchor: string | null;
  title: string;
  body: string;
  link?: { to: string; label: string };
}

export const TUTORIAL: Readonly<Record<TutorialChapter, readonly TutorialStep[]>> = {
  basic: [
    {
      id: 'welcome',
      anchor: null,
      title: '欢迎来到东方桃图吧大书库',
      body: '这是一个本地阅读器：作品装在 .tpr 数据库包里，阅读、收藏、足迹都只保存在你自己的电脑上。花半分钟认识一下吧。',
    },
    {
      id: 'import',
      anchor: 'nav-import',
      title: '第一步：导入数据库',
      body: '书库一开始是空的。在「导入」页点「下载并导入」即可获取官方最新数据库；已经有 .tpr 文件的话，直接拖进窗口也行。',
      link: { to: '/import', label: '去导入页' },
    },
    {
      id: 'browse',
      anchor: 'nav-articles',
      title: '找文章',
      body: '「文章库」按封面浏览全部作品；「搜索」能查标题、正文、作者和标签，输入 # 可以联想标签。',
      link: { to: '/articles', label: '去文章库' },
    },
    {
      id: 'discover',
      anchor: 'nav-home',
      title: '不知道看什么？',
      body: '首页的「随机一篇」和「十连抽」帮你挑；「精选短文」「精选系列」里是带推荐语的佳作。',
      link: { to: '/', label: '回首页' },
    },
    {
      id: 'mine',
      anchor: 'nav-favorites',
      title: '收藏与足迹',
      body: '文章页点「☆ 收藏」加入收藏夹；读过的文章自动记进「足迹」，下次打开会回到上次读到的位置。',
      link: { to: '/favorites', label: '去收藏夹' },
    },
    {
      id: 'settings',
      anchor: 'nav-settings',
      title: '调成你喜欢的样子',
      body: '「设置」里可以切换三种界面风格，换配色、字体、字号和壁纸，也能屏蔽不想看的标签。想再看这份教程，点侧边栏的「新手教程」。',
      link: { to: '/settings', label: '去设置' },
    },
  ],
  advanced: [
    {
      id: 'editor',
      anchor: 'nav-editor',
      title: '自己录入和整理',
      body: '「编辑器」可以新建或修改文章、系列、作者、标签、图片和推荐语。编辑时每 600 毫秒自动存草稿，意外关闭也能从左侧「草稿」恢复。',
      link: { to: '/editor', label: '去编辑器' },
    },
    {
      id: 'export',
      anchor: 'nav-home',
      title: '导出与分享',
      body: '首页或编辑器里的「导出全库 .tpr」可以完整备份；在编辑器的文章列表里勾选几篇，就能只导出它们，发给朋友或书库维护者。',
      link: { to: '/editor', label: '去编辑器' },
    },
    {
      id: 'merge',
      anchor: 'nav-merge',
      title: '合并别人的数据库',
      body: '拿到别人导出的 .tpr，想并入自己的库而不是覆盖时，用「合并」。程序会先给出新增、更新、冲突的预览，确认后才写入。更新官方库前，如果你改过本地内容，记得先导出备份。',
      link: { to: '/merge', label: '去合并' },
    },
  ],
};
