import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Env } from '../../config/env.validation';
import { EmailProvider, SendEmailInput } from './email.provider';

@Injectable()
export class ConfigurableEmailProvider implements EmailProvider {
  private readonly logger = new Logger(ConfigurableEmailProvider.name);

  constructor(private readonly config: ConfigService<Env, true>) {}

  async send(input: SendEmailInput): Promise<void> {
    const provider = this.config.get('EMAIL_PROVIDER', { infer: true });
    if (provider === 'resend') {
      await this.sendResend(input);
      return;
    }
    this.logger.log(
      {
        to: input.to,
        subject: input.subject,
        template: input.template,
        contextKeys: Object.keys(input.context),
        link: this.buildLink(input),
      },
      'Email job (log provider)',
    );
  }

  private async sendResend(input: SendEmailInput): Promise<void> {
    const apiKey = this.config.get('RESEND_API_KEY', { infer: true });
    const from = this.config.get('EMAIL_FROM', { infer: true });
    if (!apiKey) {
      throw new Error('RESEND_API_KEY is required when EMAIL_PROVIDER=resend');
    }

    const html = this.renderSafeHtml(input);
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [input.to],
        subject: input.subject,
        html,
      }),
    });

    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Resend failed: ${res.status} ${body}`);
    }
  }

  private buildLink(input: SendEmailInput): string | null {
    if (input.template === 'order-invoice') {
      const payUrl = typeof input.context.payUrl === 'string' ? input.context.payUrl : null;
      if (payUrl) return payUrl;
      const orderId = typeof input.context.orderId === 'string' ? input.context.orderId : null;
      if (!orderId) return null;
      const base = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
      return `${base}/checkout/invoice/${orderId}`;
    }
    const token = typeof input.context.token === 'string' ? input.context.token : null;
    if (!token) return null;
    const base = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
    const paths: Record<string, string> = {
      'email-verification': '/verify-email',
      'password-reset': '/reset-password',
      'email-change': '/confirm-email-change',
      'team-invite': '/team/join',
    };
    const path = paths[input.template] ?? '/auth';
    return `${base}${path}?token=${encodeURIComponent(token)}`;
  }

  /** Never dump full context JSON (may contain raw tokens). */
  private renderSafeHtml(input: SendEmailInput): string {
    const firstName = typeof input.context.firstName === 'string' ? input.context.firstName : '';
    const greeting = firstName ? `<p>Hi ${this.escape(firstName)},</p>` : '<p>Hi,</p>';
    const link = this.buildLink(input);

    if (input.template === 'order-invoice') {
      const orderNumber =
        typeof input.context.orderNumber === 'string' ? input.context.orderNumber : '';
      const amount = typeof input.context.amount === 'string' ? input.context.amount : '';
      const currency = typeof input.context.currency === 'string' ? input.context.currency : '';
      return `${greeting}<p>Your invoice for order <strong>${this.escape(orderNumber)}</strong> is ready.</p><p>Amount due: <strong>${this.escape(amount)} ${this.escape(currency)}</strong></p><p>Use your order number as the payment reference.</p>${
        link
          ? `<p><a href="${this.escape(link)}">View bank and mobile money details</a></p><p>Or paste this link:<br/><code>${this.escape(link)}</code></p>`
          : ''
      }`;
    }

    if (input.template === 'custom-request-notify') {
      const requestId =
        typeof input.context.requestId === 'string' ? input.context.requestId : '';
      const name = typeof input.context.name === 'string' ? input.context.name : '';
      const email = typeof input.context.email === 'string' ? input.context.email : '';
      const phone = typeof input.context.phone === 'string' ? input.context.phone : '';
      const productId =
        typeof input.context.productId === 'string' ? input.context.productId : '';
      const quantity =
        typeof input.context.quantity === 'string' ? input.context.quantity : '';
      const imageCount =
        typeof input.context.imageCount === 'string' ? input.context.imageCount : '0';
      const standalone =
        typeof input.context.standalone === 'string' ? input.context.standalone : 'true';
      const base = this.config.get('FRONTEND_URL', { infer: true }).replace(/\/$/, '');
      const adminLink = `${base}/admin/custom-requests/${encodeURIComponent(requestId)}`;
      return `<p>A new custom request was submitted.</p>
<p><strong>ID:</strong> ${this.escape(requestId)}<br/>
<strong>Name:</strong> ${this.escape(name)}<br/>
<strong>Email:</strong> ${this.escape(email || '—')}<br/>
<strong>Phone:</strong> ${this.escape(phone || '—')}<br/>
<strong>Type:</strong> ${standalone === 'true' ? 'Standalone' : 'Product-linked'}<br/>
<strong>Product ID:</strong> ${this.escape(productId || '—')}<br/>
<strong>Quantity:</strong> ${this.escape(quantity || '—')}<br/>
<strong>Images:</strong> ${this.escape(imageCount)}</p>
<p><a href="${this.escape(adminLink)}">Open in admin</a></p>`;
    }

    if (input.template === 'custom-request-reply') {
      const name = typeof input.context.name === 'string' ? input.context.name : '';
      const requestId =
        typeof input.context.requestId === 'string' ? input.context.requestId : '';
      const body = typeof input.context.body === 'string' ? input.context.body : '';
      const productName =
        typeof input.context.productName === 'string' ? input.context.productName : '';
      const quantity =
        typeof input.context.quantity === 'string' ? input.context.quantity : '';
      const replyGreeting = name ? `<p>Hi ${this.escape(name)},</p>` : '<p>Hi,</p>';
      const productLine = productName
        ? `<p><strong>Product:</strong> ${this.escape(productName)}${
            quantity ? ` (qty ${this.escape(quantity)})` : ''
          }</p>`
        : '';
      return `${replyGreeting}<p>Thanks for your quote request${
        requestId ? ` (<strong>${this.escape(requestId)}</strong>)` : ''
      }. Here is our reply:</p>${productLine}<p>${this.escape(body).replace(/\n/g, '<br/>')}</p><p>If you have more questions, reply to this email or contact us again.</p>`;
    }

    if (input.template === 'team-invite') {
      const roleName = typeof input.context.roleName === 'string' ? input.context.roleName : 'team';
      return `${greeting}<p>You have been invited to join the store team as <strong>${this.escape(roleName)}</strong>.</p>${
        link
          ? `<p><a href="${this.escape(link)}">Accept invitation</a></p><p>Or paste this link:<br/><code>${this.escape(link)}</code></p>`
          : ''
      }<p>If you did not expect this invitation, you can ignore this email.</p>`;
    }

    const copy: Record<string, string> = {
      'email-verification': 'Verify your email address to finish signing up.',
      'password-reset': 'Reset your password using the link below.',
      'email-change': 'Confirm your new email address using the link below.',
    };
    const body = copy[input.template] ?? this.escape(input.subject);

    if (link) {
      return `${greeting}<p>${body}</p><p><a href="${this.escape(link)}">Continue</a></p><p>Or paste this link:<br/><code>${this.escape(link)}</code></p><p>If you did not request this, you can ignore this email.</p>`;
    }
    return `${greeting}<p>${body}</p>`;
  }

  private escape(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
