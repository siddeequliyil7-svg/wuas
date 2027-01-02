# WUAS WhatsApp Reverse OTP Setup & Verification Checklist

## 1. Server-Only Environment Variables (Vercel)
Set these in **Vercel → Project Settings → Environment Variables** (never prefix with `VITE_`):

- `WA_BUSINESS_NUMBER` (digits with country code, e.g. `919876543210`)
- `WA_PHONE_NUMBER_ID` (from Meta WhatsApp API Setup)
- `WA_BUSINESS_ACCOUNT_ID` (WABA ID from Meta Business Manager)
- `META_APP_SECRET` (from Meta App Settings → Basic)
- `WA_VERIFY_TOKEN` (random secret string you choose)
- `FIREBASE_PROJECT_ID` (`wuas-62286`)
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY`
- `RATE_LIMIT_IP=20`
- `ALLOW_WHATSAPP_LOGIN=false` (recommended default so a forwarded `wa.me` link cannot sign into an existing account)

## 2. Firestore TTL & Security Rules
Deploy the updated rules and indexes:

```bash
firebase deploy --only firestore:rules,firestore:indexes
```

Verify in **Firebase Console → Firestore → TTL policies** that TTL is enabled on field `expiresAt` for all three collections:
1. `whatsapp_challenges`
2. `whatsapp_messages`
3. `whatsapp_rate_limits`

No composite indexes are required for these three collections. All three deny direct browser reads and writes; only the server-side Firebase Admin SDK accesses them.

## 3. Meta WhatsApp Cloud API Setup
1. Open your Meta App → **WhatsApp → Configuration**.
2. Set Callback URL to: `https://<your-domain>/webhook/whatsapp` (rewritten to `/api/whatsapp?action=webhook`).
3. Paste your `WA_VERIFY_TOKEN` and click **Verify and Save**.
4. Subscribe to the `messages` webhook field.
5. Subscribe the app to your WhatsApp Business Account (WABA).

### Coexistence Warning
- **Do NOT delete or disconnect an existing WhatsApp Business app number.**
- Follow Meta's official Coexistence onboarding flow first if the number is already active in the WhatsApp Business mobile app.
- Turn off automatic greeting/away messages in the Business app if you do not want automated replies sent to verification messages.

## 4. Remaining Live Verification Checklist
- [ ] **Webhook handshake:** Meta accepts `GET /webhook/whatsapp` with your `WA_VERIFY_TOKEN` and returns HTTP `200`.
- [ ] **Signed delivery:** Invalid `X-Hub-Signature-256` returns HTTP `403`; real Meta signed webhook returns HTTP `200`.
- [ ] **Real device send:** Open the WUAS sign-in modal, choose country + phone + name + Gmail, tap **Open WhatsApp & Send Code**, send the unchanged message, and confirm status updates within ~3 seconds and completes sign-in.
- [ ] **Hidden sender / BSUID:** Send from an account whose sender ID is missing or not E.164 digits; confirm the challenge stays `pending` and the UI shows the manual support fallback on timeout.
- [ ] **Firestore rules & TTL:** Confirm unauthenticated/reader clients get permission denied on `whatsapp_challenges`, `whatsapp_messages`, and `whatsapp_rate_limits`, and expired docs clear via TTL.
- [ ] **Existing account block:** Confirm with `ALLOW_WHATSAPP_LOGIN=false` that a second attempt for the same verified phone returns HTTP `403` and shows the manual support card.
- [ ] **Admin Users table:** Open Admin → Users, filter by **WhatsApp Verified**, confirm `whatsapp_reverse_otp` + `Verified` badge appear, and phone numbers are masked (`***1234`).
- [ ] **Coexistence check:** Confirm your WhatsApp Business mobile app remains connected and working normally after onboarding.

## 5. Security Notes
- Gmail is unverified contact info only—do not use it to grant access or link accounts.
- Reverse OTP proves control of the WhatsApp phone number at verification time, not legal identity.
- Setting `ALLOW_WHATSAPP_LOGIN=true` allows returning users to log in via WhatsApp, which increases account-takeover risk if a user forwards their `wa.me` verification link.
