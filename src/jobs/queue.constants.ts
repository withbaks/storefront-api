export const EMAIL_QUEUE = 'email';
export const NOTIFICATION_QUEUE = 'notification';
export const ORDER_QUEUE = 'order';
export const MAINTENANCE_QUEUE = 'maintenance';

export type EmailJobPayload = {
  to: string;
  subject: string;
  template: string;
  context: Record<string, unknown>;
};

export type ReservationExpiryJobPayload = {
  orderId: string;
};

export type NotificationJobPayload = {
  userId: string;
  type: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
};

export type MaintenanceJobPayload = {
  kind: 'cleanup' | 'low-stock';
};
