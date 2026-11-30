/* global describe, beforeEach, afterEach, it */
import { expect } from 'chai';
import {
  table,
  dealer,
  dealInitialCards,
  endGame,
} from '../src/games/blackjack/blackjack2.js';
import { Player } from '../src/games/player.js';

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
});
