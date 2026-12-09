import { useNavigate } from 'react-router';
import { canGoBack } from '../navigation.js';

/** 全局「返回上一页」（DESIGN.md §4.11）：有应用内历史就后退，否则回首页。 */
export function BackButton() {
  const navigate = useNavigate();

  const goBack = (): void => {
    if (canGoBack(window.history.state)) navigate(-1);
    else navigate('/');
  };

  return (
    <button
      type="button"
      onClick={goBack}
      aria-label="返回上一页"
      title="返回上一页"
      className="tpr-back-btn shrink-0"
    >
      <svg
        className="tpr-back-arrow h-4 w-4 shrink-0"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M19 12H5" />
        <polyline points="12 19 5 12 12 5" />
      </svg>
      <span className="hidden sm:inline">返回</span>
    </button>
  );
}
