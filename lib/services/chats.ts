import { db } from '../db';
import { sql, Insertable, Transaction } from 'kysely';
import { sendNotification } from './notifications';
import { DB, FileManagement } from '../../types/types';

let isMigrated = false;

async function ensureNegotiationColumns() {
    if (isMigrated) return;
    try {
        await sql`
            ALTER TABLE "chatThreads" 
            ADD COLUMN IF NOT EXISTS "clientOffer" DECIMAL(10,2),
            ADD COLUMN IF NOT EXISTS "freelancerOffer" DECIMAL(10,2),
            ADD COLUMN IF NOT EXISTS "agreedAmount" DECIMAL(10,2);
        `.execute(db);
        isMigrated = true;
    } catch (err) {
        console.error('Migration execution warning:', err);
    }
}

/**
 * Find Another Freelancer edge case: after the client releases the assigned freelancer and
 * reopens the job, an isAccepted thread on a job that is OPEN again must never be
 * auto-restored to ACCEPTED via block/unblock. Returns 'REJECTED' for that case, else null
 * (callers keep their existing restore behaviour for every other case).
 */
/**
 * True when the client explicitly turned this applicant down (recorded by rejectFreelancer).
 * Such a freelancer must never be restored to the booking by unblock, reopen or re-apply.
 */
export async function hasClientRejection(chatThreadId: string): Promise<boolean> {
    const row = await db
        .selectFrom('negotiationHistory')
        .select('id')
        .where('chatThreadId', '=', chatThreadId)
        .where('offerType', '=', 'CLIENT_REJECTED')
        .executeTakeFirst();
    return Boolean(row);
}

export async function resolveRestoredThreadStatus(
    thread: { id?: string; isAccepted?: boolean | null; jobId?: string | null },
    jobStatus?: string | null
): Promise<'PENDING' | 'ACCEPTED' | 'REJECTED' | 'COMPLETED' | 'BLOCKED' | null> {
    if (thread.id && await hasClientRejection(thread.id)) return 'REJECTED';
    if (!thread.isAccepted) return null;
    let status = jobStatus ?? null;
    if (!status && thread.jobId) {
        const job = await db
            .selectFrom('jobs')
            .select('jobStatus')
            .where('id', '=', thread.jobId)
            .executeTakeFirst();
        status = job?.jobStatus ?? null;
    }
    return status === 'OPEN' ? 'REJECTED' : null;
}

/**
 * Create or get a chat thread
 */
export async function createOrGetThread(jobId: string, freelancerId: string, clientId: string, requesterUserId?: string) {
    await ensureNegotiationColumns();

    let thread = await db
        .selectFrom('chatThreads')
        .selectAll()
        .where('jobId', '=', jobId)
        .where('freelancerId', '=', freelancerId)
        .where('clientId', '=', clientId)
        .executeTakeFirst();

    if (thread) {
        const blockExists = await db
            .selectFrom('blockedUsers')
            .select('id')
            .where((eb) =>
                eb.or([
                    eb.and([
                        eb('blockerId', '=', clientId),
                        eb('blockedId', '=', freelancerId),
                    ]),
                    eb.and([
                        eb('blockerId', '=', freelancerId),
                        eb('blockedId', '=', clientId),
                    ]),
                ])
            )
            .executeTakeFirst();

        if (blockExists) {
            if (thread.status !== 'BLOCKED') {
                await db
                    .updateTable('chatThreads')
                    .set({ status: 'BLOCKED', updatedAt: new Date() })
                    .where('id', '=', thread.id)
                    .execute();
                thread.status = 'BLOCKED';
            }
        } else if (thread.status === 'BLOCKED') {
            // Block record was removed -> unblock chat thread automatically
            const reopenedOverride = await resolveRestoredThreadStatus(thread);
            const restoredStatus = reopenedOverride ?? (thread.isAccepted ? 'ACCEPTED' : 'PENDING');
            await db
                .updateTable('chatThreads')
                .set({ status: restoredStatus, updatedAt: new Date() })
                .where('id', '=', thread.id)
                .execute();
            thread.status = restoredStatus;
        }
    }

    // A freelancer the client turned down cannot come back to this booking
    if (thread && thread.status === 'REJECTED' && await hasClientRejection(thread.id)) {
        throw new Error('The client has declined your application for this job.');
    }

    // Find Another Freelancer: the previously selected freelancer cannot re-apply after the job is reopened.
    // Only this exact combination triggers the block (isAccepted is set solely on assignment; jobStatus is
    // only 'OPEN' again after a reopen), so every existing flow keeps its current behaviour. The client who
    // reopened the job still loads this thread normally; when no requester is passed (direct service callers)
    // the stricter freelancer-only behaviour is kept.
    if (thread?.isAccepted && thread.status === 'REJECTED') {
        const jobRow = await db
            .selectFrom('jobs')
            .select('jobStatus')
            .where('id', '=', jobId)
            .executeTakeFirst();

        if (jobRow?.jobStatus === 'OPEN') {
            const freelancerUser = await db
                .selectFrom('freelancers')
                .select('userId')
                .where('id', '=', freelancerId)
                .executeTakeFirst();

            if (!requesterUserId || requesterUserId === freelancerUser?.userId) {
                throw new Error('You were previously selected for this job and cannot apply again.');
            }
        }
    }

    if (!thread) {
        // Fetch freelancer and client records to prevent self-application/messaging
        const [freelancer, client] = await Promise.all([
            db.selectFrom('freelancers')
                .select(['userId', 'withdrawableAmount', 'cooldownExpiresAt'])
                .where('id', '=', freelancerId)
                .executeTakeFirst(),
            db.selectFrom('clients')
                .select('userId')
                .where('id', '=', clientId)
                .executeTakeFirst()
        ]);

        if (freelancer && client && freelancer.userId === client.userId) {
            throw new Error('You cannot apply to or message on jobs created by your own client profile.');
        }

        if (freelancer && freelancer.cooldownExpiresAt && new Date(freelancer.cooldownExpiresAt) > new Date()) {
            const hoursRemaining = Math.ceil((new Date(freelancer.cooldownExpiresAt).getTime() - Date.now()) / (1000 * 60 * 60));
            throw new Error(`Your BirdEarner booking access is temporarily locked due to a recent cancellation or missed deadline. Cooldown active for remaining ${hoursRemaining} hour(s).`);
        }

        if (freelancer && parseFloat(freelancer.withdrawableAmount) < 0) {
            const outstanding = Math.abs(parseFloat(freelancer.withdrawableAmount)).toFixed(2);
            throw new Error(`Your BirdEarner platform fee of ₹${outstanding} is pending. Please pay the outstanding amount to continue applying for new bookings.`);
        }

        // Block check: prevent application if either party has blocked the other
        const blockExists = await db
            .selectFrom('blockedUsers')
            .select('id')
            .where((eb) =>
                eb.or([
                    eb.and([
                        eb('blockerId', '=', clientId),
                        eb('blockedId', '=', freelancerId),
                    ]),
                    eb.and([
                        eb('blockerId', '=', freelancerId),
                        eb('blockedId', '=', clientId),
                    ]),
                ])
            )
            .executeTakeFirst();

        if (blockExists) {
            throw new Error('You cannot apply to this job. This user has blocked you or you have blocked them.');
        }

        const job = await db
            .selectFrom('jobs')
            .select('budgetAmount')
            .where('id', '=', jobId)
            .executeTakeFirst();

        const initialBudget = job?.budgetAmount ? job.budgetAmount.toString() : '0';

        try {
            thread = await db
                .insertInto('chatThreads')
                .values({
                    id: crypto.randomUUID(),
                    jobId,
                    freelancerId,
                    clientId,
                    clientOffer: initialBudget,
                    freelancerOffer: initialBudget,
                    createdAt: new Date(),
                    updatedAt: new Date()
                })
                .returningAll()
                .executeTakeFirstOrThrow();
        } catch (insertError: any) {
            const errStr = String(insertError?.message || insertError || '');
            const isDuplicate = errStr.includes('duplicate key') || errStr.includes('unique constraint') || insertError?.code === '23505';
            if (isDuplicate) {
                thread = await db
                    .selectFrom('chatThreads')
                    .selectAll()
                    .where('jobId', '=', jobId)
                    .where('freelancerId', '=', freelancerId)
                    .where('clientId', '=', clientId)
                    .executeTakeFirst();
            }
            if (!thread) {
                throw insertError;
            }
        }

        // Notify Client
        if (client) {
            const freelancerUser = await db
                .selectFrom('freelancers')
                .innerJoin('users', 'users.id', 'freelancers.userId')
                .select('users.fullName')
                .where('freelancers.id', '=', freelancerId)
                .executeTakeFirst();

            const freelancerName = freelancerUser?.fullName || 'A Freelancer';

            sendNotification(
                client.userId,
                'CLIENT',
                'New Job Application',
                `${freelancerName} has applied/started a chat for your job.`,
                'JOB_APPLICATION',
                { threadId: thread.id, jobId, freelancerId }
            );
        }
    }

    // Attach user IDs so clients can resolve receiverId without relying on nav params alone
    const [clientRow, freelancerRow] = await Promise.all([
        db.selectFrom('clients').select('userId').where('id', '=', thread.clientId).executeTakeFirst(),
        db.selectFrom('freelancers').select('userId').where('id', '=', thread.freelancerId).executeTakeFirst(),
    ]);

    return {
        ...thread,
        clientUserId: clientRow?.userId ?? null,
        freelancerUserId: freelancerRow?.userId ?? null,
    };
}

/**
 * Send a message
 */
type ChatAttachment = {
    attachmentUrl?: string;
    attachmentName?: string;
    attachmentSize?: number;
    attachmentMime?: string;
    attachmentPublicId?: string | null;
    attachmentOriginalUrl?: string | null;
    attachmentOriginalPublicId?: string | null;
};

/**
 * Writes one fileManagement row per stored copy of each chat attachment.
 * A watermarked upload has two copies: the delivered watermarked file (CHAT_WATERMARKED)
 * and the untouched original (CHAT_ORIGINAL). Plain uploads store only the original.
 */
async function recordChatFiles(
    trx: Transaction<DB>,
    params: {
        attachments: unknown;
        jobId: string;
        senderId: string;
        senderType: string;
        receiverId: string;
    }
) {
    let list: ChatAttachment[] = [];
    try {
        if (Array.isArray(params.attachments)) list = params.attachments as ChatAttachment[];
        else if (typeof params.attachments === 'string' && params.attachments) list = JSON.parse(params.attachments);
    } catch (e) {
        list = [];
    }

    const now = new Date();
    const rows: Insertable<FileManagement>[] = [];

    for (const file of list) {
        if (!file?.attachmentUrl) continue;

        const hasOriginal = Boolean(file.attachmentOriginalUrl && file.attachmentOriginalUrl !== file.attachmentUrl);
        const base = {
            fileName: file.attachmentPublicId || file.attachmentName || 'attachment',
            originalName: file.attachmentName || 'attachment',
            fileSize: Number(file.attachmentSize) || 0,
            mimeType: file.attachmentMime || 'application/octet-stream',
            uploadedBy: params.senderId,
            uploaderType: params.senderType,
            isActive: true,
            jobId: params.jobId,
            receiverId: params.receiverId,
            createdAt: now,
            updatedAt: now,
        };

        rows.push({
            ...base,
            id: crypto.randomUUID(),
            fileUrl: file.attachmentUrl,
            category: hasOriginal ? 'CHAT_WATERMARKED' : 'CHAT_ORIGINAL',
        });

        if (hasOriginal) {
            rows.push({
                ...base,
                id: crypto.randomUUID(),
                fileName: file.attachmentOriginalPublicId || base.fileName,
                fileUrl: file.attachmentOriginalUrl as string,
                category: 'CHAT_ORIGINAL',
            });
        }
    }

    if (rows.length > 0) {
        await trx.insertInto('fileManagement').values(rows).execute();
    }
}

export async function sendMessage(data: any) {
    const { chatThreadId, senderId, receiverId, messageContent, messageType, attachments, messageData, senderType } = data;

    if (!chatThreadId) throw new Error('chatThreadId is required');

    const thread = await db
        .selectFrom('chatThreads')
        .innerJoin('jobs', 'jobs.id', 'chatThreads.jobId')
        .select([
            'jobs.projectType',
            'jobs.jobStatus',
            'chatThreads.id',
            'chatThreads.jobId',
            'chatThreads.characterLimit',
            'chatThreads.status',
            'chatThreads.isAccepted',
            'chatThreads.clientId',
            'chatThreads.freelancerId'
        ])
        .where('chatThreads.id', '=', chatThreadId)
        .where('jobs.deleted', '=', false)
        .executeTakeFirst();

    if (!thread) throw new Error('Chat thread not found');

    const blockExists = await db
        .selectFrom('blockedUsers')
        .select('id')
        .where((eb) =>
            eb.or([
                eb.and([
                    eb('blockerId', '=', thread.clientId),
                    eb('blockedId', '=', thread.freelancerId),
                ]),
                eb.and([
                    eb('blockerId', '=', thread.freelancerId),
                    eb('blockedId', '=', thread.clientId),
                ]),
            ])
        )
        .executeTakeFirst();

    if (blockExists) {
        if (thread.status !== 'BLOCKED') {
            await db
                .updateTable('chatThreads')
                .set({ status: 'BLOCKED', updatedAt: new Date() })
                .where('id', '=', chatThreadId)
                .execute();
        }
        throw new Error('This conversation has been blocked. You cannot send messages.');
    } else if (thread.status === 'BLOCKED') {
        const reopenedOverride = await resolveRestoredThreadStatus(thread, thread.jobStatus);
        const restoredStatus = reopenedOverride ?? (thread.isAccepted ? 'ACCEPTED' : 'PENDING');
        await db
            .updateTable('chatThreads')
            .set({ status: restoredStatus, updatedAt: new Date() })
            .where('id', '=', chatThreadId)
            .execute();
        thread.status = restoredStatus;
    }

    // A freelancer the client declined cannot keep messaging the booking
    if (thread.status === 'REJECTED' && await hasClientRejection(thread.id)) {
        const declinedFreelancer = await db
            .selectFrom('freelancers')
            .select('userId')
            .where('id', '=', thread.freelancerId)
            .executeTakeFirst();

        if (senderId === thread.freelancerId || senderId === declinedFreelancer?.userId) {
            throw new Error('The client has declined your application for this job.');
        }
    }

    // Find Another Freelancer: once the client reopened the job, the released freelancer cannot post any
    // further messages in this thread (the client may still reply). Same exact-condition guard as above.
    if (thread.isAccepted && thread.status === 'REJECTED' && thread.jobStatus === 'OPEN') {
        const freelancerUser = await db
            .selectFrom('freelancers')
            .select('userId')
            .where('id', '=', thread.freelancerId)
            .executeTakeFirst();

        if (senderId === thread.freelancerId || (freelancerUser && senderId === freelancerUser.userId)) {
            throw new Error('You were previously selected for this job and cannot apply again.');
        }
    }

    // Check character limit for OPEN jobs
    if (thread.jobStatus === 'OPEN' && thread.characterLimit) {
        const senderMessages = await db
            .selectFrom('messages')
            .select('messageContent')
            .where('chatThreadId', '=', chatThreadId)
            .where('senderId', '=', senderId)
            .execute();

        const currentUsage = senderMessages.reduce((total, msg) => total + (msg.messageContent?.length || 0), 0);

        if (currentUsage + messageContent.length > thread.characterLimit) {
            const remaining = Math.max(0, thread.characterLimit - currentUsage);
            throw new Error(`Message would exceed cumulative character limit. You have ${remaining} characters remaining.`);
        }
    }

    let finalMessageData: any = {};
    if (messageData) {
        try {
            finalMessageData = typeof messageData === 'string' ? JSON.parse(messageData) : { ...messageData };
        } catch (e) {
            finalMessageData = {};
        }
    }

    const isSubmissionMessage = Boolean(finalMessageData.isWorkSubmission);

    // The submission bookkeeping and the message insert share one transaction. submitDigitalWork locks the job row,
    // so concurrent sends are applied one after another and cannot create duplicate or conflicting versions.
    const message = await db.transaction().execute(async (trx) => {
        if (isSubmissionMessage) {
            // Work submission is ONLY through a file attachment
            let parsedAttachments: any[] = [];
            try {
                if (Array.isArray(attachments)) parsedAttachments = attachments;
                else if (typeof attachments === 'string' && attachments) parsedAttachments = JSON.parse(attachments);
            } catch (e) {
                parsedAttachments = [];
            }

            const associatedAttachments = Array.isArray(finalMessageData.submissionAttachments)
                ? finalMessageData.submissionAttachments
                : [];
            const submittedFiles = (associatedAttachments.length ? associatedAttachments : parsedAttachments)
                .filter((file: any) => file?.attachmentUrl)
                .map((file: any) => ({
                    fileUrl: file.attachmentUrl,
                    originalFileUrl: file.attachmentOriginalUrl || null,
                    name: file.attachmentName,
                    mimeType: file.attachmentMime,
                    size: file.attachmentSize,
                    publicId: file.attachmentPublicId || null,
                    originalPublicId: file.attachmentOriginalPublicId || null,
                }));
            if (submittedFiles.length === 0) {
                throw new Error('Work submission must include a file attachment');
            }

            // Only the statuses where work can be delivered. submitDigitalWork re-checks them under the job lock.
            const submittableStatuses = ['CONFIRMED', 'REVISION_REQUESTED', 'WORK_SUBMITTED'];
            if (!submittableStatuses.includes(thread.jobStatus)) {
                throw new Error(`Work cannot be submitted while job status is ${thread.jobStatus}`);
            }

            // Unreviewed version: the files join it and the version number stays. After a client revision request,
            // submitDigitalWork opens the next version. The job record holds the full file list for the version.
            const { submitDigitalWork } = await import('./jobs');
            const updatedJob = await submitDigitalWork(thread.jobId, senderId, {
                fileUrl: submittedFiles[0].fileUrl,
                originalFileUrl: submittedFiles[0].originalFileUrl || undefined,
                notes: messageContent || '',
                files: submittedFiles,
            }, { allowAppend: true, trx });

            let jobSwd: any = updatedJob.submittedWorkData;
            try {
                if (typeof jobSwd === 'string') jobSwd = JSON.parse(jobSwd);
            } catch (e) {}
            const jobVersion: number = typeof jobSwd?.version === 'number' ? jobSwd.version : 1;
            const jobRevision: number | undefined = typeof jobSwd?.revision === 'number' ? jobSwd.revision : undefined;

            // Every file in this version, so the control shows the whole submission
            const versionFiles: any[] = Array.isArray(jobSwd?.files) ? jobSwd.files : submittedFiles;
            const versionAttachments = versionFiles.map((file: any) => ({
                attachmentUrl: file.fileUrl,
                attachmentOriginalUrl: file.originalFileUrl || null,
                attachmentName: file.name || 'attachment',
                attachmentMime: file.mimeType || 'application/octet-stream',
                attachmentSize: file.size || 0,
                attachmentPublicId: file.publicId || null,
                attachmentOriginalPublicId: file.originalPublicId || null,
            }));

            // Find existing work submission messages in this chatThreadId
            const existingMsgs = await trx
                .selectFrom('messages')
                .select(['id', 'messageData', 'attachments', 'createdAt'])
                .where('chatThreadId', '=', chatThreadId)
                .orderBy('createdAt', 'asc')
                .execute();

            const submissions: Array<{
                id: string;
                version: number;
                submissionStatus: string;
                reviewed: boolean;
                msgData: any;
                createdAt: Date;
            }> = [];

            for (const msg of existingMsgs) {
                let mData: any = {};
                try {
                    if (msg.messageData) mData = typeof msg.messageData === 'string' ? JSON.parse(msg.messageData) : msg.messageData;
                } catch (e) {}

                if (mData.isWorkSubmission || mData.version !== undefined) {
                    const version = typeof mData.version === 'number' ? mData.version : 1;
                    const submissionStatus = mData.submissionStatus || 'PENDING';
                    const reviewed = Boolean(mData.reviewed || submissionStatus === 'ACCEPTED' || submissionStatus === 'REVISE_REQUESTED');

                    submissions.push({
                        id: msg.id,
                        version,
                        submissionStatus,
                        reviewed,
                        msgData: mData,
                        createdAt: msg.createdAt,
                    });
                }
            }

            if (submissions.length > 0) {
                const latestSub = submissions[submissions.length - 1];

                if (!latestSub.reviewed) {
                    // Unreviewed version: its earlier review controls are superseded (hidden in the app and rejected by the backend)
                    for (const sub of submissions) {
                        if (sub.version === latestSub.version) {
                            const updatedData = {
                                ...sub.msgData,
                                isLatestForVersion: false,
                                reviewControlActive: false,
                            };
                            await trx
                                .updateTable('messages')
                                .set({
                                    messageData: JSON.stringify(updatedData),
                                    updatedAt: new Date(),
                                })
                                .where('id', '=', sub.id)
                                .execute();
                        }
                    }
                }
            }

            finalMessageData = {
                ...finalMessageData,
                isWorkSubmission: true,
                version: jobVersion,
                submissionRevision: jobRevision,
                submissionAttachments: versionAttachments,
                submissionStatus: 'PENDING',
                reviewed: false,
                reviewedAt: null,
                reviewedBy: null,
                isLatestForVersion: true,
                reviewControlActive: true,
            };
        }

        const inserted = await trx
            .insertInto('messages')
            .values({
                id: crypto.randomUUID(),
                chatThreadId,
                senderId,
                receiverId,
                messageContent,
                messageType,
                attachments: attachments ? (typeof attachments === 'string' ? attachments : JSON.stringify(attachments)) : null,
                messageData: JSON.stringify(finalMessageData),
                senderType,
                createdAt: new Date(),
                updatedAt: new Date()
            })
            .returningAll()
            .executeTakeFirstOrThrow();

        await recordChatFiles(trx, {
            attachments,
            jobId: thread.jobId,
            senderId,
            senderType,
            receiverId,
        });

        return inserted;
    });

    // Notify receiver
    const sender = await db
        .selectFrom('users')
        .select('fullName')
        .where('id', '=', senderId)
        .executeTakeFirst();

    sendNotification(
        receiverId,
        'USER',
        'New Message',
        `You have a new message from ${sender?.fullName || 'User'}`,
        'CHAT',
        { threadId: chatThreadId, senderId, senderName: sender?.fullName }
    );

    return message;
}

/**
 * Respond to work submission attachment message (ACCEPT or REVISE_REQUESTED)
 */
export async function respondToWorkSubmissionMessage(
    messageId: string,
    clientUserId: string,
    decision: 'ACCEPT' | 'REVISE_REQUESTED',
    revisionNotes?: string
) {
    const msg = await db
        .selectFrom('messages')
        .innerJoin('chatThreads', 'chatThreads.id', 'messages.chatThreadId')
        .innerJoin('jobs', 'jobs.id', 'chatThreads.jobId')
        .select([
            'messages.id',
            'messages.messageData',
            'messages.attachments',
            'jobs.id as jobId',
            'jobs.projectType',
            'jobs.jobStatus',
            'chatThreads.clientId',
            'chatThreads.id as chatThreadId'
        ])
        .where('messages.id', '=', messageId)
        .executeTakeFirst();

    if (!msg) throw new Error('Submission message not found');

    const client = await db.selectFrom('clients').select('userId').where('id', '=', msg.clientId).executeTakeFirst();
    if (!client || client.userId !== clientUserId) {
        throw new Error('Unauthorized');
    }

    if (msg.jobStatus === 'DISPUTE_OPEN') {
        throw new Error('A dispute is open for this job. Accept / Revise is disabled until an admin resolves the dispute.');
    }

    let parsedData: any = {};
    try {
        if (msg.messageData) parsedData = typeof msg.messageData === 'string' ? JSON.parse(msg.messageData) : msg.messageData;
    } catch (e) {}

    if (parsedData.reviewed || (parsedData.submissionStatus && parsedData.submissionStatus !== 'PENDING')) {
        throw new Error('Decision has already been selected for this submission version.');
    }

    // A control hidden because newer files were added to the same version is no longer actionable
    if (parsedData.isLatestForVersion === false || parsedData.reviewControlActive === false) {
        throw new Error('This submission was updated with newer files. Please use the latest Accept / Request Revision control.');
    }

    const targetVersion = typeof parsedData.version === 'number' ? parsedData.version : 1;
    const expectedRevision = typeof parsedData.submissionRevision === 'number' ? parsedData.submissionRevision : undefined;
    const newStatus = decision === 'ACCEPT' ? 'ACCEPTED' : 'REVISE_REQUESTED';
    const reviewedAt = new Date().toISOString();

    // Apply the decision to the job first (this enforces the revision cap and the active-status rules).
    // Only when it succeeds are the chat messages marked, so a refused request leaves no trace in chat.
    // expectedRevision is checked again under the job lock, so files added at the same moment are not missed.
    const { respondToDigitalWork } = await import('./jobs');

    if (decision === 'ACCEPT') {
        await respondToDigitalWork(msg.jobId, clientUserId, 'ACCEPT', undefined, expectedRevision);
    } else {
        await respondToDigitalWork(msg.jobId, clientUserId, 'REQUEST_REVISION', revisionNotes, expectedRevision);
    }

    // Query all messages in this chatThreadId to update all messages belonging to targetVersion
    const threadMsgs = await db
        .selectFrom('messages')
        .select(['id', 'messageData'])
        .where('chatThreadId', '=', msg.chatThreadId)
        .execute();

    for (const threadMsg of threadMsgs) {
        let mData: any = {};
        try {
            if (threadMsg.messageData) mData = typeof threadMsg.messageData === 'string' ? JSON.parse(threadMsg.messageData) : threadMsg.messageData;
        } catch (e) {}

        const msgVersion = typeof mData.version === 'number' ? mData.version : 1;
        if (mData.isWorkSubmission && msgVersion === targetVersion) {
            mData.submissionStatus = newStatus;
            mData.reviewed = true;
            mData.reviewedAt = reviewedAt;
            mData.reviewedBy = clientUserId;
            mData.decisionMadeAt = reviewedAt;
            if (decision === 'REVISE_REQUESTED') {
                mData.revisionNotes = revisionNotes || 'Client requested revisions';
            }

            await db
                .updateTable('messages')
                .set({
                    messageData: JSON.stringify(mData),
                    updatedAt: new Date()
                })
                .where('id', '=', threadMsg.id)
                .execute();
        }
    }

    return { success: true, messageId, submissionStatus: newStatus, version: targetVersion };
}

/**
 * Get conversations for a user
 */
export async function getConversations(userId: string, role: 'CLIENT' | 'FREELANCER') {
    let query = db
        .selectFrom('chatThreads')
        .innerJoin('jobs', 'jobs.id', 'chatThreads.jobId')
        .leftJoin('clients', 'clients.id', 'chatThreads.clientId')
        .leftJoin('users as clientUser', 'clientUser.id', 'clients.userId')
        .leftJoin('freelancers', 'freelancers.id', 'chatThreads.freelancerId')
        .leftJoin('users as freeUser', 'freeUser.id', 'freelancers.userId')
        .where('jobs.deleted', '=', false);

    if (role === 'CLIENT') {
        const client = await db.selectFrom('clients').select('id').where('userId', '=', userId).executeTakeFirst();
        if (!client) return [];
        query = query.where('chatThreads.clientId', '=', client.id);
    } else {
        const freelancer = await db.selectFrom('freelancers').select('id').where('userId', '=', userId).executeTakeFirst();
        if (!freelancer) return [];
        query = query.where('chatThreads.freelancerId', '=', freelancer.id);
    }

    const threads = await query
        .select([
            'chatThreads.id',
            'chatThreads.jobId',
            'chatThreads.clientId',
            'chatThreads.freelancerId',
            'chatThreads.status',
            'chatThreads.isAccepted',
            'chatThreads.updatedAt',
            'chatThreads.characterLimit',
            'jobs.jobTitle',
            'jobs.jobStatus',
            'jobs.deadlineDate',
            'clientUser.fullName as clientName',
            'clientUser.id as clientUserId',
            'clientUser.profilePhoto as clientPhoto',
            'freeUser.fullName as freelancerName',
            'freeUser.id as freelancerUserId',
            'freeUser.profilePhoto as freelancerPhoto'
        ])
        .orderBy('chatThreads.updatedAt', 'desc')
        .execute();

    // Get last message for each thread & auto-sync block status
    const conversations = await Promise.all(threads.map(async (thread) => {
        const blockExists = await db
            .selectFrom('blockedUsers')
            .select('id')
            .where((eb) =>
                eb.or([
                    eb.and([
                        eb('blockerId', '=', thread.clientId),
                        eb('blockedId', '=', thread.freelancerId),
                    ]),
                    eb.and([
                        eb('blockerId', '=', thread.freelancerId),
                        eb('blockedId', '=', thread.clientId),
                    ]),
                ])
            )
            .executeTakeFirst();

        let currentStatus = thread.status;
        if (blockExists) {
            currentStatus = 'BLOCKED';
            if (thread.status !== 'BLOCKED') {
                await db.updateTable('chatThreads')
                    .set({ status: 'BLOCKED', updatedAt: new Date() })
                    .where('id', '=', thread.id)
                    .execute();
            }
        } else if (thread.status === 'BLOCKED') {
            const reopenedOverride = await resolveRestoredThreadStatus(thread, thread.jobStatus);
            currentStatus = reopenedOverride ?? (thread.isAccepted ? 'ACCEPTED' : 'PENDING');
            await db.updateTable('chatThreads')
                .set({ status: currentStatus, updatedAt: new Date() })
                .where('id', '=', thread.id)
                .execute();
        }

        const lastMessage = await db
            .selectFrom('messages')
            .select(['messageContent', 'messageType', 'createdAt'])
            .where('chatThreadId', '=', thread.id)
            .orderBy('createdAt', 'desc')
            .executeTakeFirst();

        let displayMessage = lastMessage?.messageContent || 'No messages yet';

        // Format message preview based on type
        if (lastMessage) {
            try {
                if (lastMessage.messageType === 'review_request') {
                    const content = JSON.parse(lastMessage.messageContent);
                    displayMessage = content.status === 'completed' ? 'Review submitted' : 'Review requested';
                } else if (lastMessage.messageType === 'completion_request') {
                    const content = JSON.parse(lastMessage.messageContent);
                    displayMessage = content.status === 'confirmed' ? 'Project completed' : 'Completion requested';
                } else if (lastMessage.messageType === 'cash_payment') {
                    const content = JSON.parse(lastMessage.messageContent);
                    displayMessage = content.step === 'completed' ? 'Payment completed' : 'Cash payment process';
                } else if (lastMessage.messageType === 'image') {
                    displayMessage = '📷 Image';
                } else if (lastMessage.messageType === 'attachment') {
                    displayMessage = '📎 Attachment';
                } else if (lastMessage.messageType === 'notification') {
                    displayMessage = lastMessage.messageContent;
                }
            } catch (e) {
                // If parsing fails or it's just text, keep original content
            }
        }

        let otherUser = null;
        if (role === 'CLIENT') {
            otherUser = {
                id: thread.freelancerId,
                userId: thread.freelancerUserId,
                profilePhoto: thread.freelancerPhoto,
                user: {
                    id: thread.freelancerUserId,
                    fullName: thread.freelancerName || 'Unknown Freelancer'
                }
            };
        } else {
            otherUser = {
                id: thread.clientId,
                userId: thread.clientUserId,
                profilePhoto: thread.clientPhoto,
                user: {
                    id: thread.clientUserId,
                    fullName: thread.clientName || 'Unknown Client'
                }
            };
        }

        return {
            ...thread,
            status: currentStatus,
            otherUser,
            lastMessage: displayMessage,
            lastMessageAt: lastMessage?.createdAt || thread.updatedAt
        };
    }));

    return conversations;
}
