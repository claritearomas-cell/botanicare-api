import { Router } from 'express';
import multer from 'multer';
import { execSync } from 'child_process';
import { writeFileSync, readFileSync, mkdirSync, rmSync, readdirSync } from 'fs';
import { join } from 'path';
import { authMiddleware, AuthRequest } from '../middleware/auth';

const router = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// Types
interface MateriaPrimaOP {
  nome: string;
  sku: string;
  quantidadeEstrutura: number;
  quantidadeTotal: number;
  unidade: string;
}

interface OrdemProducao {
  numero: number;
  produto: string;
  sku: string;
  quantidade: number;
  dataInicio: string;
  dataPrevista: string;
  composicao: MateriaPrimaOP[];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseDate(dateStr: string): string {
  const match = dateStr.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (match) return `${match[3]}-${match[2]}-${match[1]}`;
  return dateStr;
}

function parseNumber(str: string): number {
  if (!str) return 0;
  // Handle Brazilian format: 1.234,56 → 1234.56
  return parseFloat(str.replace(/\./g, '').replace(',', '.')) || 0;
}

// ─── Extract text via OCR ────────────────────────────────────────────────────

function extractTextFromPdf(buffer: Buffer): string[] {
  const tmpDir = join('/tmp', `pdf-ocr-${Date.now()}`);
  mkdirSync(tmpDir, { recursive: true });

  try {
    // Save PDF to temp file
    const pdfPath = join(tmpDir, 'input.pdf');
    writeFileSync(pdfPath, buffer);

    // Convert PDF pages to images using pdftoppm
    execSync(`pdftoppm -png -r 300 "${pdfPath}" "${join(tmpDir, 'page')}"`, { timeout: 30000 });

    // Get all generated page images
    const files = readdirSync(tmpDir)
      .filter(f => f.startsWith('page') && f.endsWith('.png'))
      .sort();

    console.log(`[PDF-OCR] Generated ${files.length} page images`);

    // OCR each page
    const pageTexts: string[] = [];
    for (const file of files) {
      const imgPath = join(tmpDir, file);
      try {
        const text = execSync(
          `tesseract "${imgPath}" stdout -l por --psm 6 2>/dev/null`,
          { timeout: 30000, maxBuffer: 5 * 1024 * 1024 }
        ).toString();
        pageTexts.push(text);
        console.log(`[PDF-OCR] ${file}: ${text.length} chars extracted`);
      } catch (err) {
        console.warn(`[PDF-OCR] Failed OCR on ${file}`);
        pageTexts.push('');
      }
    }

    return pageTexts;
  } finally {
    // Cleanup
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  }
}

// ─── Parse composition table ─────────────────────────────────────────────────

function extrairComposicao(texto: string): MateriaPrimaOP[] {
  const materias: MateriaPrimaOP[] = [];

  // Find composition section
  const composicaoIdx = texto.search(/Composi[cçg][aãâ]o/i);
  if (composicaoIdx === -1) return materias;

  const block = texto.substring(composicaoIdx);
  const lines = block.split('\n').map(l => l.trim()).filter(Boolean);

  // Look for lines that have a product name, SKU (3-4 digits), and quantities with units
  for (const line of lines) {
    // Stop at "Etapas" or "Observa" sections
    if (line.match(/^(Etapas|Observa[cçg])/i)) break;

    // Pattern: anything ... SKU(3-4 digits) ... number Unit ... number Unit
    // Be flexible with OCR artifacts
    const match = line.match(
      /(.+?)\s+(\d{3,4})\s+([\d.,]+)\s*(Kg|KG|kg|Un|UN|un|L|ML|ml|G|MG|mg)\s+([\d.,]+)\s*(Kg|KG|kg|Un|UN|un|L|ML|ml|G|MG|mg)/
    );

    if (match) {
      const nome = match[1].replace(/\s+/g, ' ').trim();
      if (nome.match(/^(Produto|C[oó]digo|Qtd|Quantidade)/i)) continue;

      materias.push({
        nome,
        sku: match[2],
        quantidadeEstrutura: parseNumber(match[3]),
        quantidadeTotal: parseNumber(match[5]),
        unidade: match[6].toUpperCase() === 'KG' ? 'KG' : match[6].toUpperCase() === 'UN' ? 'UN' : match[6].toUpperCase(),
      });
    }
  }

  return materias;
}

// ─── Parse orders from text ──────────────────────────────────────────────────

function parseOrdens(pageTexts: string[]): OrdemProducao[] {
  const ordens: OrdemProducao[] = [];

  for (const text of pageTexts) {
    if (!text || text.length < 30) continue;

    // Find order number - flexible patterns for OCR
    const numMatch = text.match(/Ordem\s+de\s+Produ[cçg][aãâ]o\s*N[°ºo]?\s*(\d+)/i)
      || text.match(/Ordem\s+.*?Produ[cçg].*?(\d{1,4})/i);
    if (!numMatch) continue;

    const numero = parseInt(numMatch[1]);
    if (numero === 0) continue;

    // Extract product name
    let produto = '';
    const produtoMatch = text.match(/Produto\s+(.+?)(?:\s*Data\s*in[ií]cio|\s*C[oó]digo)/si)
      || text.match(/Produto\s+(.+?)$/mi);
    if (produtoMatch) {
      produto = produtoMatch[1].replace(/\s+/g, ' ').trim();
    }

    // Extract SKU
    const skuMatch = text.match(/C[oó]digo\s*\(SKU\)\s*(\d+)/i)
      || text.match(/SKU\)?\s*(\d{3,4})/i);
    const sku = skuMatch ? skuMatch[1] : '';

    // Extract quantity
    const qtdMatch = text.match(/Quantidade\s+([\d.,]+)/i);
    const quantidade = qtdMatch ? parseNumber(qtdMatch[1]) : 0;

    // Extract dates
    const dataInicioMatch = text.match(/Data\s*in[ií]cio\s*(\d{2}\/\d{2}\/\d{4})/i)
      || text.match(/in[ií]cio\s*(\d{2}\/\d{2}\/\d{4})/i);
    const dataInicio = dataInicioMatch ? dataInicioMatch[1] : '';

    const dataPrevistaMatch = text.match(/Data\s*prevista\s*(\d{2}\/\d{2}\/\d{4})/i)
      || text.match(/prevista\s*(\d{2}\/\d{2}\/\d{4})/i);
    const dataPrevista = dataPrevistaMatch ? dataPrevistaMatch[1] : '';

    // Extract composition
    const composicao = extrairComposicao(text);

    ordens.push({
      numero,
      produto: produto || `Ordem ${numero}`,
      sku,
      quantidade,
      dataInicio: dataInicio ? parseDate(dataInicio) : '',
      dataPrevista: dataPrevista ? parseDate(dataPrevista) : '',
      composicao,
    });

    console.log(`[PDF] OP #${numero}: "${produto}" (SKU ${sku}), qty ${quantidade}, ${composicao.length} matérias-primas`);
  }

  return ordens;
}

// ─── Route ───────────────────────────────────────────────────────────────────

router.post('/parse-ordem-producao', authMiddleware, upload.single('pdf'), async (req: AuthRequest, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
    }

    if (req.file.mimetype !== 'application/pdf') {
      return res.status(400).json({ error: 'O arquivo deve ser um PDF.' });
    }

    console.log(`[PDF] Parsing file: ${req.file.originalname} (${(req.file.size / 1024).toFixed(1)}KB)`);

    // Step 1: Extract text using OCR
    const pageTexts = extractTextFromPdf(req.file.buffer);
    const totalChars = pageTexts.reduce((sum, t) => sum + t.length, 0);
    console.log(`[PDF] OCR extracted ${totalChars} total chars from ${pageTexts.length} pages`);

    // Step 2: Parse orders
    const ordens = parseOrdens(pageTexts);
    console.log(`[PDF] Found ${ordens.length} ordem(s) de produção`);

    if (ordens.length === 0) {
      const fullText = pageTexts.join('\n\n');
      console.log('[PDF] Raw OCR text (first 2000 chars):', fullText.substring(0, 2000));
      return res.status(400).json({
        error: 'Nenhuma Ordem de Produção encontrada no PDF. Verifique se o PDF contém ordens de produção do Tiny ERP.',
        rawText: fullText.substring(0, 3000),
        pages: pageTexts.length,
      });
    }

    return res.json({ ordens, totalPages: pageTexts.length });
  } catch (error: any) {
    console.error('[PDF] Parse error:', error.message);
    return res.status(500).json({ error: `Erro ao processar PDF: ${error.message}` });
  }
});

export default router;
