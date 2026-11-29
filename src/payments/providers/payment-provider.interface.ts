export type CreatePaymentInput = {
  amount: string;
  currency: string;
  orderId: string;
  email: string;
  callbackUrl: string;
  reference?: string;
  metadata?: Record<string, string>;
};

export type CreatePaymentResult = {
  providerPaymentId: string;
  clientSecret: string | null;
  authorizationUrl: string | null;
  accessCode: string | null;
  status: 'PENDING' | 'REQUIRES_ACTION';
  rawPayload?: unknown;
};

export type VerifiedWebhookEvent = {
  providerEventId: string;
  eventType: string;
  payloadHash: string;
  paymentIntentId: string | null;
  orderId: string | null;
  amount: string | null;
  currency: string | null;
  outcome: 'succeeded' | 'failed' | 'ignored';
};

export type RefundInput = {
  providerPaymentId: string;
  amount: string;
  currency: string;
  reason?: string;
};

export type RefundResult = {
  providerRefundId: string;
  status: string;
  amount: string;
  rawPayload?: unknown;
};

export interface PaymentProvider {
  readonly providerName: string;
  createPayment(input: CreatePaymentInput): Promise<CreatePaymentResult>;
  cancelPayment(providerPaymentId: string): Promise<void>;
  verifyWebhook(rawBody: Buffer, signatureHeader: string): Promise<VerifiedWebhookEvent>;
  refund(input: RefundInput): Promise<RefundResult>;
}

export const PAYMENT_PROVIDER = Symbol('PAYMENT_PROVIDER');
