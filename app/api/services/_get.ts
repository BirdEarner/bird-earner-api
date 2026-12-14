import { db } from '@/lib/db';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { validateParams } from '@/lib/validation';
import { readHomeSettings, compareHomeOrder } from '@/lib/services/homepage';

const HOME_SERVICES_LIMIT = 12;

const listServicesSchema = z.object({
    category: z.enum(['freelance', 'household']).optional().transform(v => v ? v.toUpperCase() as 'FREELANCE' | 'HOUSEHOLD' : undefined),
    isActive: z.string().optional().transform(v => v === 'true' || v !== 'false'), // Default to true if not specified as false
    homepage: z.enum(['true', 'false']).optional().transform(v => v === 'true'),
});

export async function GET(request: Request) {
    try {
        const { searchParams } = new URL(request.url);
        const params = Object.fromEntries(searchParams.entries());

        const validation = await validateParams(Promise.resolve(params), listServicesSchema);
        if (!validation.success) {
            return NextResponse.json({ message: validation.error }, { status: 400 });
        }

        const { category, isActive, homepage } = validation.data;

        let query = db.selectFrom('services').selectAll();

        if (category) {
            query = query.where('category', '=', category);
        }

        // Home page list: only the services the admin picked, in the admin order.
        if (homepage) {
            const activeServices = await query
                .where('isActive', '=', true)
                .orderBy('name', 'asc')
                .execute();

            const homeServices = activeServices
                .map((service) => ({ ...service, ...readHomeSettings(service.priorityConfig) }))
                .filter((service) => service.showOnHome)
                .sort(compareHomeOrder)
                .slice(0, HOME_SERVICES_LIMIT);

            return NextResponse.json({
                success: true,
                message: 'Home page services retrieved successfully',
                data: homeServices
            });
        }

        // Only filter by isActive if explicitly checked (legacy logic seems to imply this)
        if (isActive !== undefined) {
            query = query.where('isActive', '=', isActive);
        }

        const services = await query
            .orderBy('createdAt', 'desc')
            .execute();

        return NextResponse.json({
            success: true,
            message: 'Services retrieved successfully',
            data: services.map((service) => ({
                ...service,
                ...readHomeSettings(service.priorityConfig),
            }))
        });

    } catch (error: any) {
        console.error('List services error:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Server error'
        }, { status: 500 });
    }
}
