import { NextResponse } from 'next/server';
import { getUserIdFromRequest } from '@/lib/auth';
import { createRazorpayOrder, getRazorpayKeyId as razorpayKeyId } from '@/lib/services/razorpay';
import { createCashfreeOrder } from '@/lib/services/cashfree';
import { getActivePaymentGateway } from '@/lib/services/payments/gateway';
import { z } from 'zod';
import { validateBody } from '@/lib/validation';
import { db } from '@/lib/db';

const createOrderSchema = z.object({
  amount: z.number().positive(),
  description: z.string().optional(),
  type: z.enum(['WALLET_DEPOSIT', 'SETTLEMENT']).default('WALLET_DEPOSIT'),
  customerName: z.string().optional(),
  customerEmail: z.union([z.string().email(), z.literal('')]).optional(),
  customerPhone: z.string().optional(),
});

export async function POST(request: Request) {
  try {
    const userId = await getUserIdFromRequest(request);
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await request.json();
    const validationResult = validateBody(body, createOrderSchema);

    if (!validationResult.success) {
      return NextResponse.json({ success: false, message: validationResult.error }, { status: 400 });
    }

    const {
      amount,
      description,
      type = 'WALLET_DEPOSIT',
      customerName,
      customerEmail,
      customerPhone,
    } = validationResult.data;

    // Profile-based authorization: wallet deposits credit a Client wallet, so
    // only a user with a Client profile may initiate one. Settlement payments
    // top up the Freelancer withdrawable balance, so they require a Freelancer
    // profile. This is checked against profile existence (not the JWT role,
    // which is not kept in sync with the active profile switch).
    if (type === 'WALLET_DEPOSIT') {
        const clientProfile = await db
            .selectFrom('clients')
            .select('id')
            .where('userId', '=', userId)
            .executeTakeFirst();

        if (!clientProfile) {
            return NextResponse.json({
                success: false,
                message: 'A Client profile is required to add funds to the Client wallet'
            }, { status: 403 });
        }
    } else if (type === 'SETTLEMENT') {
        const freelancerProfile = await db
            .selectFrom('freelancers')
            .select('id')
            .where('userId', '=', userId)
            .executeTakeFirst();

        if (!freelancerProfile) {
            return NextResponse.json({
                success: false,
                message: 'A Freelancer profile is required to settle the outstanding balance'
            }, { status: 403 });
        }
    }

    const user = await db
      .selectFrom('users')
      .select(['isTestAccount'])
      .where('id', '=', userId)
      .executeTakeFirst();
    const isTestAccount = Boolean(user?.isTestAccount);

    const gateway = getActivePaymentGateway();
    const receiptBase = `${type.toLowerCase()}_${userId.substring(0, 8)}_${Date.now()}`;
    const noteDescription =
      description || (type === 'SETTLEMENT' ? 'Outstanding Balance Settlement' : 'Wallet Deposit');

    if (gateway === 'cashfree') {
      // Cashfree order_id must be alphanumeric with _ or - (max 50)
      const orderId = receiptBase.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 50);

      const order = await createCashfreeOrder({
        amount,
        orderId,
        userId,
        type,
        description: noteDescription,
        customerName,
        customerEmail: customerEmail || undefined,
        customerPhone,
        isTestAccount,
      });

      return NextResponse.json({
        success: true,
        gateway: 'cashfree',
        order: {
          id: order.orderId,
          amount: Math.round(order.orderAmount * 100),
          currency: order.orderCurrency,
          paymentSessionId: order.paymentSessionId,
          environment: order.environment,
          key: null,
        },
      });
    }

    // Default: Razorpay — test accounts use test keys, everyone else live
    const order = await createRazorpayOrder(
      amount,
      receiptBase,
      {
        userId,
        type,
        description: noteDescription,
      },
      isTestAccount
    );

    return NextResponse.json({
      success: true,
      gateway: 'razorpay',
      order: {
        id: order.id,
        amount: order.amount,
        currency: order.currency,
        key: razorpayKeyId(isTestAccount),
        paymentSessionId: null,
        environment: isTestAccount ? 'SANDBOX' : 'PRODUCTION',
      },
    });

  } catch (error: any) {
    console.error('Create Payment Order Error:', error);
    return NextResponse.json({
      success: false,
      message: error.message || 'Failed to initialize payment'
    }, { status: 500 });
  }
}
