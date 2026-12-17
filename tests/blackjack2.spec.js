import { expect } from 'chai';
import {
  table,
  dealer,
  dealInitialCards,
  endGame,
  playPlayerTurns,
  settleAndDisplayResults,
  checkNatural21,
} from '../src/games/blackjack/blackjack2.js';
import { loadDB } from '../src/helpers/manDataBase.js';
import { Player } from '../src/games/player.js';
import { Card } from '../src/games/cards/Card.js';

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

describe('blackjack2 embed events', () => {
  beforeEach(() => {
    table.players = [];
    dealer.hand = [];
    dealer.score = 0;
  });

  afterEach(async () => {
    table.players = [];
    dealer.hand = [];
    dealer.score = 0;
  });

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

describe('blackjack2 saves wins and losses for /stats', () => {
  const seat = (id, score, splitScores) => {
    const player = new Player(id);
    player.bet = 10;
    player.score = score;
    if (splitScores) player.splitHands = splitScores.map((s) => ({ cards: [], score: s, bet: 10 }));
    table.players.push(player);
  };
  const record = async (id) => (await loadDB()).users.find((u) => u.user_id === id);

  beforeEach(() => {
    table.players = [];
    dealer.hand = [];
    dealer.score = 0;
  });

  afterEach(() => {
    table.players = [];
    dealer.hand = [];
    dealer.score = 0;
  });

  it('counts a win, a loss and a bust, and skips a push', async () => {
    dealer.score = 18;
    seat('winner', 20);
    seat('loser', 17);
    seat('buster', 23);
    seat('pusher', 18);

    await settleAndDisplayResults(createMockChannel());

    expect(await record('winner')).to.include({ wins: 1, losses: 0 });
    expect(await record('loser')).to.include({ wins: 0, losses: 1 });
    expect(await record('buster')).to.include({ wins: 0, losses: 1 });
    expect(await record('pusher')).to.equal(undefined);
  });

  it('counts a split round as one game', async () => {
    dealer.score = 18;
    seat('split-win', 0, [20, 15]);
    seat('split-loss', 0, [15, 25]);

    await settleAndDisplayResults(createMockChannel());

    expect(await record('split-win')).to.include({ wins: 1, losses: 0 });
    expect(await record('split-loss')).to.include({ wins: 0, losses: 1 });
  });

  it('counts a natural 21 as a win', async () => {
    dealer.hand = [new Card(9, 'hearts'), new Card(7, 'spades')];
    dealer.score = 16;
    const player = new Player('natural');
    player.bet = 10;
    player.hand = [new Card(1, 'hearts'), new Card(13, 'spades')];
    player.score = 21;
    table.players.push(player);

    await checkNatural21(createMockChannel());

    expect(await record('natural')).to.include({ wins: 1, losses: 0 });
  });

  it('counts a loss for players beaten by a dealer natural 21', async () => {
    dealer.hand = [new Card(1, 'hearts'), new Card(13, 'spades')];
    dealer.score = 21;
    const player = new Player('beaten');
    player.bet = 10;
    player.hand = [new Card(9, 'hearts'), new Card(7, 'spades')];
    player.score = 16;
    table.players.push(player);

    await checkNatural21(createMockChannel());

    expect(await record('beaten')).to.include({ wins: 0, losses: 1 });
  });
});
