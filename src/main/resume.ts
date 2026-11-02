// Extract plain text from an uploaded resume (PDF, TXT, MD).
import fs from 'node:fs';
import path from 'node:path';

type PdfParse = (data: Buffer) => Promise<{ text: string }>;

export async function readResume(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  if (ext === '.pdf') {
    // Load the library entry directly: pdf-parse's index.js runs a self-test when it isn't required as a module.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const pdfParse = require('pdf-parse/lib/pdf-parse.js') as PdfParse;
    const data = await pdfParse(buf);
    return tidy(data.text);
  }
  if (['.txt', '.md', '.markdown'].includes(ext)) return tidy(buf.toString('utf8'));
  throw new Error('Unsupported resume format. Use PDF, TXT or MD.');
}

export function tidy(text: string): string {
  return String(text).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
