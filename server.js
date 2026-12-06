import express from 'express';
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const ai = new GoogleGenAI();

app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

const MODELS = ['gemini-3.5-flash-lite', 'gemini-2.5-flash'];

function cleanForNotebook(text) {
  if (!text) return '';

  let out = String(text);

  out = out
    .replace(/\$\$/g, '')
    .replace(/\$/g, '')
    .replace(/###+/g, '')
    .replace(/\*\*/g, '')
    .replace(/\*/g, '');

  out = out
    .replace(/\\mathbf\{([^}]*)\}/g, '$1')
    .replace(/\\mathrm\{([^}]*)\}/g, '$1')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\vec\{([^}]*)\}/g, '$1')
    .replace(/\\overline\{([^}]*)\}/g, '$1');

  for (let i = 0; i < 4; i++) {
    out = out.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1) / ($2)');
    out = out.replace(/\\sqrt\{([^{}]+)\}/g, '√($1)');
  }

  out = out
    .replace(/\\sin/g, 'sin')
    .replace(/\\cos/g, 'cos')
    .replace(/\\tan/g, 'tan')
    .replace(/\\circ/g, '°')
    .replace(/\\pm/g, '±')
    .replace(/\\times/g, '×')
    .replace(/\\div/g, '÷')
    .replace(/\\theta/g, 'θ')
    .replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β')
    .replace(/\\eta/g, 'η')
    .replace(/\\mu/g, 'μ')
    .replace(/\\sum/g, 'Σ')
    .replace(/\\Delta/g, 'Δ')
    .replace(/\\leq/g, '≤')
    .replace(/\\geq/g, '≥')
    .replace(/\\neq/g, '≠')
    .replace(/\\rightarrow/g, '→')
    .replace(/\\quad/g, ' ')
    .replace(/[{}]/g, '');

  return out.trim();
}

async function askGeminiWithRetry(contents, maxRetriesPerModel = 2) {
  let lastError;

  for (const modelName of MODELS) {
    for (let attempt = 1; attempt <= maxRetriesPerModel; attempt++) {
      try {
        console.log(`Using ${modelName} (attempt ${attempt}/${maxRetriesPerModel})`);

        const response = await ai.models.generateContent({
          model: modelName,
          contents: contents
        });

        return response;
      } catch (error) {
        lastError = error;
        const errorText = String(error);

        console.error(`${modelName} attempt ${attempt} failed:`, errorText);

        if (
          errorText.includes('429') ||
          errorText.includes('RESOURCE_EXHAUSTED') ||
          errorText.includes('Quota exceeded')
        ) {
          throw new Error('QUOTA_EXCEEDED');
        }

        const isTemporary =
          errorText.includes('503') ||
          errorText.includes('UNAVAILABLE') ||
          errorText.includes('high demand') ||
          errorText.includes('404');

        if (isTemporary && attempt < maxRetriesPerModel) {
          const waitTime = attempt * 2000;
          await new Promise((resolve) => setTimeout(resolve, waitTime));
          continue;
        }

        if (isTemporary) {
          break;
        }

        throw error;
      }
    }
  }

  throw lastError;
}

app.get('/', (req, res) => {
  res.status(200).send('GEMCAM server is running');
});

app.post('/analyze', upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image uploaded' });
    }

    const imagePart = {
      inlineData: {
        data: req.file.buffer.toString('base64'),
        mimeType: req.file.mimetype || 'image/jpeg'
      }
    };

    const prompt = `Read the question(s) in this image clearly and write complete, step-by-step notebook-style answers in plain English.
CRITICAL FORMATTING RULES:
- Never use LaTeX or backslash commands like \\frac, \\sqrt, \\mathbf, \\text, \\sin, \\cos, \\tan, \\circ, $, {, or }.
- Never use Markdown symbols like **, *, or ###.
- Write formulas and equations in normal plain text that a student can easily read and write in a notebook, for example:
  tan alpha = (B sin theta) / (A + B cos theta)
  R = sqrt(A^2 + B^2 + 2AB cos theta)
  1 / sqrt(3) or 1/3
  324 Hz
- Show every step clearly and end with a clear Final Answer.`;

    const geminiResponse = await askGeminiWithRetry([prompt, imagePart]);
    const analysis = cleanForNotebook(geminiResponse.text);

    res.json({ result: analysis });
  } catch (error) {
    console.error(error);
    if (error.message === 'QUOTA_EXCEEDED') {
      return res
        .status(429)
        .json({ error: 'Gemini API Quota Exceeded. Please try later.' });
    }
    res.status(500).json({ error: error.message || 'Server error' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
