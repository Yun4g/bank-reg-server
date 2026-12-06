import { Injectable, Logger } from '@nestjs/common';

const BREVO_URL = 'https://api.brevo.com/v3/smtp/email';
const TIMEOUT_MS = 30_000;

export interface BrevoConfig {
    apiKey: string;
    senderEmail: string;
    senderName: string;
}

export function brevoConfig(): BrevoConfig {
    const env = process.env;
    return {
        apiKey: (env.BREVO_API_KEY ?? '').trim(),
        senderEmail: (env.BREVO_SENDER_EMAIL ?? '').trim(),
        senderName: (env.BREVO_SENDER_NAME ?? '').trim() || 'Regulatory Monitor',
    };
}

@Injectable()
export class EmailService {
    private readonly log = new Logger('Email');

    isConfigured(): boolean {
        const cfg = brevoConfig();
        return Boolean(cfg.apiKey && cfg.senderEmail);
    }


    /** Several To/Cc addresses in one message (briefings). The sender name can be the bank's. */
    async sendMessage(msg: {
        to: string[];
        cc?: string[];
        subject: string;
        html: string;
        senderName?: string;
        tags?: string[];
    }): Promise<{ messageId?: string }> {
        const cfg = brevoConfig();
        if (!cfg.apiKey || !cfg.senderEmail) {
            throw new Error('Email is not configured: set BREVO_API_KEY and BREVO_SENDER_EMAIL.');
        }
        if (!msg.to.length) throw new Error('No recipients');
        const response = await fetch(BREVO_URL, {
            method: 'POST',
            headers: { 'api-key': cfg.apiKey, 'content-type': 'application/json', accept: 'application/json' },
            body: JSON.stringify({
                sender: { name: msg.senderName || cfg.senderName, email: cfg.senderEmail },
                to: msg.to.map((email) => ({ email })),
                ...(msg.cc?.length ? { cc: msg.cc.map((email) => ({ email })) } : {}),
                subject: msg.subject,
                htmlContent: msg.html,
                ...(msg.tags?.length ? { tags: msg.tags } : {}),
            }),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (!response.ok) {
            const detail = (await response.text().catch(() => '')).slice(0, 500);
            throw new Error(`Brevo returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
        }
        return (await response.json().catch(() => ({}))) as { messageId?: string };
    }

    async sendEmail(recipient: string, subject: string, htmlContent: string,): Promise<{ messageId?: string }> {
        const cfg = brevoConfig();
        if (!cfg.apiKey || !cfg.senderEmail) {
            throw new Error('Email is not configured: set BREVO_API_KEY and BREVO_SENDER_EMAIL.');
        }



        let response: Response;
        try {
            response = await fetch(BREVO_URL, {
                method: 'POST',
                headers: { 'api-key': cfg.apiKey, 'content-type': 'application/json', accept: 'application/json' },
                body: JSON.stringify({
                    sender: { name: cfg.senderName, email: cfg.senderEmail },
                    to: [{ email: recipient }],
                    subject,
                    htmlContent,
                }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
            if (!response) throw new Error('No response from Brevo');

            if (!response.ok) {
                const detail = (await response.text().catch(() => '')).slice(0, 500);
                throw new Error(`Brevo returned HTTP ${response.status}${detail ? `: ${detail}` : ''}`);
            }
            const body = (await response.json().catch(() => ({}))) as { messageId?: string };
            this.log.log(`Email sent to ${recipient}${body.messageId ? ` (${body.messageId})` : ''}`);
            return body;
        } catch (e) {
            throw new Error(`Brevo request failed: ${(e as Error).message}`, { cause: e });
        }

    }
}
