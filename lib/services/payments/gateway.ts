export type PaymentGateway = 'razorpay' | 'cashfree';

export type PaymentOrderType = 'WALLET_DEPOSIT' | 'SETTLEMENT';

export type CheckoutOrderPayload = {
    id: string;
    amount: number; // paise for Razorpay; paise-equivalent (amount * 100) for Cashfree clients that expect the same shape
    currency: string;
    key?: string | null;
    paymentSessionId?: string | null;
    environment?: 'SANDBOX' | 'PRODUCTION' | null;
};

/**
 * Active payment gateway from API env.
 * Switch with PAYMENT_GATEWAY=razorpay|cashfree and restart the API.
 */
export function getActivePaymentGateway(): PaymentGateway {
    const raw = (process.env.PAYMENT_GATEWAY || 'razorpay').trim().toLowerCase();
    if (raw === 'cashfree') return 'cashfree';
    return 'razorpay';
}
