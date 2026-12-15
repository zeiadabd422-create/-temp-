import { ButtonStyle } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  isValidPanelColor,
  isValidPanelMediaUrl,
  parsePanelColor
} from '../src/core/panelAppearance';
import { createInterfacePanel } from '../src/discord/components/interfacePanel';

interface SerializedButton {
  custom_id: string;
  label: string;
  style: ButtonStyle;
  emoji: { name: string };
}

interface SerializedPanel {
  embeds: Array<{
    title: string;
    description: string;
    color: number;
    image?: { url: string };
    thumbnail?: { url: string };
  }>;
  components: Array<{
    components: SerializedButton[];
  }>;
}

function serializePanel(panel: ReturnType<typeof createInterfacePanel>): SerializedPanel {
  return JSON.parse(JSON.stringify(panel)) as SerializedPanel;
}

describe('interface panel', () => {
  it('uses the three-row button order, IDs, emojis, and styles', () => {
    const panel = serializePanel(createInterfacePanel('ar'));

    expect(panel.components).toHaveLength(3);
    expect(
      panel.components.map((row) =>
        row.components.map(({ custom_id, label, style, emoji }) => ({
          custom_id,
          label,
          style,
          emoji: emoji.name
        }))
      )
    ).toEqual([
      [
        { custom_id: 'tv:name', label: 'الاسم', style: ButtonStyle.Secondary, emoji: '✏️' },
        { custom_id: 'tv:limit', label: 'الحد', style: ButtonStyle.Secondary, emoji: '👥' },
        { custom_id: 'tv:privacy', label: 'الخصوصية', style: ButtonStyle.Secondary, emoji: '🔒' },
        { custom_id: 'tv:chat', label: 'الدردشة', style: ButtonStyle.Secondary, emoji: '💬' }
      ],
      [
        { custom_id: 'tv:trust', label: 'سماح', style: ButtonStyle.Secondary, emoji: '✅' },
        { custom_id: 'tv:untrust', label: 'إلغاء السماح', style: ButtonStyle.Secondary, emoji: '➖' },
        { custom_id: 'tv:block', label: 'حظر', style: ButtonStyle.Danger, emoji: '🚫' },
        { custom_id: 'tv:unblock', label: 'إلغاء الحظر', style: ButtonStyle.Secondary, emoji: '🔓' },
        { custom_id: 'tv:kick', label: 'إخراج', style: ButtonStyle.Secondary, emoji: '🚪' }
      ],
      [
        { custom_id: 'tv:claim', label: 'استلام الملكية', style: ButtonStyle.Primary, emoji: '👑' },
        { custom_id: 'tv:transfer', label: 'نقل الملكية', style: ButtonStyle.Secondary, emoji: '🔁' },
        { custom_id: 'tv:delete', label: 'حذف', style: ButtonStyle.Danger, emoji: '🗑️' }
      ]
    ]);

    expect(
      serializePanel(createInterfacePanel('en')).components.map((row) =>
        row.components.map(({ label }) => label)
      )
    ).toEqual([
      ['Name', 'Limit', 'Privacy', 'Chat'],
      ['Trust', 'Untrust', 'Block', 'Unblock', 'Kick'],
      ['Claim', 'Transfer', 'Delete']
    ]);
  });

  it('uses the requested Arabic and English embed text with English fallback', () => {
    const arabic = serializePanel(createInterfacePanel('ar'));
    const english = serializePanel(createInterfacePanel('en'));
    const fallback = serializePanel(createInterfacePanel('fr'));

    expect(arabic.embeds[0]).toMatchObject({
      title: 'عناصر التحكم بالصوت المؤقت',
      description: 'استخدم الأزرار أدناه لإدارة غرفتك الصوتية المؤقتة.'
    });
    expect(english.embeds[0]).toMatchObject({
      title: 'Temporary voice controls',
      description: 'Use the controls below to manage your temporary voice room.'
    });
    expect(fallback.embeds[0]).toMatchObject({
      title: english.embeds[0]?.title,
      description: english.embeds[0]?.description
    });
  });

  it('uses a neutral default accent and respects a valid custom color', () => {
    expect(serializePanel(createInterfacePanel('en')).embeds[0]?.color).toBe(0x2b2d31);
    expect(serializePanel(createInterfacePanel('en', '#12aBcD')).embeds[0]?.color).toBe(
      0x12abcd
    );
    expect(serializePanel(createInterfacePanel('en', 'invalid')).embeds[0]?.color).toBe(
      0x2b2d31
    );
  });

  it('uses custom title and description independently and falls back when reset', () => {
    const customized = serializePanel(
      createInterfacePanel('ar', null, 'عنوان مخصص', 'وصف مخصص')
    );
    const titleReset = serializePanel(
      createInterfacePanel('ar', null, null, 'وصف مخصص')
    );
    const descriptionReset = serializePanel(
      createInterfacePanel('en', null, 'Custom title', null)
    );

    expect(customized.embeds[0]).toMatchObject({
      title: 'عنوان مخصص',
      description: 'وصف مخصص'
    });
    expect(titleReset.embeds[0]).toMatchObject({
      title: 'عناصر التحكم بالصوت المؤقت',
      description: 'وصف مخصص'
    });
    expect(descriptionReset.embeds[0]).toMatchObject({
      title: 'Custom title',
      description: 'Use the controls below to manage your temporary voice room.'
    });
  });

  it('validates six-digit hex colors and safely falls back for malformed values', () => {
    expect(isValidPanelColor('#ff5555')).toBe(true);
    expect(isValidPanelColor('#fff')).toBe(false);
    expect(parsePanelColor('#ff5555')).toBe(0xff5555);
    expect(parsePanelColor('#fff')).toBe(0x2b2d31);
    expect(parsePanelColor(null)).toBe(0x2b2d31);
  });

  it('renders only valid HTTPS image and thumbnail URLs', () => {
    const configured = serializePanel(
      createInterfacePanel(
        'en',
        null,
        null,
        null,
        'https://cdn.example.com/panel image.png',
        'https://cdn.example.com/thumb.png'
      )
    );
    expect(configured.embeds[0]).toMatchObject({
      image: { url: 'https://cdn.example.com/panel%20image.png' },
      thumbnail: { url: 'https://cdn.example.com/thumb.png' }
    });

    const invalid = serializePanel(
      createInterfacePanel('en', null, null, null, 'http://example.com/image.png', 'invalid')
    );
    expect(invalid.embeds[0]).not.toHaveProperty('image');
    expect(invalid.embeds[0]).not.toHaveProperty('thumbnail');
  });

  it('rejects insecure, malformed, and credential-bearing media URLs', () => {
    expect(isValidPanelMediaUrl('https://cdn.example.com/image.png')).toBe(true);
    expect(isValidPanelMediaUrl('http://cdn.example.com/image.png')).toBe(false);
    expect(isValidPanelMediaUrl('javascript:alert(1)')).toBe(false);
    expect(isValidPanelMediaUrl('https://user:pass@cdn.example.com/image.png')).toBe(false);
    expect(isValidPanelMediaUrl('not a url')).toBe(false);
  });
});
