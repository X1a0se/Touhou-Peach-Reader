/**
 * PDF 读取：只做两件事——抽本地文字层、把页面渲染成图片。
 *
 * PDF.js 用 legacy 构建（vite 的 build target 是 chrome105，现代构建需要更新的语法），
 * worker 由 vite 打成本地资源，只在浏览器环境设置 workerSrc；Node 测试里走 fake worker。
 */

import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

/** 与导入矩阵一致：超过 100 页请用户先拆分 */
export const MAX_PDF_PAGES = 100;

if (typeof window !== 'undefined') {
  GlobalWorkerOptions.workerSrc = workerUrl;
}

export interface PdfPageText {
  pageNumber: number;
  text: string;
  blank: boolean;
}

export interface PdfTextResult {
  pageCount: number;
  pages: PdfPageText[];
  notices: string[];
}

export interface RenderedPdfPage {
  pageNumber: number;
  bytes: Uint8Array;
  ext: 'png';
  contentType: 'image/png';
}

function cancelled(): Error {
  const error = new Error('已取消导入');
  error.name = 'AbortError';
  return error;
}

function abortIfNeeded(signal: AbortSignal): void {
  if (signal.aborted) throw cancelled();
}

/**
 * 打开 PDF：密码、损坏与页数上限都换成中文文案。
 * 返回的文档由调用方负责 destroy()。
 */
export async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  let document: PDFDocumentProxy;
  try {
    document = await getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  } catch (cause) {
    const name = (cause as { name?: string } | null)?.name;
    if (name === 'PasswordException') {
      throw new Error('这个 PDF 有密码，无法导入，请先解除密码', { cause });
    }
    if (name === 'InvalidPDFException') {
      throw new Error('这个 PDF 已损坏，无法导入', { cause });
    }
    throw cause;
  }

  if (document.numPages > MAX_PDF_PAGES) {
    await document.destroy();
    throw new Error(`PDF 超过 ${MAX_PDF_PAGES} 页（共 ${document.numPages} 页），请拆分后再导入`);
  }
  return document;
}

/** 逐页抽文字层；空页与疑似乱码都记成提示，交给用户决定换模式 */
export async function extractPdfText(
  document: PDFDocumentProxy,
  signal: AbortSignal,
): Promise<PdfTextResult> {
  const pages: PdfPageText[] = [];
  const notices: string[] = [];

  for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
    abortIfNeeded(signal);
    const page = await document.getPage(pageNumber);
    const content = await page.getTextContent();
    page.cleanup();

    let text = '';
    for (const item of content.items) {
      if (!('str' in item)) continue;
      text += item.str;
      if (item.hasEOL) text += '\n';
    }
    text = text.trim();

    if (text === '') {
      notices.push(`第 ${pageNumber} 页没有文字层，可能需要改用「图片识别文本」或「纯图片」模式`);
    } else if (text.includes('\uFFFD')) {
      notices.push(`第 ${pageNumber} 页可能有乱码，请检查正文`);
    }
    pages.push({ pageNumber, text, blank: text === '' });
  }

  return { pageCount: document.numPages, pages, notices };
}

/** 逐页渲染成 PNG（OCR 与纯图模式用）；仅浏览器环境可用 */
export async function renderPdfPages(
  pdf: PDFDocumentProxy,
  signal: AbortSignal,
): Promise<RenderedPdfPage[]> {
  if (typeof document === 'undefined') {
    throw new Error('当前环境不支持把 PDF 渲染成图片');
  }

  const rendered: RenderedPdfPage[] = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    abortIfNeeded(signal);
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前环境不支持把 PDF 渲染成图片');

    await page.render({ canvasContext: context, viewport }).promise;
    page.cleanup();

    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, 'image/png');
    });
    if (!blob) throw new Error('无法把 PDF 页面渲染成图片');
    rendered.push({
      pageNumber,
      bytes: new Uint8Array(await blob.arrayBuffer()),
      ext: 'png',
      contentType: 'image/png',
    });
  }
  return rendered;
}
