import { GoogleGenAI, Type } from "@google/genai";
import { ExtractedReceiptSchema, type ExtractedReceipt } from "@auditor/shared";

const RECEIPT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    merchantName: { type: Type.STRING },
    merchantCity: { type: Type.STRING, nullable: true },
    receiptNumber: { type: Type.STRING, nullable: true },
    transactionDate: { type: Type.STRING, description: "YYYY-MM-DD" },
    transactionTime: { type: Type.STRING, nullable: true, description: "HH:MM" },
    currency: { type: Type.STRING },
    subtotal: { type: Type.NUMBER },
    taxAmount: { type: Type.NUMBER },
    totalAmount: { type: Type.NUMBER },
    lineItems: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING },
          quantity: { type: Type.NUMBER },
          unitPrice: { type: Type.NUMBER },
          totalPrice: { type: Type.NUMBER },
          category: { type: Type.STRING },
          isReimbursable: { type: Type.BOOLEAN },
          nonReimbursableReason: { type: Type.STRING, nullable: true },
          glCode: {
            type: Type.STRING,
            enum: ["6101", "6102", "6103", "6104", "6108", "9999"],
          },
        },
        required: [
          "description",
          "quantity",
          "unitPrice",
          "totalPrice",
          "category",
          "isReimbursable",
          "nonReimbursableReason",
          "glCode",
        ],
      },
    },
    voiceContextSummary: { type: Type.STRING, nullable: true },
    clientNameMentioned: { type: Type.STRING, nullable: true },
    confidenceScore: { type: Type.NUMBER },
    forensicNotes: { type: Type.STRING },
  },
  required: [
    "merchantName",
    "merchantCity",
    "receiptNumber",
    "transactionDate",
    "transactionTime",
    "currency",
    "subtotal",
    "taxAmount",
    "totalAmount",
    "lineItems",
    "voiceContextSummary",
    "clientNameMentioned",
    "confidenceScore",
    "forensicNotes",
  ],
};

export interface MultimodalAuditInput {
  imageBuffer: Buffer;
  imageMimeType: string;
  audioBuffer?: Buffer;
  audioMimeType?: string;
  voiceNoteText?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableOrFailoverError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes("503") ||
    msg.includes("429") ||
    msg.includes("404") ||
    msg.includes("UNAVAILABLE") ||
    msg.includes("RESOURCE_EXHAUSTED") ||
    msg.toLowerCase().includes("high demand")
  );
}

export async function analyzeReceiptWithGemini(
  input: MultimodalAuditInput
): Promise<ExtractedReceipt> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY environment variable is not configured.");
  }

  const ai = new GoogleGenAI({ apiKey });
  const primaryModel = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const fallbackEnv = process.env.GEMINI_FALLBACK_MODELS || "gemini-3-flash,gemini-2.5-pro";
  const candidateModels = Array.from(
    new Set([
      primaryModel,
      ...fallbackEnv
        .split(",")
        .map((m) => m.trim())
        .filter(Boolean),
    ])
  );

  const promptParts: Array<Record<string, unknown>> = [
    {
      text: [
        "You are an Enterprise Travel & Expense (T&E) Forensic Auditor.",
        "Analyze the attached receipt image and optional employee voice note/context.",
        "1. Extract merchant details, city, receipt number, date (YYYY-MM-DD), time (HH:MM), subtotal, tax, and total.",
        "2. Extract every line item and classify each into Corporate GL codes:",
        "   - 6101: Fuel / gasoline / EV charging",
        "   - 6102: Toll road, parking, public transit, ride-hailing",
        "   - 6103: Employee meals / coffee during field duty",
        "   - 6104: Client entertainment / meals with external clients",
        "   - 6108: Field operational supplies / emergency vehicle maintenance",
        "   - 9999: Personal or prohibited items (cigarettes/tobacco, alcohol, personal groceries, gaming vouchers)",
        "3. Mark prohibited/personal items as isReimbursable=false with glCode='9999'.",
        "4. If a voice note is provided (audio or text), summarize the business purpose and extract any external client name mentioned.",
        "5. Set confidenceScore between 0.0 and 1.0 based on image sharpness, completeness, and absence of tampering.",
        input.voiceNoteText ? "Employee text note: " + input.voiceNoteText : "",
      ]
        .filter(Boolean)
        .join("\n"),
    },
    {
      inlineData: {
        data: input.imageBuffer.toString("base64"),
        mimeType: input.imageMimeType,
      },
    },
  ];

  if (input.audioBuffer && input.audioMimeType) {
    promptParts.push({
      inlineData: {
        data: input.audioBuffer.toString("base64"),
        mimeType: input.audioMimeType,
      },
    });
  }

  let lastError: unknown;

  for (const model of candidateModels) {
    // Up to 2 attempts per model (initial + 1 backoff retry)
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: promptParts,
          config: {
            temperature: 0.1,
            responseMimeType: "application/json",
            responseSchema: RECEIPT_RESPONSE_SCHEMA,
          },
        });

        const rawText = response.text;
        if (!rawText) {
          throw new Error("Empty structured output returned by Gemini (" + model + ").");
        }

        console.log("[GeminiAuditor] Extracted receipt using model=" + model + " (attempt " + attempt + ")");
        return ExtractedReceiptSchema.parse(JSON.parse(rawText));
      } catch (err) {
        lastError = err;
        console.warn(
          "[GeminiAuditor] Attempt " +
            attempt +
            " failed on model=" +
            model +
            ": " +
            (err instanceof Error ? err.message : String(err))
        );

        if (!isRetryableOrFailoverError(err)) {
          throw err;
        }
        if (attempt === 1) {
          await sleep(1000);
        }
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All Gemini candidate models failed to process receipt.");
}
