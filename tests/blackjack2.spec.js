import { expect } from 'chai';
import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import os from 'os';
import nodePath from 'path';
import { MessageFlags } from 'discord.js';
import {
  table,
  dealer,
  handleJoin,
  handleMessage,
  promptBets,
  dealInitialCards,
  endGame,
  playPlayerTurns,
  settleAndDisplayResults,
  rigBlackjack,
  clearBlackjackRig,
  getBlackjackRig,
} from '../src/games/blackjack/blackjack2.js';
import { buildBetRows } from '../src/games/blackjack/blackjackUI.js';
import { games } from '../src/games/rooms/gameRegistry.js';
import { Player } from '../src/games/player.js';
import { Card } from '../src/games/cards/Card.js';
import { loadDB, updateDB } from '../src/helpers/manDataBase.js';

const betClick = (authorId, amount, extra = {}) => ({
  authorId,
  customId: `bj:bet:${amount}`,
  ...extra,
});

const customBetClick = (authorId, modalText, extra = {}) => ({
  authorId,
  customId: 'bj:bet:custom',
  modalText,
  ...extra,
});

const turnClick = (authorId, action, extra = {}) => ({
  authorId,
  customId: `bj:turn:${action}`,
  ...extra,
});

function createMockButtonInteraction(entry) {
  const replies = [];
  const modals = [];
  let deferred = false;
  let modalDeferred = false;

  const interaction = {
    id: `int-${Math.random().toString(36).slice(2, 8)}`,
    customId: entry.customId,
    user: { id: entry.authorId, username: entry.authorId, bot: false },
    replies,
    modals,
    get deferred() {
      return deferred;
    },
    get modalDeferred() {
      return modalDeferred;
    },
    deferUpdate: async () => {
      deferred = true;
    },
    reply: async (payload) => {
      replies.push(payload);
      return payload;
    },
    showModal: async (modal) => {
      modals.push(modal);
    },
    awaitModalSubmit: async () => {
      if (entry.modalText === undefined) {
        throw new Error('Modal closed or timed out');
      }
      return {
        customId: `bj:betModal:${interaction.id}`,
        user: interaction.user,
        fields: {
          getTextInputValue: () => String(entry.modalText),
        },
        deferUpdate: async () => {
          modalDeferred = true;
        },
      };
    },
  };

  return interaction;
}

function createMockChannel(responses = [], { names = {}, guildMembers = null } = {}) {
  const sentMessages = [];
  const interactions = [];
  let responseIdx = 0;

  const attachCollector = (msg) => {
    msg.createMessageComponentCollector = () => {
      const collector = new EventEmitter();
      collector.stopped = false;
      collector.stop = (reason = 'user') => {
        if (!collector.stopped) {
          collector.stopped = true;
          collector.emit('end', new Map(), reason);
        }
      };

      const emitNext = () => {
        setImmediate(() => {
          if (collector.stopped) return;
          const next = responses[responseIdx++];
          if (!next) {
            collector.stop('time');
            return;
          }
          const interaction = createMockButtonInteraction(next);
          interactions.push(interaction);
          collector.emit('collect', interaction);
          if (next.continueAfter) {
            setImmediate(emitNext);
          }
        });
      };

      emitNext();
      return collector;
    };
  };

  return {
    sentMessages,
    interactions,
    guild: guildMembers
      ? {
          members: {
            fetch: async (id) => {
              if (!guildMembers[id]) throw new Error('Unknown member');
              return {
                displayName: guildMembers[id],
                user: { id, username: names[id] ?? id, bot: false },
              };
            },
          },
        }
      : undefined,
    client: {
      users: {
        fetch: async (id) => ({ id, username: names[id] ?? id, bot: false }),
      },
      user: { id: 'bot-999', username: 'Badger Bot', bot: true },
    },
    send: async (payload) => {
      const edits = [];
      const history = [payload];
      const msg = {
        payload,
        edits,
        history,
        edit: async (newPayload) => {
          edits.push(newPayload);
          history.push(newPayload);
          msg.payload = newPayload;
          return msg;
        },
      };
      attachCollector(msg);
      sentMessages.push(msg);
      return msg;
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
  return getAllPayloads(channel).map((p) => p.embeds[0].data.description);
}

function getAllPayloads(channel) {
  return channel.sentMessages.flatMap((msg) => msg.history ?? [msg.payload, ...msg.edits]);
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

    const channel = createMockChannel([
      customBetClick('player-1', '20'),
      turnClick('player-1', 'stand'),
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
      turnClick('player-1', 'split'),
      turnClick('player-1', 'stand'),
      turnClick('player-1', 'stand'),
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
    player.bet = 20;
    player.hand = [new Card(10, 'clubs'), new Card(8, 'diamonds')];
    player.score = 18;
    table.players.push(player);
    dealer.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    dealer.score = 17;

    const channel = createMockChannel();
    await endGame(channel);

    expect(table.players).to.have.lengthOf(0);
    expect(dealer.hand).to.have.lengthOf(0);
    expect(dealer.score).to.equal(0);
    expect(channel.sentMessages).to.have.lengthOf(1);
    const payload = channel.sentMessages[0].payload;
    expect(payload).to.have.property('embeds').with.lengthOf(1);
    expect(payload.embeds[0].data.footer?.text).to.include('Game over!');
  });

  it('updates the current turn section as active players progress', async () => {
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
      turnClick('player-1', 'stand'),
      turnClick('player-2', 'stand'),
    ]);

    await playPlayerTurns(channel);

    const turnPrompts = getAllPayloads(channel).filter((p) => p.components?.length === 1);
    expect(turnPrompts).to.have.lengthOf(2);

    const getTurnLines = (payload) => {
      const section = payload.embeds[0].data.description
        .split('\n\n')
        .find((part) => part.startsWith('**Current Turn**'));
      expect(section).to.not.equal(undefined);
      return section.split('\n').slice(1);
    };

    const aliceTurnLines = getTurnLines(turnPrompts[0]);
    expect(aliceTurnLines[0]).to.equal('Alice');
    const aliceTurnBobIdx = aliceTurnLines.indexOf('Bob');
    expect(aliceTurnBobIdx).to.be.greaterThan(1);
    expect(aliceTurnLines[1].trim().length).to.be.greaterThan(0);
    expect(aliceTurnLines).to.have.lengthOf(aliceTurnBobIdx + 1);

    const bobTurnLines = getTurnLines(turnPrompts[1]);
    expect(bobTurnLines.slice(0, 2)).to.deep.equal(['Alice', 'Bob']);
    expect(bobTurnLines.length).to.be.greaterThan(2);
    expect(bobTurnLines[2].trim().length).to.be.greaterThan(0);

    await endGame(channel);
    const finalEmbed = channel.sentMessages[0].payload.embeds[0].data;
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
      customBetClick('player-1', '50'),
      customBetClick('player-1', '20'),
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
      customBetClick('player-1', '5'),
      customBetClick('player-1', 'not-a-number'),
      customBetClick('player-1', '100'),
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
    const channel = createMockChannel([betClick('player-1', 10)]);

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
      turnClick('player-1', 'split'),
      turnClick('player-1', 'stand'),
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

describe('blackjack2 coin, payout, and win/loss updates', () => {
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
      customBetClick('player-1', String(bet)),
      turnClick('player-1', 'split'),
      turnClick('player-1', 'stand'),
      turnClick('player-1', 'stand'),
    ]);

    const player = table.players[0];
    const startingTokens = player.tokens;

    await promptBets(channel);
    expect(player.tokens).to.equal(startingTokens - bet);
    expect((await getDBUser('player-1')).coins).to.equal(startingTokens - bet);

    player.hand = [new Card(8, 'hearts'), new Card(8, 'spades')];
    player.score = 16;
    await playPlayerTurns(channel);
    expect(player.tokens).to.equal(startingTokens - bet * 2);
    expect((await getDBUser('player-1')).coins).to.equal(startingTokens - bet * 2);

    player.splitHands = hands.map((h) => ({
      cards: h.cards,
      score: h.score,
      bet,
    }));
    dealer.hand = dealerCards;
    dealer.score = dealerScore;

    await settleAndDisplayResults(channel);
    await endGame(channel);
    return player;
  }

  it('awards 2x wager and records 1 win on a regular win without touching losses', async () => {
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    const [player] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      betClick('player-1', 25),
      turnClick('player-1', 'stand'),
    ]);

    await dealInitialCards(channel);

    const user = await getDBUser('player-1');
    expect(player.tokens).to.equal(125);
    expect(user.coins).to.equal(125);
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(undefined);
  });

  it('deducts bet and records 1 loss when the player busts or loses to the dealer', async () => {
    expect(rigBlackjack('player-bust').ok).to.equal(true);
    const [playerRound1] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
    ]);
    await dealInitialCards(
      createMockChannel([
        customBetClick('player-1', '20'),
        turnClick('player-1', 'hit'),
      ])
    );

    let user = await getDBUser('player-1');
    expect(playerRound1.tokens).to.equal(80);
    expect(user.coins).to.equal(80);
    expect(user.losses).to.equal(1);
    expect(user.wins).to.equal(undefined);

    expect(rigBlackjack('dealer-draws-on-16').ok).to.equal(true);
    await handleJoin(createMockMessage({ id: 'player-1', username: 'player-1', content: 'join' }));
    const playerRound2 = table.players[0];
    await dealInitialCards(
      createMockChannel([
        customBetClick('player-1', '20'),
        turnClick('player-1', 'stand'),
      ])
    );

    user = await getDBUser('player-1');
    expect(playerRound2.tokens).to.equal(60);
    expect(user.coins).to.equal(60);
    expect(user.losses).to.equal(2);
    expect(user.wins).to.equal(undefined);
  });

  it('deducts bet on prompt, refunds on regular push, and leaves wins and losses unchanged', async () => {
    const [player] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100, wins: 1, losses: 1 },
    ]);
    const channel = createMockChannel([customBetClick('player-1', '30')]);

    await promptBets(channel);
    expect(player.tokens).to.equal(70);
    expect((await getDBUser('player-1')).coins).to.equal(70);

    player.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    player.score = 17;
    dealer.hand = [new Card(10, 'clubs'), new Card(7, 'diamonds')];
    dealer.score = 17;

    await settleAndDisplayResults(channel);
    await endGame(channel);

    const user = await getDBUser('player-1');
    expect(player.tokens).to.equal(100);
    expect(user.coins).to.equal(100);
    expect(user.wins).to.equal(1);
    expect(user.losses).to.equal(1);
  });

  it('awards 2.5x payout and records 1 win on natural 21 without double-counting when another player continues', async () => {
    expect(rigBlackjack('player-natural-21').ok).to.equal(true);
    const [p1, p2] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
      { user_id: 'player-2', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      customBetClick('player-1', '20'),
      customBetClick('player-2', '20'),
      turnClick('player-2', 'stand'),
    ]);

    await dealInitialCards(channel);

    const user1 = await getDBUser('player-1');
    const user2 = await getDBUser('player-2');
    expect(p1.tokens).to.equal(130);
    expect(user1.wins).to.equal(1);
    expect(user1.losses).to.equal(undefined);
    expect(user1.coins).to.equal(130);
    expect(p2.tokens).to.equal(120);
    expect(user2.wins).to.equal(1);
    expect(user2.losses).to.equal(undefined);
    expect(user2.coins).to.equal(120);
  });

  it('deducts bets and records a loss for every player when the dealer hits natural 21 and no player does', async () => {
    expect(rigBlackjack('dealer-natural-21').ok).to.equal(true);
    const [p1, p2] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
      { user_id: 'player-2', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      customBetClick('player-1', '20'),
      customBetClick('player-2', '20'),
    ]);

    await dealInitialCards(channel);

    const user1 = await getDBUser('player-1');
    const user2 = await getDBUser('player-2');
    expect(p1.tokens).to.equal(80);
    expect(user1.coins).to.equal(80);
    expect(user1.losses).to.equal(1);
    expect(user1.wins).to.equal(undefined);
    expect(p2.tokens).to.equal(80);
    expect(user2.coins).to.equal(80);
    expect(user2.losses).to.equal(1);
    expect(user2.wins).to.equal(undefined);
  });

  it('refunds natural-21 push without changing records while deducting and recording losses for other players', async () => {
    expect(rigBlackjack('natural-21-push').ok).to.equal(true);
    const [p1, p2] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
      { user_id: 'player-2', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      betClick('player-1', 25),
      betClick('player-2', 25),
    ]);

    await dealInitialCards(channel);

    const user1 = await getDBUser('player-1');
    const user2 = await getDBUser('player-2');
    expect(p1.tokens).to.equal(100);
    expect(user1.wins).to.equal(undefined);
    expect(user1.losses).to.equal(undefined);
    expect(user1.coins).to.equal(100);
    expect(p2.tokens).to.equal(75);
    expect(user2.wins).to.equal(undefined);
    expect(user2.losses).to.equal(1);
    expect(user2.coins).to.equal(75);
  });

  it('settles both winning split hands and counts them as 2 individual wins', async () => {
    expect(rigBlackjack('split').ok).to.equal(true);
    const [player] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 100 },
    ]);
    const channel = createMockChannel([
      customBetClick('player-1', '20'),
      turnClick('player-1', 'split'),
      turnClick('player-1', 'stand'),
      turnClick('player-1', 'stand'),
    ]);

    await dealInitialCards(channel);

    const user = await getDBUser('player-1');
    expect(player.tokens).to.equal(140);
    expect(user.wins).to.equal(2);
    expect(user.losses).to.equal(undefined);
    expect(user.coins).to.equal(140);
  });

  it('counts both losing split hands (bust and lower score) as 2 individual losses', async () => {
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);

    const player = await runSplitSettlement({
      hands: [
        { cards: [new Card(8, 'hearts'), new Card(6, 'clubs'), new Card(10, 'spades')], score: 24 },
        { cards: [new Card(8, 'spades'), new Card(9, 'diamonds')], score: 17 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(9, 'clubs')],
      dealerScore: 19,
    });

    const user = await getDBUser('player-1');
    expect(player.tokens).to.equal(60);
    expect(user.wins).to.equal(undefined);
    expect(user.losses).to.equal(2);
    expect(user.coins).to.equal(60);
  });

  it('deducts split bet immediately and settles mixed split (1 win, 1 loss) to net 0 with 1 win and 1 loss', async () => {
    await seedAndJoinPlayers([{ user_id: 'player-1', dailyCheckin: false, coins: 100 }]);

    const player = await runSplitSettlement({
      hands: [
        { cards: [new Card(10, 'hearts'), new Card(9, 'spades')], score: 19 },
        { cards: [new Card(10, 'clubs'), new Card(7, 'diamonds')], score: 17 },
      ],
      dealerCards: [new Card(10, 'diamonds'), new Card(8, 'clubs')],
      dealerScore: 18,
    });

    const user = await getDBUser('player-1');
    expect(player.tokens).to.equal(100);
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
    expect(user.coins).to.equal(120);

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
    expect(user.coins).to.equal(100);
  });

  it('settles and counts every hand individually across more than two split hands', async () => {
    const [player] = await seedAndJoinPlayers([
      { user_id: 'player-1', dailyCheckin: false, coins: 60 },
    ]);
    const channel = createMockChannel();
    player.bet = 20;
    player.splitHands = [
      { cards: [new Card(10, 'hearts'), new Card(10, 'spades')], score: 20, bet: 20 },
      { cards: [new Card(10, 'clubs'), new Card(9, 'diamonds')], score: 19, bet: 20 },
      { cards: [new Card(10, 'spades'), new Card(6, 'hearts')], score: 16, bet: 20 },
    ];
    dealer.hand = [new Card(10, 'diamonds'), new Card(8, 'clubs')];
    dealer.score = 18;

    await settleAndDisplayResults(channel);
    await endGame(channel);

    const user = await getDBUser('player-1');
    expect(player.tokens).to.equal(140);
    expect(user.coins).to.equal(140);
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
        customBetClick('player-1', '5'),
        customBetClick('player-1', '5'),
        customBetClick('player-1', '5'),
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
        customBetClick('player-1', '20'),
        turnClick('player-1', 'stand'),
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

describe('blackjack2 button UI and collector behavior', () => {
  useIsolatedBlackjackEnv([
    { user_id: 'player-1', dailyCheckin: false, coins: 100 },
    { user_id: 'player-2', dailyCheckin: false, coins: 100 },
  ]);

  it('builds bet preset buttons disabled above player balance alongside Custom Bet', () => {
    const [row] = buildBetRows({ tokens: 25 }, 10);
    const buttons = row.toJSON().components.map((b) => [b.label, b.custom_id, !!b.disabled]);

    expect(buttons).to.deep.equal([
      ['Bet 10', 'bj:bet:10', false],
      ['Bet 25', 'bj:bet:25', false],
      ['Bet 50', 'bj:bet:50', true],
      ['Bet 100', 'bj:bet:100', true],
      ['Custom Bet', 'bj:bet:custom', false],
    ]);
  });

  it('enables the Split turn button only when the hand is splittable and affordable', async () => {
    const nonPair = new Player('player-1');
    nonPair.bet = 20;
    nonPair.tokens = 100;
    nonPair.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    nonPair.score = 17;

    const unaffordablePair = new Player('player-2');
    unaffordablePair.bet = 20;
    unaffordablePair.tokens = 15;
    unaffordablePair.hand = [new Card(12, 'hearts'), new Card(13, 'spades')];
    unaffordablePair.score = 20;

    const affordablePair = new Player('player-3');
    affordablePair.bet = 20;
    affordablePair.tokens = 20;
    affordablePair.hand = [new Card(8, 'hearts'), new Card(8, 'spades')];
    affordablePair.score = 16;

    table.players.push(nonPair, unaffordablePair, affordablePair);

    const channel = createMockChannel([
      turnClick('player-1', 'stand'),
      turnClick('player-2', 'stand'),
      turnClick('player-3', 'stand'),
    ]);

    await playPlayerTurns(channel);

    const turnButtons = getAllPayloads(channel)
      .filter((p) => p.components?.length === 1)
      .map((p) =>
        p.components[0].toJSON().components.map((b) => [b.label, b.custom_id, !!b.disabled])
      );

    expect(turnButtons).to.have.lengthOf(3);
    expect(turnButtons[0]).to.deep.equal([
      ['Hit', 'bj:turn:hit', false],
      ['Stand', 'bj:turn:stand', false],
      ['Split', 'bj:turn:split', true],
    ]);
    expect(turnButtons[1]).to.deep.equal([
      ['Hit', 'bj:turn:hit', false],
      ['Stand', 'bj:turn:stand', false],
      ['Split', 'bj:turn:split', true],
    ]);
    expect(turnButtons[2]).to.deep.equal([
      ['Hit', 'bj:turn:hit', false],
      ['Stand', 'bj:turn:stand', false],
      ['Split', 'bj:turn:split', false],
    ]);

    await endGame(channel);
  });

  it('attaches bet and turn buttons during prompts and clears components at round end', async () => {
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    const player = new Player('player-1');
    table.players.push(player);

    const channel = createMockChannel([
      betClick('player-1', 25),
      turnClick('player-1', 'stand'),
    ]);

    await dealInitialCards(channel);

    const payloads = getAllPayloads(channel);
    const betPrompt = payloads.find(
      (p) => p.components?.length === 1 && p.components[0].toJSON().components[0].custom_id === 'bj:bet:10'
    );
    const turnPrompt = payloads.find(
      (p) => p.components?.length === 1 && p.components[0].toJSON().components[0].custom_id === 'bj:turn:hit'
    );

    expect(betPrompt).to.not.equal(undefined);
    expect(turnPrompt).to.not.equal(undefined);
    expect(channel.sentMessages[0].payload.components).to.deep.equal([]);
    expect(channel.interactions.every((i) => i.deferred)).to.equal(true);
  });

  it('rejects button clicks from non-active players ephemerally without ending the active turn', async () => {
    const player1 = new Player('player-1');
    player1.displayName = 'Alice';
    player1.bet = 20;
    player1.hand = [new Card(10, 'hearts'), new Card(7, 'spades')];
    player1.score = 17;
    table.players.push(player1);

    const channel = createMockChannel([
      turnClick('player-2', 'hit', { continueAfter: true }),
      turnClick('player-1', 'stand'),
    ]);

    await playPlayerTurns(channel);

    expect(player1.hand).to.have.lengthOf(2);
    expect(channel.interactions[0].replies).to.deep.equal([
      { content: "It's Alice's turn, not yours.", flags: MessageFlags.Ephemeral },
    ]);
    expect(channel.interactions[1].deferred).to.equal(true);

    await endGame(channel);
  });

  it('keeps betting open if the Custom Bet modal is closed and removes player on timeout', async () => {
    const player1 = new Player('player-1');
    const player2 = new Player('player-2');
    table.players.push(player1, player2);

    const channel = createMockChannel([
      { authorId: 'player-1', customId: 'bj:bet:custom', continueAfter: true },
      betClick('player-1', 25),
      // player-2 receives no response -> times out
    ]);

    await promptBets(channel);

    expect(player1.bet).to.equal(25);
    expect(table.players).to.have.lengthOf(1);
    expect(table.players[0]).to.equal(player1);
    expect(getAllEmbedDescriptions(channel).join('\n')).to.include(
      'No bet received from player-2. player-2 was removed from the round.'
    );

    await endGame(channel);
  });

  it('defaults to standing when a player turn times out', async () => {
    const player = new Player('player-1');
    player.displayName = 'Alice';
    player.bet = 20;
    player.hand = [new Card(10, 'hearts'), new Card(6, 'spades')];
    player.score = 16;
    table.players.push(player);

    const channel = createMockChannel([]);
    await playPlayerTurns(channel);

    expect(player.hand).to.have.lengthOf(2);
    expect(getAllEmbedDescriptions(channel).join('\n')).to.include('Alice stands at 16.');

    await endGame(channel);
  });

  it('ignores typed join and start messages while preserving rig blackjack chat commands', async () => {
    const joinMsg = createMockMessage({ id: 'player-1', username: 'Alice', content: 'join' });
    await handleMessage(joinMsg);
    expect(table.players).to.have.lengthOf(0);
    expect(joinMsg.replies).to.have.lengthOf(0);

    const startMsg = createMockMessage({ id: 'player-1', username: 'Alice', content: 'start' });
    startMsg.channel = createMockChannel();
    await handleMessage(startMsg);
    expect(startMsg.channel.sentMessages).to.have.lengthOf(0);

    const rigMsg = createMockMessage({
      id: 'player-1',
      username: 'Alice',
      content: 'rig blackjack dealer-bust',
    });
    await handleMessage(rigMsg);
    expect(getBlackjackRig()?.scenario).to.equal('dealer-bust');
    expect(rigMsg.replies).to.have.lengthOf(1);
    expect(rigMsg.replies[0]).to.include('dealer-bust');
  });
});

describe('blackjack2 Badger Den room integration', () => {
  useIsolatedBlackjackEnv();

  it('plays a solo Blackjack round through Badger Den and restores the room panel via onFinish', async () => {
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    await updateDB({
      users: [{ user_id: '111', dailyCheckin: false, coins: 100 }],
    });

    const channel = createMockChannel(
      [betClick('111', 25), turnClick('111', 'stand')],
      { names: { 111: 'Alice' }, guildMembers: { 111: 'Alice (Host)' } }
    );

    let finished = 0;
    await games.blackjack.start(channel, ['111'], () => {
      finished++;
    });

    expect(finished).to.equal(1);
    expect(table.players).to.have.lengthOf(0);

    const db = await loadDB();
    const alice = db.users.find((u) => u.user_id === '111');
    expect(alice.coins).to.equal(125);
    expect(alice.wins).to.equal(1);
    expect(getAllEmbedDescriptions(channel).join('\n')).to.include('Alice (Host)');
  });

  it('plays a multi-player Blackjack round through Badger Den and settles all members', async () => {
    expect(rigBlackjack('dealer-bust').ok).to.equal(true);
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 100 },
        { user_id: '222', dailyCheckin: false, coins: 100 },
      ],
    });

    const channel = createMockChannel(
      [
        betClick('111', 25),
        betClick('222', 50),
        turnClick('111', 'stand'),
        turnClick('222', 'stand'),
      ],
      { names: { 111: 'Alice', 222: 'Bob' } }
    );

    let finished = 0;
    await games.blackjack.start(channel, ['111', '222'], () => {
      finished++;
    });

    expect(finished).to.equal(1);
    const db = await loadDB();
    expect(db.users.find((u) => u.user_id === '111').coins).to.equal(125);
    expect(db.users.find((u) => u.user_id === '222').coins).to.equal(150);
  });

  it('excludes room members without enough coins and returns the room cleanly if none qualify', async () => {
    await updateDB({
      users: [
        { user_id: '111', dailyCheckin: false, coins: 5 },
        { user_id: '222', dailyCheckin: false, coins: 0 },
      ],
    });

    const channel = createMockChannel([], { names: { 111: 'Alice', 222: 'Bob' } });
    let finished = 0;
    await games.blackjack.start(channel, ['111', '222'], () => {
      finished++;
    });

    expect(finished).to.equal(1);
    expect(table.players).to.have.lengthOf(0);
    const descriptions = getAllEmbedDescriptions(channel).join('\n');
    expect(descriptions).to.include('Alice cannot join the table');
    expect(descriptions).to.include('Bob cannot join the table');
  });

  it('catches errors and calls onFinish once without throwing', async () => {
    const channel = {
      send: async () => {},
      client: {
        users: {
          fetch: async () => {
            throw new Error('Discord API failure');
          },
        },
      },
    };

    let finished = 0;
    await games.blackjack.start(channel, ['111'], () => {
      finished++;
    });

    expect(finished).to.equal(1);
  });
});
