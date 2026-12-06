import express from 'express';
import multer from 'multer';
import { GoogleGenAI } from '@google/genai';

const app = express();
const upload = multer({ storage: multer.memoryStorage() });
const ai = new GoogleGenAI();

// Allow browser requests from ESP32-CAM IP and other origins
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

const MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite'];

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
          break; // Try next model in MODELS list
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

    const prompt =
      'Read the question or problem in this image clearly. Solve it step by step and give the final answer concisely so it is easy to read on a phone screen.';

    const geminiResponse = await askGeminiWithRetry([prompt, imagePart]);
    const analysis = geminiResponse.text;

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
