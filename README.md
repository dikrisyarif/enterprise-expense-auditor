# Enterprise T&E & Field Claim Auditor

![CI](https://github.com/dikrisyarif/enterprise-expense-auditor/actions/workflows/ci.yml/badge.svg)
![TypeScript](https://img.shields.io/badge/TypeScript-5.7-blue)
![Expo](https://img.shields.io/badge/Expo-React_Native-000020)
![Fastify](https://img.shields.io/badge/Fastify-5.x-000000)
![Gemini](https://img.shields.io/badge/Google_Gemini-Multimodal_AI-4285F4)

Production-grade **Multimodal Travel & Expense (T&E) Auditing Platform** built as a **TypeScript Monorepo** (`Expo React Native` + `Fastify` + `Zod` + `Google Gemini Multimodal API`).

Designed for field sales, credit surveyors, and branch operations to capture receipts and voice context notes—even in offline zones—while enforcing deterministic corporate reimbursement policies, anti-fraud deduplication, and automated General Ledger (GL) double-entry journal mapping.

---

## System Architecture

```mermaid
flowchart LR
    subgraph Mobile["Expo Mobile Client (@auditor/mobile)"]
        Cam["Receipt Camera +<br/>Auto-Compression"]
        Mic["Voice Context Note<br/>(expo-audio) + GPS"]
        Queue["Offline Sync Queue<br/>(AsyncStorage + Idempotency Key)"]
        Cam --> Queue
        Mic --> Queue
    end

    subgraph API["Fastify Audit API (@auditor/api)"]
        Idem["Idempotency Guard<br/>(X-Idempotency-Key)"]
        AI["Gemini Multimodal Extractor<br/>(Vision + Audio + Model Failover)"]
        Fraud["Anti-Fraud Engine<br/>(SHA-256, Semantic Hash, Split-Bill)"]
        Policy["Deterministic Policy Engine<br/>(Line-Item Filter & Grade Caps)"]
        GL["ERP GL Journal Mapper<br/>(Balanced Debit / Credit)"]

        Idem --> AI --> Fraud --> Policy --> GL
    end

    Queue -- "HTTPS / JSON (15MB Limit)" --> Idem
```

---

## Core Engineering Capabilities

1. **True Multimodal Capture (Vision + Audio + Geotag)**
   * Captures receipt photos with client-side resizing and compression (`expo-image-manipulator`), paired with field voice notes (`expo-audio`) and device GPS reverse-geocoding (`expo-location`).
   * **Google Gemini Multimodal Structured Outputs** extracts line items, tax, timestamps, merchant city, and external client names directly into strict **Zod** contracts (`@auditor/shared`).
2. **Offline-First Resilience & Idempotent Delivery**
   * Field claims are persisted locally in `AsyncStorage` with a unique `X-Idempotency-Key` when network connectivity drops (includes an in-app **Simulate Offline Mode** toggle for QA testing).
   * Re-syncing flushes queued claims chronologically (FIFO) and safely deduplicates retries on the backend without double-processing.
3. **Multi-Layer Anti-Fraud & Split-Bill Detection**
   * **Exact Binary Hash (`SHA-256`):** Blocks identical receipt image re-uploads across employees.
   * **Semantic Fingerprinting:** Hashes `normalized_merchant + date + amount + receipt_number` to catch re-photographed duplicate receipts.
   * **30-Minute Split-Bill Detection:** Flags multiple claims from the same employee and merchant within 30 minutes whose combined total exceeds the employee's daily cap.
4. **Deterministic Policy Enforcement & Risk-Based Routing**
   * Never relies solely on LLM judgment for compliance—a deterministic rule engine strips prohibited items (tobacco, alcohol, gaming vouchers), verifies client entertainment names, checks weekend transactions, and validates GPS city consistency.
   * Routes claims into `FAST_TRACK_APPROVED`, `NEEDS_FINANCE_REVIEW`, or `REJECTED_POLICY_VIOLATION`.
5. **Automated ERP General Ledger (GL) Mapping**
   * Maps reimbursable line items to corporate Chart of Accounts (CoA) codes, proportionally allocates tax, and generates balanced double-entry journal lines (`Debit` expense buckets + `Credit` Employee Reimbursement Payable `2105`).
6. **Upstream LLM Resilience**
   * Implements exponential backoff retries and automatic multi-model failover (`gemini-3.5-flash-lite` -> `gemini-3-flash` -> `gemini-2.5-pro`) to handle transient `503`/`429` capacity spikes.

---

## Corporate Policy & GL Reference

### Employee Grade Daily Caps

| Grade | Daily Per-Diem Cap (IDR) | Routing Behavior Above Cap |
| :--- | ---: | :--- |
| `STAFF` | Rp 350,000 | Flagged (`EXCEEDS_GRADE_DAILY_CAP`) -> Finance Review |
| `SUPERVISOR` | Rp 600,000 | Flagged (`EXCEEDS_GRADE_DAILY_CAP`) -> Finance Review |
| `MANAGER` | Rp 1,200,000 | Flagged (`EXCEEDS_GRADE_DAILY_CAP`) -> Finance Review |
| `EXECUTIVE` | Rp 2,500,000 | Flagged (`EXCEEDS_GRADE_DAILY_CAP`) -> Finance Review |

### Automated Chart of Accounts (GL Mapping)

| GL Code | Account Name | Scope |
| :--- | :--- | :--- |
| `6101` | Travel & Fuel Expense | Gasoline, diesel, EV charging |
| `6102` | Toll, Parking & Local Transit | Highway tolls, parking tickets, public transit |
| `6103` | Employee Meals & Per-Diem | Field duty meals and refreshments |
| `6104` | Client Entertainment & Hospitality | External client meals (requires named client) |
| `6108` | Field Operational & Vehicle Maintenance | Emergency repairs and field supplies |
| `9999` | Non-Reimbursable / Personal Disallowed | Excluded personal/prohibited items |
| `2105` | Employee Reimbursement Payable | Balancing liability credit entry for ERP export |

---

## Monorepo Structure

```text
enterprise-expense-auditor/
├── packages/
│   └── shared/                  # Shared Zod schemas & TypeScript contracts
│       └── src/index.ts
├── apps/
│   ├── api/                     # Fastify + TypeScript Audit Backend
│   │   ├── src/ai/              # Gemini multimodal extractor + retry/failover
│   │   ├── src/audit/           # Deduplicator, policy engine & GL journal mapper
│   │   ├── src/routes/          # Idempotent claim audit, review & GL export routes
│   │   └── tests/               # Vitest integration & policy test suite
│   └── mobile/                  # Expo React Native Field App
│       └── src/
│           ├── components/      # CaptureModal (Camera/Audio/GPS) & AuditResultModal
│           ├── config/          # Dynamic API base URL storage
│           └── services/        # Offline queue & idempotent sync engine
└── .github/workflows/ci.yml     # Automated typecheck & Vitest CI pipeline
```

---

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service health check |
| `POST` | `/api/claims/audit` | Submit receipt image + optional voice audio/text (`X-Idempotency-Key` supported) |
| `GET` | `/api/claims` | List all audited claims with flags and GL entries |
| `GET` | `/api/claims/:id` | Retrieve single claim audit breakdown |
| `POST` | `/api/claims/:id/decision` | Finance Manager approve/reject override for flagged claims |
| `GET` | `/api/claims/export/gl` | Export balanced ERP General Ledger journal lines for approved claims |

---

## Local Development & Testing

### 1. Install Dependencies & Configure Environment

```bash
npm install
cp .env.example .env
```

Set your API key in `.env`:

```env
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODELS=gemini-3-flash,gemini-2.5-pro
PORT=8080
```

### 2. Start Backend API & Expo Mobile App

* **Terminal 1 — Audit API (`http://localhost:8080`):**
  ```bash
  npm run dev:api
  ```
* **Terminal 2 — Expo Mobile Client:**
  ```bash
  npm run dev:mobile
  ```

### 3. Connecting Physical Android Devices / Emulators via ADB

Forward port `8080` over USB/ADB so the mobile client reaches `http://localhost:8080` directly without firewall issues:

```bash
adb reverse tcp:8080 tcp:8080
```

Alternatively, tap the `API: http://localhost:8080 (Tap to edit)` bar inside the mobile app to switch to `[http://10.0.2.2:8080](http://10.0.2.2:8080)` (Android Studio AVD) or your host machine's LAN IP.

### 4. Run Typechecks & Automated Tests

```bash
npm run typecheck
npm test
```