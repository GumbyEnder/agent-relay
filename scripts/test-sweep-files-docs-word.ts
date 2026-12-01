import assert from 'node:assert/strict';
import { documentToMarkdown } from '../src/lib/buzzy/artifact';
const sections = Array.from({length: 26}, (_, i) => ({heading: `section ${i}`, paragraphs: Array.from({length: 41}, (_, j) => `${i}-${j} ` + 'x'.repeat(4500) + 'END')}));

import { renderDocument } from '../src/lib/buzzy/artifact';
import JSZip from 'jszip';
(async () => {
  const rendered = await renderDocument({title:'test', sections}, {whole:true});
  assert.ok(rendered.ok && rendered.bytes);
  const zip = await JSZip.loadAsync(rendered.bytes);
  const xml = await zip.file('word/document.xml')!.async('string');
  assert.ok(xml.includes('section 25'));
  assert.ok(xml.includes('25-40 ' + 'x'.repeat(4500) + 'END'));
})();
