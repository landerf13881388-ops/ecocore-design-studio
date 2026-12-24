/**
 * Minimal PDF writer with embedded JPEG page images.
 *
 * The studio exports vector-perfect SVG and pixel-perfect PNG; PDF lands
 * between them as fixed pages wrapping high-resolution renders. Writing
 * the container by hand keeps the exporter dependency-free: a PDF file is
 * plain ASCII objects plus binary streams, and every offset is knowable
 * while assembling.
 *
 * `buildMultiPagePdf` is the Figma "Export frames to PDF" shape: one page
 * per frame. `buildSinglePagePdf` is the N=1 case with an identical object
 * layout, so both share the exact assembly code.
 */

const ASCII = new TextEncoder();

function ascii(text: string): Uint8Array {
  return ASCII.encode(text);
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2);
}

export interface PdfPageImage {
  /** JPEG-encoded image bytes (DCTDecode streams verbatim). */
  readonly jpeg: Uint8Array;
  /** Source pixel size of the image. */
  readonly widthPx: number;
  readonly heightPx: number;
}

export interface MultiPagePdfParams {
  readonly pages: readonly PdfPageImage[];
  /** Optional document title for the Info dictionary. */
  readonly title?: string;
}

export interface SinglePagePdfParams extends PdfPageImage {
  /** Optional document title for the Info dictionary. */
  readonly title?: string;
}

function validatePage(page: PdfPageImage, index: number): void {
  if (page.jpeg.length === 0) {
    throw new RangeError(`PDF export page ${index + 1} needs JPEG bytes`);
  }
  if (!(page.widthPx > 0) || !(page.heightPx > 0)) {
    throw new RangeError(`PDF export page ${index + 1} needs a positive size`);
  }
}

/**
 * Builds a PDF whose page boxes match their images at 96 dpi (1px = 0.75pt).
 * Each image fills its page exactly, so an export scale only controls the
 * embedded raster resolution.
 *
 * Object layout: 1 catalog, 2 pages tree, then (page, image, content) per
 * page, then the Info dictionary last — the single-page case is byte-layout
 * identical to the historical 6-object file.
 */
export function buildMultiPagePdf(params: MultiPagePdfParams): Uint8Array {
  const pages = params.pages;
  if (pages.length === 0) throw new RangeError('PDF export needs at least one page');
  pages.forEach(validatePage);

  const pageWidths = pages.map((page) => formatNumber(page.widthPx * 0.75));
  const pageHeights = pages.map((page) => formatNumber(page.heightPx * 0.75));
  // Page object numbers: 3, 6, 9, …
  const pageObjectNumbers = pages.map((_, index) => 3 + index * 3);
  const kids = pageObjectNumbers.map((number) => `${number} 0 R`).join(' ');

  const objects: Uint8Array[] = [];
  // 1: catalog
  objects.push(ascii('<< /Type /Catalog /Pages 2 0 R >>'));
  // 2: pages tree
  objects.push(ascii(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`));
  pages.forEach((page, index) => {
    const pageWidth = pageWidths[index]!;
    const pageHeight = pageHeights[index]!;
    // 3+3i: page
    objects.push(
      ascii(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] ` +
          `/Resources << /XObject << /Im0 ${pageObjectNumbers[index]! + 1} 0 R >> ` +
          `/ProcSet [/PDF /ImageC] >> /Contents ${pageObjectNumbers[index]! + 2} 0 R >>`,
      ),
    );
    // 4+3i: image xobject (binary stream appended below)
    const imageDict = ascii(
      `<< /Type /XObject /Subtype /Image /Width ${Math.round(page.widthPx)} ` +
        `/Height ${Math.round(page.heightPx)} /ColorSpace /DeviceRGB /BitsPerComponent 8 ` +
        `/Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`,
    );
    objects.push(concat([imageDict, page.jpeg, ascii('\nendstream')]));
    // 5+3i: content stream — the image matrix maps unit space onto the page box.
    const content = ascii(`q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im0 Do Q`);
    objects.push(
      concat([ascii(`<< /Length ${content.length} >>\nstream\n`), content, ascii('\nendstream')]),
    );
  });

  // Last: info dictionary with the escaped title.
  const escapedTitle = (params.title ?? 'Studio Export')
    .replace(/[^ -~]/g, ' ')
    .replace(/([()\\])/g, '\\$1');
  objects.push(ascii(`<< /Title (${escapedTitle}) /Producer (Studio) >>`));

  const chunks: Uint8Array[] = [ascii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  const offsets: number[] = [];
  let running = chunks[0]!.length;
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(running);
    const body = objects[index]!;
    const header = `${index + 1} 0 obj\n`;
    chunks.push(ascii(header));
    chunks.push(body);
    chunks.push(ascii('\nendobj\n'));
    running += body.length + header.length + '\nendobj\n'.length;
  }

  const xrefOffset = running;
  const count = objects.length + 1;
  const xrefLines: string[] = [`xref\n0 ${count}\n0000000000 65535 f \n`];
  for (const offset of offsets) {
    xrefLines.push(`${String(offset).padStart(10, '0')} 00000 n \n`);
  }
  chunks.push(ascii(xrefLines.join('')));
  chunks.push(
    ascii(
      `trailer\n<< /Size ${count} /Root 1 0 R /Info ${objects.length} 0 R >>\n` +
        `startxref\n${xrefOffset}\n%%EOF\n`,
    ),
  );
  return concat(chunks);
}

/** Single-page convenience wrapper with the same 6-object layout as always. */
export function buildSinglePagePdf(params: SinglePagePdfParams): Uint8Array {
  const { jpeg, widthPx, heightPx, title } = params;
  return buildMultiPagePdf({
    pages: [{ jpeg, widthPx, heightPx }],
    ...(title === undefined ? {} : { title }),
  });
}
