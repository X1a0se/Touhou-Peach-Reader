/**
 * 测试用的极小 docx 生成器（含正文图片），不依赖第三方 zip 库。
 */

const encoder = new TextEncoder();

export interface ZipFixtureEntry {
  name: string;
  data: Uint8Array;
  /** 0 = 存储，8 = deflate-raw */
  method: 0 | 8;
  originalSize?: number;
}

export function buildZip(entries: readonly ZipFixtureEntry[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const originalSize = entry.originalSize ?? entry.data.byteLength;

    const localHeader = new Uint8Array(30);
    const local = new DataView(localHeader.buffer);
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, entry.method, true);
    local.setUint16(10, 0x21, true);
    local.setUint32(18, entry.data.byteLength, true);
    local.setUint32(22, originalSize, true);
    local.setUint16(26, name.byteLength, true);

    const localRecord = new Uint8Array(30 + name.byteLength + entry.data.byteLength);
    localRecord.set(localHeader, 0);
    localRecord.set(name, 30);
    localRecord.set(entry.data, 30 + name.byteLength);
    locals.push(localRecord);

    const centralHeader = new Uint8Array(46);
    const central = new DataView(centralHeader.buffer);
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(10, entry.method, true);
    central.setUint16(12, 0x21, true);
    central.setUint32(20, entry.data.byteLength, true);
    central.setUint32(24, originalSize, true);
    central.setUint16(28, name.byteLength, true);
    central.setUint32(42, offset, true);

    const centralRecord = new Uint8Array(46 + name.byteLength);
    centralRecord.set(centralHeader, 0);
    centralRecord.set(name, 46);
    centrals.push(centralRecord);

    offset += localRecord.byteLength;
  }

  const centralSize = centrals.reduce((sum, record) => sum + record.byteLength, 0);
  const endRecord = new Uint8Array(22);
  const end = new DataView(endRecord.buffer);
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + endRecord.byteLength);
  let cursor = 0;
  for (const record of [...locals, ...centrals, endRecord]) {
    out.set(record, cursor);
    cursor += record.byteLength;
  }
  return out;
}

export interface DocxParagraphSpec {
  text?: string;
  /** 段落里的图片关系 ID（r:embed / v:imagedata r:id） */
  imageRelationId?: string;
  /** Heading1..3 */
  headingLevel?: number;
}

export interface DocxFixtureSpec {
  paragraphs: readonly DocxParagraphSpec[];
  /** rId → 包内路径，例如 { rId1: 'media/a.png' } */
  relationships: Readonly<Record<string, string>>;
  images: Readonly<Record<string, Uint8Array>>;
  /** 默认按 relationships 的顺序写 rels，用于验证正文顺序优先 */
  relationshipOrder?: readonly string[];
}

function paragraphXml(spec: DocxParagraphSpec): string {
  const properties =
    spec.headingLevel === undefined
      ? ''
      : '<w:pPr><w:pStyle w:val="Heading' + spec.headingLevel + '"/></w:pPr>';
  const text = spec.text === undefined ? '' : '<w:r><w:t xml:space="preserve">' + spec.text + '</w:t></w:r>';
  const image =
    spec.imageRelationId === undefined
      ? ''
      : '<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="' +
        spec.imageRelationId +
        '"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>';
  return '<w:p>' + properties + text + image + '</w:p>';
}

export function makeDocx(spec: DocxFixtureSpec): Uint8Array {
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body>' +
    spec.paragraphs.map(paragraphXml).join('') +
    '</w:body></w:document>';

  const relIds = spec.relationshipOrder ?? Object.keys(spec.relationships);
  const relationships =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    relIds
      .map(
        (id) =>
          '<Relationship Id="' +
          id +
          '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="' +
          spec.relationships[id] +
          '"/>',
      )
      .join('') +
    '</Relationships>';

  const entries: ZipFixtureEntry[] = [
    { name: 'word/document.xml', data: encoder.encode(document), method: 0 },
    { name: 'word/_rels/document.xml.rels', data: encoder.encode(relationships), method: 0 },
  ];
  for (const [path, data] of Object.entries(spec.images)) {
    entries.push({ name: 'word/' + path, data, method: 0 });
  }
  return buildZip(entries);
}
