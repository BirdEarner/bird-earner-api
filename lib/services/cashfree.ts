import crypto from 'crypto';

const CASHFREE_API_VERSION = '2023-08-01';

export type CashfreeEnvironment = 'SANDBOX' | 'PRODUCTION';

export function getCashfreeEnvironment(): CashfreeEnvironment {
    const raw = (process.env.CASHFREE_ENV || 'SANDBOX').trim().toUpperCase();
    return raw === 'PRODUCTION' ? 'PRODUCTION' : 'SANDBOX';
}

export function getCashfreeAppId(): string {
    return process.env.CASHFREE_APP_ID?.trim() || '';
}

function getCashfreeSecretKey(): string {
    return process.env.CASHFREE_SECRET_KEY?.trim() || '';
}

function getCashfreeBaseUrl(): string {
    return getCashfreeEnvironment() === 'PRODUCTION'
        ? 'https://api.cashfree.com/pg'
        : 'https://sandbox.cashfree.com/pg';
}

function assertCashfreeConfigured() {
    const appId = getCashfreeAppId();
    const secret = getCashfreeSecretKey();
    if (!appId || !secret) {
        const missing = [
            !appId && 'CASHFREE_APP_ID',
            !secret && 'CASHFREE_SECRET_KEY',
        ].filter(Boolean);
        throw new Error(`Cashfree credentials are missing: ${missing.join(', ')}`);
    }
}

async function cashfreeRequest<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>
): Promise<T> {
    assertCashfreeConfigured();

    const response = await fetch(`${getCashfreeBaseUrl()}${path}`, {
        method,
        headers: {
            'Content-Type': 'application/json',
            'x-api-version': CASHFREE_API_VERSION,
            'x-client-id': getCashfreeAppId(),
            'x-client-secret': getCashfreeSecretKey(),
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
    }>('POST', '/orders', payload);

    if (!data.payment_session_id || !data.order_id) {
        throw new Error('Cashfree did not return a payment session');
    }

    return {
        orderId: data.order_id,
        paymentSessionId: data.payment_session_id,
        orderAmount: Number(data.order_amount),
        orderCurrency: data.order_currency || 'INR',
        orderStatus: data.order_status,
        environment: getCashfreeEnvironment(),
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
};

/**
 * Fetch order status from Cashfree. Paid orders have order_status === 'PAID'.
 */
export async function fetchCashfreeOrder(orderId: string): Promise<CashfreeFetchedOrder> {
    const data = await cashfreeRequest<{
        order_id: string;
        order_amount: number;
        order_currency: string;
        order_status: string;
        order_tags?: Record<string, string>;
        cf_order_id?: string;
    }>('GET', `/orders/${encodeURIComponent(orderId)}`);

    return {
        orderId: data.order_id,
        orderAmount: Number(data.order_amount),
        orderCurrency: data.order_currency || 'INR',
        orderStatus: data.order_status,
        userId: data.order_tags?.userId,
        type: data.order_tags?.type,
        cfPaymentId: data.cf_order_id || null,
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
 * Cashfree PG signs with your client secret key (CASHFREE_SECRET_KEY). The
 * dashboard does not collect a separate webhook secret — that is expected.
 * CASHFREE_WEBHOOK_SECRET is only tried if set (rare custom setups).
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
    const secrets = [
        getCashfreeSecretKey(),
        process.env.CASHFREE_WEBHOOK_SECRET?.trim() || '',
    ].filter(Boolean);

    if (secrets.length === 0) {
        console.warn('Cashfree webhook verification: no secret configured');
        return false;
    }

    return secrets.some((secret) => hmacMatches(secret, signedPayload, signature));
}
