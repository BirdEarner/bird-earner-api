import crypto from 'crypto';

const CASHFREE_API_VERSION = '2023-08-01';

export type CashfreeEnvironment = 'SANDBOX' | 'PRODUCTION';

export function resolveCashfreeEnvironment(isTestAccount: boolean): CashfreeEnvironment {
    return isTestAccount ? 'SANDBOX' : 'PRODUCTION';
}

type CashfreeCredentials = {
    environment: CashfreeEnvironment;
    appId: string;
    secretKey: string;
    baseUrl: string;
};

function getCashfreeCredentials(environment: CashfreeEnvironment): CashfreeCredentials {
    if (environment === 'SANDBOX') {
        const appId =
            process.env.CASHFREE_TEST_APP_ID?.trim() ||
            process.env.CASHFREE_SANDBOX_APP_ID?.trim() ||
            '';
        const secretKey =
            process.env.CASHFREE_TEST_SECRET_KEY?.trim() ||
            process.env.CASHFREE_SANDBOX_SECRET_KEY?.trim() ||
            '';
        return {
            environment,
            appId,
            secretKey,
            baseUrl: 'https://sandbox.cashfree.com/pg',
        };
    }

    return {
        environment,
        appId: process.env.CASHFREE_APP_ID?.trim() || '',
        secretKey: process.env.CASHFREE_SECRET_KEY?.trim() || '',
        baseUrl: 'https://api.cashfree.com/pg',
    };
}

/** @deprecated Prefer resolveCashfreeEnvironment(isTestAccount) */
export function getCashfreeEnvironment(): CashfreeEnvironment {
    const raw = (process.env.CASHFREE_ENV || 'PRODUCTION').trim().toUpperCase();
    return raw === 'SANDBOX' ? 'SANDBOX' : 'PRODUCTION';
}

export function getCashfreeAppId(isTestAccount = false): string {
    return getCashfreeCredentials(resolveCashfreeEnvironment(isTestAccount)).appId;
}

function assertCashfreeConfigured(creds: CashfreeCredentials) {
    if (!creds.appId || !creds.secretKey) {
        const prefix = creds.environment === 'SANDBOX' ? 'CASHFREE_TEST_' : 'CASHFREE_';
        const missing = [
            !creds.appId && `${prefix}APP_ID`,
            !creds.secretKey && `${prefix}SECRET_KEY`,
        ].filter(Boolean);
        throw new Error(
            `Cashfree ${creds.environment} credentials are missing: ${missing.join(', ')}`
        );
    }
}

async function cashfreeRequest<T>(
    environment: CashfreeEnvironment,
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>
): Promise<T> {
    const creds = getCashfreeCredentials(environment);
    assertCashfreeConfigured(creds);

    const response = await fetch(`${creds.baseUrl}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            'x-api-version': CASHFREE_API_VERSION,
            'x-client-id': creds.appId,
            'x-client-secret': creds.secretKey,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const message =
            (data as any)?.message ||
            (data as any)?.error?.message ||
            `Cashfree request failed (${response.status})`;
        throw new Error(message);
    }
    return data as T;
}

export type CreateCashfreeOrderParams = {
    amount: number; // INR
    orderId: string;
    userId: string;
    type: 'WALLET_DEPOSIT' | 'SETTLEMENT';
    description?: string;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
    /** When true, uses sandbox keys so Integrity allows sideloaded APKs */
    isTestAccount?: boolean;
};

export type CashfreeOrderResult = {
    orderId: string;
    paymentSessionId: string;
    orderAmount: number;
    orderCurrency: string;
    orderStatus: string;
    environment: CashfreeEnvironment;
};

/**
 * Cashfree validates reserved order_tags (and increasingly all tag values) strictly:
 * no HTML, URLs, line breaks, or emoji / currency symbols like ₹.
 * Keep metadata ASCII-safe; put the human-readable text in order_note only.
 */
function sanitizeCashfreeTagValue(value: string, maxLen = 100): string {
    return value
        .replace(/https?:\/\/\S+/gi, '')
        .replace(/<[^>]*>/g, '')
        .replace(/[\r\n\u2028\u2029]+/g, ' ')
        // Strip emoji / symbols outside basic printable ASCII (keeps letters, digits, punctuation)
        .replace(/[^\x20-\x7E]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, maxLen);
}

/**
 * Create a Cashfree PG order and return payment_session_id for Drop / Web checkout.
 */
export async function createCashfreeOrder(
    params: CreateCashfreeOrderParams
): Promise<CashfreeOrderResult> {
    const environment = resolveCashfreeEnvironment(Boolean(params.isTestAccount));
    const phone =
        (params.customerPhone || '').replace(/\D/g, '').slice(-10) || '9999999999';

    const rawDescription = params.description || params.type;
    const checkoutContext =
        sanitizeCashfreeTagValue(rawDescription, 100) ||
        (params.type === 'SETTLEMENT' ? 'Outstanding Balance Settlement' : 'Wallet Deposit');

    const payload = {
        order_id: params.orderId,
        order_amount: Math.round(params.amount * 100) / 100,
        order_currency: 'INR',
        customer_details: {
            customer_id: params.userId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 50) || `user_${Date.now()}`,
            customer_phone: phone,
            ...(params.customerEmail ? { customer_email: params.customerEmail } : {}),
            ...(params.customerName ? { customer_name: params.customerName } : {}),
        },
        order_meta: {
            // Mobile SDK does not need a browser return URL; keep a placeholder for PG completeness
            return_url: `${process.env.NEXT_PUBLIC_BASE_URL || 'https://birdearner.com'}/payments/cashfree-return?order_id={order_id}`,
        },
        order_tags: {
            userId: sanitizeCashfreeTagValue(params.userId, 255),
            type: sanitizeCashfreeTagValue(params.type, 50),
            checkout_context: checkoutContext,
            acct: environment === 'SANDBOX' ? 'test' : 'live',
        },
        // Full text (incl. ₹) is fine here — Cashfree does not apply order_tags rules to order_note
        order_note: rawDescription.slice(0, 200),
    };

    const data = await cashfreeRequest<{
        order_id: string;
        payment_session_id: string;
        order_amount: number;
        order_currency: string;
        order_status: string;
    }>(environment, 'POST', '/orders', payload);

    if (!data.payment_session_id || !data.order_id) {
        throw new Error('Cashfree did not return a payment session');
    }

    return {
        orderId: data.order_id,
        paymentSessionId: data.payment_session_id,
        orderAmount: Number(data.order_amount),
        orderCurrency: data.order_currency || 'INR',
        orderStatus: data.order_status,
        environment,
    };
}

export type CashfreeFetchedOrder = {
    orderId: string;
    orderAmount: number;
    orderCurrency: string;
    orderStatus: string;
    userId?: string;
    type?: string;
    cfPaymentId?: string | null;
    environment: CashfreeEnvironment;
};

/**
 * Fetch order status from Cashfree. Paid orders have order_status === 'PAID'.
 */
export async function fetchCashfreeOrder(
    orderId: string,
    isTestAccount = false
): Promise<CashfreeFetchedOrder> {
    const environment = resolveCashfreeEnvironment(isTestAccount);
    const data = await cashfreeRequest<{
        order_id: string;
        order_amount: number;
        order_currency: string;
        order_status: string;
        order_tags?: Record<string, string>;
        cf_order_id?: string;
    }>(environment, 'GET', `/orders/${encodeURIComponent(orderId)}`);

    return {
        orderId: data.order_id,
        orderAmount: Number(data.order_amount),
        orderCurrency: data.order_currency || 'INR',
        orderStatus: data.order_status,
        userId: data.order_tags?.userId,
        type: data.order_tags?.type,
        cfPaymentId: data.cf_order_id || null,
        environment,
    };
}

function hmacMatches(secret: string, signedPayload: string, signature: string): boolean {
    const expected = crypto
        .createHmac('sha256', secret)
        .update(signedPayload)
        .digest('base64');

    try {
        const a = Buffer.from(expected);
        const b = Buffer.from(signature);
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
    } catch {
        return expected === signature;
    }
}

/**
 * Verify Cashfree webhook signature (x-webhook-signature + x-webhook-timestamp).
 * Tries both live and sandbox client secrets so either environment's webhooks work.
 */
export function verifyCashfreeWebhook(
    payload: string,
    signature: string,
    timestamp: string
): boolean {
    if (!signature || !timestamp) {
        console.warn('Cashfree webhook verification missing signature or timestamp');
        return false;
    }

    const signedPayload = `${timestamp}${payload}`;
    const live = getCashfreeCredentials('PRODUCTION');
    const sandbox = getCashfreeCredentials('SANDBOX');
    const secrets = [
        live.secretKey,
        sandbox.secretKey,
        process.env.CASHFREE_WEBHOOK_SECRET?.trim() || '',
        process.env.CASHFREE_TEST_WEBHOOK_SECRET?.trim() || '',
    ].filter(Boolean);

    if (secrets.length === 0) {
        console.warn('Cashfree webhook verification: no secret configured');
        return false;
    }

    return secrets.some((secret) => hmacMatches(secret, signedPayload, signature));
}
