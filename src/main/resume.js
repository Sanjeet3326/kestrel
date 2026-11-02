// Extract plain text from an uploaded resume (PDF, TXT, MD).
const fs = require('fs');
const path = require('path');

async function readResume(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  if (ext === '.pdf') {
    // Require the lib entry directly: pdf-parse's index.js runs a self-test when not required as a module.
    const pdfParse = require('pdf-parse/lib/pdf-parse.js');
    const data = await pdfParse(buf);
    return tidy(data.text);
  }
  if (['.txt', '.md', '.markdown'].includes(ext)) return tidy(buf.toString('utf8'));
  throw new Error('Unsupported resume format. Use PDF, TXT or MD.');
}

function tidy(text) {
  return String(text).replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

module.exports = { readResume, tidy };
