/**
 * 测试用的极小 PDF 生成器：手写 xref，无需第三方库。
 *
 * 只支持标准 Helvetica 的 ASCII 文本页；用于验证文字层抽取、空文字页和页数上限。
 */

const encoder = new TextEncoder();
const BINARY_MARKER = new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);

export interface PdfFixtureOptions {
  /** 追加一个 /Encrypt 字典，让读取方收到 PasswordException */
  encrypt?: boolean;
}

export function makePdf(pages: readonly string[], options: PdfFixtureOptions = {}): Uint8Array {
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (bytes: Uint8Array): void => {
    chunks.push(bytes);
    length += bytes.byteLength;
  };

  push(encoder.encode('%PDF-1.4\n'));
  push(BINARY_MARKER);

  const pageCount = pages.length;
  const fontId = 3 + pageCount * 2;
  const encryptId = options.encrypt === true ? fontId + 1 : 0;
  const total = fontId + (options.encrypt === true ? 2 : 1);
  const offsets = new Array<number>(total).fill(0);

  const writeObject = (id: number, body: string): void => {
    offsets[id] = length;
    push(encoder.encode(id + ' 0 obj\n' + body + '\nendobj\n'));
  };

  const kidRefs = pages.map((_page, index) => 3 + index * 2 + ' 0 R').join(' ');
  writeObject(1, '<< /Type /Catalog /Pages 2 0 R >>');
  writeObject(2, '<< /Type /Pages /Kids [' + kidRefs + '] /Count ' + pageCount + ' >>');

  pages.forEach((text, index) => {
    const pageId = 3 + index * 2;
    const contentId = pageId + 1;
    const escaped = text.replace(/[\\()]/g, (character) => '\\' + character);
    const stream = 'BT /F1 24 Tf 72 720 Td (' + escaped + ') Tj ET';
    writeObject(
      pageId,
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ' +
        fontId +
        ' 0 R >> >> /Contents ' +
        contentId +
        ' 0 R >>',
    );
    writeObject(
      contentId,
      '<< /Length ' + encoder.encode(stream).byteLength + ' >>\nstream\n' + stream + '\nendstream',
    );
  });
  writeObject(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  if (options.encrypt === true) {
    writeObject(
      encryptId,
      '<< /Filter /Standard /V 1 /R 2 /O <' + 'AA'.repeat(32) + '> /U <' + 'BB'.repeat(32) + '> /P -1 >>',
    );
  }

  const xrefStart = length;
  push(encoder.encode('xref\n0 ' + total + '\n0000000000 65535 f \n'));
  for (let id = 1; id < total; id += 1) {
    push(encoder.encode(String(offsets[id]).padStart(10, '0') + ' 00000 n \n'));
  }
  const trailer =
    'trailer\n<< /Size ' +
    total +
    ' /Root 1 0 R' +
    (options.encrypt === true
      ? ' /Encrypt ' + encryptId + ' 0 R /ID [<00112233445566778899aabbccddeeff><00112233445566778899aabbccddeeff>]'
      : '') +
    ' >>\nstartxref\n' +
    xrefStart +
    '\n%%EOF\n';
  push(encoder.encode(trailer));

  const out = new Uint8Array(length);
  let cursor = 0;
  for (const chunk of chunks) {
    out.set(chunk, cursor);
    cursor += chunk.byteLength;
  }
  return out;
}
