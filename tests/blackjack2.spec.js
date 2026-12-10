import { expect } from 'chai';
import { promises as fs } from 'fs';
import os from 'os';
import nodePath from 'path';
import {
  table,
  dealer,
  handleJoin,
  promptBets,
  dealInitialCards,
  endGame,
  playPlayerTurns,
  settleAndDisplayResults,
  rigBlackjack,
  clearBlackjackRig,
} from '../src/games/blackjack/blackjack2.js';
import { Player } from '../src/games/player.js';
import { Card } from '../src/games/cards/Card.js';
import { loadDB, updateDB } from '../src/helpers/manDataBase.js';

function createMockChannel(responses = []) {
  const sentMessages = [];
  let responseIdx = 0;

  return {
    sentMessages,
    send: async (payload) => {
      const edits = [];
      const msg = {
        payload,
        edits,
        edit: async (newPayload) => {
          edits.push(newPayload);
          msg.payload = newPayload;
          return msg;
        },
      };
      sentMessages.push(msg);
      return msg;
    },
    awaitMessages: async () => {
      const next = responses[responseIdx++];
      const collection = new Map();
      if (next) {
        collection.set('msg-1', {
          author: { id: next.authorId, username: next.authorId, bot: false },
          content: next.content,
        });
      }
      collection.first = () => collection.get('msg-1');
      return collection;
    },
  };
}

function createMockMessage({ id = 'player-1', username = 'PlayerOne', content = 'join' } = {}) {
  const replies = [];
  return {
    author: { id, username, bot: false },
    content,
    replies,
    reply: async (text) => {
      replies.push(text);
      return text;
    },
  };
}

function getAllEmbedDescriptions(channel) {
  return channel.sentMessages.flatMap((msg) => [
    msg.payload.embeds[0].data.description,
    ...msg.edits.map((e) => e.embeds[0].data.description),
  ]);
}

function useIsolatedBlackjackEnv(defaultUsers = []) {
  const originalDir = process.cwd();
  let tempDir;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(nodePath.join(os.tmpdir(), 'memebot-bj2-'));
    process.chdir(tempDir);
    if (defaultUsers.length > 0) {
      await updateDB({ users: defaultUsers });
    }
    clearBlackjackRig();
    table.players = [];
    dealer.hand = [];
    dealer.score = 0;
  });

  afterEach(async () => {
    clearBlackjackRig();
    table.players = [];
    dealer.hand = [];
    dealer.score = 0;
    process.chdir(originalDir);
    await fs.rm(tempDir, { recursive: true, force: true });
  });
}

describe('blackjack2 embed events', () => {
  useIsolatedBlackjackEnv([
    { user_id: 'player-1', dailyCheckin: false, coins: 100 },
    { user_id: 'player-2', dailyCheckin: false, coins: 100 },
  ]);

  it('sends an embed when dealing to an empty table', async () => {
    const channel = createMockChannel();
    await dealInitialCards(channel);

    expect(channel.sentMessages).to.have.lengthOf(1);
    const payload = channel.sentMessages[0].payload;
    expect(payload).to.have.property('embeds').with.lengthOf(1);
    expect(payload.embeds[0].data.description).to.include('No players at the table');
  });

  it('displays round events in a single updated embed instead of sequential text', async () => {
    const player = new Player('player-1');
    table.players.push(player);

    // Provide a bet ("20") and then "stand" for every possible prompt
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    // Only one message should have been sent to the channel (the game embed)
    expect(channel.sentMessages).to.have.lengthOf(1);

    const gameMsg = channel.sentMessages[0];
    expect(gameMsg.payload).to.have.property('embeds').with.lengthOf(1);
    expect(gameMsg.edits.length).to.be.greaterThan(0);

    // Every edit must also be an embed payload
    for (const editPayload of gameMsg.edits) {
      expect(editPayload).to.have.property('embeds').with.lengthOf(1);
    }

    const finalEmbed = gameMsg.payload.embeds[0].data;
    expect(finalEmbed.footer?.text).to.include('Game over!');
    expect(finalEmbed.fields.length).to.be.greaterThan(0);
    expect(finalEmbed.description).to.include('**Events**\n');
    expect(finalEmbed.description).to.include('**Scores**');

    const eventsSection = finalEmbed.description.split('**Scores**')[0].trim();
    const actionLines = eventsSection
      .replace('**Events**\n', '')
      .split('\n');
    expect(actionLines.length).to.be.greaterThan(1);
    for (const line of actionLines) {
      expect(line.startsWith('- ')).to.equal(true);
    }
  });

  it('sets the additional bet for split hands to match the original bet', async () => {
    const player = new Player('player-1');
    player.bet = 25;
    player.hand = [new Card(8, 'hearts'), new Card(8, 'spades')];
    player.score = 16;
    table.players.push(player);

    const channel = createMockChannel([
      { authorId: 'player-1', content: 'split' },
      { authorId: 'player-1', content: 'stand' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await playPlayerTurns(channel);

    expect(player.splitHands).to.have.lengthOf(2);
    expect(player.splitHands[0].bet).to.equal(25);
    expect(player.splitHands[1].bet).to.equal(25);

    const lastEmbed = channel.sentMessages[0].payload.embeds[0].data;
    const handFields = lastEmbed.fields.filter((f) => f.name.includes('player-1'));
    expect(handFields).to.have.lengthOf(2);
    expect(handFields[0].value).to.include('Bet: 25');
    expect(handFields[1].value).to.include('Bet: 25');

    await endGame(channel);
  });

  it('clears table and dealer after endGame', async () => {
    const player = new Player('player-1');
    table.players.push(player);
    const channel = createMockChannel();

    await endGame(channel);
    expect(table.players).to.have.lengthOf(0);
    expect(dealer.hand).to.have.lengthOf(0);
    expect(channel.sentMessages).to.have.lengthOf(1);
    expect(channel.sentMessages[0].payload).to.have.property('embeds').with.lengthOf(1);
  });

  it('displays the current turn section with a green dot underneath the active player', async () => {
    const player1 = new Player('player-1');
    player1.displayName = 'Alice';
    player1.bet = 20;
    player1.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    player1.score = 17;

    const player2 = new Player('player-2');
    player2.displayName = 'Bob';
    player2.bet = 20;
    player2.hand = [new Card(9, 'clubs'), new Card(8, 'diamonds')];
    player2.score = 17;

    table.players.push(player1, player2);

    const channel = createMockChannel([
      { authorId: 'player-1', content: 'stand' },
      { authorId: 'player-2', content: 'stand' },
    ]);

    await playPlayerTurns(channel);

    const gameMsg = channel.sentMessages[0];
    const allEmbeds = [
      gameMsg.payload.embeds[0].data,
      ...gameMsg.edits.map((e) => e.embeds[0].data),
    ];

    const aliceTurnEmbed = allEmbeds.find((e) =>
      e.description.includes('**Current Turn**\nAlice\n\u2003🟢\nBob')
    );
    const bobTurnEmbed = allEmbeds.find((e) =>
      e.description.includes('**Current Turn**\nAlice\nBob\n\u2003🟢')
    );

    expect(aliceTurnEmbed).to.not.equal(undefined);
    expect(bobTurnEmbed).to.not.equal(undefined);

    await endGame(channel);
    const finalEmbed = gameMsg.payload.embeds[0].data;
    expect(finalEmbed.description).to.not.include('**Current Turn**');
  });
});

describe('blackjack2 hard credit checks', () => {
  useIsolatedBlackjackEnv();

  it('rejects join when the user is missing from the database (0 coins)', async () => {
    await updateDB({ users: [] });
    const msg = createMockMessage({ id: 'broke-user', username: 'BrokeUser', content: 'join' });

    const joined = await handleJoin(msg);

    expect(joined).to.equal(false);
    expect(table.players).to.have.lengthOf(0);
    expect(msg.replies).to.have.lengthOf(1);
    expect(msg.replies[0]).to.include('below the minimum bet');
  });

  it('rejects join when the user has fewer coins than MIN_BET', async () => {
    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 9 }],
    });
    const msg = createMockMessage({ id: 'player-1', username: 'PlayerOne', content: 'join' });

    const joined = await handleJoin(msg);

    expect(joined).to.equal(false);
    expect(table.players).to.have.lengthOf(0);
    expect(msg.replies[0]).to.include('9 credits');
    expect(msg.replies[0]).to.include('minimum bet of 10');
  });

  it('allows join when the user has at least MIN_BET coins', async () => {
    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 10 }],
    });
    const msg = createMockMessage({ id: 'player-1', username: 'PlayerOne', content: 'join' });

    const joined = await handleJoin(msg);

    expect(joined).to.equal(true);
    expect(table.players).to.have.lengthOf(1);
    expect(table.players[0].tokens).to.equal(10);
    expect(msg.replies[0]).to.equal('PlayerOne joined the table.');
  });

  it('rejects bets exceeding player coins and accepts a valid subsequent bet', async () => {
    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 25 }],
    });
    const player = new Player('player-1');
    table.players.push(player);

    const channel = createMockChannel([
      { authorId: 'player-1', content: '50' },
      { authorId: 'player-1', content: '20' },
    ]);

    await promptBets(channel);

    expect(player.bet).to.equal(20);
    expect(player.tokens).to.equal(5);
    const db = await loadDB();
    expect(db.users.find((u) => u.user_id === 'player-1').coins).to.equal(5);

    const descriptions = getAllEmbedDescriptions(channel).join('\n');
    expect(descriptions).to.include('50 credits exceeds your balance of 25 credits');
    expect(descriptions).to.include('placed a bet of 20 credits');

    await endGame(channel);
  });

  it('rejects invalid, sub-minimum, and over-balance bets and removes the player without charging coins', async () => {
    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 50 }],
    });
    const player = new Player('player-1');
    table.players.push(player);

    const channel = createMockChannel([
      { authorId: 'player-1', content: '5' },
      { authorId: 'player-1', content: 'not-a-number' },
      { authorId: 'player-1', content: '100' },
    ]);

    await dealInitialCards(channel);

    expect(table.players).to.have.lengthOf(0);
    expect(player.bet).to.equal(0);
    expect(player.hand).to.have.lengthOf(0);
    expect(dealer.hand).to.have.lengthOf(0);

    const db = await loadDB();
    expect(db.users.find((u) => u.user_id === 'player-1').coins).to.equal(50);

    const descriptions = getAllEmbedDescriptions(channel).join('\n');
    expect(descriptions).to.include('bet must be a whole number of at least 10 credits');
    expect(descriptions).to.include('100 credits exceeds your balance of 50 credits');
    expect(descriptions).to.include('failed to place a valid bet and was removed from the round');
  });

  it('removes a player whose DB balance dropped below MIN_BET before betting starts', async () => {
    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 50 }],
    });
    await handleJoin(createMockMessage({ id: 'player-1', username: 'PlayerOne', content: 'join' }));
    expect(table.players).to.have.lengthOf(1);

    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 5 }],
    });
    const channel = createMockChannel([{ authorId: 'player-1', content: '10' }]);

    await dealInitialCards(channel);

    expect(table.players).to.have.lengthOf(0);
    expect(dealer.hand).to.have.lengthOf(0);
    const db = await loadDB();
    expect(db.users.find((u) => u.user_id === 'player-1').coins).to.equal(5);
    const descriptions = getAllEmbedDescriptions(channel).join('\n');
    expect(descriptions).to.include('does not have enough credits (5) for the minimum bet of 10');
  });

  it('rejects split when the player lacks enough remaining coins to match the bet', async () => {
    await updateDB({
      users: [{ user_id: 'player-1', dailyCheckin: false, coins: 15 }],
    });
    const player = new Player('player-1');
    player.bet = 20;
    player.hand = [new Card(8, 'hearts'), new Card(8, 'spades')];
    player.score = 16;
    table.players.push(player);

    const channel = createMockChannel([
      { authorId: 'player-1', content: 'split' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await playPlayerTurns(channel);

    expect(player.splitHands).to.have.lengthOf(1);
    expect(player.tokens).to.equal(15);
    const db = await loadDB();
    expect(db.users.find((u) => u.user_id === 'player-1').coins).to.equal(15);
    const descriptions = getAllEmbedDescriptions(channel).join('\n');
    expect(descriptions).to.include('does not have enough credits to split');

    await endGame(channel);
  });
});

describe('blackjack2 coin update behavior', () => {
  useIsolatedBlackjackEnv();

  async function setupAndJoin(userId, coins) {
    await updateDB({
      users: [{ user_id: userId, dailyCheckin: false, coins }],
    });
    const joined = await handleJoin(
      createMockMessage({ id: userId, username: userId, content: 'join' })
    );
    expect(joined).to.equal(true);
    return table.players[table.players.length - 1];
  }

  async function getDBCoins(userId) {
    const db = await loadDB();
    return db.users.find((u) => u.user_id === userId).coins;
  }

  it('deducts the placed bet from both player tokens and database immediately', async () => {
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([{ authorId: 'player-1', content: '30' }]);

    await promptBets(channel);

    expect(player.bet).to.equal(30);
    expect(player.tokens).to.equal(70);
    expect(await getDBCoins('player-1')).to.equal(70);

    await endGame(channel);
  });

  it('deducts bet on loss when dealer hits natural 21', async () => {
    expect(rigBlackjack('dealer-natural-21').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([{ authorId: 'player-1', content: '25' }]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(75);
    expect(await getDBCoins('player-1')).to.equal(75);
  });

  it('deducts bet on loss when player busts', async () => {
    expect(rigBlackjack('player-bust').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '30' },
      { authorId: 'player-1', content: 'hit' },
    ]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(70);
    expect(await getDBCoins('player-1')).to.equal(70);
  });

  it('deducts bet on loss when dealer beats player score', async () => {
    expect(rigBlackjack('dealer-draws-on-16').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(80);
    expect(await getDBCoins('player-1')).to.equal(80);
  });

  it('awards net +bet (2x return of wager) on a regular win', async () => {
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '25' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(125);
    expect(await getDBCoins('player-1')).to.equal(125);
  });

  it('awards net +1.5x bet (2.5x return of wager) on a player natural 21', async () => {
    expect(rigBlackjack('player-natural-21').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([{ authorId: 'player-1', content: '20' }]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(130);
    expect(await getDBCoins('player-1')).to.equal(130);
  });

  it('refunds the bet on a natural 21 push', async () => {
    expect(rigBlackjack('natural-21-push').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([{ authorId: 'player-1', content: '40' }]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(100);
    expect(await getDBCoins('player-1')).to.equal(100);
  });

  it('refunds the bet on a regular push during settlement', async () => {
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([{ authorId: 'player-1', content: '30' }]);

    await promptBets(channel);
    expect(await getDBCoins('player-1')).to.equal(70);

    player.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    player.score = 17;
    dealer.hand = [new Card(10, 'clubs'), new Card(7, 'diamonds')];
    dealer.score = 17;

    await settleAndDisplayResults(channel);

    expect(player.tokens).to.equal(100);
    expect(await getDBCoins('player-1')).to.equal(100);

    await endGame(channel);
  });

  it('deducts the split bet and settles winning split hands accurately', async () => {
    expect(rigBlackjack('split').ok).to.equal(true);
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-1', content: 'split' },
      { authorId: 'player-1', content: 'stand' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    expect(player.tokens).to.equal(140);
    expect(await getDBCoins('player-1')).to.equal(140);
  });

  it('settles mixed split hand outcomes (one win, one loss) to net 0', async () => {
    const player = await setupAndJoin('player-1', 100);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-1', content: 'split' },
      { authorId: 'player-1', content: 'stand' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await promptBets(channel);
    expect(await getDBCoins('player-1')).to.equal(80);

    player.hand = [new Card(8, 'hearts'), new Card(8, 'spades')];
    player.score = 16;
    await playPlayerTurns(channel);
    expect(await getDBCoins('player-1')).to.equal(60);

    // Override split hand scores so Hand 1 beats dealer (19 > 18) and Hand 2 loses (17 < 18)
    player.splitHands[0].cards = [new Card(10, 'hearts'), new Card(9, 'spades')];
    player.splitHands[0].score = 19;
    player.splitHands[1].cards = [new Card(10, 'clubs'), new Card(7, 'diamonds')];
    player.splitHands[1].score = 17;
    dealer.hand = [new Card(10, 'diamonds'), new Card(8, 'clubs')];
    dealer.score = 18;

    await settleAndDisplayResults(channel);

    expect(player.tokens).to.equal(100);
    expect(await getDBCoins('player-1')).to.equal(100);

    await endGame(channel);
  });
});

describe('blackjack2 win and loss database updates', () => {
  useIsolatedBlackjackEnv();

  async function seedAndJoinPlayers(userConfigs, topLevelExtra = {}) {
    await updateDB({ users: userConfigs, ...topLevelExtra });
    const joinedPlayers = [];
    for (const cfg of userConfigs) {
      const joined = await handleJoin(
        createMockMessage({ id: cfg.user_id, username: cfg.user_id, content: 'join' })
      );
      expect(joined).to.equal(true);
      joinedPlayers.push(table.players[table.players.length - 1]);
    }
    return joinedPlayers;
  }

  async function getDBUser(userId) {
    const db = await loadDB();
    return db.users.find((u) => u.user_id === userId);
  }

  async function runSplitSettlement({ hands, dealerCards, dealerScore, bet = 20 }) {
    const channel = createMockChannel([
      { authorId: 'player-1', content: String(bet) },
      { authorId: 'player-1', content: 'split' },
      { authorId: 'player-1', content: 'stand' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await promptBets(channel);
    const player = table.players[0];
    player.hand = [new Card(8, 'hearts'), new Card(8, 'spades')];
    player.score = 16;
    await playPlayerTurns(channel);

    player.splitHands = hands.map((h) => ({
      cards: h.cards,
      score: h.score,
      bet,
    }));
    dealer.hand = dealerCards;
    dealer.score = dealerScore;

    await settleAndDisplayResults(channel);
    await endGame(channel);
  }

  it('records 1 win on a regular win and leaves losses untouched', async () => {
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '25' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    const user = await getDBUser('player-1');
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(undefined);
  });

  it('records 1 loss when the player busts or loses to the dealer', async () => {
    expect(rigBlackjack('player-bust').ok).to.equal(true);
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);
    await dealInitialCards(
      createMockChannel([
        { authorId: 'player-1', content: '20' },
        { authorId: 'player-1', content: 'hit' },
      ])
    );

    let user = await getDBUser('player-1');
    expect(user.losses).to.equal(1);
    expect(user.wins).to.equal(undefined);

    expect(rigBlackjack('dealer-draws-on-16').ok).to.equal(true);
    await handleJoin(createMockMessage({ id: 'player-1', username: 'player-1', content: 'join' }));
    await dealInitialCards(
      createMockChannel([
        { authorId: 'player-1', content: '20' },
        { authorId: 'player-1', content: 'stand' },
      ])
    );

    user = await getDBUser('player-1');
    expect(user.losses).to.equal(2);
    expect(user.wins).to.equal(undefined);
  });

  it('leaves wins and losses unchanged on a regular push', async () => {
    await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100, wins: 1, losses: 1 },
    ]);
    const channel = createMockChannel([{ authorId: 'player-1', content: '30' }]);

    await promptBets(channel);
    const player = table.players[0];
    player.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    player.score = 17;
    dealer.hand = [new Card(10, 'clubs'), new Card(7, 'diamonds')];
    dealer.score = 17;

    await settleAndDisplayResults(channel);
    await endGame(channel);

    const user = await getDBUser('player-1');
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(1);
  });

  it('records 1 win on natural 21 without double-counting when another player continues', async () => {
    expect(rigBlackjack('player-natural-21').ok).to.equal(true);
    await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
      { user_id: 'player-2', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-2', content: '20' },
      { authorId: 'player-2', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    const user1 = await getDBUser('player-1');
    const user2 = await getDBUser('player-2');
    expect(user1.wins).to.equal(1);
    expect(user1.losses).to.equal(undefined);
    expect(user1.coins).to.equal(130);
    expect(user2.wins).to.equal(1);
    expect(user2.losses).to.equal(undefined);
    expect(user2.coins).to.equal(120);
  });

  it('records a loss for every player when the dealer hits natural 21 and no player does', async () => {
    expect(rigBlackjack('dealer-natural-21').ok).to.equal(true);
    await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
      { user_id: 'player-2', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-2', content: '20' },
    ]);

    await dealInitialCards(channel);

    const user1 = await getDBUser('player-1');
    const user2 = await getDBUser('player-2');
    expect(user1.losses).to.equal(1);
    expect(user1.wins).to.equal(undefined);
    expect(user2.losses).to.equal(1);
    expect(user2.wins).to.equal(undefined);
  });

  it('does not change natural-21 push records while recording losses for other players', async () => {
    expect(rigBlackjack('natural-21-push').ok).to.equal(true);
    await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
      { user_id: 'player-2', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '25' },
      { authorId: 'player-2', content: '25' },
    ]);

    await dealInitialCards(channel);

    const user1 = await getDBUser('player-1');
    const user2 = await getDBUser('player-2');
    expect(user1.wins).to.equal(undefined);
    expect(user1.losses).to.equal(undefined);
    expect(user1.coins).to.equal(100);
    expect(user2.wins).to.equal(undefined);
    expect(user2.losses).to.equal(1);
    expect(user2.coins).to.equal(75);
  });

  it('counts both winning split hands as 2 individual wins', async () => {
    expect(rigBlackjack('split').ok).to.equal(true);
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);
    const channel = createMockChannel([
      { authorId: 'player-1', content: '20' },
      { authorId: 'player-1', content: 'split' },
      { authorId: 'player-1', content: 'stand' },
      { authorId: 'player-1', content: 'stand' },
    ]);

    await dealInitialCards(channel);

    const user = await getDBUser('player-1');
    expect(user.wins).to.equal(2);
    expect(user.losses).to.equal(undefined);
    expect(user.coins).to.equal(140);
  });

  it('counts both losing split hands (bust and lower score) as 2 individual losses', async () => {
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);

    await runSplitSettlement({
      hands: [
        { cards: [new Card(8, 'hearts'), new Card(6, 'clubs'), new Card(10, 'spades')], score: 24 },
        { cards: [new Card(8, 'spades'), new Card(9, 'diamonds')], score: 17 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(9, 'clubs')],
      dealerScore: 19,
    });

    const user = await getDBUser('player-1');
    expect(user.wins).to.equal(undefined);
    expect(user.losses).to.equal(2);
    expect(user.coins).to.equal(60);
  });

  it('counts a mixed split (1 win, 1 loss) as 1 win and 1 loss', async () => {
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);

    await runSplitSettlement({
      hands: [
        { cards: [new Card(10, 'hearts'), new Card(9, 'spades')], score: 19 },
        { cards: [new Card(10, 'clubs'), new Card(7, 'diamonds')], score: 17 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(8, 'clubs')],
      dealerScore: 18,
    });

    const user = await getDBUser('player-1');
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(1);
    expect(user.coins).to.equal(100);
  });

  it('counts only non-push hands on split outcomes involving a push', async () => {
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);

    await runSplitSettlement({
      hands: [
        { cards: [new Card(10, 'hearts'), new Card(10, 'spades')], score: 20 },
        { cards: [new Card(10, 'clubs'), new Card(8, 'diamonds')], score: 18 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(8, 'clubs')],
      dealerScore: 18,
    });

    let user = await getDBUser('player-1');
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(undefined);

    await handleJoin(createMockMessage({ id: 'player-1', username: 'player-1', content: 'join' }));
    await runSplitSettlement({
      hands: [
        { cards: [new Card(10, 'hearts'), new Card(8, 'spades')], score: 18 },
        { cards: [new Card(10, 'clubs'), new Card(7, 'diamonds')], score: 17 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(8, 'clubs')],
      dealerScore: 18,
    });

    user = await getDBUser('player-1');
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(1);
  });

  it('counts every hand individually across more than two split hands', async () => {
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 120 }]);

    await runSplitSettlement({
      hands: [
        { cards: [new Card(10, 'hearts'), new Card(10, 'spades')], score: 20 },
        { cards: [new Card(10, 'clubs'), new Card(9, 'diamonds')], score: 19 },
        { cards: [new Card(10, 'spades'), new Card(6, 'hearts')], score: 16 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(8, 'clubs')],
      dealerScore: 18,
    });

    const user = await getDBUser('player-1');
    expect(user.wins).to.equal(2);
    expect(user.losses).to.equal(1);
  });

  it('preserves existing database fields and skips recording when removed before dealing', async () => {
    await seedAndJoinPlayers(
      [{ user_id: 'player-1', dailyCheckin: true, coins: 100, wins: 3, losses: 2 }],
      {
        last_reset: '2026-12-01T08:00:00.000Z',
        last_online: '2026-12-01T22:24:58.340Z',
      }
    );

    // Invalid bets remove the player before cards are dealt and must not alter wins/losses
    await dealInitialCards(
      createMockChannel([
        { authorId: 'player-1', content: '5' },
        { authorId: 'player-1', content: '5' },
        { authorId: 'player-1', content: '5' },
      ])
    );

    let db = await loadDB();
    let user = db.users.find((u) => u.user_id === 'player-1');
    expect(user.wins).to.equal(3);
    expect(user.losses).to.equal(2);

    // Next round accumulates on top of existing counts and preserves metadata
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    await handleJoin(createMockMessage({ id: 'player-1', username: 'player-1', content: 'join' }));
    await dealInitialCards(
      createMockChannel([
        { authorId: 'player-1', content: '20' },
        { authorId: 'player-1', content: 'stand' },
      ])
    );

    db = await loadDB();
    user = db.users.find((u) => u.user_id === 'player-1');
    expect(user).to.deep.equal({
      user_id: 'player-1',
      dailyCheckin: true,
      coins: 120,
      wins: 4,
      losses: 2,
    });
    expect(db.last_reset).to.equal('2026-12-01T08:00:00.000Z');
    expect(db.last_online).to.equal('2026-12-01T22:24:58.340Z');
  });
});
