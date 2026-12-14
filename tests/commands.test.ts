import { PermissionFlagsBits } from 'discord.js';
import { describe, expect, it } from 'vitest';
import {
  getVoicePresetLimit,
  isValidVoiceLimit,
  normalizeVoiceName
} from '../src/core/voice';
import { isVoiceRegion } from '../src/core/voiceRegions';
import { BotDatabase } from '../src/database/db';
import { panelCommand } from '../src/discord/commands/panel';
import {
  settingsCommand,
  validateCreatorDefaults
} from '../src/discord/commands/settings';
import { voiceCommand } from '../src/discord/commands/voice';

describe('slash command definitions', () => {
  it('exposes all required voice actions and quick presets', () => {
    const data = voiceCommand.toJSON();
    expect(data.name).toBe('voice');
    expect(data.options.map((option) => option.name)).toEqual([
      'name',
      'limit',
      'privacy',
      'trust',
      'untrust',
      'block',
      'unblock',
      'kick',
      'claim',
      'transfer',
      'region',
      'delete',
      'preset'
    ]);
  });

  it('restricts settings to guild managers and exposes guild and creator settings', () => {
    const data = settingsCommand.toJSON();
    expect(data.default_member_permissions).toBe(String(PermissionFlagsBits.ManageGuild));
    expect(data.options.map((option) => option.name)).toEqual(['guild', 'creator']);
  });

  it('supports media appearance controls and reset on the panel command', () => {
    expect(panelCommand.toJSON().options.map((option) => option.name)).toEqual([
      'color',
      'text',
      'image',
      'thumbnail',
      'reset'
    ]);
  });
});

describe('voice command validation', () => {
  it('normalizes names and enforces the supported user limit', () => {
    expect(normalizeVoiceName('  Game room  ')).toBe('Game room');
    expect(normalizeVoiceName('   ')).toBeUndefined();
    expect(normalizeVoiceName('x'.repeat(101))).toBeUndefined();
    expect(isValidVoiceLimit(0)).toBe(true);
    expect(isValidVoiceLimit(99)).toBe(true);
    expect(isValidVoiceLimit(100)).toBe(false);
    expect(isValidVoiceLimit(1.5)).toBe(false);
  });

  it('maps quick presets to their exact channel limits', () => {
    expect(getVoicePresetLimit('duo')).toBe(2);
    expect(getVoicePresetLimit('squad')).toBe(4);
    expect(getVoicePresetLimit('unlimited')).toBe(0);
    expect(getVoicePresetLimit('other')).toBeUndefined();
    expect(isVoiceRegion('us-east')).toBe(true);
    expect(isVoiceRegion('not-a-region')).toBe(false);
  });
});

describe('settings command validation and persistence', () => {
  it('validates partial creator defaults and requires at least one value', () => {
    expect(validateCreatorDefaults('  The {user} room ', null)).toEqual({
      valid: true,
      changes: { default_name: 'The {user} room' }
    });
    expect(validateCreatorDefaults(null, 4)).toEqual({
      valid: true,
      changes: { default_limit: 4 }
    });
    expect(validateCreatorDefaults(' ', null)).toEqual({
      valid: false,
      error: 'invalidName'
    });
    expect(validateCreatorDefaults(null, 100)).toEqual({
      valid: false,
      error: 'invalidLimit'
    });
    expect(validateCreatorDefaults(null, null)).toEqual({
      valid: false,
      error: 'settingsCreatorRequired'
    });
  });

  it('persists guild options and updates creator defaults for the guild', () => {
    const database = new BotDatabase(':memory:');
    database.updateGuildConfiguration('guild-1', {
      default_locale: 'ar',
      allow_rename: false,
      recover_owner_settings: true,
      sync_category_perms: false,
      access_role_id: null
    });
    expect(
      database.raw
        .prepare(
          `SELECT default_locale, allow_rename, recover_owner_settings,
                  sync_category_perms, access_role_id
           FROM guild_settings WHERE guild_id = ?`
        )
        .get('guild-1')
    ).toEqual({
      default_locale: 'ar',
      allow_rename: 0,
      recover_owner_settings: 1,
      sync_category_perms: 0,
      access_role_id: null
    });

    database.raw
      .prepare(
        `INSERT INTO creator_channels
          (channel_id, guild_id, default_name, created_at_utc)
         VALUES (?, ?, ?, ?)`
      )
      .run('creator-1', 'guild-1', '{user} room', '2026-01-01T00:00:00.000Z');
    expect(
      database.updateCreatorDefaults('guild-1', {
        default_name: 'Team room',
        default_limit: 4
      })
    ).toBe(1);
    expect(
      database.raw
        .prepare('SELECT default_name, default_limit FROM creator_channels WHERE channel_id = ?')
        .get('creator-1')
    ).toEqual({ default_name: 'Team room', default_limit: 4 });
    expect(() =>
      database.updateCreatorDefaults('guild-1', { default_limit: 100 })
    ).toThrow('Default voice channel limit must be an integer from 0 to 99.');
    database.close();
  });
});
