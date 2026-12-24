import test from 'node:test';
import assert from 'node:assert/strict';
import { extractPages, chunkText, chunkPages, topK } from './rag.js';

function makeMultiPagePdf(pageTexts) {
  const kids = [];
  const objects = [];
  // 1: Catalog, 2: Pages, 3: Font
  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  let nextId = 4;
  const pageObjs = [];
  for (const text of pageTexts) {
    const pageId = nextId++;
    const contentId = nextId++;
    kids.push(`${pageId} 0 R`);
    const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
    const stream = `BT /F1 12 Tf 72 720 Td (${escaped}) Tj ET\n`;
    pageObjs.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>\nendobj\n`
    );
    pageObjs.push(
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}endstream\nendobj\n`
    );
  }
  objects.push(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageTexts.length} >>\nendobj\n`);
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');
  objects.push(...pageObjs);

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

test('chunkText returns [] for empty or whitespace text', () => {
  assert.deepEqual(chunkText(''), []);
  assert.deepEqual(chunkText('  \n\t  '), []);
});

test('chunkText collapses whitespace for short text', () => {
  assert.deepEqual(chunkText('Hello   world\nfrom  RAG'), ['Hello world from RAG']);
});

test('chunkText overlaps and aligns subsequent chunk starts to word boundaries', () => {
  const words = Array.from({ length: 220 }, (_, i) => `token${i}`);
  const chunks = chunkText(words.join(' '), 800, 150);
  assert.ok(chunks.length >= 2);
  for (let i = 0; i < chunks.length; i++) {
    assert.ok(chunks[i].length <= 800);
    assert.ok(!chunks[i].startsWith(' ') && !chunks[i].endsWith(' '));
    if (i > 0) {
      assert.match(chunks[i], /^token\d+\b/, `chunk ${i} started mid-word: ${chunks[i].slice(0, 20)}`);
      const firstWord = chunks[i].split(' ')[0];
      assert.ok(chunks[i - 1].includes(firstWord), `chunk ${i} should overlap previous chunk`);
    }
  }
});

test('chunkPages preserves page numbers', () => {
  const out = chunkPages([
    { page: 1, text: 'First page content.' },
    { page: 2, text: 'Second page content.' },
  ]);
  assert.equal(out.length, 2);
  assert.deepEqual(out.map(c => c.page), [1, 2]);
});

test('topK ranks by dot product and handles k > length', () => {
  const ranked = topK(
    [1, 0],
    [
      { name: 'low', embedding: [0, 1] },
      { name: 'best', embedding: [0.9, 0.1] },
      { name: 'mid', embedding: [0.5, 0.5] },
    ],
    5
  );
  assert.deepEqual(ranked.map(r => r.name), ['best', 'mid', 'low']);
  assert.equal(ranked.length, 3);
  assert.ok(Math.abs(ranked[0].score - 0.9) < 1e-9);
});

test('extractPages reads multi-page PDF buffers with 1-based page numbers', async () => {
  const buf = makeMultiPagePdf(['Page one alpha', 'Page two beta']);
  const pages = await extractPages({ originalname: 'sample.pdf', buffer: buf });
  assert.equal(pages.length, 2);
  assert.equal(pages[0].page, 1);
  assert.match(pages[0].text, /Page one alpha/);
  assert.equal(pages[1].page, 2);
  assert.match(pages[1].text, /Page two beta/);
});

test('extractPages rejects unsupported extensions with 400', async () => {
  await assert.rejects(
    () => extractPages({ originalname: 'data.csv', buffer: Buffer.from('a,b') }),
    err => err.status === 400 && /PDF, TXT or MD/.test(err.message)
  );
});
