# Global Temp Voice Bot

A self-hosted Discord temporary voice bot. Temporary rooms are created when members
join a configured creator channel and deleted immediately after the last member leaves.

## Setup

1. Copy `.env.example` to `.env` and set `DISCORD_TOKEN` and `DISCORD_CLIENT_ID`.
2. Install dependencies and compile:

   ```sh
   npm install
   npm run build
   ```

3. Register `/setup` and start the bot:

   ```sh
   npm run deploy:commands
   npm start
   ```

4. In Discord, run `/setup` as a member with **Manage Server** permission. The bot
   needs permission to manage channels and channel overwrites, move members, and
   send/read messages and embeds. The command creates a category, a join-to-create
   voice channel, and a read-only control panel. Voice-channel text panels are
   enabled by default; the panel's **Chat** control toggles the control panel
   only in that temporary channel.
5. Add more join-to-create channels with `/creator add`; set an optional channel
   name, default room limit, and category. Without a category, the command reuses
   the configured creator category or creates one. Configure a text activity-log
   channel with `/settings guild log_channel` and clear it with
   `/settings guild clear_log_channel`.

The SQLite database defaults to `./data/bot.sqlite`; set `DATABASE_PATH` in `.env`
to use another location. For development, run `npm run dev`; run `npm test` for
the unit suite.