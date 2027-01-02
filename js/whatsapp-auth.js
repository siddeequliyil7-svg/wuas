/**
 * WUAS — Passwordless WhatsApp Reverse OTP Authentication UI
 * Connects to /api/whatsapp?action=start, status, and complete,
 * then signs into Firebase Auth via signInWithWhatsAppCustomToken().
 */

import { signInWithWhatsAppCustomToken } from "./auth-system.js";

const POLL_INTERVAL_MS = 3000;
const MAX_POLL_DURATION_MS = 120 * 1000;

const COUNTRY_OPTIONS = [
    { code: "IN", dial: "+91", label: "India (+91)" },
    { code: "AE", dial: "+971", label: "UAE (+971)" },
    { code: "SA", dial: "+966", label: "Saudi Arabia (+966)" },
    { code: "QA", dial: "+974", label: "Qatar (+974)" },
    { code: "OM", dial: "+968", label: "Oman (+968)" },
    { code: "KW", dial: "+965", label: "Kuwait (+965)" },
    { code: "BH", dial: "+973", label: "Bahrain (+973)" },
    { code: "GB", dial: "+44", label: "UK (+44)" },
    { code: "US", dial: "+1", label: "USA (+1)" },
    { code: "MY", dial: "+60", label: "Malaysia (+60)" },
    { code: "SG", dial: "+65", label: "Singapore (+65)" }
];

let pollTimerId = null;
let pollSession = null;

function escAttr(str) {
    return String(str ?? "").replace(/[&<>"']/g, ch => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[ch]));
}

export function stopWhatsAppAuthPolling() {
    if (pollTimerId) {
        clearInterval(pollTimerId);
        pollTimerId = null;
    }
    pollSession = null;
}

export function buildWhatsAppAuthPaneMarkup() {
    const optionsHtml = COUNTRY_OPTIONS.map(c =>
        `<option value="${escAttr(c.code)}">${escAttr(c.label)}</option>`
    ).join("");

    return `
    <div id="auth-pane-whatsapp" class="auth-pane space-y-3.5">
        <div id="wa-auth-step-form" class="space-y-3">
            <p class="text-xs text-[#5a4b41] dark:text-slate-300 font-['Anek_Malayalam'] leading-relaxed">
                പാസ്‌വേഡ് ഇല്ലാതെ WhatsApp വഴി വേഗത്തിൽ പ്രവേശിക്കുക.
            </p>
            <div>
                <label for="wa-auth-name" class="block text-[11px] font-bold uppercase tracking-wider text-[#5a4b41] dark:text-slate-300 font-english mb-1">
                    Full Name
                </label>
                <input id="wa-auth-name" type="text" maxlength="120" autocomplete="name" placeholder="Your full name" class="w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/10 bg-white dark:bg-[#1a1e2e] text-xs font-semibold outline-none focus:border-emerald-600 transition">
            </div>
            <div>
                <label for="wa-auth-email" class="block text-[11px] font-bold uppercase tracking-wider text-[#5a4b41] dark:text-slate-300 font-english mb-1">
                    Gmail Address
                </label>
                <input id="wa-auth-email" type="email" maxlength="200" autocomplete="email" placeholder="example@gmail.com" class="w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/10 bg-white dark:bg-[#1a1e2e] text-xs font-semibold outline-none focus:border-emerald-600 transition">
            </div>
            <div>
                <label for="wa-auth-phone" class="block text-[11px] font-bold uppercase tracking-wider text-[#5a4b41] dark:text-slate-300 font-english mb-1">
                    WhatsApp Number
                </label>
                <div class="flex gap-2">
                    <select id="wa-auth-country" aria-label="Country code" class="min-h-[44px] max-w-[138px] px-2.5 py-2 rounded-2xl border border-[#ebdccb] dark:border-white/10 bg-white dark:bg-[#1a1e2e] text-xs font-bold outline-none focus:border-emerald-600 transition">
                        ${optionsHtml}
                    </select>
                    <input id="wa-auth-phone" type="tel" inputmode="tel" autocomplete="tel-national" placeholder="Phone number" class="flex-1 min-w-0 min-h-[44px] px-3.5 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/10 bg-white dark:bg-[#1a1e2e] text-xs font-bold outline-none focus:border-emerald-600 transition">
                </div>
            </div>
            <button type="button" id="wa-auth-start-btn" class="w-full min-h-[44px] py-3 px-4 rounded-2xl bg-[#16A34A] hover:bg-[#15803D] text-white font-bold text-xs shadow-sm transition flex items-center justify-center gap-2 cursor-pointer">
                <span>Continue with WhatsApp</span>
            </button>
        </div>

        <div id="wa-auth-step-verify" class="hidden space-y-3">
            <div class="p-3.5 rounded-2xl bg-emerald-50/90 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 space-y-2 text-center">
                <p class="text-xs font-bold text-emerald-900 dark:text-emerald-200">
                    Tap below to send your verification code on WhatsApp without editing it:
                </p>
                <div id="wa-auth-code-pill" class="inline-block px-3 py-1 rounded-xl bg-white dark:bg-[#111827] border border-emerald-300 dark:border-emerald-700 font-mono text-xs font-black text-emerald-800 dark:text-emerald-300 select-all"></div>
                <a id="wa-auth-launch-link" href="#" target="_blank" rel="noopener noreferrer" class="w-full min-h-[44px] py-3 px-4 rounded-2xl bg-[#25D366] hover:bg-[#1ebe5d] text-white font-bold text-xs shadow transition flex items-center justify-center gap-2">
                    <span>Open WhatsApp &amp; Send Code</span>
                </a>
                <p id="wa-auth-poll-status" class="text-[11px] font-semibold text-emerald-800/90 dark:text-emerald-300/90" role="status" aria-live="polite">
                    Waiting for confirmation from WhatsApp…
                </p>
            </div>
            <button type="button" id="wa-auth-reset-btn" class="w-full min-h-[44px] py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/15 text-xs font-bold text-[#5a4b41] dark:text-slate-300 hover:bg-black/5 dark:hover:bg-white/5 transition cursor-pointer">
                Edit Details / Try Again
            </button>
        </div>

        <div id="wa-auth-support-card" class="hidden p-3.5 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 space-y-2 text-xs text-amber-950 dark:text-amber-200">
            <p class="font-bold">Verification could not complete automatically.</p>
            <p id="wa-auth-support-reason" class="text-[11px] leading-relaxed">
                If your WhatsApp number is hidden or verification timed out, retry or contact WUAS support for manual verification.
            </p>
            <button type="button" id="wa-auth-retry-btn" class="w-full min-h-[44px] py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs transition cursor-pointer">
                Try Again
            </button>
        </div>
    </div>`;
}

function mapStartErrorMessage(code) {
    switch (code) {
        case "invalid_name":
            return "Please enter your full name.";
        case "invalid_email":
            return "Please enter a valid email address.";
        case "invalid_phone":
            return "Please enter a valid WhatsApp phone number for the selected country.";
        case "rate_limited":
            return "Too many verification attempts. Please wait a few minutes and try again.";
        case "whatsapp_not_configured":
            return "WhatsApp verification is currently unavailable. Please use Phone OTP or contact support.";
        default:
            return "Could not start WhatsApp verification. Please try again.";
    }
}

export function initWhatsAppAuthPanel({ onError, onClearError, onAuthenticated } = {}) {
    const stepForm = document.getElementById("wa-auth-step-form");
    const stepVerify = document.getElementById("wa-auth-step-verify");
    const supportCard = document.getElementById("wa-auth-support-card");
    const supportReasonEl = document.getElementById("wa-auth-support-reason");

    const nameInput = document.getElementById("wa-auth-name");
    const emailInput = document.getElementById("wa-auth-email");
    const countrySelect = document.getElementById("wa-auth-country");
    const phoneInput = document.getElementById("wa-auth-phone");
    const startBtn = document.getElementById("wa-auth-start-btn");
    const codePill = document.getElementById("wa-auth-code-pill");
    const launchLink = document.getElementById("wa-auth-launch-link");
    const pollStatusEl = document.getElementById("wa-auth-poll-status");
    const resetBtn = document.getElementById("wa-auth-reset-btn");
    const retryBtn = document.getElementById("wa-auth-retry-btn");

    if (!startBtn || startBtn.dataset.waBound === "true") return;
    startBtn.dataset.waBound = "true";

    const showFormStep = () => {
        stopWhatsAppAuthPolling();
        if (stepForm) stepForm.classList.remove("hidden");
        if (stepVerify) stepVerify.classList.add("hidden");
        if (supportCard) supportCard.classList.add("hidden");
    };

    const showSupportFallback = (reasonText) => {
        stopWhatsAppAuthPolling();
        if (supportReasonEl && reasonText) supportReasonEl.textContent = reasonText;
        if (supportCard) supportCard.classList.remove("hidden");
    };

    const beginPolling = (session) => {
        stopWhatsAppAuthPolling();
        pollSession = session;
        const startedAt = Date.now();
        let inFlight = false;

        const runCheck = async () => {
            if (!pollSession || pollSession.statusToken !== session.statusToken || inFlight) return;
            if (Date.now() - startedAt > MAX_POLL_DURATION_MS) {
                showSupportFallback("Verification timed out after 2 minutes. Please retry or contact WUAS support.");
                return;
            }
            inFlight = true;
            try {
                const resp = await fetch("/api/whatsapp?action=status", {
                    method: "GET",
                    headers: {
                        "Authorization": `Bearer ${session.statusToken}`
                    },
                    credentials: "same-origin"
                });
                const data = await resp.json().catch(() => ({}));
                if (!resp.ok) {
                    if (resp.status === 401) {
                        showSupportFallback("Verification session expired. Please try again.");
                    }
                    return;
                }
                if (data.status === "verified") {
                    stopWhatsAppAuthPolling();
                    if (pollStatusEl) pollStatusEl.textContent = "Verified! Completing sign-in…";
                    const completeResp = await fetch("/api/whatsapp?action=complete", {
                        method: "POST",
                        headers: {
                            "Authorization": `Bearer ${session.statusToken}`
                        },
                        credentials: "same-origin"
                    });
                    const completeData = await completeResp.json().catch(() => ({}));
                    if (!completeResp.ok || !completeData.firebaseToken) {
                        const msg = completeData.error === "existing_account_login_disabled"
                            ? "An account for this phone already exists. Please contact WUAS support for sign-in assistance."
                            : "Could not complete sign-in. Please retry or contact support.";
                        showSupportFallback(msg);
                        return;
                    }
                    await signInWithWhatsAppCustomToken(completeData.firebaseToken, {
                        name: session.name,
                        email: session.email,
                        phoneE164: session.phoneE164
                    });
                    showFormStep();
                    if (typeof onAuthenticated === "function") onAuthenticated();
                } else if (data.status === "support") {
                    showSupportFallback("Manual verification is required for this number. Please contact WUAS support.");
                } else if (data.status === "expired") {
                    showSupportFallback("Verification code expired. Please try again.");
                }
            } catch (_) {
                // Keep polling briefly across transient network glitches
            } finally {
                inFlight = false;
            }
        };

        pollTimerId = setInterval(runCheck, POLL_INTERVAL_MS);
    };

    startBtn.addEventListener("click", async () => {
        if (typeof onClearError === "function") onClearError();
        const name = (nameInput?.value || "").trim();
        const email = (emailInput?.value || "").trim();
        const country = (countrySelect?.value || "IN").trim();
        const phone = (phoneInput?.value || "").trim();

        if (!name) {
            if (typeof onError === "function") onError("Please enter your full name.");
            nameInput?.focus();
            return;
        }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            if (typeof onError === "function") onError("Please enter a valid Gmail address.");
            emailInput?.focus();
            return;
        }
        if (!phone) {
            if (typeof onError === "function") onError("Please enter your WhatsApp phone number.");
            phoneInput?.focus();
            return;
        }

        try {
            startBtn.disabled = true;
            startBtn.textContent = "Preparing WhatsApp link…";
            const resp = await fetch("/api/whatsapp?action=start", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({ name, email, phone, country })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.waUrl || !data.statusToken) {
                const msg = mapStartErrorMessage(data.error);
                if (typeof onError === "function") onError(msg);
                return;
            }

            if (codePill) codePill.textContent = data.code || "";
            if (launchLink) launchLink.href = data.waUrl;
            if (pollStatusEl) pollStatusEl.textContent = "Waiting for confirmation from WhatsApp…";
            if (stepForm) stepForm.classList.add("hidden");
            if (supportCard) supportCard.classList.add("hidden");
            if (stepVerify) stepVerify.classList.remove("hidden");

            beginPolling({
                statusToken: data.statusToken,
                name,
                email,
                phoneE164: phone
            });
        } catch (_) {
            if (typeof onError === "function") onError("Network error while starting WhatsApp verification. Please try again.");
        } finally {
            startBtn.disabled = false;
            startBtn.innerHTML = "<span>Continue with WhatsApp</span>";
        }
    });

    if (resetBtn) resetBtn.addEventListener("click", showFormStep);
    if (retryBtn) retryBtn.addEventListener("click", showFormStep);
}
