import { describe, expect, it } from 'vitest';
import { formatActivityLog } from '../src/services/activityLogger';

describe('activity log formatting', () => {
  it('formats localized moderation entries with a Discord relative timestamp', () => {
    const occurredAt = new Date('2026-01-02T03:04:05.000Z');

    expect(
      formatActivityLog(
        'en',
        'memberBlocked',
        { channelId: 'voice-1', actorId: 'owner-1', memberId: 'member-1' },
        occurredAt
      )
    ).toBe(
      '<@owner-1> blocked <@member-1> in <#voice-1> · <t:1767323045:R>'
    );
    expect(
      formatActivityLog(
        'ar',
        'channelDeletedEmpty',
        { channelId: 'voice-2' },
        occurredAt
      )
    ).toBe('تم حذف القناة الصوتية المؤقتة الفارغة <#voice-2> · <t:1767323045:R>');
  });
});
