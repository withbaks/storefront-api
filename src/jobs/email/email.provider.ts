export type SendEmailInput = {
  to: string;
  subject: string;
  template: string;
  context: Record<string, unknown>;
};

export interface EmailProvider {
  send(input: SendEmailInput): Promise<void>;
}

export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');
