/**
 * NUQTHA — Razorpay Order Creation Endpoint
 *
 * Verifies the authenticated Firebase user via Bearer ID token, resolves
 * authoritative book price from Firestore / canonical fallback catalog,
 * creates a Razorpay Order server-side, and returns:
 * { orderId, amount, amountPaise, currency, keyId, bookId, bookTitle }.
 */

import {
    applyApiSecurityHeaders,
    getRazorpayServerConfig,
    getServiceAccountAccessToken,
    parseJsonRequestBody,
    resolveBookForCheckout,
    sanitizeServerString,
    tryGetAuthenticatedAdmin,
    verifyFirebaseIdToken
} from "../js/server-firebase.js";

/**
 * Creates an order directly with Razorpay's Orders API using HTTP Basic Authentication.
 * Never logs or exposes the keySecret.
 */
async function createRazorpayOrder({ keyId, keySecret, amountPaise, receipt, notes, diagnostics }) {
    const cleanKeyId = String(keyId || "").trim();
    const cleanKeySecret = String(keySecret || "").trim();
    const basicAuth = Buffer.from(`${cleanKeyId}:${cleanKeySecret}`, "utf8").toString("base64");
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 12000);

    try {
        const response = await fetch("https://api.razorpay.com/v1/orders", {
            method: "POST",
            headers: {
                Authorization: `Basic ${basicAuth}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                amount: amountPaise,
                currency: "INR",
                receipt,
                notes
            }),
            signal: controller.signal
        });

        const raw = await response.text();
        let data = {};
        try {
            data = raw ? JSON.parse(raw) : {};
        } catch (_) {
            data = {};
        }

        if (!response.ok || !data?.id) {
            const upstreamCode = String(data?.error?.code || "").trim();
            const upstreamReason = String(data?.error?.reason || "").trim();
            const upstreamDesc = String(data?.error?.description || "").trim();
            console.error("[CreateOrder] Razorpay order creation failed:", {
                status: response.status,
                code: upstreamCode,
                reason: upstreamReason,
                description: upstreamDesc,
                hasKeyId: Boolean(cleanKeyId),
                hasKeySecret: Boolean(cleanKeySecret),
                envHasRazorpayKeyId: Boolean(diagnostics?.envHasRazorpayKeyId),
                envHasRazorpayKeySecret: Boolean(diagnostics?.envHasRazorpayKeySecret),
                keyIdMode: diagnostics?.keyIdMode || "unknown",
                keyIdPrefixType: diagnostics?.keyIdPrefixType || "",
                keyIdPrefix: cleanKeyId ? cleanKeyId.slice(0, 12) : "",
                keyIdLength: cleanKeyId.length,
                keySecretLength: cleanKeySecret.length,
                hasEnvModeMismatch: Boolean(diagnostics?.hasEnvModeMismatch),
                matchedKeyIdVar: diagnostics?.matchedKeyIdVar || "",
                matchedKeySecretVar: diagnostics?.matchedKeySecretVar || ""
            });
            if (response.status === 401) {
                return {
                    ok: false,
                    status: 502,
                    isAuthError: true,
                    code: "RAZORPAY_AUTH_FAILED",
                    upstreamStatus: 401,
                    upstreamCode,
                    upstreamReason,
                    upstreamDescription: upstreamDesc,
                    error: "Payment gateway authentication failed on the server. Please try again later or contact support."
                };
            }
            return {
                ok: false,
                status: 502,
                code: upstreamCode || "RAZORPAY_ORDER_FAILED",
                upstreamStatus: response.status,
                upstreamCode,
                upstreamReason,
                upstreamDescription: upstreamDesc,
                error: upstreamDesc || "Unable to create payment order with Razorpay."
            };
        }

        return { ok: true, data };
    } catch (err) {
        if (err?.name === "AbortError") {
            return {
                ok: false,
                status: 504,
                code: "RAZORPAY_GATEWAY_TIMEOUT",
                upstreamStatus: 504,
                error: "Payment gateway request timed out. Please try again."
            };
        }
        throw err;
    } finally {
        clearTimeout(timeoutId);
    }
}

/**
 * Resolves Razorpay credentials safely from environment variables and aliases.
 */
function resolveCredentials() {
    const serverCfg = getRazorpayServerConfig();
    let keyId = String(serverCfg.keyId || "").trim();
    let keySecret = String(serverCfg.keySecret || "").trim();
    const missing = [...serverCfg.missingCheckoutVars];
    const diagnostics = { ...serverCfg.diagnostics };

    if (!keyId && process.env.RAZORPAY_KEY_ID) {
        const directId = String(process.env.RAZORPAY_KEY_ID).replace(/[\r\n]+/g, "").trim().replace(/^['"]|['"]$/g, "");
        if (directId) {
            keyId = directId;
            diagnostics.matchedKeyIdVar = diagnostics.matchedKeyIdVar || "RAZORPAY_KEY_ID";
            const idx = missing.indexOf("RAZORPAY_KEY_ID");
            if (idx !== -1) missing.splice(idx, 1);
        }
    }
    if (!keySecret && process.env.RAZORPAY_KEY_SECRET) {
        const directSecret = String(process.env.RAZORPAY_KEY_SECRET).replace(/[\r\n]+/g, "").trim().replace(/^['"]|['"]$/g, "");
        if (directSecret) {
            keySecret = directSecret;
            diagnostics.matchedKeySecretVar = diagnostics.matchedKeySecretVar || "RAZORPAY_KEY_SECRET";
            const idx = missing.indexOf("RAZORPAY_KEY_SECRET");
            if (idx !== -1) missing.splice(idx, 1);
        }
    }

    diagnostics.hasKeyId = Boolean(keyId);
    diagnostics.hasKeySecret = Boolean(keySecret);
    diagnostics.keyIdPrefix = keyId ? keyId.slice(0, 12) : "";
    diagnostics.keyIdPrefixType = /^rzp_live_/i.test(keyId)
        ? "rzp_live_"
        : (/^rzp_test_/i.test(keyId) ? "rzp_test_" : (keyId ? "other" : ""));
    diagnostics.keyIdMode = /^rzp_live_/i.test(keyId)
        ? "live"
        : (/^rzp_test_/i.test(keyId) ? "test" : "unknown");
    diagnostics.keySecretPrefixType = /^rzp_live_/i.test(keySecret)
        ? "rzp_live_"
        : (/^rzp_test_/i.test(keySecret) ? "rzp_test_" : "");
    diagnostics.keyIdLength = keyId.length;
    diagnostics.keySecretLength = keySecret.length;
    diagnostics.secretMatchesKeyId = Boolean(keyId && keySecret && keyId === keySecret);
    diagnostics.secretLooksLikeKeyId = Boolean(keySecret && /^rzp_(live|test)_/i.test(keySecret));
    diagnostics.envHasRazorpayKeyId = Boolean(String(process.env?.RAZORPAY_KEY_ID || "").trim());
    diagnostics.envHasRazorpayKeySecret = Boolean(String(process.env?.RAZORPAY_KEY_SECRET || "").trim());
    diagnostics.envHasRazorpayWebhookSecret = Boolean(String(process.env?.RAZORPAY_WEBHOOK_SECRET || "").trim());
    diagnostics.hasValidCredentialPair = Boolean(
        keyId && keySecret && !diagnostics.secretMatchesKeyId && !diagnostics.secretLooksLikeKeyId && !diagnostics.hasEnvModeMismatch
    );

    return { keyId, keySecret, missing, diagnostics };
}

/**
 * Builds a strictly non-secret diagnostic snapshot safe for logs & verified admins.
 * Never includes keySecret, full keyId, or raw env values.
 */
function buildSafeAdminDiagnostic({ keyId, keySecret, missing, diagnostics }) {
    return {
        gatewayConfigured: Boolean(keyId && keySecret && diagnostics.hasValidCredentialPair),
        hasKeyId: Boolean(keyId),
        hasKeySecret: Boolean(keySecret),
        hasWebhookSecret: Boolean(diagnostics.hasWebhookSecret),
        exactEnvPresent: {
            RAZORPAY_KEY_ID: Boolean(diagnostics.envHasRazorpayKeyId),
            RAZORPAY_KEY_SECRET: Boolean(diagnostics.envHasRazorpayKeySecret),
            RAZORPAY_WEBHOOK_SECRET: Boolean(diagnostics.envHasRazorpayWebhookSecret)
        },
        expectedVercelEnvVars: [
            "RAZORPAY_KEY_ID",
            "RAZORPAY_KEY_SECRET",
            "RAZORPAY_WEBHOOK_SECRET"
        ],
        matchedKeyIdVar: diagnostics.matchedKeyIdVar || "",
        matchedKeySecretVar: diagnostics.matchedKeySecretVar || "",
        keyIdMode: diagnostics.keyIdMode || "unknown",
        keyIdPrefixType: diagnostics.keyIdPrefixType || "",
        keyIdLength: diagnostics.keyIdLength || 0,
        keySecretLength: diagnostics.keySecretLength || 0,
        keySecretPrefixType: diagnostics.keySecretPrefixType || "",
        secretMatchesKeyId: Boolean(diagnostics.secretMatchesKeyId),
        secretLooksLikeKeyId: Boolean(diagnostics.secretLooksLikeKeyId),
        hasEnvModeMismatch: Boolean(diagnostics.hasEnvModeMismatch),
        missing: Array.isArray(missing) ? missing : [],
        placeholderVars: Array.isArray(diagnostics.placeholderVars) ? diagnostics.placeholderVars : [],
        presentEnvNames: Array.isArray(diagnostics.presentRazorpayEnvNames) ? diagnostics.presentRazorpayEnvNames : [],
        environment: diagnostics.vercelEnv || "unknown"
    };
}

/**
 * Resolves whether the caller should receive detailed admin diagnostics.
 */
async function resolveAdminCaller(req) {
    try {
        const { user, isAdmin } = await tryGetAuthenticatedAdmin(req);
        if (isAdmin) return true;
        if (user && user.emailVerified === true) {
            const email = String(user.email || "").trim().toLowerCase();
            return email === "abooana216@gmail.com" || email === "sayyidsalman314@gmail.com" || email === "aboobakersiddeequliyil@gmail.com";
        }
        return false;
    } catch (_) {
        return false;
    }
}

export default async function handler(req, res) {
    applyApiSecurityHeaders(res, "GET, POST, OPTIONS");

    if (req.method === "OPTIONS") {
        if (typeof res.end === "function" && typeof res.status === "function") {
            return res.status(204).end();
        }
        return res.status(204).json({});
    }

    if (req.method === "GET") {
        const isAdmin = await resolveAdminCaller(req);
        if (!isAdmin) {
            return res.status(403).json({
                error: "Admin authentication required for Razorpay diagnostics.",
                code: "ADMIN_REQUIRED"
            });
        }
        const resolved = resolveCredentials();
        return res.status(200).json({
            ok: true,
            diagnostics: buildSafeAdminDiagnostic(resolved)
        });
    }

    if (req.method !== "POST") {
        return res.status(405).json({ error: "Method Not Allowed" });
    }

    try {
        const { keyId, keySecret, missing, diagnostics } = resolveCredentials();

        if (!keyId || !keySecret) {
            console.error("[CreateOrder] Razorpay gateway is not configured on the server.", {
                missing,
                presentEnvNames: diagnostics.presentRazorpayEnvNames,
                placeholderVars: diagnostics.placeholderVars,
                vercelEnv: diagnostics.vercelEnv
            });
            const isAdmin = await resolveAdminCaller(req);
            if (isAdmin) {
                const detail = missing.length
                    ? `missing ${missing.join(" or ")}`
                    : "missing RAZORPAY_KEY_ID or RAZORPAY_KEY_SECRET";
                const placeholderNote = diagnostics.placeholderVars.length
                    ? ` Placeholder detected in: ${diagnostics.placeholderVars.join(", ")}.`
                    : "";
                return res.status(503).json({
                    error: `Razorpay payment gateway is not configured on the server (${detail}).${placeholderNote}`,
                    code: "RAZORPAY_NOT_CONFIGURED",
                    diagnostics: {
                        gatewayConfigured: false,
                        hasKeyId: Boolean(keyId),
                        hasKeySecret: Boolean(keySecret),
                        missing,
                        placeholderVars: diagnostics.placeholderVars,
                        presentEnvNames: diagnostics.presentRazorpayEnvNames,
                        environment: diagnostics.vercelEnv || "unknown"
                    }
                });
            }
            return res.status(503).json({
                error: "Online payment is temporarily unavailable. Please try again later or contact support.",
                code: "PAYMENT_GATEWAY_UNCONFIGURED",
                diagnostics: {
                    gatewayConfigured: false,
                    hasKeyId: Boolean(keyId),
                    hasKeySecret: Boolean(keySecret),
                    environment: diagnostics.vercelEnv || "unknown"
                }
            });
        }

        if (diagnostics.secretMatchesKeyId || diagnostics.secretLooksLikeKeyId) {
            console.error("[CreateOrder] Razorpay credential pairing invalid on the server:", {
                matchedKeyIdVar: diagnostics.matchedKeyIdVar,
                matchedKeySecretVar: diagnostics.matchedKeySecretVar,
                keyIdPrefix: diagnostics.keyIdPrefix,
                keyIdLength: diagnostics.keyIdLength,
                keySecretLength: diagnostics.keySecretLength,
                secretMatchesKeyId: diagnostics.secretMatchesKeyId,
                secretLooksLikeKeyId: diagnostics.secretLooksLikeKeyId,
                vercelEnv: diagnostics.vercelEnv
            });
            const isAdmin = await resolveAdminCaller(req);
            if (isAdmin) {
                return res.status(503).json({
                    error: "Razorpay credentials are misconfigured: RAZORPAY_KEY_SECRET contains a Key ID (rzp_...) instead of the Key Secret.",
                    code: "RAZORPAY_INVALID_CREDENTIAL_PAIR",
                    diagnostics: {
                        gatewayConfigured: false,
                        keyIdPrefix: diagnostics.keyIdPrefix,
                        keyIdLength: diagnostics.keyIdLength,
                        keySecretLength: diagnostics.keySecretLength,
                        secretMatchesKeyId: diagnostics.secretMatchesKeyId,
                        secretLooksLikeKeyId: diagnostics.secretLooksLikeKeyId,
                        environment: diagnostics.vercelEnv || "unknown"
                    }
                });
            }
            return res.status(503).json({
                error: "Payment gateway authentication is misconfigured on the server. Please contact support.",
                code: "RAZORPAY_AUTH_MISCONFIGURED",
                diagnostics: {
                    gatewayConfigured: false,
                    environment: diagnostics.vercelEnv || "unknown"
                }
            });
        }

        const authUser = await verifyFirebaseIdToken(req);

        const body = await parseJsonRequestBody(req);
        const bookId = sanitizeServerString(body?.bookId, 120);
        const bookSlug = sanitizeServerString(body?.bookSlug, 150);
        const alternateBookIds = Array.isArray(body?.alternateBookIds)
            ? body.alternateBookIds.map((v) => sanitizeServerString(v, 120)).filter(Boolean).slice(0, 10)
            : [];
        if (!bookId && !bookSlug) {
            return res.status(400).json({
                error: "Missing required bookId parameter.",
                code: "MISSING_BOOK_ID"
            });
        }

        const serviceToken = await getServiceAccountAccessToken().catch(() => null);
        const book = await resolveBookForCheckout(bookId || bookSlug, serviceToken || authUser.idToken, {
            bookSlug,
            alternateBookIds
        });
        if (!book) {
            return res.status(404).json({
                error: "Book not found.",
                code: "BOOK_NOT_FOUND"
            });
        }
        if (!book.price || book.price <= 0) {
            return res.status(400).json({
                error: "This book does not have a valid paid price configured.",
                code: "INVALID_BOOK_PRICE"
            });
        }

        const amountPaise = Math.round(book.price * 100);
        if (!Number.isInteger(amountPaise) || amountPaise < 100) {
            return res.status(400).json({
                error: "Invalid book payment amount.",
                code: "INVALID_ORDER_AMOUNT"
            });
        }

        const safeBookSlug = String(book.id || "book").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 12) || "book";
        const receipt = `nuqtha_${safeBookSlug}_${Date.now()}`.slice(0, 40);

        const notes = {
            bookId: String(book.id || bookId || bookSlug),
            bookTitle: String(book.title || "Premium Book").slice(0, 120),
            userId: authUser.uid,
            userEmail: authUser.email || "",
            userName: (authUser.name || "Reader").slice(0, 100)
        };

        const rzpResult = await createRazorpayOrder({
            keyId,
            keySecret,
            amountPaise,
            receipt,
            notes,
            diagnostics
        });

        if (!rzpResult.ok) {
            if (rzpResult.isAuthError) {
                const isAdmin = await resolveAdminCaller(req);
                const upstreamMsg = rzpResult.upstreamDescription || rzpResult.upstreamReason || "Authentication failed";
                return res.status(rzpResult.status || 502).json({
                    error: isAdmin
                        ? `Razorpay rejected server credentials (HTTP 401 — ${upstreamMsg}) for Key ID ${diagnostics.keyIdPrefixType || "unknown"} (len ${diagnostics.keyIdLength}) / Secret (len ${diagnostics.keySecretLength}). Check paired RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in Vercel.`
                        : rzpResult.error,
                    code: rzpResult.code || "RAZORPAY_AUTH_FAILED",
                    diagnostics: {
                        upstreamStatus: 401,
                        ...(isAdmin
                            ? {
                                  ...buildSafeAdminDiagnostic({ keyId, keySecret, missing, diagnostics }),
                                  upstreamCode: rzpResult.upstreamCode || "",
                                  upstreamReason: rzpResult.upstreamReason || "",
                                  upstreamDescription: rzpResult.upstreamDescription || ""
                              }
                            : {})
                    }
                });
            }
            const isAdmin = await resolveAdminCaller(req);
            return res.status(rzpResult.status || 502).json({
                error: rzpResult.error || "Unable to create payment order with Razorpay.",
                code: rzpResult.code || "RAZORPAY_ORDER_FAILED",
                diagnostics: {
                    upstreamStatus: rzpResult.upstreamStatus || rzpResult.status || 502,
                    ...(isAdmin
                        ? {
                              upstreamCode: rzpResult.upstreamCode || "",
                              upstreamReason: rzpResult.upstreamReason || "",
                              upstreamDescription: rzpResult.upstreamDescription || ""
                          }
                        : {})
                }
            });
        }

        const rzpData = rzpResult.data;

        return res.status(200).json({
            orderId: rzpData.id,
            amount: book.price,
            amountPaise,
            currency: rzpData.currency || "INR",
            keyId,
            bookId: book.id,
            bookTitle: book.title
        });
    } catch (err) {
        const status = Number(err?.status) || 500;
        if (status >= 500) {
            console.error("[CreateOrder] Error:", err?.message || err);
            const isAdmin = await resolveAdminCaller(req);
            return res.status(status).json({
                error: isAdmin
                    ? (err?.message || "Internal Server Error")
                    : "Online payment is temporarily unavailable. Please try again later or contact support.",
                code: "CREATE_ORDER_INTERNAL_ERROR"
            });
        }
        return res.status(status).json({
            error: err?.message || "Request could not be processed.",
            code: "CREATE_ORDER_REQUEST_ERROR"
        });
    }
}
