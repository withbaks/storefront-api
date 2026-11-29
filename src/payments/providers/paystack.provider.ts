import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, createHash, randomUUID } from 'crypto';
import { Env } from '../../config/env.validation';
import { decimalToMinorUnits } from '../../common/utils/money';
import {
  CreatePaymentInput,
  CreatePaymentResult,
  PaymentProvider,
  RefundInput,
  RefundResult,
  VerifiedWebhookEvent,
} from './payment-provider.interface';

type PaystackInitializeResponse = {
  status: boolean;
  message: string;
  data?: {
    authorization_url: string;
    access_code: string;
    reference: string;
  };
};

type PaystackRefundResponse = {
  status: boolean;
  message: string;
  data?: {
    id: number;
    status: string;
    amount: number;
    currency: string;
  };
};

type PaystackWebhookPayload = {
  event: string;
  data: {
    id?: number;
    reference?: string;
    amount?: number;
    currency?: string;
    status?: string;
    metadata?: { orderId?: string };
  };
};

@Injectable()
export class PaystackPaymentProvider implements PaymentProvider {
  readonly providerName = 'paystack';

  constructor(private readonly config: ConfigService<Env, true>) {}

  private get secretKey() {
    return this.config.get('PAYSTACK_SECRET_KEY', { infer: true });
  }

  async createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult> {
    const amountMinor = decimalToMinorUnits(input.amount);
    const reference = input.reference ?? `ord_${input.orderId}_${randomUUID().slice(0, 8)}`;

    const res = await fetch('https://api.paystack.co/transaction/initialize', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        email: input.email,
        amount: amountMinor,
        currency: input.currency.toUpperCase(),
        reference,
        callback_url: input.callbackUrl,
        metadata: {
          orderId: input.orderId,
          ...(input.metadata ?? {}),
        },
      }),
    });

    const json = (await res.json()) as PaystackInitializeResponse;
    if (!res.ok || !json.status || !json.data) {
      throw new Error(json.message || `Paystack initialize failed (${res.status})`);
    }

    return {
      providerPaymentId: json.data.reference,
      clientSecret: null,
      authorizationUrl: json.data.authorization_url,
      accessCode: json.data.access_code,
      status: 'REQUIRES_ACTION',
      rawPayload: json.data,
    };
  }

  async cancelPayment(_providerPaymentId: string): Promise<void> {
    // Paystack has no cancel-for-initialize equivalent; abandoned references expire.
  }

  async verifyWebhook(rawBody: Buffer, signatureHeader: string): Promise<VerifiedWebhookEvent> {
    if (!signatureHeader) {
      throw new UnauthorizedException({
        code: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'x-paystack-signature header is required',
      });
    }

    const secret = this.config.get('PAYSTACK_WEBHOOK_SECRET', { infer: true });
    const expected = createHmac('sha512', secret).update(rawBody).digest('hex');
    if (expected !== signatureHeader) {
      throw new UnauthorizedException({
        code: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'Paystack webhook signature verification failed',
      });
    }

    const payloadHash = createHash('sha256').update(rawBody).digest('hex');
    const event = JSON.parse(rawBody.toString('utf8')) as PaystackWebhookPayload;
    const reference = event.data?.reference ?? null;
    const orderId = event.data?.metadata?.orderId ?? null;
    const amount =
      typeof event.data?.amount === 'number' ? (event.data.amount / 100).toFixed(2) : null;
    const currency = event.data?.currency?.toUpperCase() ?? null;

    if (event.event === 'charge.success') {
      return {
        providerEventId: String(event.data?.id ?? `${event.event}:${reference}`),
        eventType: event.event,
        payloadHash,
        paymentIntentId: reference,
        orderId,
        amount,
        currency,
        outcome: 'succeeded',
      };
    }

    if (
      event.event === 'charge.failed' ||
      event.data?.status === 'failed' ||
      event.data?.status === 'abandoned'
    ) {
      return {
        providerEventId: String(event.data?.id ?? `${event.event}:${reference}`),
        eventType: event.event,
        payloadHash,
        paymentIntentId: reference,
        orderId,
        amount: null,
        currency,
        outcome: 'failed',
      };
    }

    return {
      providerEventId: String(event.data?.id ?? event.event),
      eventType: event.event,
      payloadHash,
      paymentIntentId: null,
      orderId: null,
      amount: null,
      currency: null,
      outcome: 'ignored',
    };
  }

  async refund(input: RefundInput): Promise<RefundResult> {
    const amountMinor = decimalToMinorUnits(input.amount);
    const res = await fetch('https://api.paystack.co/refund', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.secretKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        transaction: input.providerPaymentId,
        amount: amountMinor,
        currency: input.currency.toUpperCase(),
        merchant_note: input.reason,
      }),
    });

    const json = (await res.json()) as PaystackRefundResponse;
    if (!res.ok || !json.status || !json.data) {
      throw new Error(json.message || `Paystack refund failed (${res.status})`);
    }

    return {
      providerRefundId: String(json.data.id),
      status: json.data.status ?? 'pending',
      amount: (json.data.amount / 100).toFixed(2),
      rawPayload: json.data,
    };
  }
}
