// Every game gets:
//   channel    - the private room channel to play in
//   playerIds  - Discord user IDs of everyone in the room (host first)
//   onFinish() - call when the game ends; it brings the room panel back
//   room       - the room object

import { startBlackjackGame } from '../blackjack/blackjack2.js';
import { startPokerGame } from '../poker/pokerSlash.js';

/**
 * Resolves Discord user/member profiles for room player IDs.
 * Prefers guild member display names when available and falls back to client.users.fetch.
 * @param {import('discord.js').TextBasedChannel} channel
 * @param {string[]} playerIds
 * @returns {Promise<Array<{ id: string, username: string, displayName: string, bot: boolean }>>}
 */
async function resolveRoomUsers(channel, playerIds) {
  return Promise.all(
    playerIds.map(async (id) => {
      const member = await channel.guild?.members?.fetch?.(id).catch(() => null);
      if (member) {
        return {
          id,
          username: member.user?.username ?? member.displayName ?? id,
          displayName: member.displayName ?? member.user?.displayName ?? member.user?.username ?? id,
          bot: member.user?.bot ?? false,
        };
      }
      const user = await channel.client.users.fetch(id);
      return {
        id: user.id ?? id,
        username: user.username ?? id,
        displayName: user.displayName ?? user.username ?? id,
        bot: user.bot ?? false,
      };
    })
  );
}

// Plays one round of blackjack with everyone in the room, then brings the room panel back.
// Errors are caught here and NOT re-thrown so rooms.js does not invoke onFinish() twice.
async function startBlackjack(channel, playerIds, onFinish) {
  try {
    const users = await resolveRoomUsers(channel, playerIds);
    await startBlackjackGame(channel, users);
  } catch (err) {
    console.error('[blackjack]', err);
    await channel.send('Blackjack round cancelled because of an error.').catch(() => {});
  }
  onFinish();
}

// Plays one hand of poker with everyone in the room, then brings the room panel back.
// startPokerGame wants discord.js User objects (it reads .username), so look them up from the IDs.
// Errors are caught here and NOT re-thrown: rooms.js also calls onFinish() in its catch,
// so re-throwing would post the room panel twice.
// `ui` is only passed by tests (a fake that answers instantly); normally it's undefined,
// so startPokerGame uses the real Discord buttons.
async function startPoker(channel, playerIds, onFinish, room, ui) {
  try {
    const users = await Promise.all(playerIds.map(id => channel.client.users.fetch(id)));
    // alone in the room? play against the house bot (the bot's own Discord account)
    if (users.length === 1) users.push(channel.client.user);
    // room.dealer starts at 0 (rooms.js); moving it each hand rotates the blinds around the table
    await startPokerGame(channel, users, room?.dealer ?? 0, ui);
    if (room) room.dealer += 1;
  } catch (err) {
    console.error('[poker]', err); // startPokerGame already posted a message for the table
  }
  onFinish();
}

export const games = {
  blackjack: { label: 'Start Blackjack', start: startBlackjack },
  poker:     { label: 'Start Poker',     start: startPoker },
};