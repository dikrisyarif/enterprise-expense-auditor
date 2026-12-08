import crypto from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  ClaimMetadataSchema,
  FinanceDecisionInputSchema,
  type ClaimAuditRecord,
  type ExtractedReceipt,
} from "@auditor/shared";
import { analyzeReceiptWithGemini, type MultimodalAuditInput } from "../ai/geminiAuditor.js";
import { computeImageSha256, computeSemanticFingerprint } from "../audit/deduplicator.js";
import { evaluateClaimPolicy } from "../audit/policyEngine.js";

export type ReceiptExtractorFn = (input: MultimodalAuditInput) => Promise<ExtractedReceipt>;

export interface ClaimsRouteOptions {
  extractor?: ReceiptExtractorFn;
}

export async function registerClaimRoutes(
  app: FastifyInstance,
  options: ClaimsRouteOptions = {}
): Promise<void> {
  const extractor = options.extractor ?? analyzeReceiptWithGemini;
  const claimsStore: ClaimAuditRecord[] = [];
  const idempotencyCache = new Map<string, ClaimAuditRecord>();

  app.post("/api/claims/audit", async (request, reply) => {
    const idempotencyKey = request.headers["x-idempotency-key"];
    if (typeof idempotencyKey === "string" && idempotencyCache.has(idempotencyKey)) {
      return reply.status(200).send({
        idempotentReplay: true,
        claim: idempotencyCache.get(idempotencyKey),
      });
    }

    let imageBuffer: Buffer | undefined;
    let imageMimeType = "image/jpeg";
    let audioBuffer: Buffer | undefined;
    let audioMimeType: string | undefined;
    const rawFields: Record<string, unknown> = {};

    if (request.isMultipart()) {
      for await (const part of request.parts()) {
        if (part.type === "file") {
          const buf = await part.toBuffer();
          if (part.fieldname === "receiptImage") {
            imageBuffer = buf;
            imageMimeType = part.mimetype || "image/jpeg";
          } else if (part.fieldname === "voiceAudio") {
            audioBuffer = buf;
            audioMimeType = part.mimetype || "audio/mp4";
          }
        } else {
          rawFields[part.fieldname] = part.value;
        }
      }
    } else {
      const body = (request.body ?? {}) as Record<string, unknown>;
      Object.assign(rawFields, body);
      if (typeof body.receiptImageBase64 === "string") {
        imageBuffer = Buffer.from(body.receiptImageBase64, "base64");
        imageMimeType = typeof body.imageMimeType === "string" ? body.imageMimeType : "image/jpeg";
      }
      if (typeof body.voiceAudioBase64 === "string") {
        audioBuffer = Buffer.from(body.voiceAudioBase64, "base64");
        audioMimeType = typeof body.audioMimeType === "string" ? body.audioMimeType : "audio/mp4";
      }
    }

    if (!imageBuffer || imageBuffer.length === 0) {
      return reply.status(400).send({
        error: "Missing receiptImage file or receiptImageBase64 payload.",
      });
    }

    const parsedMetadata = ClaimMetadataSchema.safeParse({
      employeeId: rawFields.employeeId,
      employeeName: rawFields.employeeName,
      employeeGrade: rawFields.employeeGrade ?? "STAFF",
      department: rawFields.department ?? "Field Operations",
      gpsCity: rawFields.gpsCity,
      gpsLatitude: rawFields.gpsLatitude !== undefined ? Number(rawFields.gpsLatitude) : undefined,
      gpsLongitude: rawFields.gpsLongitude !== undefined ? Number(rawFields.gpsLongitude) : undefined,
      voiceNoteText: rawFields.voiceNoteText,
    });

    if (!parsedMetadata.success) {
      return reply.status(400).send({
        error: "Invalid claim metadata.",
        details: parsedMetadata.error.flatten(),
      });
    }

    const extracted = await extractor({
      imageBuffer,
      imageMimeType,
      audioBuffer,
      audioMimeType,
      voiceNoteText: parsedMetadata.data.voiceNoteText,
    });

    const claimId = "CLM-" + new Date().getFullYear() + "-" + crypto.randomUUID().slice(0, 8).toUpperCase();
    const imageSha256 = computeImageSha256(imageBuffer);
    const semanticFingerprint = computeSemanticFingerprint(
      extracted.merchantName,
      extracted.transactionDate,
      extracted.totalAmount,
      extracted.receiptNumber
    );

    const policyResult = evaluateClaimPolicy(
      claimId,
      parsedMetadata.data,
      extracted,
      imageSha256,
      semanticFingerprint,
      claimsStore
    );

    const record: ClaimAuditRecord = {
      claimId,
      submittedAt: new Date().toISOString(),
      metadata: parsedMetadata.data,
      extracted: {
        ...extracted,
        lineItems: policyResult.sanitizedLineItems,
      },
      status: policyResult.status,
      claimedTotalAmount: policyResult.claimedTotalAmount,
      approvedReimbursableAmount: policyResult.approvedReimbursableAmount,
      disallowedAmount: policyResult.disallowedAmount,
      flags: policyResult.flags,
      glJournalEntries: policyResult.glJournalEntries,
      imageSha256,
      semanticFingerprint,
      reviewerDecision: null,
    };

    claimsStore.unshift(record);
    if (typeof idempotencyKey === "string" && idempotencyKey.trim() !== "") {
      idempotencyCache.set(idempotencyKey, record);
    }

    return reply.status(201).send({
      idempotentReplay: false,
      claim: record,
    });
  });

  app.get("/api/claims", async () => {
    return {
      total: claimsStore.length,
      claims: claimsStore,
    };
  });

  app.get<{ Params: { id: string } }>("/api/claims/:id", async (request, reply) => {
    const found = claimsStore.find((c) => c.claimId === request.params.id);
    if (!found) {
      return reply.status(404).send({ error: "Claim not found." });
    }
    return found;
  });

  app.post<{ Params: { id: string } }>("/api/claims/:id/decision", async (request, reply) => {
    const found = claimsStore.find((c) => c.claimId === request.params.id);
    if (!found) {
      return reply.status(404).send({ error: "Claim not found." });
    }

    const parsed = FinanceDecisionInputSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: "Invalid decision payload.", details: parsed.error.flatten() });
    }

    found.status = parsed.data.approved ? "APPROVED_BY_FINANCE" : "REJECTED_BY_FINANCE";
    found.reviewerDecision = {
      approved: parsed.data.approved,
      reviewerName: parsed.data.reviewerName,
      notes: parsed.data.notes,
      reviewedAt: new Date().toISOString(),
    };

    return found;
  });

  app.get("/api/claims/export/gl", async () => {
    const approvedClaims = claimsStore.filter(
      (c) => c.status === "FAST_TRACK_APPROVED" || c.status === "APPROVED_BY_FINANCE"
    );

    const journalLines = approvedClaims.flatMap((c) =>
      c.glJournalEntries.map((entry) => ({
        claimId: c.claimId,
        transactionDate: c.extracted.transactionDate,
        employeeId: c.metadata.employeeId,
        department: c.metadata.department,
        ...entry,
      }))
    );

    return {
      exportedAt: new Date().toISOString(),
      approvedClaimCount: approvedClaims.length,
      journalLines,
    };
  });
}
