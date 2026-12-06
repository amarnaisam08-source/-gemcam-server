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
          break; // Try next fallback model if available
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

const NOTEBOOK_PROMPT = `
You are a helpful study assistant reading an image of questions, diagrams, or shapes.
Provide clear, step-by-step notebook-style answers for all visible questions.

Formatting rules:
- Use inline math delimiters \\( ... \\) for inline variables/expressions (like \\( \\vec{A} \\), \\( \\theta \\), \\( \\alpha \\)).
- Use display math delimiters \\[ ... \\] for standalone equations and fractions (like \\[ R = \\sqrt{A^2 + B^2 + 2AB\\cos\\theta} \\] and \\[ \\tan\\alpha = \\frac{B\\sin\\theta}{A + B\\cos\\theta} \\]).
- Do NOT use raw $ or $$ delimiters; strictly use \\( ... \\) and \\[ ... \\].
- Keep steps clear, concise, and easy to read on a mobile screen.
`.trim();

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
