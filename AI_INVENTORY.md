# AI Surface & Literoute Readiness Inventory (Stage S04)

**Scope:** Verified inventory of StratLab Pro's AI transport (`server/aiService.ts`), AI HTTP routes (`server/routes/aiAndAdmin.ts`), prompt rules, YAML extraction, provider settings, token budgets, and security gaps before introducing the Literoute gateway adapter.

---

## 1. Current Providers & Egress (`server/aiService.ts`)

| Provider ID | Current Transport | Auth Env Var | Notes |
|---|---|---|---|
| `omniroute` | `POST ${OMNIROUTE_BASE_URL}/chat/completions` + `GET /models` | `OMNIROUTE_API_KEY` (optional) | Local OpenAI-compatible gateway; default `http://127.0.0.1:20128/v1` |
| `gemini` | `@google/genai` SDK (`ai.models.generateContent`) | `GEMINI_API_KEY` | Direct Google Gemini API |
| `grok` | `POST https://api.x.ai/v1/chat/completions` | `XAI_API_KEY` | xAI Grok (distinct from Groq — NEVER normalize `grok` to `groq`) |
| `openrouter` | `POST https://openrouter.ai/api/v1/chat/completions` | `OPENROUTER_API_KEY` | OpenRouter proxy |
| `literoute` *(S04)* | `POST ${LITEROUTE_BASE_URL}/chat/completions` (OpenAI-compatible subset) | `LITEROUTE_SERVICE_KEY` (required, backend-only) | Policy-approved alias allowlist, backend-derived user attribution, streaming + abort-on-disconnect, zero hidden direct fallback |

---

## 2. Prompt Architecture, YAML Extraction & Draft Validation

- **System Safety Prompt (`server/aiService.ts:252-268`):**
  - Enforces zero invented market data, zero guaranteed-return claims, live trading disabled, overfitting/slippage critique, and fenced ```` ```yaml ```` strategy output matching `src/quant/strategySchema.ts`.
  - **Pre-S04 Gap (CONFIRMED):** No explicit `PROMPT_VERSION` constant stored in `ai_messages`; untrusted research context was concatenated without explicit untrusted-data boundary delimiters.
- **YAML Extraction (`extractYamlBlock`):**
  - Extracts first fenced ```` ```yaml ```` / ```` ```yml ```` block.
  - Validated deterministically in `server/routes/aiAndAdmin.ts` via `parseAndValidateStrategy(aiResp.extractedYaml)`.
  - **Execution Safety (VERIFIED):** `/api/ai/chat` and `/api/ai/strategy-draft` only persist chat messages and return `yamlValidation` — they do NOT automatically create strategies or launch backtest/optimization jobs.

---

## 3. Confirmed Security & Contract Gaps Closed in Stage S04

1. **CONFIRMED Cross-User Context Leak (`server/routes/aiAndAdmin.ts:23-70`):** `buildResearchContext(strategyId)` did not verify `canReadOwned(req.user, owner_user_id)` on the requested `strategyId`, fallback active strategy, or cached `datasets`. **Fix:** Pass `req.user`, return `403 Forbidden` if requested `strategyId` is unauthorized, and filter datasets/fallback strategy strictly by `canReadOwned`.
2. **CONFIRMED Missing Literoute Transport & Policy Controls:** Added `server/literouteClient.ts` implementing:
   - Strictly backend-only `LITEROUTE_SERVICE_KEY` (never returned in responses, errors, or DB).
   - Policy-approved alias allowlist (`LITEROUTE_ALLOWED_ALIASES`, default `research-assistant,strategy-drafter,fast-research`); unapproved aliases rejected with `400 UNSUPPORTED_ALIAS`; `grok` vs `groq` never conflated.
   - Backend-derived user attribution (`X-App-Id: stratlab-pro`, `X-User-Subject: user:<id>:<role>`, `X-Request-Id`); browser-supplied user headers ignored.
   - Bounded output (`max_tokens <= 4096`), bounded timeout (`LITEROUTE_TIMEOUT_MS`), zero client-side automatic POST retries, zero hidden direct-provider fallback.
   - Incremental SSE streaming (`POST /api/ai/chat/stream`) with upstream `AbortController` cancellation on client disconnect.
   - Prompt versioning (`PROMPT_VERSION`) and gateway `request_id` stored on `ai_messages` without storing credentials or private chain-of-thought.
3. **Staging Readiness Note:** Literoute staging URL, production service key, and final alias policy are external to this repo. All S04 transport behavior is verified against a local HTTP fake Literoute gateway in `scripts/s04.literoute.test.ts`.
