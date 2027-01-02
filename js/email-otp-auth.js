/**
 * WUAS — Free 6-Digit Email OTP Authentication UI
 * Calls /api/whatsapp?action=send_email_otp and verify_email_otp,
 * then signs into Firebase Auth via signInWithEmailOtpCustomToken().
 */

import { signInWithEmailOtpCustomToken } from "./auth-system.js";

const DEFAULT_COOLDOWN_SECONDS = 45;

let emailCooldownInterval = null;
let emailCooldownRemaining = 0;
let pendingEmail = "";

function mapSendErrorMessage(data) {
    if (data?.message) return String(data.message);
    switch (data?.error) {
        case "invalid_email":
            return "Please enter a valid email address.";
        case "cooldown_active":
            return `Please wait ${Number(data?.retryAfterSeconds) || DEFAULT_COOLDOWN_SECONDS}s before requesting another code.`;
        case "rate_limited":
            return "Too many OTP requests. Please wait a few minutes and try again.";
        case "smtp_not_configured":
            return "Email OTP is temporarily unavailable. Please try another sign-in method.";
        case "email_send_failed":
            return "Could not send verification email right now. Please try again shortly.";
        default:
            return "Could not send verification code. Please try again.";
    }
}

function mapVerifyErrorMessage(data) {
    if (data?.message) return String(data.message);
    switch (data?.error) {
        case "invalid_input":
            return "Please enter a valid email address and 6-digit code.";
        case "otp_not_found":
            return "No active code found. Please request a new OTP.";
        case "otp_expired":
            return "This verification code has expired. Please request a new OTP.";
        case "too_many_attempts":
            return "Maximum verification attempts reached. Please request a new OTP.";
        case "invalid_otp":
            return "Invalid verification code. Please try again.";
        default:
            return "Verification failed. Please check the code and try again.";
    }
}

function updateResendButtonUI() {
    const resendBtn = document.getElementById("email-otp-resend-btn");
    if (!resendBtn) return;
    if (emailCooldownRemaining > 0) {
        resendBtn.disabled = true;
        resendBtn.textContent = `Resend OTP in ${emailCooldownRemaining}s`;
    } else {
        resendBtn.disabled = false;
        resendBtn.textContent = "Resend OTP";
    }
}

function startEmailCooldown(seconds = DEFAULT_COOLDOWN_SECONDS) {
    if (emailCooldownInterval) {
        clearInterval(emailCooldownInterval);
        emailCooldownInterval = null;
    }
    const parsed = Number(seconds);
    emailCooldownRemaining = Number.isFinite(parsed) && parsed > 0 ? Math.ceil(parsed) : DEFAULT_COOLDOWN_SECONDS;
    updateResendButtonUI();

    emailCooldownInterval = setInterval(() => {
        emailCooldownRemaining = Math.max(0, emailCooldownRemaining - 1);
        updateResendButtonUI();
        if (emailCooldownRemaining <= 0 && emailCooldownInterval) {
            clearInterval(emailCooldownInterval);
            emailCooldownInterval = null;
        }
    }, 1000);
}

export function buildEmailOtpAuthPaneMarkup() {
    return `
    <div id="auth-pane-email" class="auth-pane hidden space-y-4">
        <div id="email-otp-step-send" class="space-y-3">
            <p class="text-xs text-[#5a4b41] dark:text-slate-300 font-['Anek_Malayalam'] leading-relaxed">
                ഇമെയിലിലേക്ക് ലഭിക്കുന്ന 6 അക്ക OTP ഉപയോഗിച്ച് സുരക്ഷിതമായി പ്രവേശിക്കുക.
            </p>
            <div>
                <label for="email-otp-address-input" class="block text-[11px] font-bold uppercase tracking-wider text-[#5a4b41] dark:text-slate-300 font-english mb-1">
                    Email Address
                </label>
                <input type="email" id="email-otp-address-input" maxlength="200" autocomplete="email" placeholder="name@example.com" class="w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl border border-[#ebdccb] dark:border-white/10 bg-white dark:bg-[#1a1e2e] text-xs font-semibold outline-none focus:border-[#0284C7] dark:focus:border-[#38BDF8] transition">
            </div>
            <button type="button" id="email-otp-send-btn" class="w-full min-h-[44px] py-3 px-4 rounded-2xl bg-[#0284C7] hover:bg-[#0369A1] text-white font-bold text-xs shadow-sm transition flex items-center justify-center gap-2 cursor-pointer">
                <span>Get OTP</span>
                <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>
            </button>
        </div>

        <div id="email-otp-step-verify" class="hidden space-y-3">
            <div class="flex items-center justify-between gap-2 text-xs">
                <span class="min-w-0 truncate text-[#705e50] dark:text-slate-400 font-['Anek_Malayalam']">
                    കോഡ് അയച്ചു: <strong id="email-otp-target-display" class="font-english text-[#1e1b18] dark:text-white"></strong>
                </span>
                <button type="button" id="email-otp-change-btn" class="shrink-0 text-[#0284C7] dark:text-[#38BDF8] font-bold hover:underline cursor-pointer">
                    മാറ്റുക
                </button>
            </div>
            <div>
                <label for="email-otp-code-input" class="block text-[11px] font-bold uppercase tracking-wider text-[#5a4b41] dark:text-slate-300 font-english mb-1">
                    6-Digit Code
                </label>
                <input type="text" id="email-otp-code-input" placeholder="000000" maxlength="6" inputmode="numeric" autocomplete="one-time-code" class="w-full min-h-[48px] px-4 py-3 rounded-2xl border border-[#ebdccb] dark:border-white/10 bg-white dark:bg-[#1a1e2e] text-center text-lg font-black tracking-[0.35em] font-mono outline-none focus:border-[#0284C7] dark:focus:border-[#38BDF8] transition">
            </div>
            <button type="button" id="email-otp-verify-btn" class="w-full min-h-[44px] py-3 px-4 rounded-2xl bg-[#1d4ed8] hover:bg-blue-800 text-white font-bold text-xs shadow transition flex items-center justify-center gap-2 cursor-pointer">
                <span>Verify &amp; Login</span>
            </button>
            <div class="flex items-center justify-between text-[11px] text-[#8c7a6b] dark:text-slate-400 pt-0.5">
                <span>Expires in 5 minutes</span>
                <button type="button" id="email-otp-resend-btn" class="font-bold text-[#0284C7] dark:text-[#38BDF8] hover:underline disabled:opacity-50 disabled:no-underline cursor-pointer" disabled>
                    Resend OTP
                </button>
            </div>
        </div>
    </div>`;
}

export function initEmailOtpAuthPanel({ onError, onClearError, onAuthenticated } = {}) {
    const emailInput = document.getElementById("email-otp-address-input");
    const sendBtn = document.getElementById("email-otp-send-btn");
    const verifyBtn = document.getElementById("email-otp-verify-btn");
    const codeInput = document.getElementById("email-otp-code-input");
    const stepSend = document.getElementById("email-otp-step-send");
    const stepVerify = document.getElementById("email-otp-step-verify");
    const targetDisplay = document.getElementById("email-otp-target-display");
    const changeBtn = document.getElementById("email-otp-change-btn");
    const resendBtn = document.getElementById("email-otp-resend-btn");

    if (!sendBtn || sendBtn.dataset.emailOtpBound === "true") return;
    sendBtn.dataset.emailOtpBound = "true";

    const reportError = (msg) => {
        if (typeof onError === "function") onError(msg);
    };
    const clearError = () => {
        if (typeof onClearError === "function") onClearError();
    };

    const requestOtp = async (email, triggerBtn, defaultLabelHtml) => {
        const cleanEmail = String(email || "").trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
            reportError("Please enter a valid email address.");
            emailInput?.focus();
            return;
        }

        try {
            clearError();
            if (triggerBtn) {
                triggerBtn.disabled = true;
                triggerBtn.textContent = "Sending OTP…";
            }

            const resp = await fetch("/api/whatsapp?action=send_email_otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({
                    action: "send_email_otp",
                    email: cleanEmail
                })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.ok) {
                if (resp.status === 429 && Number(data.retryAfterSeconds) > 0) {
                    startEmailCooldown(data.retryAfterSeconds);
                }
                reportError(mapSendErrorMessage(data));
                return;
            }

            pendingEmail = cleanEmail;
            if (targetDisplay) targetDisplay.textContent = cleanEmail;
            if (stepSend) stepSend.classList.add("hidden");
            if (stepVerify) stepVerify.classList.remove("hidden");
            if (codeInput) {
                codeInput.value = "";
                codeInput.focus();
            }
            startEmailCooldown(data.cooldownSeconds || DEFAULT_COOLDOWN_SECONDS);
        } catch (_) {
            reportError("Network error while sending OTP. Please try again.");
        } finally {
            if (triggerBtn) {
                if (triggerBtn === resendBtn) {
                    updateResendButtonUI();
                } else {
                    triggerBtn.disabled = false;
                    triggerBtn.innerHTML = defaultLabelHtml;
                }
            }
        }
    };

    const defaultSendHtml = `<span>Get OTP</span><svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M14 5l7 7m0 0l-7 7m7-7H3"/></svg>`;

    sendBtn.addEventListener("click", () => {
        requestOtp(emailInput?.value, sendBtn, defaultSendHtml);
    });

    emailInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            sendBtn.click();
        }
    });

    codeInput?.addEventListener("input", () => {
        codeInput.value = codeInput.value.replace(/\D/g, "").slice(0, 6);
    });

    codeInput?.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
            e.preventDefault();
            verifyBtn?.click();
        }
    });

    changeBtn?.addEventListener("click", () => {
        clearError();
        if (stepVerify) stepVerify.classList.add("hidden");
        if (stepSend) stepSend.classList.remove("hidden");
        emailInput?.focus();
    });

    resendBtn?.addEventListener("click", () => {
        if (!pendingEmail || emailCooldownRemaining > 0) return;
        requestOtp(pendingEmail, resendBtn, "Resend OTP");
    });

    verifyBtn?.addEventListener("click", async () => {
        clearError();
        const email = pendingEmail || String(emailInput?.value || "").trim().toLowerCase();
        const otp = String(codeInput?.value || "").trim().replace(/\D/g, "");

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
            reportError("Please enter a valid email address.");
            return;
        }
        if (!/^\d{6}$/.test(otp)) {
            reportError("Please enter the 6-digit verification code.");
            codeInput?.focus();
            return;
        }

        try {
            verifyBtn.disabled = true;
            verifyBtn.textContent = "Verifying…";

            const resp = await fetch("/api/whatsapp?action=verify_email_otp", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "same-origin",
                body: JSON.stringify({
                    action: "verify_email_otp",
                    email,
                    otp
                })
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || !data.ok || !data.customToken) {
                reportError(mapVerifyErrorMessage(data));
                return;
            }

            await signInWithEmailOtpCustomToken(data.customToken, { email: data.email || email });

            if (stepVerify) stepVerify.classList.add("hidden");
            if (stepSend) stepSend.classList.remove("hidden");
            if (codeInput) codeInput.value = "";
            pendingEmail = "";
            if (emailCooldownInterval) {
                clearInterval(emailCooldownInterval);
                emailCooldownInterval = null;
            }
            emailCooldownRemaining = 0;

            if (typeof onAuthenticated === "function") onAuthenticated();
        } catch (err) {
            console.warn("[EmailOTP] Sign-in error:", err?.code || err?.message || err);
            reportError("Could not complete sign-in. Please try again.");
        } finally {
            verifyBtn.disabled = false;
            verifyBtn.innerHTML = "<span>Verify &amp; Login</span>";
        }
    });
}
