import type { GlCode, GlJournalEntry, ReceiptLineItem } from "@auditor/shared";

const GL_ACCOUNT_NAMES: Record<GlCode, string> = {
  "6101": "Travel & Fuel Expense",
  "6102": "Toll, Parking & Local Transit",
  "6103": "Employee Meals & Per-Diem",
  "6104": "Client Entertainment & Hospitality",
  "6108": "Field Operational & Vehicle Maintenance",
  "9999": "Non-Reimbursable / Personal Disallowed",
};

export function getGlAccountName(code: GlCode): string {
  return GL_ACCOUNT_NAMES[code] ?? "Unclassified Operating Expense";
}

export function buildGlJournalEntries(
  claimId: string,
  merchantName: string,
  items: ReceiptLineItem[],
  taxAmount: number
): GlJournalEntry[] {
  const reimbursableItems = items.filter((item) => item.isReimbursable && item.glCode !== "9999");
  if (reimbursableItems.length === 0) {
    return [];
  }

  const totalsByCode = new Map<GlCode, number>();
  let itemsSubtotal = 0;

  for (const item of reimbursableItems) {
    const current = totalsByCode.get(item.glCode) ?? 0;
    totalsByCode.set(item.glCode, current + item.totalPrice);
    itemsSubtotal += item.totalPrice;
  }

  // Proportionally allocate tax across reimbursable GL buckets
  const entries: GlJournalEntry[] = [];
  let totalDebit = 0;

  const grouped = Array.from(totalsByCode.entries());
  grouped.forEach(([glCode, bucketAmount], idx) => {
    let allocatedTax = 0;
    if (taxAmount > 0 && itemsSubtotal > 0) {
      if (idx === grouped.length - 1) {
        const priorTax = entries.reduce((sum, e) => sum + e.debitAmount, 0) - (itemsSubtotal - bucketAmount);
        allocatedTax = Math.max(0, Math.round((taxAmount - priorTax) * 100) / 100);
      } else {
        allocatedTax = Math.round(((bucketAmount / itemsSubtotal) * taxAmount) * 100) / 100;
      }
    }

    const debit = Math.round((bucketAmount + allocatedTax) * 100) / 100;
    totalDebit = Math.round((totalDebit + debit) * 100) / 100;

    entries.push({
      glCode,
      glAccountName: getGlAccountName(glCode),
      debitAmount: debit,
      creditAmount: 0,
      description: claimId + " - " + merchantName + " (" + getGlAccountName(glCode) + ")",
    });
  });

  // Balancing liability credit entry for ERP Accounts Payable
  entries.push({
    glCode: "2105",
    glAccountName: "Employee Reimbursement Payable",
    debitAmount: 0,
    creditAmount: totalDebit,
    description: claimId + " - Payable to employee for " + merchantName,
  });

  return entries;
}
