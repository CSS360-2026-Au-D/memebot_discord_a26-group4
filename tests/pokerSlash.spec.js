import { expect } from 'chai';
import { promises as fs } from 'fs';
import os from 'os';
import nodePath from 'path';
import { formatTurn, startPokerGame } from '../src/games/poker/pokerSlash.js';
import { updateDB } from '../src/helpers/manDataBase.js';

describe('Poker Turn Display Unit Tests', () => {
  // startPokerGame reads ./dataBase.json relative to the working directory,
  // so run each test in a temp folder to keep the real database untouched
  const originalDir = process.cwd();
  let tempDir;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'memebot-poker-'));
    process.chdir(tempDir);
  });

  afterEach(async () => {
    process.chdir(originalDir);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  // Fake channel that keeps every message the game sends
  const fakeChannel = () => {
    const sent = [];
    return { sent, send: async (text) => { sent.push(text); } };
  };

  const alice = { id: '111', username: 'Alice' };
  const bob = { id: '222', username: 'Bob' };

  it('checks format turn function', () => {
    // Shows the acting player's name and their coins
    expect(formatTurn({ id: '1', name: 'Alice' }, { chips: 85 }))
      .to.equal("🎲 **Alice's turn** · 🪙 85 coins");
    // Singular when they have exactly one coin
    expect(formatTurn({ id: '1', name: 'Bob' }, { chips: 1 }))
      .to.equal("🎲 **Bob's turn** · 🪙 1 coin");
    // Still shown when they have nothing left
    expect(formatTurn({ id: '1', name: 'Carl' }, { chips: 0 }))
      .to.equal("🎲 **Carl's turn** · 🪙 0 coins");
  });

  it('checks each turn shows coins from the database', async () => {
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 100 },
        { user_id: '222', dailyCheckin: false, coins: 50 }
      ]
    });
    const channel = fakeChannel();
    await startPokerGame(channel, [alice, bob]);
    const log = channel.sent.join('\n');

    // First turns: database coins minus the blinds they posted (5 and 10)
    expect(log).to.include("🎲 **Alice's turn** · 🪙 95 coins");
    expect(log).to.include("🎲 **Bob's turn** · 🪙 40 coins");
    // Every player gets a turn line in both betting rounds
    expect(log.match(/Alice's turn/g)).to.have.length(2);
    expect(log.match(/Bob's turn/g)).to.have.length(2);
  });

  it('checks players without coins cannot start a hand', async () => {
    // Bob has 0 coins and Carl is not in the database at all
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 100 },
        { user_id: '222', dailyCheckin: false, coins: 0 }
      ]
    });
    const channel = fakeChannel();
    let error;
    try {
      await startPokerGame(channel, [alice, bob, { id: '333', username: 'Carl' }]);
    } catch (e) {
      error = e;
    }

    expect(error).to.be.instanceOf(Error);
    expect(channel.sent).to.deep.equal([
      'Poker hand cancelled: Bob, Carl need coins to play.'
    ]);
  });
});
