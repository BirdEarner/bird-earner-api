import { db } from '@/lib/db';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { validateBody, validateParams } from '@/lib/validation';

const birdFeeBracketSchema = z.object({
    minBudget: z.number().nonnegative({ message: 'Bracket Minimum Budget must be 0 or greater' }),
    maxBudget: z.number().nonnegative({ message: 'Bracket Maximum Budget must be 0 or greater' }),
    feeType: z.enum(['FIXED', 'PERCENTAGE']),
    feeValue: z.number().nonnegative({ message: 'Fee value must be 0 or greater' }),
}).refine((data) => data.maxBudget === 0 || data.maxBudget >= data.minBudget, {
    message: 'Bracket Maximum Budget must be greater than or equal to Minimum Budget',
});

const birdFeeSchema = z.preprocess((value) => {
    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            return value;
        }
    }
    return value;
}, z.object({
    minimumBudget: z.number().nonnegative({ message: 'Minimum Budget (Global) must be 0 or greater' }).optional().default(0),
    maximumBudget: z.number().nonnegative({ message: 'Maximum Budget (Global) must be 0 or greater' }).optional().default(0),
    feeStructure: z.array(birdFeeBracketSchema).optional().default([]),
}).refine((data) => data.maximumBudget === 0 || data.maximumBudget >= data.minimumBudget, {
    message: 'Maximum Budget (Global) must be greater than or equal to Minimum Budget (Global)',
}));

// The admin panel sends FormData, so booleans and numbers arrive as strings.
const toBoolean = (value: unknown) => {
    if (typeof value === 'string') {
        const normalised = value.trim().toLowerCase();
        return normalised === 'true' || normalised === '1';
    }
    return value;
};

const toInt = (value: unknown) => {
    if (typeof value === 'string' && value.trim() !== '') {
        return Number.parseInt(value, 10);
    }
    return value;
};

// Schema for updating a service
const updateServiceSchema = z.object({
    name: z.string().min(1, 'Name is required').optional(),
    category: z.enum(['FREELANCE', 'HOUSEHOLD']).optional(),
    description: z.string().optional(),
    imageUrl: z.string().optional(),
    isActive: z.boolean().optional(),
    priorityConfig: z.any().optional(),
    birdFee: birdFeeSchema.optional(),
    showOnHome: z.preprocess(toBoolean, z.boolean().optional()),
    homeOrder: z.preprocess(toInt, z.number().int().nonnegative().optional()),
});

const paramsSchema = z.object({
    id: z.string().uuid(),
});

export async function PUT(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const paramValidation = await validateParams(params, paramsSchema);
        if (!paramValidation.success) {
            return NextResponse.json({ message: paramValidation.error }, { status: 400 });
        }
        const { id } = paramValidation.data;

        const body = await request.json();
        const validation = await validateBody(body, updateServiceSchema);

        if (!validation.success) {
            return NextResponse.json({ message: validation.error }, { status: 400 });
        }

        const data = validation.data;

        // Check if service exists
        const service = await db.selectFrom('services')
            .selectAll()
            .where('id', '=', id)
            .executeTakeFirst();

        if (!service) {
            return NextResponse.json({ message: 'Service not found' }, { status: 404 });
        }

        // Check if name is taken by another service
        if (data.name) {
            const existing = await db.selectFrom('services')
                .select('id')
                .where('name', '=', data.name)
                .where('id', '!=', id)
                .executeTakeFirst();

            if (existing) {
                return NextResponse.json({ message: 'Service with this name already exists' }, { status: 409 });
            }
        }

        const updateData: any = {
            updatedAt: new Date(),
        };

        if (data.name !== undefined) updateData.name = data.name;
        // @ts-ignore
        if (data.category !== undefined) updateData.category = data.category;
        if (data.description !== undefined) updateData.description = data.description;
        if (data.imageUrl !== undefined) updateData.imageUrl = data.imageUrl;
        if (data.isActive !== undefined) updateData.isActive = data.isActive;
        // Home page settings are stored in priorityConfig.homepage.
        if (
            data.priorityConfig !== undefined ||
            data.showOnHome !== undefined ||
            data.homeOrder !== undefined
        ) {
            const currentPriority =
                service.priorityConfig && typeof service.priorityConfig === 'object'
                    ? (service.priorityConfig as Record<string, any>)
                    : {};
            const nextPriority =
                data.priorityConfig === undefined
                    ? currentPriority
                    : typeof data.priorityConfig === 'string'
                        ? JSON.parse(data.priorityConfig)
                        : data.priorityConfig;
            const currentHome =
                currentPriority.homepage && typeof currentPriority.homepage === 'object'
                    ? currentPriority.homepage
                    : {};

            updateData.priorityConfig = {
                ...nextPriority,
                homepage: {
                    show: data.showOnHome !== undefined ? data.showOnHome : Boolean(currentHome.show),
                    order: data.homeOrder !== undefined ? data.homeOrder : Number(currentHome.order) || 0,
                },
            };
        }
        if (data.birdFee !== undefined) updateData.birdFee = typeof data.birdFee === 'string' ? JSON.parse(data.birdFee) : data.birdFee;

        const updatedService = await db.updateTable('services')
            .set(updateData)
            .where('id', '=', id)
            .returningAll()
            .executeTakeFirst();

        return NextResponse.json({
            success: true,
            message: 'Service updated successfully',
            data: updatedService
        });

    } catch (error: any) {
        console.error('Update service error:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Server error'
        }, { status: 500 });
    }
}

export async function DELETE(
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> }
) {
    try {
        const paramValidation = await validateParams(params, paramsSchema);
        if (!paramValidation.success) {
            return NextResponse.json({ message: paramValidation.error }, { status: 400 });
        }
        const { id } = paramValidation.data;

        const result = await db.deleteFrom('services')
            .where('id', '=', id)
            .executeTakeFirst();

        if (result.numDeletedRows === BigInt(0)) {
            return NextResponse.json({ message: 'Service not found' }, { status: 404 });
        }

        return NextResponse.json({
            success: true,
            message: 'Service deleted successfully'
        });

    } catch (error: any) {
        console.error('Delete service error:', error);
        return NextResponse.json({
            success: false,
            message: error.message || 'Server error'
        }, { status: 500 });
    }
}
