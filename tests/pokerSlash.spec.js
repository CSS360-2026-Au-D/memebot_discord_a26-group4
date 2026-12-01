import { expect } from 'chai';
import { promises as fs } from 'fs';
import os from 'os';
import nodePath from 'path';
import { formatTurn, startPokerGame, botAction, BOT_STACK } from '../src/games/poker/pokerSlash.js';
import { loadDB, updateDB } from '../src/helpers/manDataBase.js';
import { games } from '../src/games/rooms/gameRegistry.js';

// Stands in for the Discord buttons: every human instantly calls (or checks) and keeps their cards.
// Without it startPokerGame would post real buttons and wait 60 seconds for a click.
const autoUI = {
  getAction: async () => ({ type: 'call' }),
  getDiscards: async () => [],
};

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
    await startPokerGame(channel, [alice, bob], 0, autoUI);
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
  it('checks delta saves coins and wins/losses after a hand', async () => {
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 100 },               // old record, no wins/losses yet
        { user_id: '222', dailyCheckin: false, coins: 50, wins: 2, losses: 1 }
      ]
    });
    const result = await startPokerGame(fakeChannel(), [alice, bob], 0, autoUI);
    const db = await loadDB();
    const a = db.users.find(u => u.user_id === '111');
    const b = db.users.find(u => u.user_id === '222');

    // database coins match what the game says each player won or lost
    const net = id => result.players.find(p => p.id === id).net;
    expect(a.coins).to.equal(100 + net('111'));
    expect(b.coins).to.equal(50 + net('222'));
    // poker only moves coins between players, it never creates or destroys them
    expect(a.coins + b.coins).to.equal(150);

    // whoever came out ahead gets a win, the other a loss (ties move no coins, so no record)
    if (net('111') !== 0) {
      const [winner, loser] = net('111') > 0 ? [a, b] : [b, a];
      expect(winner.wins).to.equal(winner === a ? 1 : 3);
      expect(loser.losses).to.equal(loser === a ? 1 : 2);
    }
  });

  it('checks too few or too many players are turned away', async () => {
    for (const users of [[alice], Array.from({ length: 7 }, (_, i) => ({ id: `${i}`, username: `P${i}` }))]) {
      const channel = fakeChannel();
      let error;
      try { await startPokerGame(channel, users); } catch (e) { error = e; }
      expect(error).to.be.instanceOf(RangeError);
      expect(channel.sent).to.deep.equal([`Poker needs 2 to 6 players (this room has ${users.length}).`]);
    }
  });

  it('checks the bot only ever checks or calls', () => {
    expect(botAction({ canCheck: true })).to.deep.equal({ type: 'check' });
    expect(botAction({ canCheck: false })).to.deep.equal({ type: 'call' });
  });

  it('checks a human can play a hand against the bot', async () => {
    // only Alice is in the database; the bot plays with BOT_STACK and is never saved
    await updateDB({ users: [{ user_id: '111', dailyCheckin: false, coins: 100 }] });
    const houseBot = { id: '999', username: 'Badger Bot', bot: true };
    const channel = fakeChannel();
    const result = await startPokerGame(channel, [alice, houseBot], 0, autoUI);
    const log = channel.sent.join('\n');

    // the bot took turns without any UI, starting with BOT_STACK minus its big blind
    expect(log).to.include(`🎲 **Badger Bot's turn** · 🪙 ${BOT_STACK - 10} coins`);
    expect(log).to.match(/Badger Bot (checks|calls)/);

    // Alice's coins changed by her result; the bot never appears in the database
    const db = await loadDB();
    const net = result.players.find(p => p.id === '111').net;
    expect(db.users.find(u => u.user_id === '111').coins).to.equal(100 + net);
    expect(db.users.find(u => u.user_id === '999')).to.equal(undefined);
  });
});

describe('Poker Room Hookup Unit Tests', () => {
  const originalDir = process.cwd();
  let tempDir;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'memebot-poker-room-'));
    process.chdir(tempDir);
  });

  afterEach(async () => {
    process.chdir(originalDir);
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  // Fake room channel: records messages and looks up users by id like channel.client.users.fetch
  const fakeRoomChannel = (names) => {
    const sent = [];
    return {
      sent,
      send: async (text) => { sent.push(text); },
      client: {
        users: { fetch: async (id) => ({ id, username: names[id] }) },
        user: { id: '999', username: 'Badger Bot', bot: true }, // the bot's own account
      },
    };
  };

  it('checks a player alone in the room plays against the bot', async () => {
    await updateDB({ users: [{ user_id: '111', dailyCheckin: false, coins: 100 }] });
    const channel = fakeRoomChannel({ 111: 'Alice' });
    let finished = 0;
    await games.poker.start(channel, ['111'], () => { finished++; }, { dealer: 0 }, autoUI);

    const log = channel.sent.join('\n');
    expect(log).to.include('Badger Bot posts big blind 10'); // the bot took the second seat
    expect(log).to.match(/wins? \d+/);
    expect(finished).to.equal(1);
  });

  it('checks the dealer moves one seat each hand', async () => {
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 100 },
        { user_id: '222', dailyCheckin: false, coins: 100 }
      ]
    });
    const room = { dealer: 0 };

    const first = fakeRoomChannel({ 111: 'Alice', 222: 'Bob' });
    await games.poker.start(first, ['111', '222'], () => {}, room, autoUI);
    expect(first.sent.join('\n')).to.include('Alice posts small blind 5'); // heads-up: dealer posts small blind
    expect(room.dealer).to.equal(1);

    const second = fakeRoomChannel({ 111: 'Alice', 222: 'Bob' });
    await games.poker.start(second, ['111', '222'], () => {}, room, autoUI);
    expect(second.sent.join('\n')).to.include('Bob posts small blind 5');  // button moved to Bob
    expect(room.dealer).to.equal(2);
  });

  it('checks the poker button plays a hand and gives the room back', async () => {
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 100 },
        { user_id: '222', dailyCheckin: false, coins: 100 }
      ]
    });
    const channel = fakeRoomChannel({ 111: 'Alice', 222: 'Bob' });
    let finished = 0;
    await games.poker.start(channel, ['111', '222'], () => { finished++; }, { dealer: 0 }, autoUI);

    const log = channel.sent.join('\n');
    expect(log).to.include('Alice posts small blind 5'); // names came from the user lookup
    expect(log).to.match(/wins? \d+/);                  // the hand reached the payout
    expect(finished).to.equal(1);
  });

  it('checks a failed hand still gives the room back exactly once', async () => {
    await updateDB({ users: [] }); // nobody has coins
    const channel = fakeRoomChannel({ 111: 'Alice', 222: 'Bob' });
    let finished = 0;
    await games.poker.start(channel, ['111', '222'], () => { finished++; }); // must not throw

    expect(channel.sent).to.deep.equal(['Poker hand cancelled: Alice, Bob need coins to play.']);
    expect(finished).to.equal(1);
  });
});