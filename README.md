# Enterprise T&E & Field Claim Auditor

![CI](https://github.com/dikrisyarif/enterprise-expense-auditor/actions/workflows/ci.yml/badge.svg)

Production-grade **Multimodal Travel & Expense (T&E) Auditing Platform** built as a **TypeScript Monorepo** (`Expo React Native` + `Fastify` + `Zod` + `Google Gemini Multimodal API`).

Designed for field sales, credit surveyors, and branch operations to capture receipts and voice context notes—even in offline zones—while enforcing corporate reimbursement policies, anti-fraud deduplication, and automated General Ledger (GL) journal mapping.

## Architecture

```text
[Expo Mobile Client (@auditor/mobile)]
  ├─ Receipt Camera + Auto-Compression (expo-image-manipulator)
  ├─ Multimodal Voice Context Recorder (expo-audio) + GPS Geotag
  └─ Offline-First Queue (AsyncStorage + X-Idempotency-Key)
          │
          ▼ (HTTPS + Idempotent Payload)
[Fastify Audit API (@auditor/api)]
  ├─ Gemini Multimodal Extractor (Vision + Audio + Auto Model Failover)
  ├─ Anti-Fraud Engine (SHA-256 Image Hash, Semantic Fingerprint & Split-Bill Check)
  ├─ Deterministic Corporate Policy Filter (Line-Item Exclusions & Grade Caps)
  └─ ERP General Ledger (GL) Double-Entry Journal Mapper