import { expect } from 'chai';
import { promises as fs } from 'fs';
import statsSlash, { formatWinRate, NO_STATS_MESSAGE, BOT_MESSAGE } from '../src/events/statsSlash.js';

function makeUser({ id = 'user-1', username = 'TestPlayer', bot = false } = {}) {
    return {
        id,
        username,
        globalName: null,
        bot,
        displayAvatarURL: () => `https://cdn.example/${id}.png`,
    };
}

function createMockInteraction({ commandName = 'stats', isChatInput = true, user = makeUser(), option = null } = {}) {
    const replies = [];
    return {
        commandName,
        user,
        replied: false,
        deferred: false,
        isChatInputCommand: () => isChatInput,
        options: { getUser: (name) => (name === 'user' ? option : null) },
        reply: async (msg) => { replies.push(msg); return msg; },
        followUp: async (msg) => { replies.push(msg); return msg; },
        replies,
    };
}

// tests run in an empty temp folder (see isolateDatabase.cjs), so this writes a throwaway db
const writeDB = (users) => fs.writeFile('./dataBase.json', JSON.stringify({ users }));

const fieldValue = (embed, name) => embed.data.fields.find((f) => f.name === name).value;

describe('/stats slash command', () => {
    it('ignores other commands', async () => {
        const interaction = createMockInteraction({ commandName: 'poker' });
        await statsSlash.execute(interaction);
        expect(interaction.replies).to.have.lengthOf(0);
    });

    it('shows the card for the person who ran it when no user is given', async () => {
        await writeDB([{ user_id: 'user-1', dailyCheckin: true, coins: 450, wins: 12, losses: 8 }]);
        const interaction = createMockInteraction();
        await statsSlash.execute(interaction);

        const embed = interaction.replies[0].embeds[0];
        expect(embed.data.title).to.equal("TestPlayer's Player Card");
        expect(embed.data.thumbnail.url).to.equal('https://cdn.example/user-1.png');
        expect(fieldValue(embed, '🪙 Coins')).to.equal('450');
        expect(fieldValue(embed, '🏆 Record')).to.equal('12 W / 8 L · 60%');
        expect(fieldValue(embed, '📅 Daily check-in')).to.equal('✅ Checked in today');
    });

    it('shows another player when the user option is given', async () => {
        await writeDB([
            { user_id: 'user-1', dailyCheckin: false, coins: 1, wins: 0, losses: 0 },
            { user_id: 'friend', dailyCheckin: false, coins: 999, wins: 1, losses: 2 },
        ]);
        const friend = makeUser({ id: 'friend', username: 'Friend' });
        const interaction = createMockInteraction({ option: friend });
        await statsSlash.execute(interaction);

        const embed = interaction.replies[0].embeds[0];
        expect(embed.data.title).to.equal("Friend's Player Card");
        expect(fieldValue(embed, '🪙 Coins')).to.equal('999');
        expect(fieldValue(embed, '🏆 Record')).to.equal('1 W / 2 L · 33%');
        expect(fieldValue(embed, '📅 Daily check-in')).to.equal('❌ Not checked in today');
    });

    it('shows 0 for older records missing wins/losses and "—" win rate', async () => {
        await writeDB([{ user_id: 'user-1', dailyCheckin: false, coins: 1000 }]);
        const interaction = createMockInteraction();
        await statsSlash.execute(interaction);

        const record = fieldValue(interaction.replies[0].embeds[0], '🏆 Record');
        expect(record).to.equal('0 W / 0 L · —');
        expect(record).to.not.include('undefined');
    });

    it('tells a player not in the database how to get started', async () => {
        await writeDB([]);
        const interaction = createMockInteraction();
        await statsSlash.execute(interaction);
        expect(interaction.replies[0].content).to.equal(NO_STATS_MESSAGE);
    });

    it('handles a missing dataBase.json like an empty one', async () => {
        const interaction = createMockInteraction();
        await statsSlash.execute(interaction);
        expect(interaction.replies[0].content).to.equal(NO_STATS_MESSAGE);
    });

    it('says bots do not have stats', async () => {
        const bot = makeUser({ id: 'bot-1', username: 'MemeBot', bot: true });
        const interaction = createMockInteraction({ option: bot });
        await statsSlash.execute(interaction);
        expect(interaction.replies[0].content).to.equal(BOT_MESSAGE);
    });

    it('reads the database fresh on every call', async () => {
        await writeDB([{ user_id: 'user-1', dailyCheckin: false, coins: 10, wins: 0, losses: 0 }]);
        await statsSlash.execute(createMockInteraction());

        await writeDB([{ user_id: 'user-1', dailyCheckin: false, coins: 20, wins: 0, losses: 0 }]);
        const second = createMockInteraction();
        await statsSlash.execute(second);
        expect(fieldValue(second.replies[0].embeds[0], '🪙 Coins')).to.equal('20');
    });
});

describe('formatWinRate', () => {
    it('rounds to a whole percent', () => {
        expect(formatWinRate(12, 8)).to.equal('60%');
        expect(formatWinRate(2, 1)).to.equal('67%');
        expect(formatWinRate(5, 0)).to.equal('100%');
        expect(formatWinRate(0, 3)).to.equal('0%');
    });

    it('returns "—" before any game has finished', () => {
        expect(formatWinRate(0, 0)).to.equal('—');
    });
});
