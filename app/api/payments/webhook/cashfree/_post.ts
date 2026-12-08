import { NextResponse } from 'next/server';
import { verifyCashfreeWebhook } from '@/lib/services/cashfree';
import { depositClientFunds, settleFreelancerBalance } from '@/lib/services/wallet';

/**
 * Cashfree PG webhook.
 * Configure in Cashfree dashboard → Webhooks → URL:
 *   https://<api-host>/api/payments/webhook/cashfree
 */
export async function POST(request: Request) {
    try {
        const payload = await request.text();
        const signature = request.headers.get('x-webhook-signature') || '';
        const timestamp = request.headers.get('x-webhook-timestamp') || '';

        if (!signature || !timestamp) {
            return NextResponse.json({ error: 'Missing webhook signature headers' }, { status: 400 });
        }

        const isValid = verifyCashfreeWebhook(payload, signature, timestamp);
        if (!isValid) {
            console.error('Invalid Cashfree Webhook Signature');
            return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
        }

        const event = JSON.parse(payload);
        const eventType = event?.type || event?.event || '';
        console.log(`Cashfree Webhook Received: ${eventType}`);

        // PAYMENT_SUCCESS_WEBHOOK / PAYMENT_SUCCESS
        const isSuccess =
            String(eventType).toUpperCase().includes('PAYMENT_SUCCESS') ||
            String(eventType).toUpperCase().includes('ORDER_PAID');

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
