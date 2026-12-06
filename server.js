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

const NOTEBOOK_PROMPT = `
You are a teacher writing neat exam notebook answers from an image of questions.
Write the answers step-by-step just like a student writes neatly in a notebook (NOT like computer code or raw plain text).

Follow these exact rules:
1. Start with a clear Question heading (for example: 17. Parallelogram Law of Vector Addition).
2. Write clean, step-by-step points or numbered steps so it is easy to copy into a notebook.
3. Use proper LaTeX math formatting:
   - Inline symbols, angles, vectors, powers, and expressions inside \\( ... \\) (for example: \\( \\vec{A} \\), \\( \\theta \\), \\( \\alpha \\)).
   - Important formulas and fractions on their own line inside \\[ ... \\] (for example: \\[ R = \\sqrt{A^2 + B^2 + 2AB\\cos\\theta} \\] and \\[ \\tan\\alpha = \\frac{B\\sin\\theta}{A + B\\cos\\theta} \\]).
4. Never write plain ASCII code-style math like sqrt(...), A^2, a/b, or spelling out Greek letters like theta/alpha when LaTeX can be used.
5. End clearly with a Final Answer line for each question or sub-part.
`.trim();

function cleanForNotebook(text) {
  if (!text) return '';

  return String(text)
    .replace(/^```[a-zA-Z]*\n?/gm, '')
    .replace(/```$/gm, '')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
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

        const isQuota =
          errorText.includes('429') ||
          errorText.includes('RESOURCE_EXHAUSTED') ||
          errorText.includes('Quota exceeded');

        if (isQuota) {
          lastError = new Error('QUOTA_EXCEEDED');
          break;
        }

        const isTemporary =
          errorText.includes('503') ||
          errorText.includes('UNAVAILABLE') ||
          errorText.includes('high demand');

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
      return res.status(400).json({ error: 'No image file uploaded.' });
    }

    const base64Image = req.file.buffer.toString('base64');
    const mimeType = req.file.mimetype || 'image/jpeg';

    const contents = [
      {
        inlineData: {
          data: base64Image,
          mimeType: mimeType
        }
      },
      NOTEBOOK_PROMPT
    ];

    const response = await askGeminiWithRetry(contents);
    const rawText = response?.text || '';
    const cleaned = cleanForNotebook(rawText);

    if (!cleaned) {
      return res.status(502).json({ error: 'Empty response received from Gemini.' });
    }

    return res.status(200).json({ result: cleaned });
  } catch (error) {
    console.error('Error in /analyze:', error);

    if (error?.message === 'QUOTA_EXCEEDED') {
      return res.status(429).json({
        error: 'Gemini API quota exceeded. Please try again later.'
      });
    }

    return res.status(500).json({
      error: error?.message || 'Failed to analyze image.'
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`GEMCAM server listening on port ${PORT}`);
});
