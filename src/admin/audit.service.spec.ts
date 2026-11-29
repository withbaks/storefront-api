import { describeAuditAction } from './audit.service';

describe('describeAuditAction', () => {
  it('uses metadata for inventory adjusts', () => {
    expect(
      describeAuditAction('inventory.adjust', { delta: -3, reason: 'damaged' }, 'var_1'),
    ).toBe('Adjusted inventory by -3 — damaged (var_1)');
  });

  it('describes team invites with email and role', () => {
    expect(
      describeAuditAction('team.invite', { email: 'a@b.com', roleSlug: 'editor' }, 'inv_1'),
    ).toBe('Invited a@b.com as editor');
  });

  it('falls back for unknown actions', () => {
    expect(describeAuditAction('foo.bar_baz', null, 'x')).toBe('Foo Bar Baz (x)');
  });
});
