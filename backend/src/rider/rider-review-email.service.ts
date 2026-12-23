import { Injectable, Logger } from '@nestjs/common';
import { Resend } from 'resend';
import {
  reviewAlertEmail,
  reviewAlertRecipients,
  riderReviewDashboardUrl,
} from './rider-review-alert.js';

@Injectable()
export class RiderReviewEmailService {
  private readonly logger = new Logger(RiderReviewEmailService.name);

  async send(riderProfileId: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
    const apiKey = env.RESEND_API_KEY?.trim();
    const from = env.ADMIN_OTP_FROM_EMAIL?.trim();
    const recipients = reviewAlertRecipients(env);
    const reviewUrl = riderReviewDashboardUrl(env, riderProfileId);
    if (!apiKey || !from || recipients.length === 0 || !reviewUrl) {
      throw new Error('review_alert_unconfigured');
    }

    const message = reviewAlertEmail(reviewUrl);
    const resend = new Resend(apiKey);
    const result = await resend.emails.send({
      from,
      to: recipients,
      subject: message.subject,
      text: message.text,
      html: message.html,
    });
    if (result.error || !result.data) {
      this.logger.error('Rider review alert delivery failed');
      throw new Error('review_alert_delivery_failed');
    }
  }
}
