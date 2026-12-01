// Every game gets:
//   channel    - the private room channel to play in
//   playerIds  - Discord user IDs of everyone in the room (host first)
//   onFinish() - call when the game ends; it brings the room panel back
//   room       - the room object
//
// Blackjack is still a placeholder until it's finished.
// To plug one in: import its start function and replace the stub below.

import { startPokerGame } from '../poker/pokerSlash.js';
 
const stub = (name) => async (channel, playerIds, onFinish) => {
  await channel.send(`🚧 **${name}** isn't ready yet. Players: ${playerIds.map(id => `<@${id}>`).join(', ')}`);
  onFinish();
};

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
  blackjack: { label: 'Start Blackjack', start: stub('Blackjack') },
  poker:     { label: 'Start Poker',     start: startPoker },
};