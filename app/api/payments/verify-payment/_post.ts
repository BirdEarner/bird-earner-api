import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { fetchRazorpayOrder, verifyRazorpaySignature } from '@/lib/services/razorpay';
import { fetchCashfreeOrder } from '@/lib/services/cashfree';
import { getActivePaymentGateway } from '@/lib/services/payments/gateway';
import { depositClientFunds, settleFreelancerBalance } from '@/lib/services/wallet';
import { z } from 'zod';
import { validateBody } from '@/lib/validation';
import { db } from '@/lib/db';

const razorpaySchema = z.object({
  gateway: z.literal('razorpay').optional(),
  razorpay_order_id: z.string(),
  razorpay_payment_id: z.string(),
  razorpay_signature: z.string(),
});

const cashfreeSchema = z.object({
  gateway: z.literal('cashfree'),
  orderId: z.string().min(1),
  paymentId: z.string().optional(),
});

const verifyPaymentSchema = z.union([cashfreeSchema, razorpaySchema]);

async function fulfillPayment(
  userId: string,
  amountInInr: number,
  paymentType: string,
  paymentId: string,
  providerLabel: string
) {
  if (paymentType === 'SETTLEMENT') {
    return settleFreelancerBalance(
      userId,
      amountInInr,
      `Outstanding balance settlement via ${providerLabel} (ID: ${paymentId})`,
      paymentId
    );
  }

  return depositClientFunds(
    userId,
    amountInInr,
    `Wallet deposit via ${providerLabel} (ID: ${paymentId})`,
    paymentId
  );
}

export async function POST(request: Request) {
  try {
    const userId = await getUserIdFromRequest(request);
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const validationResult = validateBody(body, verifyPaymentSchema);

    if (!validationResult.success) {
      return NextResponse.json({ success: false, message: validationResult.error }, { status: 400 });
    }

    const data = validationResult.data;
    const activeGateway = getActivePaymentGateway();
    const requestedGateway =
      'gateway' in data && data.gateway ? data.gateway : 'razorpay';

    if (requestedGateway !== activeGateway) {
      return NextResponse.json({
        success: false,
        message: `Active payment gateway is ${activeGateway}. Restart is required after changing PAYMENT_GATEWAY.`,
      }, { status: 400 });
    }

    const user = await db
      .selectFrom('users')
      .select(['isTestAccount'])
      .where('id', '=', userId)
      .executeTakeFirst();
    const isTestAccount = Boolean(user?.isTestAccount);

    if (requestedGateway === 'cashfree' && 'orderId' in data) {
      const order = await fetchCashfreeOrder(data.orderId, isTestAccount);

      if (order.userId && order.userId !== userId) {
        return NextResponse.json({ success: false, message: 'Order ownership mismatch' }, { status: 403 });
      }

      if (order.orderStatus !== 'PAID') {
        return NextResponse.json({
          success: false,
          message: `Payment not completed (status: ${order.orderStatus})`,
        }, { status: 400 });
      }

      const paymentType = order.type || 'WALLET_DEPOSIT';
      const paymentId = data.paymentId || order.cfPaymentId || `cf_${order.orderId}`;

      const result = await fulfillPayment(
        userId,
        order.orderAmount,
        paymentType,
        paymentId,
        'Cashfree'
      );

      return NextResponse.json({
        success: true,
        message: paymentType === 'SETTLEMENT' ? 'Balance settled successfully' : 'Payment verified and wallet updated',
        data: result,
      });
    }

    // Razorpay path
    if (!('razorpay_order_id' in data)) {
      return NextResponse.json({ success: false, message: 'Invalid payment payload' }, { status: 400 });
    }

    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = data;

    const isValid = verifyRazorpaySignature(
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      isTestAccount
    );

    if (!isValid) {
      return NextResponse.json({ success: false, message: 'Invalid payment signature' }, { status: 400 });
    }

    const order = await fetchRazorpayOrder(razorpay_order_id, isTestAccount);

    if (order.notes?.userId !== userId) {
      return NextResponse.json({ success: false, message: 'Order ownership mismatch' }, { status: 403 });
    }

    const amountInInr = Number(order.amount) / 100;
    const paymentType = (order.notes?.type as string) || 'WALLET_DEPOSIT';

    const result = await fulfillPayment(
      userId,
      amountInInr,
      paymentType,
      razorpay_payment_id,
      'Razorpay'
    );

    return NextResponse.json({
      success: true,
      message: paymentType === 'SETTLEMENT' ? 'Balance settled successfully' : 'Payment verified and wallet updated',
      data: result,
    });

  } catch (error: any) {
    console.error('Verify Payment Error:', error);
    return NextResponse.json({
      success: false,
      message: error.message || 'Payment verification failed'
    }, { status: 500 });
  }
}
