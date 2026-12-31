import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomFillSync } from 'node:crypto';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { fetchLimits, fileMost, readFile, readerFlags, readerLimits, readerSetting, whenRoom, type FileRead } from '../src/files.ts';
import { zip } from '../src/zip.ts';

type Read = Extract<FileRead, { text: string }>;

/** What a file says, when it's read. */
async function read(bytes: Uint8Array, at?: number): Promise<Read> {
  const file = await readFile(bytes, at);
  assert.ok('text' in file, `refused: ${'refused' in file && file.refused}`);
  return file;
}

/** A PDF of these pages: lines of text, a scan, both, or neither, written out by hand. */
function pdfOf(pages: { lines?: string[]; scan?: string; content?: string; more?: string }[], trailer = '', extra: string[] = []): Buffer {
  const objects: (string | Buffer)[] = ['<</Type/Catalog/Pages 2 0 R>>', '', '<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>', ...extra];
  const kids = pages.map(({ lines = [], scan, content = '', more = '' }) => {
    const text = `BT /F 12 Tf 14 TL 72 760 Td ${lines.map((line) => `(${line}) Tj T*`).join(' ')} ET`;
    let drawn = `${lines.length ? text : ''} ${content}`;
    let image = '';
    if (scan !== undefined) {
      const picture = scanOf(scan);
      objects.push(Buffer.concat([Buffer.from(`<</Type/XObject/Subtype/Image/Width 1240/Height 1754/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${picture.length}>>stream\n`), picture, Buffer.from('\nendstream')]));
      image = `/Scan ${objects.length} 0 R`;
      drawn = `q 595 0 0 842 0 0 cm /Scan Do Q ${drawn}`;
    }
    objects.push(`<</Length ${drawn.length}>>stream\n${drawn}\nendstream`);
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents ${objects.length} 0 R/Resources<</Font<</F 3 0 R>>/XObject<<${image}${extra.length ? '/Form 4 0 R' : ''}>>>>${more}>>`);
    return `${objects.length} 0 R`;
  });
  objects[1] = `<</Type/Pages/Count ${kids.length}/Kids[${kids.join(' ')}]>>`;
  const body = objects.map((object, index) => Buffer.concat([Buffer.from(`${index + 1} 0 obj\n`), Buffer.from(object as string, 'latin1'), Buffer.from('\nendobj\n')]));
  let offset = 9;
  const places = body.map((object) => `${String((offset += object.length) - object.length).padStart(10, '0')} 00000 n \n`);
  return Buffer.concat([Buffer.from('%PDF-1.7\n'), ...body, Buffer.from(`xref\n0 ${body.length + 1}\n0000000000 65535 f \n${places.join('')}trailer<</Size ${body.length + 1}/Root 1 0 R${trailer}>>\nstartxref\n${offset}\n%%EOF`)]);
}

/** A page as a scanner sends it, in the color its name says. */
function scanOf(color: string): Buffer {
  const canvas = createCanvas(1240, 1754);
  const context = canvas.getContext('2d');
  context.fillStyle = color;
  context.fillRect(0, 0, 1240, 1754);
  return canvas.toBuffer('image/jpeg', 80);
}

/** The red, green and blue in the middle of an image. */
async function middle(bytes: Uint8Array): Promise<number[]> {
  const image = await loadImage(Buffer.from(bytes));
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext('2d').drawImage(image, 0, 0);
  return [...canvas.getContext('2d').getImageData(image.width >> 1, image.height >> 1, 1, 1).data].slice(0, 3);
}

const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
/** A part's relations, by id: its type, and the part or address it names. */
const relations = (named: Record<string, [type: string, target: string]>) =>
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Object.entries(named)
    .map(([id, [type, target]]) => `<Relationship Id="${id}" Type="${office}/${type}" Target="${target}"${target.startsWith('http') ? ' TargetMode="External"' : ''}/>`)
    .join('')}</Relationships>`;
/** An Office file, from its main part and the others. */
const officeFile = (main: string, parts: Record<string, string>) => zip(Object.entries({ '_rels/.rels': relations({ r1: ['officeDocument', main] }), ...parts }));

const wordNames = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${office}"`;
const wordFile = (body: string, parts: Record<string, string> = {}) => officeFile('word/document.xml', { 'word/document.xml': `<?xml version="1.0"?><w:document ${wordNames}><w:body>${body}</w:body></w:document>`, ...parts });
/** A paragraph, with its properties. */
const p = (text: string, properties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const excelFile = (sheets: [name: string, rows: string, attributes?: string][], parts: { workbook?: string; styles?: string; strings?: string[] } = {}) =>
  officeFile('xl/workbook.xml', {
    'xl/workbook.xml': `<workbook xmlns:r="${office}">${parts.workbook ?? ''}<sheets>${sheets.map(([name, , attributes = ''], index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="s${index}" ${attributes}/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': relations({ a: ['styles', 'styles.xml'], b: ['sharedStrings', '/xl/sharedStrings.xml'], ...Object.fromEntries(sheets.map((_, index) => [`s${index}`, ['worksheet', `worksheets/sheet${index}.xml`]])) }),
    'xl/styles.xml': `<styleSheet>${parts.styles ?? ''}</styleSheet>`,
    'xl/sharedStrings.xml': `<sst>${(parts.strings ?? []).map((text) => `<si>${text}</si>`).join('')}</sst>`,
    ...Object.fromEntries(sheets.map(([, rows], index) => [`xl/worksheets/sheet${index}.xml`, `<worksheet><sheetData>${rows}</sheetData></worksheet>`])),
  });

const usual = { ...readerLimits };
after(() => Object.assign(readerLimits, usual));

test('a PDF reads page by page, with its lines, its columns and what is filled in', async () => {
  const field = '/Annots[<</Type/Annot/Subtype/Widget/FT/Tx/T(kontakt)/V(Gunnar Lie)/Rect[72 600 300 620]>>]';
  const file = await read(
    pdfOf([
      { lines: ['Faktura 118 fra Acme AS til Northwind AS, v/ Gunnar.', 'R\xe5dgivning p\xe5 Gj\xf8vik i mars, tolv timer til kr 1 450,00.'], content: 'BT /F 12 Tf 72 600 Td (Bel\xf8p) Tj 200 0 Td (17 400,00) Tj ET' },
      {},
      { lines: ['Betales innen 14. januar 2027 til konto 1234.56.78903, merket med 118.'], more: field },
    ]),
  );
  assert.deepEqual(file, {
    kind: 'pdf',
    parts: 3,
    imagePages: [],
    images: [],
    text: '[Page 1]\nFaktura 118 fra Acme AS til Northwind AS, v/ Gunnar.\nRådgivning på Gjøvik i mars, tolv timer til kr 1 450,00.\n\nBeløp\t17 400,00\n\n[Page 2, empty]\n\n[Page 3]\nBetales innen 14. januar 2027 til konto 1234.56.78903, merket med 118.\nkontakt: Gunnar Lie\n',
  });
});

test('reading on through a scan of five pages shows every page once, and its text stays the same', async () => {
  const colors = ['red', 'lime', 'blue', 'black', 'yellow'];
  const pdf = pdfOf([...colors.map((scan, index) => ({ scan, lines: [`Skannet ${index + 1}`] })), { lines: ['Vedlegg: Ana Berg i Acme har lest og godkjent avtalen med Northwind.'] }]);
  const first = await read(pdf);
  assert.match(first.text, /^\[Page 1, shown as an image\]\nSkannet 1\n\n\[Page 2, shown as an image\]/);
  assert.deepEqual(first.images.map(({ page }) => page), [1, 2, 3]);
  assert.equal(first.until, first.text.indexOf('[Page 4'));

  const next = await read(pdf, first.until);
  assert.equal(next.text, first.text);
  assert.deepEqual(next.images.map(({ page }) => page), [4, 5]);
  assert.equal(next.until, undefined);

  const seen = await Promise.all([...first.images, ...next.images].map(({ bytes }) => middle(bytes)));
  const wanted = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [0, 0, 0], [255, 255, 0]];
  seen.forEach((color, page) => color.forEach((part, index) => assert.ok(Math.abs(part - wanted[page][index]) < 12, `page ${page + 1} is ${color}`)));

  // From the middle of a line, that line's page is still shown.
  assert.deepEqual((await read(pdf, next.text.indexOf('[Page 5') + 9)).images.map(({ page }) => page), [5]);
  // Past the scan, nothing is.
  assert.deepEqual((await read(pdf, next.text.indexOf('Vedlegg'))).images, []);
});

test('a scan with a stamp from signing it is still shown as an image, with the stamp’s text', async () => {
  const stamp = 'DocuSign Envelope ID: 8F3A9C1E-4B2D-4E6F-9A1B-2C3D4E5F6A7B';
  const file = await read(pdfOf([{ scan: 'lime', lines: [stamp, 'Signert av Ana Berg og Gunnar Lie i Bergen 15. januar 2027'] }]));
  assert.ok(file.text.startsWith(`[Page 1, shown as an image]\n${stamp}\n`), file.text);
  assert.deepEqual(file.images.map(({ page }) => page), [1]);
});

test('numbers in columns close together never read as one', async () => {
  // Twelve points between cells set in twelve points: a wide space, not a word's.
  const cells = [['Timer', 72], ['2', 118], ['450,00', 136.7], ['900,00', 182]] as const;
  const file = await read(pdfOf([{ content: `BT /F 12 Tf ${cells.map(([text, x]) => `1 0 0 1 ${x} 600 Tm (${text}) Tj`).join(' ')} ET` }]));
  assert.match(file.text, /2\t450,00\t900,00/);
});

test('a page whose image is too large to unpack isn’t shown as if it were blank', async () => {
  const image = '<</Type/XObject/Subtype/Image/Width 8000/Height 8000/ColorSpace/DeviceGray/BitsPerComponent 8/Length 0>>stream\n\nendstream';
  const file = await read(pdfOf([{ content: 'q 595 0 0 842 0 0 cm /Form Do Q' }], '', [image]));
  assert.deepEqual(file.imagePages, [{ page: 1, at: 0 }]);
  assert.deepEqual(file.images, []);
});

test('a page that only draws, without an image or text, is shown as an image', async () => {
  const file = await read(pdfOf([{ content: '1 0 0 rg 100 100 400 600 re f' }]));
  assert.equal(file.text, '[Page 1, shown as an image]\n');
  assert.equal(file.images.length, 1);
});

test('the images of one reading take at most about 700 KB, however detailed they are', async () => {
  const canvas = createCanvas(3000, 2000);
  const context = canvas.getContext('2d');
  const pixels = context.createImageData(3000, 2000);
  randomFillSync(pixels.data);
  context.putImageData(pixels, 0, 0);
  const { kind, text, images } = await read(canvas.toBuffer('image/jpeg', 90));
  assert.equal(kind, 'image');
  assert.equal(text, '');
  assert.ok(images[0].bytes.length <= 700_000, `${images[0].bytes.length} bytes`);
});

test('a photo is turned the way it was taken and made smaller, and a small screenshot stays as sharp', async () => {
  const canvas = createCanvas(3200, 1600);
  const photo = canvas.toBuffer('image/jpeg', 80);
  // A phone held upright says so beside the picture.
  const upright = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000600000000000000', 'hex');
  const [taken] = (await read(Buffer.concat([photo.subarray(0, 2), upright, photo.subarray(2)]))).images;
  const image = await loadImage(Buffer.from(taken.bytes));
  assert.deepEqual([image.width, image.height, taken.type], [784, 1568, 'image/jpeg']);

  const [shot] = (await read(createCanvas(300, 200).toBuffer('image/png'))).images;
  assert.equal(shot.type, 'image/png');
  assert.equal((await loadImage(Buffer.from(shot.bytes))).width, 300);
});

test('a Word file reads with its headings, numbered clauses, links, table and notes', async () => {
  const list = (level: number) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`;
  const file = await read(
    await wordFile(
      p('Avtale mellom Acme og Northwind', '<w:pStyle w:val="Overskrift1"/>') +
        p('Pris', '<w:pStyle w:val="Overskrift2"/>') +
        p('Beløpet er kr 245 000.', list(0)) +
        p('Mva kommer i tillegg.', list(1)) +
        p('Frakt også.', list(1)) +
        p('Forfall er 14 dager.', list(0)) +
        '<w:p><w:r><w:t>Se </w:t></w:r><w:hyperlink r:id="link"><w:r><w:t>vilkårene</w:t></w:r></w:hyperlink><w:r><w:footnoteReference w:id="7"/></w:r></w:p>' +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> HYPERLINK "https://acme.example/pris" </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>prisliste</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
        `<w:tbl><w:tr><w:tc>${p('Vare')}</w:tc><w:tc>${p('Kr')}</w:tc></w:tr><w:tr><w:tc>${p('Blåbær')}${p('frosne')}</w:tc><w:tc>${p('48 | 50')}</w:tc></w:tr></w:tbl>` +
        '<w:p><w:r><w:drawing><blip/></w:drawing></w:r></w:p>',
      {
        'word/_rels/document.xml.rels': relations({ s: ['styles', 'styles.xml'], n: ['numbering', 'numbering.xml'], f: ['footnotes', 'footnotes.xml'], h: ['header', 'header1.xml'], h2: ['header', 'header2.xml'], g: ['footer', 'footer1.xml'], link: ['hyperlink', 'https://acme.example/vilkår'] }),
        'word/styles.xml': `<w:styles ${wordNames}><w:style w:styleId="Overskrift1"><w:name w:val="heading 1"/></w:style><w:style w:styleId="Overskrift2"><w:name w:val="Egen"/><w:basedOn w:val="Mal"/></w:style><w:style w:styleId="Mal"><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>`,
        'word/numbering.xml': `<w:numbering ${wordNames}><w:abstractNum w:abstractNumId="4"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="4"/></w:num></w:numbering>`,
        'word/footnotes.xml': `<w:footnotes ${wordNames}><w:footnote w:id="0" w:type="separator">${p('')}</w:footnote><w:footnote w:id="7">${p('Sist endret i mars.')}</w:footnote></w:footnotes>`,
        'word/header1.xml': `<w:hdr ${wordNames}>${p('Acme AS, fortrolig')}</w:hdr>`,
        'word/header2.xml': `<w:hdr ${wordNames}>${p('Acme AS, fortrolig')}</w:hdr>`,
        'word/footer1.xml': `<w:ftr ${wordNames}>${p('2')}</w:ftr>`,
      },
    ),
  );
  assert.equal(file.kind, 'word');
  assert.equal(
    file.text,
    `Header: Acme AS, fortrolig

# Avtale mellom Acme og Northwind

## Pris

1. Beløpet er kr 245 000.
  1.a) Mva kommer i tillegg.
  1.b) Frakt også.
2. Forfall er 14 dager.
Se [vilkårene](https://acme.example/vilkår)[^1]
[prisliste](https://acme.example/pris)

| Vare | Kr |
| --- | --- |
| Blåbær<br>frosne | 48 \\| 50 |

[^1]: Sist endret i mars.

[Not read: 1 picture]
`,
  );
});

test('a Word file says what it says now, without what was deleted, and its comments with who made them', async () => {
  const { text } = await read(
    await wordFile(
      '<w:p><w:r><w:t xml:space="preserve">Prisen er kr </w:t></w:r><w:del w:author="Ana Berg"><w:r><w:delText>90 000</w:delText></w:r></w:del><w:ins w:author="Ana Berg"><w:r><w:t>80 000</w:t></w:r></w:ins><w:r><w:commentReference w:id="3"/></w:r></w:p>' +
        `<w:tbl><w:tr><w:tc>${p('Post')}</w:tc></w:tr><w:tr><w:trPr><w:del w:author="Ana Berg"/></w:trPr><w:tc>${p('Strøket')}</w:tc></w:tr></w:tbl>`,
      {
        'word/_rels/document.xml.rels': relations({ c: ['comments', 'comments.xml'] }),
        'word/comments.xml': `<w:comments ${wordNames}><w:comment w:id="3" w:author="Gunnar Lie">${p('Er dette med mva?')}</w:comment></w:comments>`,
      },
    ),
  );
  assert.equal(text, 'Prisen er kr 80 000[Comment 1]\n\n| Post |\n| --- |\n\n[Comment 1] Gunnar Lie: Er dette med mva?\n');
});

test('an Excel file reads as a person sees its cells, and each can be pointed at', async () => {
  const styles =
    '<numFmts><numFmt numFmtId="164" formatCode="dd\\.mm\\.yyyy;@"/><numFmt numFmtId="165" formatCode="#,##0.00\\ &quot;dollar&quot;"/><numFmt numFmtId="166" formatCode="[h]:mm"/><numFmt numFmtId="167" formatCode="[Red]yyyy\\-mm\\-dd\\ hh:mm"/></numFmts>' +
    `<cellStyleXfs><xf numFmtId="9"/></cellStyleXfs><cellXfs>${[0, 14, 164, 10, 165, 166, 167, 20].map((id) => `<xf numFmtId="${id}"/>`).join('')}</cellXfs>`;
  const file = await read(
    await excelFile(
      [
        [
          'Budsjett &amp; plan',
          '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>Andel</t></is></c></row>' +
            '<row r="2"/><row r="3"><c r="A3" s="1"><v>46082</v></c><c r="B3"><f>B1+B2</f><v>0.30000000000000004</v></c><c r="C3" s="3"><v>0.07</v></c><c r="D3"/></row>' +
            '<row r="4"><c r="A4" s="2"><v>46082</v></c><c r="B4" s="4"><v>450000.5</v></c><c r="C4" t="b"><v>1</v></c><c r="F4" t="e"><v>#DIV/0!</v></c></row>' +
            '<row r="5"><c r="A5" s="6"><v>46082.604166666664</v></c><c r="B5" s="5"><v>1.25</v></c><c r="C5" s="7"><v>0.5</v></c><c r="F5"><f>SUM(B3:B4)</f></c></row>',
        ],
        ['Satser', '<row r="9"><c r="B9"><v>1450</v></c></row>', 'state="hidden"'],
        ['Tom', ''],
      ],
      { styles, strings: ['<t>Dato</t>', '<r><t xml:space="preserve">Beløp </t></r><r><t>i kr</t></r><rPh><t>uttale</t></rPh>'] },
    ),
  );
  assert.deepEqual([file.kind, file.parts], ['excel', 3]);
  assert.equal(
    file.text,
    `[Sheet 1: Budsjett & plan]
|  | A | B | C | F |
| --- | --- | --- | --- | --- |
| 1 | Dato | Beløp i kr | Andel |
| 3 | 2026-03-01 | 0.3 | 7% |
| 4 | 2026-03-01 | 450000.5 | TRUE | #DIV/0! |
| 5 | 2026-03-01 14:30 | 30:00 | 12:00 | =SUM(B3:B4) |

[Sheet 2: Satser, hidden]
|  | B |
| --- | --- |
| 9 | 1450 |

[Sheet 3: Tom, empty]
`,
  );

  // Excel for Mac once counted days from 1904.
  const old = await excelFile([['Ark1', '<row r="1"><c r="A1" s="1"><v>44620</v></c></row>']], { styles, workbook: '<workbookPr date1904="1"/>' });
  assert.match((await read(old)).text, /\| 1 \| 2026-03-01 \|/);
});

test('cells at the far corners of a sheet take no more room than others', async () => {
  const { text } = await read(await excelFile([['Ark1', '<row r="1"><c r="A1"><v>1</v></c></row><row r="1048576"><c r="XFD1048576"><v>2</v></c></row>']]));
  assert.equal(text, '[Sheet 1: Ark1]\n|  | A | XFD |\n| --- | --- | --- |\n| 1 | 1 |\n| 1048576 |  | 2 |\n');
});

test('a PowerPoint file reads slide by slide in the order they are shown, with notes', async () => {
  const names = `xmlns:a="a" xmlns:p="p" xmlns:r="${office}"`;
  const shape = (text: string, kind = '', level = 0) => `<p:sp><p:nvSpPr><p:nvPr><p:ph type="${kind}"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:pPr lvl="${level}"/><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const slide = (shapes: string, attributes = '') => `<p:sld ${names} ${attributes}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`;
  const file = await read(
    await officeFile('ppt/presentation.xml', {
      'ppt/presentation.xml': `<p:presentation ${names}><p:sldIdLst><p:sldId id="256" r:id="two"/><p:sldId id="257" r:id="one"/></p:sldIdLst></p:presentation>`,
      'ppt/_rels/presentation.xml.rels': relations({ one: ['slide', 'slides/slide1.xml'], two: ['slide', 'slides/slide2.xml'] }),
      'ppt/slides/slide1.xml': slide('<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Januar</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>kr 350 000</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame>', 'show="0"'),
      'ppt/slides/slide2.xml': slide(shape('Opp 12 % i år', '', 1) + shape('3', 'sldNum') + shape('Salget hos Northwind', 'title') + '<p:pic><a:blip/></p:pic><p:pic><a:blip/></p:pic>'),
      'ppt/slides/_rels/slide2.xml.rels': relations({ n: ['notesSlide', '../notesSlides/notesSlide1.xml'] }),
      'ppt/notesSlides/notesSlide1.xml': `<p:notes ${names}>${shape('Takk Gunnar først.', 'body')}${shape('1', 'sldNum')}</p:notes>`,
    }),
  );
  assert.deepEqual([file.kind, file.parts], ['powerpoint', 2]);
  assert.equal(file.text, '[Slide 1]\n# Salget hos Northwind\n- Opp 12 % i år\nNotes: Takk Gunnar først.\n\n[Slide 2, hidden]\n| Januar | kr 350 000 |\n| --- | --- |\n\n[Not read: 2 pictures]\n');
});

test('text reads in the encoding it was written in', async () => {
  const csv = 'Navn;Beløp\r\nGunnar Lie på Gjøvik;kr 1 200,50\r\n';
  const wanted = { kind: 'text', text: 'Navn;Beløp\nGunnar Lie på Gjøvik;kr 1 200,50\n', images: [] };
  assert.deepEqual(await read(Buffer.from(csv)), wanted);
  assert.deepEqual(await read(Buffer.from(`\ufeff${csv}`)), wanted);
  assert.deepEqual(await read(Buffer.from(`\ufeff${csv}`, 'utf16le')), wanted);
  assert.deepEqual(await read(Buffer.from(`\ufeff${csv}`, 'utf16le').swap16()), wanted);
  // As Excel on Windows writes it.
  assert.deepEqual(await read(Buffer.from(csv, 'latin1')), wanted);
});

test('a text too long to read whole says so', async () => {
  const { text, cut } = await read(Buffer.from('Ana i Acme skrev til Gunnar.\n'.repeat(100_000)));
  assert.equal(text.length, 2_000_000);
  assert.equal(cut, true);
});

test('a file Homing can’t read says why', async () => {
  const old = Buffer.from('d0cf11e0a1b11ae1', 'hex');
  const refused: [string, Uint8Array, FileRead][] = [
    ['nothing in it', new Uint8Array(), { refused: 'empty' }],
    ['a PDF with a password', pdfOf([{ lines: ['Hemmelig'] }], `/ID[<00><00>]/Encrypt<</Filter/Standard/V 2/R 3/Length 128/P -4/O<${'ab'.repeat(32)}>/U<${'cd'.repeat(32)}>>>`), { refused: 'locked' }],
    ['a Word file with a password', Buffer.concat([old, Buffer.alloc(1000), Buffer.from('EncryptedPackage', 'utf16le')]), { refused: 'locked' }],
    ['an old Word file', Buffer.concat([old, Buffer.alloc(1000)]), { refused: 'unsupported' }],
    ['a zip', await zip([['avtale.txt', 'Hei']]), { refused: 'unsupported' }],
    ['a photo from an iPhone', Buffer.concat([Buffer.from('\0\0\0\x18ftypheic'), randomBytes(500)]), { refused: 'unsupported' }],
    ['anything else', randomBytes(5000), { refused: 'unsupported' }],
    ['a PDF cut short', Buffer.from('%PDF-1.7\n1 0 obj'), { refused: 'broken' }],
    ['a photo cut short', scanOf('red').subarray(0, 100), { refused: 'broken' }],
    ['more than 20 MB', new Uint8Array(fileMost + 1), { refused: 'too much' }],
  ];
  for (const [what, bytes, answer] of refused) assert.deepEqual(await readFile(bytes), answer, what);
});

test('a file made to unpack to far more than it holds is refused', async () => {
  const bomb = await excelFile([['Ark1', ' '.repeat(140 * 1024 * 1024)]]);
  assert.ok(bomb.length < 1024 * 1024);
  assert.deepEqual(await readFile(bomb), { refused: 'too much' });

  // An image that says it's 30,000 by 30,000 pixels is never unpacked.
  const huge = createCanvas(10, 10).toBuffer('image/png');
  huge.writeUInt32BE(30_000, 16);
  huge.writeUInt32BE(30_000, 20);
  assert.deepEqual(await readFile(huge), { refused: 'too much' });
});

test('a Word file can’t define words of its own that grow, or nest without end', async () => {
  const laughs = await officeFile('word/document.xml', { 'word/document.xml': `<!DOCTYPE d [<!ENTITY a "ha"><!ENTITY b "&a;&a;">]><w:document ${wordNames}><w:body>${p('&b;')}</w:body></w:document>` });
  assert.deepEqual(await readFile(laughs), { refused: 'broken' });
  assert.deepEqual(await readFile(await wordFile('<w:sdt>'.repeat(300) + '</w:sdt>'.repeat(300))), { refused: 'broken' });
});

/** A PDF whose page draws a form that draws the next ten times, and so on: a small file that would take years. */
const endless = () => {
  const forms = Array.from({ length: 12 }, (_, index) => {
    const draws = index === 11 ? 'BT /F 9 Tf (Hei) Tj ET' : '/Form Do '.repeat(10);
    return `<</Type/XObject/Subtype/Form/BBox[0 0 9 9]/Resources<</Font<</F 3 0 R>>/XObject<</Form ${index + 5} 0 R>>>>/Length ${draws.length}>>stream\n${draws}\nendstream`;
  });
  return pdfOf([{ content: '/Form Do' }], '', forms);
};

test('a Word form shows which boxes are ticked, and a contract its clauses as Word numbers them', async () => {
  const at = (level: number) => `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>`;
  const box = (ticked: number, text: string) =>
    `<w:p><w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox><w:default w:val="0"/><w:checked w:val="${ticked}"/></w:checkBox></w:ffData></w:fldChar></w:r><w:r><w:instrText> FORMCHECKBOX </w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> ${text}</w:t></w:r></w:p>`;
  const level = (number: number, format: string, text: string, legal = '') => `<w:lvl w:ilvl="${number}"><w:start w:val="1"/><w:numFmt w:val="${format}"/>${legal}<w:lvlText w:val="${text}"/></w:lvl>`;
  const file = await read(
    await wordFile(
      p('Definisjoner', at(0)) + p('Betaling', at(0)) + p('Forfall er 14 dager.', at(1)) + box(1, 'Ja, jeg godtar vilkårene') + box(0, 'Nei') + '<w:p><w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r><w:r><w:t xml:space="preserve"> Levert</w:t></w:r></w:p>',
      {
        'word/_rels/document.xml.rels': relations({ n: ['numbering', 'numbering.xml'] }),
        'word/numbering.xml': `<w:numbering ${wordNames}><w:abstractNum w:abstractNumId="4">${level(0, 'upperRoman', 'Artikkel %1')}${level(1, 'decimal', '%1.%2', '<w:isLgl/>')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="4"/></w:num></w:numbering>`,
      },
    ),
  );
  for (const line of ['Artikkel II Betaling', '2.1 Forfall er 14 dager.', '☒ Ja, jeg godtar vilkårene', '☐ Nei', '✓ Levert']) assert.ok(file.text.includes(line), file.text);
});

test('a file that would take forever is stopped, and others are read meanwhile', async () => {
  readerLimits.time = 2500;
  try {
    const started = Date.now();
    const slow = readFile(endless());
    const { text } = await read(Buffer.from('Ana har svart Gunnar.'));
    assert.equal(text, 'Ana har svart Gunnar.\n');
    assert.ok(Date.now() - started < 2500, 'the other waited');
    assert.deepEqual(await slow, { refused: 'too slow' });
  } finally {
    Object.assign(readerLimits, usual);
  }
});

test('two files are read at once, and one that waits too long for its turn is told so', async () => {
  Object.assign(readerLimits, { time: 2500, wait: 300 });
  try {
    const slow = [readFile(endless()), readFile(endless())];
    assert.deepEqual(await readFile(Buffer.from('Hei')), { refused: 'busy' });
    await Promise.all(slow);
    assert.equal((await read(Buffer.from('Hei'))).text, 'Hei\n');
  } finally {
    Object.assign(readerLimits, usual);
  }
});

test('a file that takes more memory than it may is stopped, and Homing goes on', async () => {
  readerLimits.heap = 40;
  try {
    const strings = Array.from({ length: 600_000 }, (_, number) => `<t>Kunde ${number} hos Acme</t>`);
    const file = await readFile(await excelFile([['Ark1', '']], { strings }));
    assert.equal('refused' in file && file.refused, 'too much');
  } finally {
    Object.assign(readerLimits, usual);
  }
});

test('one person’s files wait for each other, and leave room for someone else’s', async () => {
  const usualWait = fetchLimits.wait;
  fetchLimits.wait = 200;
  try {
    let done = () => {};
    const held = new Promise<void>((resolve) => (done = resolve));
    const anas = Array.from({ length: fetchLimits.each }, () => whenRoom('ana', () => held));
    let fetched = false;
    assert.equal(await whenRoom('ana', async () => (fetched = true)), 'busy');
    assert.equal(fetched, false, 'nothing is fetched while it waits');
    assert.equal(await whenRoom('ben', async () => 'read'), 'read');
    const next = whenRoom('ana', async () => 'read');
    done();
    assert.equal(await next, 'read');
    await Promise.all(anas);
  } finally {
    fetchLimits.wait = usualWait;
  }
});

test('what reads a file gets none of Homing’s settings, and nowhere to print', () => {
  process.env.HOMING_SECRET_IN_TEST = 'a secret';
  try {
    const { stdio, ...setting } = readerSetting();
    assert.deepEqual(stdio, ['ignore', 'ignore', 'ignore', 'ipc']);
    const { stdout } = spawnSync(process.execPath, ['-p', 'JSON.stringify(process.env)'], { ...setting, encoding: 'utf8' });
    assert.doesNotMatch(stdout, /HOMING|PATH|DATABASE/);
  } finally {
    delete process.env.HOMING_SECRET_IN_TEST;
  }
});

test('a reader that can’t start is Homing’s fault, never said to be the file’s', async () => {
  const usualNode = process.execPath;
  process.execPath = '/nowhere/node';
  try {
    await assert.rejects(readFile(Buffer.from('Hei')), /The process that reads files didn't start/);
  } finally {
    process.execPath = usualNode;
  }
});

test('what reads a file can open nothing but Homing’s code', () => {
  const tried = (code: string) => spawnSync(process.execPath, [...readerFlags(), '-e', code], { env: {}, encoding: 'utf8' });
  const src = fileURLToPath(new URL('../src/files.ts', import.meta.url));
  assert.equal(tried(`fs.readFileSync(${JSON.stringify(src)})`).status, 0);
  for (const path of ['/etc/hosts', fileURLToPath(import.meta.url), fileURLToPath(new URL('../.env', import.meta.url))]) {
    assert.match(tried(`fs.readFileSync(${JSON.stringify(path)})`).stderr, /ERR_ACCESS_DENIED/, path);
  }
  assert.match(tried(`fs.writeFileSync(${JSON.stringify(`${src}.new`)}, '')`).stderr, /ERR_ACCESS_DENIED/);
  assert.match(tried('child_process.spawnSync("ls")').stderr, /ERR_ACCESS_DENIED/);
});
