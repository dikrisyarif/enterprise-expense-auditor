import crypto from "node:crypto";
import type { ClaimAuditRecord } from "@auditor/shared";

export function computeImageSha256(buffer: Buffer): string {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

export function normalizeMerchant(merchantName: string): string {
  return merchantName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .trim();
}

export function computeSemanticFingerprint(
  merchantName: string,
  transactionDate: string,
  totalAmount: number,
  receiptNumber?: string | null
): string {
  const normMerchant = normalizeMerchant(merchantName);
  const normReceipt = (receiptNumber ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const rawKey = normMerchant + "|" + transactionDate + "|" + Math.round(totalAmount) + "|" + normReceipt;
  return crypto.createHash("sha256").update(rawKey).digest("hex").slice(0, 24);
}

function parseMinutesFromMidnight(timeStr: string | null): number | null {
  if (!timeStr) return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

export interface DuplicateAuditCheck {
  flags: string[];
  isExactDuplicate: boolean;
}

export function detectDuplicateAndSplitBill(
  existingClaims: ClaimAuditRecord[],
  candidate: {
    employeeId: string;
    imageSha256: string;
    semanticFingerprint: string;
    merchantName: string;
    transactionDate: string;
    transactionTime: string | null;
    totalAmount: number;
    dailyGradeCap: number;
  }
): DuplicateAuditCheck {
  const flags: string[] = [];
  let isExactDuplicate = false;

  const activeClaims = existingClaims.filter(
    (c) => c.status !== "REJECTED_POLICY_VIOLATION" && c.status !== "REJECTED_BY_FINANCE"
  );

  // 1. Exact binary image hash match across any employee
  const exactImageMatch = activeClaims.find((c) => c.imageSha256 === candidate.imageSha256);
  if (exactImageMatch) {
    flags.push("EXACT_DUPLICATE_IMAGE (Matches " + exactImageMatch.claimId + ")");
    isExactDuplicate = true;
  }

  // 2. Semantic receipt fingerprint match (merchant + date + amount + receipt no)
  const semanticMatch = activeClaims.find(
    (c) => c.semanticFingerprint === candidate.semanticFingerprint
  );
  if (semanticMatch && !isExactDuplicate) {
    flags.push("DUPLICATE_RECEIPT_FINGERPRINT (Matches " + semanticMatch.claimId + ")");
    isExactDuplicate = true;
  }

  // 3. Split-Bill detection: same employee, same merchant, same date within 30 mins exceeding daily cap
  const candidateMerchant = normalizeMerchant(candidate.merchantName);
  const candidateMins = parseMinutesFromMidnight(candidate.transactionTime);

  const sameMerchantSameDay = activeClaims.filter(
    (c) =>
      c.metadata.employeeId === candidate.employeeId &&
      c.extracted.transactionDate === candidate.transactionDate &&
      normalizeMerchant(c.extracted.merchantName) === candidateMerchant
  );

  for (const prior of sameMerchantSameDay) {
    const priorMins = parseMinutesFromMidnight(prior.extracted.transactionTime);
    const withinWindow =
      candidateMins === null || priorMins === null || Math.abs(candidateMins - priorMins) <= 30;
    const combinedTotal = prior.claimedTotalAmount + candidate.totalAmount;

    if (withinWindow && combinedTotal > candidate.dailyGradeCap) {
      flags.push(
        "SUSPECTED_SPLIT_BILL (Combined IDR " +
          combinedTotal.toLocaleString("en-US") +
          " with " +
          prior.claimId +
          " exceeds cap)"
      );
      break;
    }
  }

  return { flags, isExactDuplicate };
}
