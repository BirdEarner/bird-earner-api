import { db } from '@/lib/db';
import { validateBody } from '@/lib/validation';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import Fuse from 'fuse.js';

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

const NO_MATCH_ANSWER =
    'I could not find a clear answer to this in the help centre. Please open My Profile > Contact Us and send us your question. Our support team will reply with a ticket number.';

const aiFaqSchema = z.object({
    question: z.string().min(1, 'Question is required'),
    history: z.array(z.string()).optional().default([]),
});

// OpenRouter retires model ids without notice (google/gemini-2.0-flash-001 and
// google/gemini-2.5-flash are already retired). Try the next id when OpenRouter
// answers 404 for a retired model. Keep in sync with /api/transcribe.
const DEFAULT_OPENROUTER_MODELS = [
    'google/gemini-3.8-flash',
    'google/gemini-3.5-flash',
    'google/gemini-3.1-flash-lite',
];

const OPENROUTER_MODELS = [
    process.env.OPENROUTER_MODEL?.trim(),
    ...DEFAULT_OPENROUTER_MODELS,
].filter((model, index, list): model is string =>
    Boolean(model) && list.indexOf(model) === index
);

function isRetiredModelError(status: number, error: any) {
    if (status !== 404) return false;
    const message = String(error?.error?.message ?? error?.message ?? '');
    return /no longer available|no provider serves|not a valid model|not found/i.test(message);
}

async function callOpenRouter(messages: any[]) {
    let lastError: unknown = null;

    for (const model of OPENROUTER_MODELS) {
        const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${OPENROUTER_API_KEY}`,
                'HTTP-Referer': process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000',
                'X-OpenRouter-Title': 'BirdEarner',
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model,
                messages,
            }),
        });

        if (response.ok) {
            return response.json();
        }

        lastError = await response.json().catch(() => null);
        console.error(`OpenRouter Error [${model}]:`, lastError);

        // Only a retired model is worth retrying with another id.
        if (!isRetiredModelError(response.status, lastError)) {
            break;
        }
    }

    throw new Error('Failed to fetch from OpenRouter');
}

export async function POST(request: Request) {
    try {
        const body = await request.json();
        const validation = validateBody(body, aiFaqSchema);

        if (!validation.success) {
            return NextResponse.json({ error: validation.error }, { status: 400 });
        }

        const { question, history = [] } = validation.data;
        const chatHistory = history.map((msg, i) => ({
            role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
            content: msg,
        }));

        // Step 1: Initial classification/search query generation
        const initialCompletion = await callOpenRouter([
            {
                role: 'system',
                content: `You are a helpful assistant for an app named BirdEarner. Follow these rules strictly:
1. If the question is a general greeting or unrelated to the app (e.g., "Hi", "How are you?"), answer directly starting with "Answer:".
2. If the question is related to BirdEarner (jobs, freelancers, earnings, profiles, etc.), respond ONLY with "Search Query:" followed by 3-5 specific, relevant keywords.
3. Keep the search query concise and focused on the core intent of the question.`,
            },
            ...chatHistory,
            { role: 'user', content: `User question: "${question}"` },
        ]);

        const openRouterResponse = initialCompletion.choices[0]?.message?.content?.trim();

        if (!openRouterResponse) {
            return NextResponse.json({ error: 'The assistant could not process the request.' }, { status: 500 });
        }

        if (openRouterResponse.startsWith('Answer:')) {
            return NextResponse.json({ answer: openRouterResponse.replace('Answer:', '').trim() });
        }

        if (!openRouterResponse.startsWith('Search Query:')) {
            return NextResponse.json({ error: 'Invalid assistant response format.' }, { status: 500 });
        }

        const refinedQuery = `${question} ${openRouterResponse.replace('Search Query:', '').trim()}`;

        // Step 2: Database Search
        const allFaqs = await db.selectFrom('faqTable')
            .select(['id', 'question', 'keywords', 'answer'])
            .execute();

        const fuse = new Fuse(allFaqs, {
            keys: [
                { name: 'question', weight: 0.5 },
                { name: 'keywords', weight: 0.3 },
                { name: 'answer', weight: 0.2 }
            ],
            threshold: 0.5, // Slightly more lenient
            distance: 100,
            ignoreLocation: true,
        });

        // The table can hold the same question more than once, so keep the first
        // hit for each question and then take the best 6 matches.
        const seenQuestions = new Set<string>();
        const topResults = fuse
            .search(refinedQuery)
            .map(res => res.item)
            .filter(faq => {
                const key = faq.question.trim().toLowerCase();
                if (seenQuestions.has(key)) return false;
                seenQuestions.add(key);
                return true;
            })
            .slice(0, 6);

        if (topResults.length === 0) {
            return NextResponse.json({ answer: NO_MATCH_ANSWER });
        }

        // Step 3: Select best answer
        const context = topResults
            .map(faq => `ID: ${faq.id}, Question: ${faq.question}, Answer: ${faq.answer.substring(0, 400)}`)
            .join('\n\n');
        const selection = await callOpenRouter([
            {
                role: 'system',
                content: "You're a helpful assistant. Choose the BEST matching ID from the list for the user's question. If none of them are a good match, respond with '0'. Only reply with the ID number.",
            },
            ...chatHistory,
            {
                role: 'user',
                content: `User question: "${question}"\n\nPotential Answers:\n${context}`,
            },
        ]);

        const selectedIdMatch = selection.choices[0]?.message?.content?.trim();
        const selectedId = selectedIdMatch || null;

        if (!selectedId || selectedId === '0') {
            return NextResponse.json({ answer: NO_MATCH_ANSWER });
        }

        const selectedFaq = await db.selectFrom('faqTable')
            .select('answer')
            .where('id', '=', selectedId)
            .executeTakeFirst();

        if (!selectedFaq) {
            return NextResponse.json({ error: 'Answer for selected ID could not be found.' }, { status: 500 });
        }

        // Step 4: Restructure answer
        const restructure = await callOpenRouter([
            {
                role: 'system',
                content: 'Restructure the answer to suit the original question. Return only the improved answer, wrapped in double quotes.',
            },
            ...chatHistory,
            {
                role: 'user',
                content: `User question: "${question}"\nSelected answer: "${selectedFaq.answer}"`,
            },
        ]);

        const finalAnswerText = restructure.choices[0]?.message?.content?.trim();
        const finalAnswerMatch = finalAnswerText?.match(/"(.*)"/s);
        const finalAnswer = finalAnswerMatch ? finalAnswerMatch[1].trim() : selectedFaq.answer;

        return NextResponse.json({ answer: finalAnswer });
    } catch (error) {
        console.error('AI FAQ Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
