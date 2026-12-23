import { afterEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();

vi.mock('resend', () => ({
  Resend: class {
    emails = { send };
  },
}));

const { RiderReviewEmailService } = await import('./rider-review-email.service.js');

const RIDER = '11111111-1111-4111-8111-111111111111';
const developmentEnv = {
  RESEND_API_KEY: 're_test',
  ADMIN_OTP_FROM_EMAIL: 'Riders <noreply@example.com>',
  RIDERS_DEPLOY_ENV: 'development',
  ADMIN_WEB_ORIGIN: 'https://admin-dev.example',
  ADMIN_REVIEW_ALERT_EMAILS_DEVELOPMENT: 'dev-admin@example.com',
  ADMIN_REVIEW_ALERT_EMAILS_PRODUCTION: 'prod-admin@example.com',
};

describe('RiderReviewEmailService', () => {
  afterEach(() => {
    send.mockReset();
  });

  it('sends the development recipients a minimal review email', async () => {
    send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
    const service = new RiderReviewEmailService();

    await service.send(RIDER, developmentEnv);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      from: 'Riders <noreply@example.com>',
      to: ['dev-admin@example.com'],
      subject: 'New rider awaiting approval',
    });
    expect(send.mock.calls[0]?.[0].text).toContain('A rider application is awaiting review.');
    expect(send.mock.calls[0]?.[0].html).toContain(`https://admin-dev.example/riders/${RIDER}`);
    expect(send.mock.calls[0]?.[0].html).toContain('Review application');
    expect(JSON.stringify(send.mock.calls[0]?.[0])).not.toContain('prod-admin@example.com');
  });

  it('does not send production recipients from development', async () => {
    send.mockResolvedValue({ data: { id: 'email-1' }, error: null });
    const service = new RiderReviewEmailService();

    await service.send(RIDER, {
      ...developmentEnv,
      RIDERS_DEPLOY_ENV: 'production',
      ADMIN_WEB_ORIGIN: 'https://admin.riders.co.zw',
    });

    expect(send.mock.calls[0]?.[0].to).toEqual(['prod-admin@example.com']);
  });

  it('fails when Resend rejects the message', async () => {
    send.mockResolvedValue({ data: null, error: { message: 'rejected' } });
    const service = new RiderReviewEmailService();

    await expect(service.send(RIDER, developmentEnv)).rejects.toThrow('review_alert_delivery_failed');
  });

  it('fails when the environment has no recipients', async () => {
    const service = new RiderReviewEmailService();
    await expect(service.send(RIDER, {
      ...developmentEnv,
      ADMIN_REVIEW_ALERT_EMAILS_DEVELOPMENT: '',
    })).rejects.toThrow('review_alert_unconfigured');
    expect(send).not.toHaveBeenCalled();
  });
});
