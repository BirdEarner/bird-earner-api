import Razorpay from 'razorpay';
import crypto from 'crypto';

const testKeyId = process.env.RAZORPAY_TEST_KEY || process.env.RAZORPAY_TEST_KEY_ID || '';
const testKeySecret = process.env.RAZORPAY_TEST_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET || '';
const liveKeyId = process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_LIVE_KEY || '';
const liveKeySecret = process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_LIVE_SECRET || '';

type RazorpayMode = 'TEST' | 'LIVE';

function resolveRazorpayMode(isTestAccount?: boolean): RazorpayMode {
    if (typeof isTestAccount === 'boolean') {
        return isTestAccount ? 'TEST' : 'LIVE';
    }
    // Legacy fallback when caller does not pass account type
    const envMode = process.env.RAZORPAY_MODE?.trim().toUpperCase();
    if (envMode === 'TEST' || envMode === 'LIVE') return envMode;
    return process.env.NODE_ENV === 'production' ? 'LIVE' : 'TEST';
}

function getRazorpayCreds(isTestAccount?: boolean) {
    const mode = resolveRazorpayMode(isTestAccount);
    const keyId = mode === 'TEST' ? testKeyId : liveKeyId;
    const keySecret = mode === 'TEST' ? testKeySecret : liveKeySecret;
    return { mode, keyId, keySecret };
}

export function getRazorpayKeyId(isTestAccount = false): string {
    return getRazorpayCreds(isTestAccount).keyId;
}

/** @deprecated Use getRazorpayKeyId(isTestAccount) */
export const razorpayKeyId = getRazorpayKeyId(false);

function getRazorpayClient(isTestAccount?: boolean) {
    const { mode, keyId, keySecret } = getRazorpayCreds(isTestAccount);
    if (!keyId || !keySecret) {
        const missingFields = [
            !keyId && 'key_id',
            !keySecret && 'key_secret',
        ].filter(Boolean);
        throw new Error(
            `Razorpay ${mode} credentials are missing: ${missingFields.join(', ')}.`
        );
    }
    return new Razorpay({ key_id: keyId, key_secret: keySecret });
}

/** Default (live) client for legacy call sites that import default */
const razorpay = new Razorpay({
    key_id: liveKeyId || testKeyId || 'missing',
    key_secret: liveKeySecret || testKeySecret || 'missing',
});

export default razorpay;

/**
 * Create a new Razorpay Order
 * @param amount Amount in INR (e.g., 100 for ₹100.00)
 * @param receipt Optional receipt ID for tracking
 * @param notes Optional metadata
 * @param isTestAccount When true, uses Razorpay test keys
 */
export async function createRazorpayOrder(
    amount: number,
    receipt?: string,
    notes?: Record<string, string>,
    isTestAccount = false
) {
    const client = getRazorpayClient(isTestAccount);
    const options = {
        amount: Math.round(amount * 100), // Razorpay expects amount in paise (1 INR = 100 paise)
        currency: 'INR',
        receipt: receipt || `rcpt_${Date.now()}`,
        notes: notes || {},
    };

    try {
        const order = await client.orders.create(options);
        return order;
    } catch (error: any) {
        console.error('Error creating Razorpay order:', error);
        throw new Error(error?.description || error?.message || 'Failed to create Razorpay order');
    }
}

/**
 * Verify Razorpay Payment Signature
 */
export function verifyRazorpaySignature(
    orderId: string,
    paymentId: string,
    signature: string,
    isTestAccount = false
) {
    const { keySecret } = getRazorpayCreds(isTestAccount);
    const body = orderId + '|' + paymentId;

    const expectedSignature = crypto
        .createHmac('sha256', keySecret || '')
        .update(body.toString())
        .digest('hex');

    return expectedSignature === signature;
}

/**
 * Fetch a Razorpay order with the correct keyset for the account type.
 */
export async function fetchRazorpayOrder(orderId: string, isTestAccount = false) {
    const client = getRazorpayClient(isTestAccount);
    return client.orders.fetch(orderId);
}

/**
 * Verify Razorpay Webhook Signature
 */
export function verifyRazorpayWebhook(
    payload: string,
    signature: string
) {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || '';

    if (!webhookSecret) {
        console.warn('RAZORPAY_WEBHOOK_SECRET is not set. Webhook verification will fail.');
        return false;
    }

    const expectedSignature = crypto
        .createHmac('sha256', webhookSecret)
        .update(payload)
        .digest('hex');

    return expectedSignature === signature;
}
