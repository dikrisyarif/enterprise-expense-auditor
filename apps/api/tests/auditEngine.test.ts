import { describe, expect, it } from "vitest";
import type { ExtractedReceipt } from "@auditor/shared";
import { buildApp } from "../src/app.js";

describe("Enterprise T&E Expense Auditor API", () => {
  it("fast-tracks clean fuel & toll receipt and generates balanced GL journal entries", async () => {
    const mockFuelReceipt: ExtractedReceipt = {
      merchantName: "SPBU Pertamina 34.401.12",
      merchantCity: "Bandung",
      receiptNumber: "INV-99812",
      transactionDate: "2026-12-08", // Tuesday
      transactionTime: "10:15",
      currency: "IDR",
      subtotal: 269000,
      taxAmount: 0,
      totalAmount: 269000,
      lineItems: [
        {
          description: "Pertamax RON 92 (11.5L)",
          quantity: 1,
          unitPrice: 150000,
          totalPrice: 150000,
          category: "Fuel",
          isReimbursable: true,
          nonReimbursableReason: null,
          glCode: "6101",
        },
        {
          description: "Tol Cipali",
          quantity: 1,
          unitPrice: 119000,
          totalPrice: 119000,
          category: "Toll",
          isReimbursable: true,
          nonReimbursableReason: null,
          glCode: "6102",
        },
      ],
      voiceContextSummary: "Kunjungan dealer cabang Cirebon",
      clientNameMentioned: null,
      confidenceScore: 0.97,
      forensicNotes: "Clear thermal receipt with valid Pertamina header.",
    };

    const app = await buildApp({
      extractor: async () => mockFuelReceipt,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      headers: {
        "x-idempotency-key": "idem-clean-001",
      },
      payload: {
        employeeId: "EMP-104",
        employeeName: "Dikri Syarif",
        employeeGrade: "SUPERVISOR",
        department: "Credit & Survey",
        gpsCity: "Bandung",
        receiptImageBase64: Buffer.from("fake-clean-receipt-bytes").toString("base64"),
      },
    });

    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.idempotentReplay).toBe(false);
    expect(body.claim.status).toBe("FAST_TRACK_APPROVED");
    expect(body.claim.approvedReimbursableAmount).toBe(269000);
    expect(body.claim.flags).toEqual([]);

    // Verify balanced GL entries (Debits == Credits)
    const entries = body.claim.glJournalEntries;
    const totalDebit = entries.reduce((s: number, e: { debitAmount: number }) => s + e.debitAmount, 0);
    const totalCredit = entries.reduce((s: number, e: { creditAmount: number }) => s + e.creditAmount, 0);
    expect(totalDebit).toBe(269000);
    expect(totalCredit).toBe(269000);
  });

  it("deterministically strips prohibited tobacco items and routes to finance review", async () => {
    const mixedMinimarketReceipt: ExtractedReceipt = {
      merchantName: "Indomaret Pasteur",
      merchantCity: "Bandung",
      receiptNumber: "IDM-4412",
      transactionDate: "2026-12-08",
      transactionTime: "13:20",
      currency: "IDR",
      subtotal: 65000,
      taxAmount: 0,
      totalAmount: 65000,
      lineItems: [
        {
          description: "Air Mineral & Roti Siang",
          quantity: 1,
          unitPrice: 30000,
          totalPrice: 30000,
          category: "Meals",
          isReimbursable: true,
          nonReimbursableReason: null,
          glCode: "6103",
        },
        {
          description: "Rokok Sampoerna Mild 16",
          quantity: 1,
          unitPrice: 35000,
          totalPrice: 35000,
          category: "Meals",
          // Simulate LLM mistakenly marking it reimbursable
          isReimbursable: true,
          nonReimbursableReason: null,
          glCode: "6103",
        },
      ],
      voiceContextSummary: "Makan siang di perjalanan dinas",
      clientNameMentioned: null,
      confidenceScore: 0.94,
      forensicNotes: "Legible POS receipt.",
    };

    const app = await buildApp({
      extractor: async () => mixedMinimarketReceipt,
    });

    const response = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      payload: {
        employeeId: "EMP-105",
        employeeName: "Budi Santoso",
        employeeGrade: "STAFF",
        receiptImageBase64: Buffer.from("minimarket-receipt-bytes").toString("base64"),
      },
    });

    expect(response.statusCode).toBe(201);
    const claim = response.json().claim;
    expect(claim.status).toBe("NEEDS_FINANCE_REVIEW");
    expect(claim.approvedReimbursableAmount).toBe(30000);
    expect(claim.disallowedAmount).toBe(35000);
    expect(claim.flags.some((f: string) => f.includes("NON_REIMBURSABLE_ITEMS_STRIPPED"))).toBe(true);
  });

  it("rejects duplicate receipt submissions and detects split-bill abuse", async () => {
    let callCount = 0;
    const app = await buildApp({
      extractor: async () => {
        callCount += 1;
        return {
          merchantName: "Restoran Sederhana",
          merchantCity: "Jakarta",
          receiptNumber: "RS-00" + callCount,
          transactionDate: "2026-12-08",
          transactionTime: callCount === 1 ? "12:05" : "12:20",
          currency: "IDR",
          subtotal: 250000,
          taxAmount: 0,
          totalAmount: 250000,
          lineItems: [
            {
              description: "Paket Makan Tim Lapangan",
              quantity: 1,
              unitPrice: 250000,
              totalPrice: 250000,
              category: "Meals",
              isReimbursable: true,
              nonReimbursableReason: null,
              glCode: "6103",
            },
          ],
          voiceContextSummary: "Makan siang survey",
          clientNameMentioned: null,
          confidenceScore: 0.95,
          forensicNotes: "Clear receipt.",
        };
      },
    });

    // 1st claim: IDR 250,000 (within STAFF cap of 350,000) -> Fast Track Approved
    const first = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      payload: {
        employeeId: "EMP-201",
        employeeName: "Andi Pratama",
        employeeGrade: "STAFF",
        receiptImageBase64: Buffer.from("receipt-image-one").toString("base64"),
      },
    });
    expect(first.json().claim.status).toBe("FAST_TRACK_APPROVED");

    // 2nd upload of exact same image bytes -> Rejected as Exact Duplicate
    const duplicate = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      payload: {
        employeeId: "EMP-201",
        employeeName: "Andi Pratama",
        employeeGrade: "STAFF",
        receiptImageBase64: Buffer.from("receipt-image-one").toString("base64"),
      },
    });
    expect(duplicate.json().claim.status).toBe("REJECTED_POLICY_VIOLATION");
    expect(duplicate.json().claim.flags.some((f: string) => f.includes("EXACT_DUPLICATE_IMAGE"))).toBe(true);

    // 3rd upload: different photo 15 mins later at same restaurant -> Suspected Split Bill (500k > 350k cap)
    const splitBill = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      payload: {
        employeeId: "EMP-201",
        employeeName: "Andi Pratama",
        employeeGrade: "STAFF",
        receiptImageBase64: Buffer.from("receipt-image-two-different-photo").toString("base64"),
      },
    });
    expect(splitBill.json().claim.status).toBe("NEEDS_FINANCE_REVIEW");
    expect(splitBill.json().claim.flags.some((f: string) => f.includes("SUSPECTED_SPLIT_BILL"))).toBe(true);
  });

  it("supports idempotent retries and finance manager approval into GL export", async () => {
    const app = await buildApp({
      extractor: async () => ({
        merchantName: "Kopi Kenangan",
        merchantCity: "Jakarta",
        receiptNumber: "KK-771",
        transactionDate: "2026-12-06", // Sunday -> triggers WEEKEND_TRANSACTION
        transactionTime: "15:00",
        currency: "IDR",
        subtotal: 80000,
        taxAmount: 0,
        totalAmount: 80000,
        lineItems: [
          {
            description: "Kopi Meeting Dealer",
            quantity: 2,
            unitPrice: 40000,
            totalPrice: 80000,
            category: "Meals",
            isReimbursable: true,
            nonReimbursableReason: null,
            glCode: "6103",
          },
        ],
        voiceContextSummary: "Koordinasi akhir pekan",
        clientNameMentioned: null,
        confidenceScore: 0.92,
        forensicNotes: "Valid receipt.",
      }),
    });

    const payload = {
      employeeId: "EMP-301",
      employeeName: "Rina Wulandari",
      employeeGrade: "SUPERVISOR",
      receiptImageBase64: Buffer.from("sunday-coffee-receipt").toString("base64"),
    };

    const res1 = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      headers: { "x-idempotency-key": "offline-sync-uuid-999" },
      payload,
    });
    const res2 = await app.inject({
      method: "POST",
      url: "/api/claims/audit",
      headers: { "x-idempotency-key": "offline-sync-uuid-999" },
      payload,
    });

    expect(res1.json().idempotentReplay).toBe(false);
    expect(res2.json().idempotentReplay).toBe(true);
    expect(res1.json().claim.claimId).toBe(res2.json().claim.claimId);

    const claimId = res1.json().claim.claimId;
    expect(res1.json().claim.status).toBe("NEEDS_FINANCE_REVIEW");

    // Finance approves the flagged weekend claim
    const decisionRes = await app.inject({
      method: "POST",
      url: "/api/claims/" + claimId + "/decision",
      payload: {
        approved: true,
        reviewerName: "Finance Manager",
        notes: "Approved per weekend dealer event memo.",
      },
    });
    expect(decisionRes.json().status).toBe("APPROVED_BY_FINANCE");

    // Verify claim appears in ERP GL Export
    const exportRes = await app.inject({
      method: "GET",
      url: "/api/claims/export/gl",
    });
    expect(exportRes.json().approvedClaimCount).toBe(1);
    expect(exportRes.json().journalLines.length).toBe(2);
  });
});
