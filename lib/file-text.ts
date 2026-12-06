// Reads the text out of an uploaded document so the writer can use it. Images and scans have no
// text layer here, so they are stored but not read.
export const MAX_EVIDENCE_CHARS = 8000

export async function extractFileText(buffer: Buffer, fileName: string): Promise<string> {
  const name = fileName.toLowerCase()
  let text = ''
  try {
    if (name.endsWith('.pdf')) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const pdfParse = require('pdf-parse')
      text = ((await pdfParse(buffer)).text as string) || ''
    } else if (name.endsWith('.docx')) {
      const mammoth = await import('mammoth')
      text = (await mammoth.extractRawText({ buffer })).value || ''
    } else if (name.endsWith('.txt')) {
      text = buffer.toString('utf-8')
    }
  } catch {
    text = ''
  }
  return text.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, MAX_EVIDENCE_CHARS)
}
