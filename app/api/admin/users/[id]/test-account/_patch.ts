import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAdminUser } from '@/lib/auth';
import { z } from 'zod';
import { validateBody } from '@/lib/validation';

const schema = z.object({
    isTestAccount: z.boolean(),
});

export async function PATCH(
    request: Request,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const admin = await getAdminUser();
        if (!admin) {
            return NextResponse.json({ success: false, message: 'Unauthorized' }, { status: 401 });
        }

        // Super admin panel control — only superadmin may flip the flag
        if (admin.role !== 'superadmin') {
            return NextResponse.json(
                { success: false, message: 'Only super admins can change test account status' },
                { status: 403 }
            );
        }

        const { id: userId } = await params;
        if (!userId) {
            return NextResponse.json({ success: false, message: 'User id is required' }, { status: 400 });
        }

        const body = await request.json();
        const validation = validateBody(body, schema);
        if (!validation.success) {
            return NextResponse.json({ success: false, message: validation.error }, { status: 400 });
        }

        const { isTestAccount } = validation.data;

        const updated = await db
            .updateTable('users')
            .set({
                isTestAccount,
                updatedAt: new Date(),
            })
            .where('id', '=', userId)
            .returning(['id', 'email', 'fullName', 'isTestAccount'])
            .executeTakeFirst();

        if (!updated) {
            return NextResponse.json({ success: false, message: 'User not found' }, { status: 404 });
        }

        return NextResponse.json({
            success: true,
            message: isTestAccount
                ? 'Account marked as test account (sandbox payments)'
                : 'Account marked as real account (live payments)',
            data: {
                id: updated.id,
                email: updated.email,
                fullName: updated.fullName,
                isTestAccount: updated.isTestAccount,
            },
        });
    } catch (error: any) {
        console.error('Update test account error:', error);
        return NextResponse.json(
            { success: false, message: error.message || 'Server error' },
            { status: 500 }
        );
    }
}
