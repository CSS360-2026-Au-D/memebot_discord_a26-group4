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
async function startPoker(channel, playerIds, onFinish) {
  try {
    const users = await Promise.all(playerIds.map(id => channel.client.users.fetch(id)));
    await startPokerGame(channel, users);
  } catch (err) {
    console.error('[poker]', err);
  }
  onFinish();
}
 
export const games = {
  blackjack: { label: 'Start Blackjack', start: stub('Blackjack') },
  poker:     { label: 'Start Poker',     start: startPoker },
};