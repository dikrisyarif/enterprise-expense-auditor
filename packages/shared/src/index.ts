import { z } from "zod";

export const EmployeeGradeSchema = z.enum([
  "STAFF",
  "SUPERVISOR",
  "MANAGER",
  "EXECUTIVE",
]);
export type EmployeeGrade = z.infer<typeof EmployeeGradeSchema>;

export const GlCodeSchema = z.enum([
  "6101", // Travel & Fuel Expense
  "6102", // Toll, Parking & Local Transit
  "6103", // Employee Meals & Per-Diem
  "6104", // Client Entertainment & Hospitality
  "6108", // Field Operational & Vehicle Maintenance
  "9999", // Non-Reimbursable / Personal Disallowed
]);
export type GlCode = z.infer<typeof GlCodeSchema>;

export const ReceiptLineItemSchema = z.object({
  description: z.string(),
  quantity: z.number().default(1),
  unitPrice: z.number(),
  totalPrice: z.number(),
  category: z.string(),
  isReimbursable: z.boolean(),
  nonReimbursableReason: z.string().nullable(),
  glCode: GlCodeSchema,
});
export type ReceiptLineItem = z.infer<typeof ReceiptLineItemSchema>;

export const ExtractedReceiptSchema = z.object({
  merchantName: z.string(),
  merchantCity: z.string().nullable(),
  receiptNumber: z.string().nullable(),
  transactionDate: z.string().describe("ISO date YYYY-MM-DD"),
  transactionTime: z.string().nullable().describe("24-hour time HH:MM if visible"),
  currency: z.string().default("IDR"),
  subtotal: z.number(),
  taxAmount: z.number().default(0),
  totalAmount: z.number(),
  lineItems: z.array(ReceiptLineItemSchema),
  voiceContextSummary: z.string().nullable(),
  clientNameMentioned: z.string().nullable(),
  confidenceScore: z.number().min(0).max(1),
  forensicNotes: z.string(),
});
export type ExtractedReceipt = z.infer<typeof ExtractedReceiptSchema>;

export const AuditDecisionStatusSchema = z.enum([
  "FAST_TRACK_APPROVED",
  "NEEDS_FINANCE_REVIEW",
  "REJECTED_POLICY_VIOLATION",
  "APPROVED_BY_FINANCE",
  "REJECTED_BY_FINANCE",
]);
export type AuditDecisionStatus = z.infer<typeof AuditDecisionStatusSchema>;

export const GlJournalEntrySchema = z.object({
  glCode: z.string(),
  glAccountName: z.string(),
  debitAmount: z.number(),
  creditAmount: z.number(),
  description: z.string(),
});
export type GlJournalEntry = z.infer<typeof GlJournalEntrySchema>;

export const ClaimMetadataSchema = z.object({
  employeeId: z.string().min(1),
  employeeName: z.string().min(1),
  employeeGrade: EmployeeGradeSchema.default("STAFF"),
  department: z.string().default("Field Operations"),
  gpsCity: z.string().optional(),
  gpsLatitude: z.number().optional(),
  gpsLongitude: z.number().optional(),
  voiceNoteText: z.string().optional(),
});
export type ClaimMetadata = z.infer<typeof ClaimMetadataSchema>;

export const ClaimAuditRecordSchema = z.object({
  claimId: z.string(),
  submittedAt: z.string(),
  metadata: ClaimMetadataSchema,
  extracted: ExtractedReceiptSchema,
  status: AuditDecisionStatusSchema,
  claimedTotalAmount: z.number(),
  approvedReimbursableAmount: z.number(),
  disallowedAmount: z.number(),
  flags: z.array(z.string()),
  glJournalEntries: z.array(GlJournalEntrySchema),
  imageSha256: z.string(),
  semanticFingerprint: z.string(),
  reviewerDecision: z
    .object({
      approved: z.boolean(),
      reviewerName: z.string(),
      notes: z.string(),
      reviewedAt: z.string(),
    })
    .nullable(),
});
export type ClaimAuditRecord = z.infer<typeof ClaimAuditRecordSchema>;

export const FinanceDecisionInputSchema = z.object({
  approved: z.boolean(),
  reviewerName: z.string().min(1),
  notes: z.string().default(""),
});
export type FinanceDecisionInput = z.infer<typeof FinanceDecisionInputSchema>;
