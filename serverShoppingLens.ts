import express, { Router, Request } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LENS_TMP_DIR = path.resolve(__dirname, 'public/uploads/.lens_tmp');

if (!fs.existsSync(LENS_TMP_DIR)) {
  fs.mkdirSync(LENS_TMP_DIR, { recursive: true });
}

// Clean up temporary lens images older than 2 hours
setInterval(() => {
  try {
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    const files = fs.readdirSync(LENS_TMP_DIR);
    for (const file of files) {
      const fullPath = path.join(LENS_TMP_DIR, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoff) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // ignore cleanup failures
  }
}, 15 * 60 * 1000).unref();

function getGeminiClient(): GoogleGenAI | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function resolvePublicBaseUrl(req: Request): string {
  const forwardedProto = (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim();
  const forwardedHost = (req.headers['x-forwarded-host'] as string | undefined)?.split(',')[0]?.trim();
  const proto = forwardedProto || req.protocol || 'https';
  const host = forwardedHost || req.get('host') || 'localhost:3000';
  return `${proto}://${host}`;
}

function formatGeminiError(err: any): { status: number; message: string } {
  const rawStatus = Number(err?.status || err?.code || 500);
  const status = rawStatus >= 400 && rawStatus < 600 ? rawStatus : 500;
  let message = typeof err?.message === 'string' ? err.message.trim() : 'Failed to analyze image for reverse search.';

  if (message.startsWith('{')) {
    try {
      const parsed = JSON.parse(message);
      if (parsed?.error?.message) {
        message = String(parsed.error.message);
      }
    } catch {
      // keep original message if not valid JSON
    }
  }

  if (status === 403 || /PERMISSION_DENIED|API_KEY_INVALID/i.test(message)) {
    message = 'Your Gemini API key could not be authorized. Please check your GEMINI_API_KEY in Settings > Secrets.';
  } else if (status === 503 || /UNAVAILABLE|high demand/i.test(message)) {
    message = 'Google Gemini AI is temporarily experiencing high demand. Please retry in a moment or open the photo directly in Google Lens.';
  }

  return { status, message };
}

async function callWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err: any) {
      lastError = err;
      const code = Number(err?.status || err?.code || 0);
      const isTransient = code === 429 || code === 503 || code === 500 || /UNAVAILABLE|RESOURCE_EXHAUSTED|ECONNRESET|ETIMEDOUT/i.test(String(err?.message || ''));
      if (!isTransient || attempt === maxRetries) {
        throw err;
      }
      const delayMs = 750 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

export function createShoppingLensRouter(): Router {
  const router = Router();

  // Serve temporary captured/uploaded ingredient images so Google Lens can fetch them by URL
  router.get('/api/shopping/lens-image/:filename', (req, res) => {
    const rawName = String(req.params.filename || '');
    if (!/^lens_[a-zA-Z0-9_-]+\.(jpg|jpeg|png|webp)$/.test(rawName)) {
      return res.status(400).json({ error: 'Invalid image filename.' });
    }

    const filePath = path.join(LENS_TMP_DIR, rawName);
    if (!fs.existsSync(filePath)) {
      return res.status(404).json({ error: 'Image snapshot not found or expired.' });
    }

    const ext = path.extname(rawName).toLowerCase();
    const mime =
      ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/jpeg';

    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return res.sendFile(filePath);
  });

  // Reverse Image Search AI endpoint for Shopping List ingredients
  router.post(
    '/api/shopping/ai/reverse-image-search',
    express.json({ limit: '15mb' }),
    async (req, res) => {
      let publicImageUrl: string | undefined;
      let googleLensUrl: string | undefined;

      try {
        const { imageDataUrl, ingredientName, quantity, unit, category } = req.body || {};

        if (typeof imageDataUrl !== 'string' || !imageDataUrl.trim()) {
          return res.status(400).json({ error: 'Missing image data for reverse image search.' });
        }

        const match = imageDataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
        if (!match) {
          return res.status(400).json({ error: 'Unsupported image format. Please provide a JPEG, PNG, or WebP photo.' });
        }

        const rawMime = match[1].toLowerCase();
        const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
        const base64Data = match[2].replace(/\s+/g, '');

        const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
        const filename = `lens_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`;
        const savedPath = path.join(LENS_TMP_DIR, filename);

        fs.writeFileSync(savedPath, Buffer.from(base64Data, 'base64'));

        publicImageUrl = `${resolvePublicBaseUrl(req)}/api/shopping/lens-image/${filename}`;
        googleLensUrl = `https://lens.google.com/uploadbyurl?url=${encodeURIComponent(publicImageUrl)}`;

        const ai = getGeminiClient();
        if (!ai) {
          return res.status(503).json({
            error: 'GEMINI_API_KEY is not configured in Settings > Secrets. Add your key to enable AI reverse image identification, or open the photo directly in Google Lens.',
            publicImageUrl,
            googleLensUrl,
          });
        }

        const targetIngredient = String(ingredientName || '').trim();
        const contextLine = targetIngredient
          ? `The user is checking this photo against their shopping list ingredient: "${targetIngredient}"${quantity || unit ? ` (${quantity || ''} ${unit || ''})`.trimEnd() : ''}${category ? ` in category "${category}"` : ''}.`
          : 'The user uploaded or captured a photo of a grocery item or ingredient to identify it.';

        const prompt = `${contextLine}

Perform a visual reverse image search analysis on this photo:
1. Identify the exact ingredient, produce variety, or packaged grocery product shown.
2. Note any visible brand name, cut, cultivar, or form (e.g., whole, ground, diced, salted, organic).
3. Determine whether this item matches the target shopping list ingredient ("${targetIngredient || 'unknown'}").
4. Summarize key visual details (ripeness, freshness cues, label text, packaging type) and practical grocery buying or substitution tips.
5. Provide a clean, plain search query string for finding this exact product online.`;

        const response = await callWithRetry(() =>
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType,
                    data: base64Data,
                  },
                },
                { text: prompt },
              ],
            },
            config: {
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  identifiedName: { type: Type.STRING },
                  brandOrVariety: { type: Type.STRING },
                  matchesIngredient: { type: Type.BOOLEAN },
                  confidence: {
                    type: Type.STRING,
                    enum: ['high', 'medium', 'low'],
                  },
                  summary: { type: Type.STRING },
                  visualDetails: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  buyingTips: {
                    type: Type.ARRAY,
                    items: { type: Type.STRING },
                  },
                  suggestedSearchQuery: { type: Type.STRING },
                },
                required: [
                  'identifiedName',
                  'matchesIngredient',
                  'confidence',
                  'summary',
                  'visualDetails',
                  'buyingTips',
                  'suggestedSearchQuery',
                ],
              },
            },
          })
        );

        const parsed = JSON.parse((response.text || '{}').trim());

        return res.json({
          ...parsed,
          publicImageUrl,
          googleLensUrl,
        });
      } catch (err: any) {
        console.error('[Shopping Reverse Image Search Error]', err);
        const { status, message } = formatGeminiError(err);
        return res.status(status).json({
          error: message,
          ...(publicImageUrl ? { publicImageUrl } : {}),
          ...(googleLensUrl ? { googleLensUrl } : {}),
        });
      }
    }
  );

  return router;
}
