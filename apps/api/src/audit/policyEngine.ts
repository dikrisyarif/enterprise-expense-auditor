import type {
  AuditDecisionStatus,
  ClaimAuditRecord,
  ClaimMetadata,
  EmployeeGrade,
  ExtractedReceipt,
  GlJournalEntry,
  ReceiptLineItem,
} from "@auditor/shared";
import { detectDuplicateAndSplitBill } from "./deduplicator.js";
import { buildGlJournalEntries } from "./glMapper.js";

const DAILY_CAP_BY_GRADE_IDR: Record<EmployeeGrade, number> = {
  STAFF: 350_000,
  SUPERVISOR: 600_000,
  MANAGER: 1_200_000,
  EXECUTIVE: 2_500_000,
};

const DISALLOWED_KEYWORDS = [
  "rokok",
  "cigarette",
  "sampoerna",
  "gudang garam",
  "marlboro",
  "djarum",
  "beer",
  "bir ",
  "wine",
  "alcohol",
  "vodka",
  "voucher game",
  "topup game",
];

function isWeekendDate(isoDate: string): boolean {
  const parsed = new Date(isoDate + "T00:00:00Z");
  if (Number.isNaN(parsed.getTime())) return false;
  const day = parsed.getUTCDay();
  return day === 0 || day === 6;
}

export interface PolicyEvaluationOutput {
  status: AuditDecisionStatus;
  sanitizedLineItems: ReceiptLineItem[];
  claimedTotalAmount: number;
  approvedReimbursableAmount: number;
  disallowedAmount: number;
  flags: string[];
  glJournalEntries: GlJournalEntry[];
}

export function evaluateClaimPolicy(
  claimId: string,
  metadata: ClaimMetadata,
  extracted: ExtractedReceipt,
  imageSha256: string,
  semanticFingerprint: string,
  existingClaims: ClaimAuditRecord[]
): PolicyEvaluationOutput {
  const flags: string[] = [];
  const dailyCap = DAILY_CAP_BY_GRADE_IDR[metadata.employeeGrade];

  // 1. Deterministic line-item compliance filter (never trust LLM alone on policy exclusions)
  let strippedItemCount = 0;
  const sanitizedLineItems: ReceiptLineItem[] = extracted.lineItems.map((item) => {
    const lowerDesc = item.description.toLowerCase();
    const matchedKeyword = DISALLOWED_KEYWORDS.find((kw) => lowerDesc.includes(kw));

    if (matchedKeyword || !item.isReimbursable || item.glCode === "9999") {
      strippedItemCount += 1;
      return {
        ...item,
        isReimbursable: false,
        glCode: "9999",
        nonReimbursableReason:
          item.nonReimbursableReason ??
          "Corporate T&E Policy Exclusion (" + (matchedKeyword ?? "Personal/Non-Business Item") + ")",
      };
    }
    return item;
  });

  if (strippedItemCount > 0) {
    flags.push("NON_REIMBURSABLE_ITEMS_STRIPPED (" + strippedItemCount + " item(s) excluded)");
  }

  // 2. Calculate reimbursable vs disallowed amounts
  const itemsReimbursableSum = sanitizedLineItems
    .filter((i) => i.isReimbursable)
    .reduce((sum, i) => sum + i.totalPrice, 0);

  const itemsDisallowedSum = sanitizedLineItems
    .filter((i) => !i.isReimbursable)
    .reduce((sum, i) => sum + i.totalPrice, 0);

  const taxPortion =
    extracted.subtotal > 0
      ? Math.round((itemsReimbursableSum / extracted.subtotal) * extracted.taxAmount * 100) / 100
      : 0;

  const approvedReimbursableAmount = Math.max(
    0,
    Math.round((itemsReimbursableSum + taxPortion) * 100) / 100
  );
  const disallowedAmount = Math.max(
    0,
    Math.round((extracted.totalAmount - approvedReimbursableAmount) * 100) / 100
  );

  // 3. AI confidence guardrail
  if (extracted.confidenceScore < 0.8) {
    flags.push("LOW_AI_CONFIDENCE (" + extracted.confidenceScore.toFixed(2) + " < 0.80)");
  }

  // 4. Client entertainment requires named external client/company
  const hasEntertainment = sanitizedLineItems.some((i) => i.isReimbursable && i.glCode === "6104");
  if (hasEntertainment && (!extracted.clientNameMentioned || extracted.clientNameMentioned.trim() === "")) {
    flags.push("MISSING_CLIENT_ENTERTAINMENT_DETAILS");
  }

  // 5. Weekend transaction audit check
  if (isWeekendDate(extracted.transactionDate)) {
    flags.push("WEEKEND_TRANSACTION (" + extracted.transactionDate + ")");
  }

  // 6. Geotag city consistency check
  if (metadata.gpsCity && extracted.merchantCity) {
    const gpsNorm = metadata.gpsCity.toLowerCase().trim();
    const receiptNorm = extracted.merchantCity.toLowerCase().trim();
    if (!gpsNorm.includes(receiptNorm) && !receiptNorm.includes(gpsNorm)) {
      flags.push(
        "GPS_LOCATION_MISMATCH (Device: " + metadata.gpsCity + " vs Receipt: " + extracted.merchantCity + ")"
      );
    }
  }

  // 7. Grade daily cap check
  if (approvedReimbursableAmount > dailyCap) {
    flags.push(
      "EXCEEDS_GRADE_DAILY_CAP (IDR " +
        approvedReimbursableAmount.toLocaleString("en-US") +
        " > " +
        dailyCap.toLocaleString("en-US") +
        ")"
    );
  }

  // 8. Deduplication & Split-Bill audit check
  const dupCheck = detectDuplicateAndSplitBill(existingClaims, {
    employeeId: metadata.employeeId,
    imageSha256,
    semanticFingerprint,
    merchantName: extracted.merchantName,
    transactionDate: extracted.transactionDate,
    transactionTime: extracted.transactionTime,
    totalAmount: approvedReimbursableAmount,
    dailyGradeCap: dailyCap,
  });
  flags.push(...dupCheck.flags);

  // 9. Determine risk-based routing status
  let status: AuditDecisionStatus;
  if (dupCheck.isExactDuplicate || approvedReimbursableAmount <= 0) {
    status = "REJECTED_POLICY_VIOLATION";
  } else if (flags.length > 0) {
    status = "NEEDS_FINANCE_REVIEW";
  } else {
    status = "FAST_TRACK_APPROVED";
  }

  const glJournalEntries =
    status === "REJECTED_POLICY_VIOLATION"
      ? []
      : buildGlJournalEntries(
          claimId,
          extracted.merchantName,
          sanitizedLineItems,
          taxPortion
        );

  return {
    status,
    sanitizedLineItems,
    claimedTotalAmount: extracted.totalAmount,
    approvedReimbursableAmount,
    disallowedAmount,
    flags,
    glJournalEntries,
  };
}
