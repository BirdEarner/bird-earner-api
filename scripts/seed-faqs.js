/**
 * Adds the Bird Earner help-centre FAQs to the "faqTable".
 *
 * Run from api/:  node scripts/seed-faqs.js
 *
 * The script is safe to run many times: it skips a question that is already in
 * the table (matched on the question text, case insensitive).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Pool } = require('pg');

function loadEnv() {
    const file = path.join(__dirname, '..', '.env');
    if (!fs.existsSync(file)) return;
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
        const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!match) continue;
        const value = match[2].replace(/^["']|["']$/g, '');
        if (!process.env[match[1]]) process.env[match[1]] = value;
    }
}

const FAQS = [
    // ---------------------------------------------------------------- General
    {
        category: 'General',
        question: 'What is Bird Earner?',
        answer: 'Bird Earner is a marketplace app that connects clients with freelancers. Clients post jobs, and freelancers apply, chat and get paid for the work. The app also has household services.',
        keywords: 'what is bird earner, about bird earner, marketplace, app, platform, bird earner',
    },
    {
        category: 'General',
        question: 'What is the difference between a client and a freelancer account?',
        answer: 'A client posts jobs, adds money to the wallet and hires freelancers. A freelancer finds jobs, sends proposals, does the work and gets paid. One email or mobile number can hold only one account, so choose the role that fits you.',
        keywords: 'client vs freelancer, account type, role, which account, signup role',
    },
    {
        category: 'General',
        question: 'Which services can I book on Bird Earner?',
        answer: 'Bird Earner has two service groups: freelance work (design, writing, development, marketing and more) and household services. The list of active services and their starting prices is on the home screen.',
        keywords: 'services, categories, what services, household, freelance, offerings',
    },
    {
        category: 'General',
        question: 'Is Bird Earner free to use?',
        answer: 'Sign up, job posting and chatting are free. Bird Earner charges a Bird Fee on each booking. The fee depends on the service and the budget, and the app shows the exact amount on the payment screen before you pay.',
        keywords: 'free, cost, charges, pricing, fees, bird fee, how much',
    },

    // ----------------------------------------------------------- Getting started
    {
        category: 'Account',
        question: 'How do I create a Bird Earner account?',
        answer: 'Open the app and tap Sign Up. Choose Client or Freelancer, then enter your name, email and mobile number and set a password. You must verify your email before you can use the account.',
        keywords: 'sign up, create account, register, new account, registration, join',
    },
    {
        category: 'Account',
        question: 'How do I verify my email address?',
        answer: 'After sign up, Bird Earner sends a verification link to your email. Open the link to verify the account. If the mail is missing, check the spam folder and tap Resend verification on the verification screen.',
        keywords: 'email verification, verify email, confirmation link, resend verification, not verified',
    },
    {
        category: 'Account',
        question: 'How do I reset my password?',
        answer: 'On the login screen tap Forgot Password, enter your registered email and submit. Bird Earner sends a reset link to that email. Open the link and set a new password.',
        keywords: 'forgot password, reset password, cannot login, password reset, change password',
    },
    {
        category: 'Account',
        question: 'How do I change my email or mobile number?',
        answer: 'Open My Profile and tap Edit. You can update the email and mobile number from there. Changing the email sends a new verification link, so check your inbox after the change.',
        keywords: 'change email, change mobile number, update phone, edit profile contact',
    },
    {
        category: 'Account',
        question: 'How do I complete my profile?',
        answer: 'Open My Profile and fill in your details. Freelancers add skills, experience, education, certifications, portfolio images and a profile description. Clients add company or personal details. A complete profile gets more replies and better job matches.',
        keywords: 'complete profile, profile setup, edit profile, portfolio, skills, profile photo',
    },
    {
        category: 'Account',
        question: 'Can I skip the profile setup and finish it later?',
        answer: 'Yes. You can skip the remaining steps during signup and finish them later from My Profile. Some features, such as applying to jobs or posting a job, need the required fields first.',
        keywords: 'skip profile, later, profile steps, skip setup',
    },
    {
        category: 'Account',
        question: 'How do I delete my Bird Earner account?',
        answer: 'Open My Profile, go to Account Settings and choose Delete Account, then give a reason and submit the request. An admin reviews the request and you can check its status in the app. Withdraw any pending earnings before you ask for deletion.',
        keywords: 'delete account, close account, remove account, deactivate, account deletion',
    },

    // ------------------------------------------------------------------- Jobs
    {
        category: 'Jobs',
        question: 'How do I post a job as a client?',
        answer: 'Tap Post a Job, choose the service and sub-category, and add a title, description, skills, budget and deadline. Attach files if you need them, then submit. Your job becomes visible to freelancers as soon as it is live.',
        keywords: 'post job, create job, new job, job posting, hire, publish job',
    },
    {
        category: 'Jobs',
        question: 'What is the Bird Fee and how is it calculated?',
        answer: 'The Bird Fee is the Bird Earner service charge on a booking. Each service sets its own fee, either a fixed amount or a percentage of the budget, and the rate can change with the budget range. The app shows the exact Bird Fee on the payment screen before you confirm.',
        keywords: 'bird fee, service fee, commission, platform fee, charges, fee calculation',
    },
    {
        category: 'Jobs',
        question: 'How do I apply for a job as a freelancer?',
        answer: 'Open the Jobs tab, filter by service, budget or location, and open a job you like. Tap Apply and send a short proposal with your offer. You can track your applications from the My Jobs screen.',
        keywords: 'apply job, proposal, send proposal, job application, bid, apply now',
    },
    {
        category: 'Jobs',
        question: 'How do I negotiate the price and deadline with a client?',
        answer: 'Open the job chat and send your offer with an amount and number of days. The client can accept, reject or send a counter offer. After both sides agree, the amount and days are fixed for the job.',
        keywords: 'negotiate, offer, counter offer, price negotiation, deadline, agree amount',
    },
    {
        category: 'Jobs',
        question: 'Can I save a job for later?',
        answer: 'Yes. Tap the bookmark icon on any job card to save it. Open Bookmarks from the Jobs tab to see all saved jobs. Tap the icon again to remove a job from the list.',
        keywords: 'bookmark, save job, saved jobs, favourite job, later',
    },
    {
        category: 'Jobs',
        question: 'Can I edit or cancel a job after posting it?',
        answer: 'You can edit a job while it is still open and has no accepted freelancer. After a freelancer is assigned, the price changes only through chat negotiation. To stop an assigned job, use the cancel option in the job chat.',
        keywords: 'edit job, cancel posting, delete job, change job, remove job, update job',
    },
    {
        category: 'Jobs',
        question: 'What does the job status mean?',
        answer: 'A job moves through these steps: Open, Freelancer Applied, Negotiating, Payment Pending, Confirmed, In Progress (or Travelling and Arrived for on-site jobs), Work Submitted, Work Accepted and Completed. A job can also be Cancelled, Disputed or Expired. The status is shown at the top of the job details screen.',
        keywords: 'job status, status meaning, open, in progress, completed, cancelled, stages',
    },
    {
        category: 'Jobs',
        question: 'How long does a client have to review submitted work?',
        answer: 'When a freelancer submits work, the client has a fixed review period to accept it or ask for a revision. The remaining time is shown on the job screen. If the client does not reply in time, the work is accepted automatically and the payment is released.',
        keywords: 'review work, accept work, auto accept, work submission, review period, revision',
    },
    {
        category: 'Jobs',
        question: 'How do revisions work?',
        answer: 'Each job includes a set number of revisions. If the work does not match the brief, the client can request a revision with notes. The freelancer then submits the updated work. Extra revisions beyond the included number must be agreed in chat.',
        keywords: 'revision, rework, change work, resubmit, included revisions',
    },

    // ---------------------------------------------------------------- Payments
    {
        category: 'Payments',
        question: 'How do I add money to my client wallet?',
        answer: 'Open the Wallet tab, tap Add Money and enter the amount. Pay with the available online payment options and the balance appears in your wallet at once. The job amount plus the Bird Fee is taken from this wallet.',
        keywords: 'add money, deposit, top up, wallet balance, recharge, fund wallet',
    },
    {
        category: 'Payments',
        question: 'When is the amount taken from the client wallet?',
        answer: 'Bird Earner reserves the job amount when a freelancer is assigned, not when you post the job. The reserved amount leaves your available balance but stays in your wallet until the work is accepted. After acceptance it is released to the freelancer.',
        keywords: 'reserved amount, hold, when charged, wallet deducted, reservation, available balance',
    },
    {
        category: 'Payments',
        question: 'What is the difference between wallet balance, reserved amount and available balance?',
        answer: 'Wallet balance is the full amount in your wallet. Reserved amount is held for active jobs and cannot be spent. Available balance is wallet balance minus reserved amount, and that is what you can use for a new job or withdraw.',
        keywords: 'wallet balance, reserved amount, available balance, difference, funds held',
    },
    {
        category: 'Payments',
        question: 'How do I pay for a cash job?',
        answer: 'A cash job is paid directly to the freelancer, not from the wallet. If you have an unpaid cancellation penalty, Bird Earner deducts it from your wallet when you create a cash job, or adds it to the job amount when the wallet does not have enough balance.',
        keywords: 'cash job, pay cash, direct payment, cash booking, offline payment',
    },
    {
        category: 'Payments',
        question: 'Where can I see my payment and transaction history?',
        answer: 'Open the Wallet tab and tap Transaction History. It lists every deposit, job payment, refund, penalty and withdrawal with the date and amount. Freelancers can also see each earning on the earnings screen.',
        keywords: 'transaction history, payment history, statements, past payments, receipts, earnings history',
    },
    {
        category: 'Payments',
        question: 'How do refunds work if a job is cancelled or disputed?',
        answer: 'If a job is cancelled inside the grace period, the reserved amount goes back to the client wallet. For an open dispute, an admin reviews the case and decides the split. The refund then appears in the client wallet and in the transaction history.',
        keywords: 'refund, money back, cancelled job refund, dispute refund, return payment',
    },
    {
        category: 'Payments',
        question: 'What is a cashback offer?',
        answer: 'A cashback offer gives money back on a booking. Clients see their offers in the app, and an offer can reduce the amount you pay on the next job of that service. The terms, minimum booking and expiry are shown on the offer card.',
        keywords: 'cashback, offer, discount, promo, coupon, code, cashback offer',
    },

    // ------------------------------------------------------------- Withdrawals
    {
        category: 'Withdrawals',
        question: 'How do I withdraw my earnings as a freelancer?',
        answer: 'Open the Wallet tab and tap Withdraw. Enter the amount and confirm. The money goes to your saved bank account after an admin approves the request. You need at least ₹99 withdrawable balance and a saved bank account.',
        keywords: 'withdraw, withdrawal, cash out, payout, take out money, bank transfer, earnings',
    },
    {
        category: 'Withdrawals',
        question: 'What is the minimum amount I can withdraw?',
        answer: 'The minimum withdrawal is ₹99. If your withdrawable balance is below ₹99, the Withdraw button stays disabled and the app shows the required minimum.',
        keywords: 'minimum withdrawal, min amount, 99, lowest withdrawal, withdraw limit',
    },
    {
        category: 'Withdrawals',
        question: 'How long does a withdrawal take?',
        answer: 'A withdrawal request first waits for admin approval. After approval, the bank transfer time depends on your bank. You can follow each request and its status in the withdrawal history on the wallet screen.',
        keywords: 'withdrawal time, how long, pending withdrawal, processing time, not received money',
    },
    {
        category: 'Withdrawals',
        question: 'How do I add or change my bank account for withdrawals?',
        answer: 'Open the Wallet tab and go to Bank Details. Add the account holder name, account number, bank name and IFSC code, then save. Withdrawals go only to the saved account, so check the details before you request money.',
        keywords: 'bank account, bank details, add bank, change bank, ifsc, account number, payout account',
    },
    {
        category: 'Withdrawals',
        question: 'Why is my withdrawable balance negative?',
        answer: 'A negative withdrawable balance means you owe Bird Earner a penalty, for example from a late or cancelled job. The app blocks new job applications until the amount is settled. Complete a job or add funds to clear the balance.',
        keywords: 'negative balance, minus balance, owe money, withdrawable negative, penalty due, blocked',
    },
    {
        category: 'Withdrawals',
        question: 'Why can I not apply for new jobs?',
        answer: 'A freelancer is blocked from new applications when the withdrawable balance is negative or when a cooldown is active after a cancellation or a missed deadline. The job screen shows the reason and the time the block ends.',
        keywords: 'cannot apply, blocked, cooldown, restricted, not able to apply, banned',
    },

    // ------------------------------------------------------------------- Chat
    {
        category: 'Chat',
        question: 'How do I chat with a client or freelancer?',
        answer: 'Open the Chats tab and choose the job conversation. A chat opens only after a freelancer applies or a client starts a conversation on a job. All messages about that job stay in the same thread.',
        keywords: 'chat, message, talk to client, talk to freelancer, conversation, inbox',
    },
    {
        category: 'Chat',
        question: 'Can I send images, videos or documents in chat?',
        answer: 'Yes. Tap the attachment icon in the chat and choose an image, video or document. Chat files have a size limit and are stored for a limited time, so download what you need. Do not share passwords, OTPs or bank details in chat.',
        keywords: 'send photo, attachment, image in chat, video, document, file size, upload',
    },
    {
        category: 'Chat',
        question: 'Can I block a user?',
        answer: 'Yes. Open the user profile from the chat or job screen and choose Block. A blocked user cannot send you new messages or job requests. You can unblock the user from the same place.',
        keywords: 'block user, unblock, harassment, spam, stop messages',
    },

    // ---------------------------------------------------------- Cancellations
    {
        category: 'Cancellations',
        question: 'Can I cancel a job without a penalty?',
        answer: 'Yes, in two cases. There is a 5-minute grace period after a freelancer is assigned, and a 5-minute emergency window after the OTP is verified on an on-site job. A cancellation inside either window has no penalty. After both windows end, a 2% penalty applies.',
        keywords: 'cancel job, cancel without penalty, grace period, 5 minutes, emergency cancel, cancel booking',
    },
    {
        category: 'Cancellations',
        question: 'What is the penalty for cancelling a job?',
        answer: 'A cancellation after the grace periods costs 2% of the job amount. A freelancer who cancels also gets a cancellation strike and a short cooldown, which blocks new applications for a while. Repeated cancellations can block the account.',
        keywords: 'cancellation penalty, 2 percent, cancel charge, strike, cooldown, penalty amount',
    },
    {
        category: 'Cancellations',
        question: 'Why is normal cancellation blocked after the job starts?',
        answer: 'For on-site jobs, after the 5-minute emergency window ends, normal cancellation is turned off. At that point the work has started, so the client must raise a dispute and an admin decides the outcome. This rule protects both sides.',
        keywords: 'cannot cancel, cancel blocked, after otp, emergency window expired, raise dispute',
    },
    {
        category: 'Cancellations',
        question: 'What happens if the freelancer does not reach the job on time?',
        answer: 'If the deadline passes before the work is accepted, the booking goes to review instead of an automatic penalty or refund. An admin checks what happened and decides. The client sees the job status and can raise a dispute from the job screen.',
        keywords: 'late freelancer, no show, did not arrive, deadline missed, absent, delayed',
    },

    // --------------------------------------------------------------- On-site
    {
        category: 'On-Site Jobs',
        question: 'How does the OTP work for on-site jobs?',
        answer: 'For an on-site job, the freelancer taps Travelling and then Arrived. When the freelancer reaches the location, the client shares the OTP shown on the job screen. The freelancer enters it to start the job. The OTP proves the work started at the right place and time.',
        keywords: 'otp, onsite otp, start job otp, verify otp, arrived, travelling, on site',
    },
    {
        category: 'On-Site Jobs',
        question: 'How do I share my location for an on-site job?',
        answer: 'When you post an on-site job, add the full address or pick the place on the map. Freelancers see this location and can open it in their maps app. Add a landmark and a phone number so the freelancer can reach you.',
        keywords: 'location, address, map, on-site address, landmark, gps, directions',
    },

    // ---------------------------------------------------------------- Disputes
    {
        category: 'Disputes',
        question: 'How do I raise a dispute?',
        answer: 'Open the job and tap Raise Dispute, then choose a reason and add the details. Attach proof such as screenshots or files. An admin reviews the chat, the submitted work and your proof, then decides the outcome. You can follow the status on the job screen.',
        keywords: 'dispute, raise dispute, complaint, conflict, report problem, admin review',
    },
    {
        category: 'Disputes',
        question: 'What can an admin decide in a dispute?',
        answer: 'An admin can release the full amount to the freelancer, refund the client, or split the amount between both sides. The decision depends on the chat history, the submitted work and the proof from both sides. The result is recorded on the job.',
        keywords: 'dispute outcome, dispute decision, refund or release, admin decision, split payment',
    },

    // ----------------------------------------------------------------- Reviews
    {
        category: 'Reviews',
        question: 'How do reviews and ratings work?',
        answer: 'After a job is completed, the client and the freelancer can review each other. A review has a star rating and an optional comment. Ratings show on the profile and help others choose a good partner.',
        keywords: 'review, rating, stars, feedback, rate freelancer, rate client, review profile',
    },
    {
        category: 'Reviews',
        question: 'Can I edit or delete a review I posted?',
        answer: 'You can edit a review you posted from the reviews area of your profile. A review that breaks the rules can be removed by an admin. Reviews that are honest but negative stay visible.',
        keywords: 'edit review, delete review, remove feedback, change rating',
    },

    // ------------------------------------------------------- Support & safety
    {
        category: 'Support',
        question: 'How do I contact Bird Earner support?',
        answer: 'Open My Profile and tap Contact Us. Fill in the subject and message and submit. You get a ticket number, and you can use it to check the reply in the app. Do not send passwords or OTPs in a support message.',
        keywords: 'contact support, help, complaint, customer care, ticket, raise ticket, email support',
    },
    {
        category: 'Support',
        question: 'How do I check the status of my support ticket?',
        answer: 'Open the Contact Us screen and use your ticket number to see the status of the request. An admin reply appears there too. Tickets move from Pending to In Progress, Resolved or Closed.',
        keywords: 'ticket status, support reply, my ticket, complaint status, ticket number',
    },
    {
        category: 'Support',
        question: 'How do I stay safe when hiring or working?',
        answer: 'Keep every discussion and payment inside Bird Earner. Never pay outside the app, never share an OTP, and do not send bank details in chat. Check the profile, rating and past reviews before you agree to a job.',
        keywords: 'safety, scam, fraud, safe payment, avoid scam, trust, secure',
    },

    // ------------------------------------------------------------- Gamification
    {
        category: 'Rewards',
        question: 'What are XP, levels and eggs?',
        answer: 'Freelancers earn XP for completed work. XP raises your level and shows your activity on the platform. Eggs are reward items you collect from jobs and special events. Your XP, level and eggs are on your profile.',
        keywords: 'xp, level, eggs, gamification, rewards, points, badges',
    },

    // --------------------------------------------------------- Notifications
    {
        category: 'Notifications',
        question: 'Why am I not getting notifications?',
        answer: 'Check that notifications are allowed for Bird Earner in your phone settings, and that you are logged in. Also check Do Not Disturb. In-app notifications always appear in the notification list even when push messages are blocked.',
        keywords: 'notifications, push notification, alerts, not receiving, notification settings',
    },
];

// Old seed rows with facts that are no longer true (PayPal payout, 10% commission).
// The seed above only inserts new questions, so these are corrected in place.
const STALE_FIXES = [
    {
        question: 'How do I withdraw my earnings?',
        answer: 'Open the Wallet tab and tap Withdraw. Enter the amount and confirm. The money goes to your saved bank account after an admin approves the request. You need at least ₹99 withdrawable balance and a saved bank account.',
        keywords: 'withdraw, withdrawal, earnings, bank account, payout, cash out, 99',
    },
    {
        question: 'What is the commission fee for freelancers?',
        answer: 'Freelancers do not pay a commission on their earnings. The client pays a Bird Fee on each booking. Each service sets its own fee, either a fixed amount or a percentage of the budget, and the app shows the exact amount before payment.',
        keywords: 'commission, fee, bird fee, service fee, freelancer earnings, charges',
    },
    {
        question: 'How do I pay freelancers?',
        answer: 'The job amount and the Bird Fee are taken from your client wallet when the work is accepted. The freelancer then requests a withdrawal and Bird Earner pays it to the saved bank account. For a cash job, you pay the freelancer directly.',
        keywords: 'payment, pay freelancer, wallet, cash job, release payment',
    },
    {
        question: 'How can I apply for a job?',
        answer: 'Open the Jobs tab, filter by service, budget or location, and open a job you like. Tap Apply and send a short proposal with your offer. Track your applications from the My Jobs screen.',
        keywords: 'apply job, job application, freelancer, proposal, bid',
    },
    {
        question: 'How do I create a job posting?',
        answer: 'Tap Post a Job, choose the service and sub-category, and add a title, description, skills, budget and deadline. Attach files if needed, then submit. The job becomes visible to freelancers as soon as it is live.',
        keywords: 'job posting, create job, post work, hire, publish job',
    },
];

async function main() {
    loadEnv();

    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
        throw new Error('DATABASE_URL is not set (checked api/.env)');
    }

    const pool = new Pool({
        connectionString,
        ssl: { rejectUnauthorized: false },
    });

    let inserted = 0;
    let skipped = 0;

    try {
        for (const faq of FAQS) {
            const existing = await pool.query(
                'SELECT id FROM "faqTable" WHERE lower(question) = lower($1) LIMIT 1',
                [faq.question]
            );

            if (existing.rowCount > 0) {
                skipped += 1;
                continue;
            }

            await pool.query(
                'INSERT INTO "faqTable" (id, question, answer, category, keywords) VALUES ($1, $2, $3, $4, $5)',
                [crypto.randomUUID(), faq.question, faq.answer, faq.category, faq.keywords]
            );
            inserted += 1;
        }

        let corrected = 0;
        for (const fix of STALE_FIXES) {
            const result = await pool.query(
                'UPDATE "faqTable" SET answer = $1, keywords = $2 WHERE lower(question) = lower($3)',
                [fix.answer, fix.keywords, fix.question]
            );
            corrected += result.rowCount;
        }

        const total = await pool.query('SELECT COUNT(*)::int AS n FROM "faqTable"');
        const unique = await pool.query(
            'SELECT COUNT(*)::int AS n FROM (SELECT DISTINCT lower(question) FROM "faqTable") AS q'
        );

        console.log(`Inserted: ${inserted}`);
        console.log(`Skipped (already present): ${skipped}`);
        console.log(`Old answers corrected: ${corrected}`);
        console.log(`Total rows: ${total.rows[0].n}`);
        console.log(`Unique questions: ${unique.rows[0].n}`);
    } finally {
        await pool.end();
    }
}

main().catch((error) => {
    console.error('FAQ seed failed:', error.message);
    process.exit(1);
});
