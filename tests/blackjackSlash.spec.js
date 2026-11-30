/* global describe, beforeEach, afterEach, it */
import { expect } from 'chai';
import blackjackSlash from '../src/events/blackjackSlash.js';
import { table } from '../src/games/blackjack/blackjack2.js';

function createMockInteraction({
  commandName = 'blackjack',
  isChatInput = true,
  user = { id: 'user-1', username: 'TestPlayer', bot: false },
} = {}) {
  const replies = [];
  const followUps = [];

  return {
    commandName,
    user,
    channel: {},
    replied: false,
    deferred: false,
    isChatInputCommand: () => isChatInput,
    reply: async (msg) => {
      replies.push(msg);
      return msg;
    },
    fetchReply: async () => replies[replies.length - 1],
    followUp: async (msg) => {
      followUps.push(msg);
      return msg;
    },
    replies,
    followUps,
  };
}

describe('/blackjack slash command', () => {
  beforeEach(() => {
    table.players = [];
  });

  afterEach(() => {
    table.players = [];
  });

  it('ignores non-blackjack or non-chat-input interactions', async () => {
    const otherCmd = createMockInteraction({ commandName: 'poker' });
    await blackjackSlash.execute(otherCmd);
    expect(table.players).to.have.lengthOf(0);
    expect(otherCmd.replies).to.have.lengthOf(0);

    const notChatInput = createMockInteraction({ isChatInput: false });
    await blackjackSlash.execute(notChatInput);
    expect(table.players).to.have.lengthOf(0);
    expect(notChatInput.replies).to.have.lengthOf(0);
  });

  it('joins the invoking user to the blackjack2 table and sends instructions', async () => {
    const interaction = createMockInteraction();
    await blackjackSlash.execute(interaction);

    expect(table.players).to.have.lengthOf(1);
    expect(table.players[0].username).to.equal('user-1');
    expect(interaction.replies).to.have.lengthOf(1);
    expect(interaction.replies[0]).to.include('TestPlayer joined the table');
    expect(interaction.followUps).to.have.lengthOf(1);
    expect(interaction.followUps[0]).to.include('join');
    expect(interaction.followUps[0]).to.include('start');
  });

  it('does not add the same user twice when /blackjack is run again', async () => {
    const first = createMockInteraction();
    await blackjackSlash.execute(first);

    const second = createMockInteraction();
    await blackjackSlash.execute(second);

    expect(table.players).to.have.lengthOf(1);
    expect(second.replies).to.deep.equal(['You are already at the table.']);
    expect(second.followUps).to.have.lengthOf(0);
  });
});
