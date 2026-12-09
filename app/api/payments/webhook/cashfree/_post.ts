import { NextResponse } from 'next/server';
import { verifyCashfreeWebhook } from '@/lib/services/cashfree';
import { depositClientFunds, settleFreelancerBalance } from '@/lib/services/wallet';

/**
 * Cashfree PG webhook.
 * Configure in Cashfree dashboard → Webhooks → URL:
 *   https://api.birdearner.com/api/payments/webhook/cashfree
 */
export async function POST(request: Request) {
    try {
        const payload = await request.text();
        const signature = request.headers.get('x-webhook-signature') || '';
        const timestamp = request.headers.get('x-webhook-timestamp') || '';

        // Dashboard "Test webhook" often sends a ping with no signature / empty body.
        // Acknowledge those with 200 so Cashfree can save the URL.
        const trimmed = (payload || '').trim();
        if (!trimmed) {
            return NextResponse.json({ success: true, message: 'Webhook endpoint ready' });
        }

        let event: any = null;
        try {
            event = JSON.parse(trimmed);
        } catch {
            // Non-JSON probe — still acknowledge for connectivity tests
            return NextResponse.json({ success: true, message: 'Webhook endpoint ready' });
        }

        const eventType = String(event?.type || event?.event || '');
        const isDashboardTest =
            !eventType ||
            /TEST|WEBHOOK_TEST|PING|HEALTH/i.test(eventType) ||
            event?.data == null;

        if (!signature || !timestamp) {
            if (isDashboardTest) {
                return NextResponse.json({ success: true, message: 'Webhook test acknowledged' });
            }
            return NextResponse.json({ error: 'Missing webhook signature headers' }, { status: 400 });
        }

        const isValid = verifyCashfreeWebhook(payload, signature, timestamp);
        if (!isValid) {
            // Still accept unsigned/mismatched dashboard tests so URL can be registered
            if (isDashboardTest) {
                console.warn('Cashfree webhook test signature mismatch — acknowledging anyway');
                return NextResponse.json({ success: true, message: 'Webhook test acknowledged' });
            }
            console.error('Invalid Cashfree Webhook Signature');
            return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
        }

        console.log(`Cashfree Webhook Received: ${eventType}`);

        // PAYMENT_SUCCESS_WEBHOOK / PAYMENT_SUCCESS
        const isSuccess =
            eventType.toUpperCase().includes('PAYMENT_SUCCESS') ||
            eventType.toUpperCase().includes('ORDER_PAID');

        if (!isSuccess) {
            return NextResponse.json({ success: true, message: 'Ignored non-success event' });
        }

        const data = event?.data || {};
        const order = data.order || {};
        const payment = data.payment || {};
        const tags = order.order_tags || order.order_meta || {};

        const userId = tags.userId || order.order_tags?.userId;
        const type = tags.type || order.order_tags?.type || 'WALLET_DEPOSIT';
        const amountInInr = Number(
            order.order_amount ?? payment.payment_amount ?? 0
        );
        const paymentId =
            payment.cf_payment_id ||
            payment.payment_id ||
            order.order_id ||
            `cf_webhook_${Date.now()}`;

        if (!userId || !(amountInInr > 0)) {
            console.error('Missing userId or amount in Cashfree webhook', { userId, amountInInr });
            return NextResponse.json({ success: true, message: 'Processed but missing data' });
        }

        if (type === 'SETTLEMENT') {
            await settleFreelancerBalance(
                userId,
                amountInInr,
                `Outstanding balance settlement via Cashfree Webhook (ID: ${paymentId})`,
                String(paymentId)
            );
        } else {
            await depositClientFunds(
                userId,
                amountInInr,
                `Wallet deposit via Cashfree Webhook (ID: ${paymentId})`,
                String(paymentId)
            );
        }

        console.log(`Cashfree webhook fulfillment ok user=${userId} type=${type} amount=${amountInInr}`);
        return NextResponse.json({ success: true });
    } catch (error: any) {
        console.error('Cashfree Webhook Error:', error);
        // Acknowledge to avoid endless retries on app bugs; investigate via logs
        return NextResponse.json({ success: false, error: error.message }, { status: 200 });
    }
}
