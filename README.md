# Gracious Badger v2.0

> Gracious Badger is a Discord bot for playing card games with your friends: five-card draw Poker in private rooms, and Blackjack.

Built for CSS 360 by the Gracious Badgers group.

---

## Features

- **Badger Den lobby**: `/badger-den` opens a lobby where you create a private room or join a friend's room with a password.
- **Private rooms**: each room is its own channel that only its players and the bot can see. Rooms close themselves after 30 minutes of inactivity.
- **Poker (five-card draw)**: 2 to 6 players, blinds, two betting rounds and a draw. You see your cards privately and play with buttons. If you're alone in a room, you play against the house bot.
- **Blackjack**: run `/blackjack` (or type `join`) to sit at the table, then `start` to deal. Bet at least 10 coins and type `hit`, `stand` or `split`. Several players can share a table.
- **Coins and daily check-ins**: post in the check-in channel to earn 10 coins at the next daily reset. Poker winnings and losses, plus wins/losses, are saved.

## How to play Poker

1. Run `/badger-den` and click **Create Room**. You'll get a private room channel and a 5-character password.
2. Share the password. Friends click **Join Room** and enter it. (Skip this to play the house bot.)
3. The host clicks **Start Poker** in the room.
4. On your turn, click **Take your turn** to see your cards privately and choose **Fold**, **Check/Call**, **Bet/Raise** or **All in**. You have 60 seconds before the game checks (if free) or folds for you.
5. In the draw, pick up to 3 cards to swap, or keep all 5.
6. Best hand wins the pot. Coins are saved, and the room is ready for the next hand.

Everyone needs coins to play. New players start with 0, so check in first.

## Commands

| Command | What it does |
|---|---|
| `/badger-den` | Opens the Badger Den lobby (create or join a private room) |
| `/blackjack` or `join` | Joins the blackjack table |
| `start` | Deals a blackjack hand for everyone at the table |
| `hit` / `stand` / `split` | Your move on your blackjack turn (typed in chat) |
| `/stats` or `/stats user:@someone` | Shows a player card: coins, wins/losses, win rate and today's check-in |
| `/leaderboard type:Coins` or `type:Win/Loss` | Top 10 players by coins, or by win rate (needs 5+ finished games), plus your own rank in the footer |
| `!checkusers` | Lists players in the database with their coins, W/L and check-in status (server-admin only) |

## Tech Stack

- **Language:** JavaScript (Node.js 18 or newer; the Codespace uses Node 22)
- **Library:** [discord.js](https://discord.js.org/) v14
- **Storage:** `dataBase.json` (local JSON file)
- **Testing:** Mocha + Chai, ESLint in CI
- **Hosting:** Local only

## Getting Started

### 1. Create the Discord application

1. In the [Discord Developer Portal](https://discord.com/developers/applications), click **New Application**.
2. Under **Bot**, click **Reset Token** and copy it. **Never commit this token.**
3. Under **Bot → Privileged Gateway Intents**, turn on **Server Members Intent** and **Message Content Intent**.
4. Under **OAuth2 → URL Generator**, select the `bot` and `applications.commands` scopes and these permissions, then open the URL to invite the bot:
   - View Channels, Send Messages, Read Message History, Embed Links
   - **Manage Channels** (creates and deletes room channels)
   - **Manage Roles** (lets joining players see a room)

   If the bot is already in your server, give its role those permissions under **Server Settings → Roles**.

### 2. Clone and install

```bash
git clone https://github.com/CSS360-2026-Au-D/memebot_discord_a26-group4
cd memebot_discord_a26-group4
npm ci
```

Use `npm ci`, not `npm install`: it installs the exact versions in `package-lock.json`. **Run it again every time you pull**, because an out-of-date `node_modules` causes crashes like `channel.isTextBased is not a function`.

### 3. Configure environment variables

Create a `.env` file in the project root:

```env
TOKEN=your-bot-token
CLIENT_ID=your-application-id
GUILD_ID=your-server-id
CHANNEL_NAME=general
ROOMS_CATEGORY_ID=
```

| Variable | Where to find it |
|---|---|
| `TOKEN` | Developer Portal → Bot → Reset Token |
| `CLIENT_ID` | Developer Portal → General Information → Application ID |
| `GUILD_ID` | In Discord, turn on Developer Mode (Settings → Advanced), then right-click your server → Copy Server ID |
| `CHANNEL_NAME` | Name of the channel used for welcome messages and daily check-ins |
| `ROOMS_CATEGORY_ID` | Optional: a category ID to put room channels in. Leave empty for none |

`.env` is already in `.gitignore`.

### 4. Register the slash commands

```bash
node src/slashCommands.js
```

This registers the commands **only for the server in `GUILD_ID`**. Run it again when you add or rename a command, or to use the bot in a different server.

### 5. Run the bot

```bash
npm start      # build and run
npm run dev    # restart automatically when files in src/ change
```

If everything is set up correctly, the bot appears online and logs `Logged in as <bot name>!`.

> Only run one copy of the bot per token. Two people running it at once causes missing or duplicate replies.

## Development

```bash
npm test       # unit tests (tests/*.spec.js)
npx eslint .   # lint; CI fails on errors
```

Run both before opening a pull request. CI runs `npm ci`, ESLint, the tests and the build.

## Troubleshooting

| Problem | Cause and fix |
|---|---|
| No slash commands in your server | `GUILD_ID` is a different server, or Discord hasn't refreshed. Check `GUILD_ID`, rerun `node src/slashCommands.js`, and press Ctrl/Cmd+R in Discord |
| `TypeError: channel.isTextBased is not a function` | Outdated discord.js in `node_modules`. Run `npm ci` |
| `npm ls discord.js` says `invalid` | Same cause: run `npm ci` |
| "Couldn't create the room: Missing Permissions" (error 50013) | The bot's role needs Manage Channels and Manage Roles |
| "The application did not respond" | The bot isn't running, crashed (check the terminal), or the command has no handler yet (`/poker`) |
| "Poker hand cancelled: … needs coins to play" | Players need coins. Check in, or edit `dataBase.json` while the bot is stopped (it overwrites the file while running) |

## Project Structure

```
src/
  app.js                  creates the Discord client and loads events
  slashCommands.js        registers slash commands for GUILD_ID
    events/                 one file per Discord event handler
    lobby.js              /badger-den lobby panel
    rooms.js              create / join / close rooms, start games
    blackjack2.js         blackjack chat commands (join, start)
    blackjackSlash.js     /blackjack (joins the table)
    statsSlash.js         /stats (player card)
    leaderboardSlash.js   /leaderboard (coins and win/loss rankings)
    messageCreate.js      ! text commands (!checkusers, ...)
    guildMemberAdd.js     welcome message, adds new members to the database
    ready.js              startup: check-ins and daily reset schedule
  games/
    blackjack/
      blackjack2.js       blackjack rules, betting and payouts
    cards/                Card and Deck classes shared by card games
    player.js             Player class used by blackjack
    poker/
      poker.js            poker rules engine (betting, draw, side pots)
      handRank.js         ranks and compares poker hands
      pokerSlash.js       connects the engine to Discord and the database
      pokerUI.js          turn buttons, raise popup, discard menu
    rooms/
      roomDataBase.js     in-memory room list and passwords
      gameRegistry.js     the games a room can start
  helpers/                database, check-ins, daily reset, event loader
tests/                    Mocha unit tests
dataBase.json             player coins, wins/losses, check-ins
```

## Team

| Name | GitHub | Role / Responsibilities |
|---|---|---|
| Harrison | [@Suspicious-Wizard](https://github.com/Suspicious-Wizard) | Poker game and Discord UI |
| Juan | [@corralesj19-oss](https://github.com/corralesj19-oss) | Blackjack, CI and linting |
| Shiv | [@ShivanshBhatt2006](https://github.com/ShivanshBhatt2006) | Database management |
| Kevin | [@kevindacho08-bit](https://github.com/kevindacho08-bit) | Slash commands, Badger Den and rooms |

## Roadmap

- [x] Bot setup and slash commands
- [x] Badger Den lobby and private rooms
- [x] Coins and daily check-ins
- [x] Blackjack
- [x] Poker (five-card draw) in rooms, with a placeholder house bot
- [ ] Start Blackjack from a room