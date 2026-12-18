import { expect } from 'chai';
import { promises as fs } from 'fs';
import leaderboardSlash, {
    rankByCoins,
    rankByWinRate,
    normalizeUsers,
    callerFooter,
    ordinal,
    MIN_GAMES,
    TOP_N,
    FALLBACK_NAME,
    BOARD_COINS,
    BOARD_WINRATE,
} from '../src/events/leaderboardSlash.js';

const u = (user_id, coins, wins, losses, name = user_id) => ({ user_id, name, coins, wins, losses });
const ids = (ranked) => ranked.map((r) => r.user_id);

// tests run in an empty temp folder (see isolateDatabase.cjs), so this writes a throwaway db
const writeDB = (users) => fs.writeFile('./dataBase.json', JSON.stringify({ users }));
const readRaw = () => fs.readFile('./dataBase.json', 'utf8');

function createMockInteraction({
    type = BOARD_COINS,
    commandName = 'leaderboard',
    callerId = 'me',
    callerName = 'Me',
    memberNames = {},
    fetchFails = false,
} = {}) {
    const calls = [];
    const interaction = {
        commandName,
        user: { id: callerId, username: callerName, globalName: null },
        member: { displayName: callerName },
        replied: false,
        deferred: false,
        isChatInputCommand: () => true,
        options: { getString: (name) => (name === 'type' ? type : null) },
        guild: {
            members: {
                fetch: async ({ user }) => {
                    if (fetchFails) throw new Error('gateway timeout');
                    const found = new Map();
                    for (const id of user) if (memberNames[id]) found.set(id, { displayName: memberNames[id] });
                    return found;
                },
            },
        },
        deferReply: async () => { calls.push('defer'); interaction.deferred = true; },
        reply: async (msg) => { calls.push(msg); },
        editReply: async (msg) => { calls.push(msg); },
        calls,
    };
    return interaction;
}

const lastEmbed = (interaction) => interaction.calls.at(-1).embeds[0].data;

describe('rankByCoins', () => {
    it('orders by coins, highest first', () => {
        const ranked = rankByCoins([u('a', 10, 0, 0), u('b', 300, 0, 0), u('c', 50, 0, 0)]);
        expect(ids(ranked)).to.deep.equal(['b', 'c', 'a']);
        expect(ranked.map((r) => r.rank)).to.deep.equal([1, 2, 3]);
    });

    it('breaks ties by more wins, then by name', () => {
        const ranked = rankByCoins([
            u('1', 100, 2, 0, 'Zed'),
            u('2', 100, 5, 0, 'Bob'),
            u('3', 100, 2, 0, 'Amy'),
        ]);
        expect(ids(ranked)).to.deep.equal(['2', '3', '1']);
    });

    it('gives the same order regardless of input order', () => {
        const users = [u('1', 5, 1, 0, 'A'), u('2', 5, 1, 0, 'A'), u('3', 5, 1, 0, 'B')];
        const forward = ids(rankByCoins(users));
        const backward = ids(rankByCoins([...users].reverse()));
        expect(forward).to.deep.equal(backward);
    });

    it('treats missing fields as 0 and skips empty or invalid entries', () => {
        const ranked = rankByCoins([
            { user_id: 'old' },
            { user_id: 'rich', coins: 20 },
            { user_id: 'weird', coins: 'lots', wins: null },
            null,
            {},
            { coins: 999 },
            { user_id: '', coins: 999 },
            'garbage',
        ]);
        expect(ids(ranked)).to.deep.equal(['rich', 'old', 'weird']);
        expect(ranked[1]).to.include({ coins: 0, wins: 0, losses: 0 });
    });

    it('returns an empty list for an empty or missing users array', () => {
        expect(rankByCoins([])).to.deep.equal([]);
        expect(rankByCoins(undefined)).to.deep.equal([]);
    });

    it('does not modify the records it is given', () => {
        const users = [u('a', 1, 0, 0), u('b', 2, 0, 0)];
        const copy = JSON.parse(JSON.stringify(users));
        rankByCoins(users);
        expect(users).to.deep.equal(copy);
    });
});

describe('rankByWinRate', () => {
    it('orders by wins ÷ (wins + losses), highest first', () => {
        const ranked = rankByWinRate([u('a', 0, 3, 7), u('b', 0, 9, 1), u('c', 0, 5, 5)], 5);
        expect(ids(ranked)).to.deep.equal(['b', 'c', 'a']);
    });

    it(`only includes players with at least ${MIN_GAMES} finished games`, () => {
        const ranked = rankByWinRate([
            u('lucky', 0, 1, 0),
            u('almost', 0, 4, 0),
            u('exactly', 0, 3, 2),
            u('nothing', 0, 0, 0),
        ], MIN_GAMES);
        expect(ids(ranked)).to.deep.equal(['exactly']);
    });

    it('breaks ties by more games played, then by name', () => {
        const ranked = rankByWinRate([
            u('1', 0, 3, 3, 'Zed'), // 50%, 6 games
            u('2', 0, 5, 5, 'Bob'), // 50%, 10 games
            u('3', 0, 3, 3, 'Amy'), // 50%, 6 games
        ], 5);
        expect(ids(ranked)).to.deep.equal(['2', '3', '1']);
    });

    it('compares rates exactly (2/3 beats 6/10)', () => {
        const ranked = rankByWinRate([u('a', 0, 6, 4), u('b', 0, 4, 2)], 5);
        expect(ids(ranked)).to.deep.equal(['b', 'a']);
    });

    it('treats records missing wins/losses as 0 games', () => {
        expect(rankByWinRate([{ user_id: 'old', coins: 1000 }], 5)).to.deep.equal([]);
    });
});

describe('normalizeUsers', () => {
    it('keeps only the first record for a duplicated user_id', () => {
        const clean = normalizeUsers([u('a', 1, 0, 0), u('a', 999, 0, 0)]);
        expect(clean).to.have.lengthOf(1);
        expect(clean[0].coins).to.equal(1);
    });
});

describe('ordinal', () => {
    it('formats English ordinals', () => {
        expect([1, 2, 3, 4, 11, 12, 13, 14, 21, 22, 23, 101, 111].map(ordinal)).to.deep.equal(
            ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '14th', '21st', '22nd', '23rd', '101st', '111th'],
        );
    });
});

describe('callerFooter', () => {
    it('says how many more games are needed for the Win/Loss board', () => {
        const record = normalizeUsers([u('me', 0, 2, 1)])[0];
        expect(callerFooter(BOARD_WINRATE, [], record)).to.include('play 2 more games');
        const oneLeft = normalizeUsers([u('me', 0, 4, 0)])[0];
        expect(callerFooter(BOARD_WINRATE, [], oneLeft)).to.include('play 1 more game ');
    });

    it('explains that a player not in the database is not ranked', () => {
        expect(callerFooter(BOARD_COINS, [], undefined)).to.include('check in or play a game');
    });
});

describe('/leaderboard slash command', () => {
    it('ignores other commands', async () => {
        const interaction = createMockInteraction({ commandName: 'stats' });
        await leaderboardSlash.execute(interaction);
        expect(interaction.calls).to.have.lengthOf(0);
    });

    it('defers first, then shows the top 10 by coins with names and no pings', async () => {
        const users = Array.from({ length: 12 }, (_, i) => u(`p${i}`, (i + 1) * 100, 0, 0));
        await writeDB(users);
        const memberNames = Object.fromEntries(users.map((x, i) => [x.user_id, `Player${i}`]));
        const interaction = createMockInteraction({ memberNames });
        await leaderboardSlash.execute(interaction);

        expect(interaction.calls[0]).to.equal('defer');
        const final = interaction.calls.at(-1);
        expect(final.allowedMentions).to.deep.equal({ parse: [] });
        const embed = final.embeds[0].data;
        const lines = embed.description.split('\n');
        expect(lines).to.have.lengthOf(TOP_N);
        expect(lines[0]).to.equal('🥇 Player11 — 🪙 1200');
        expect(lines[3]).to.equal('**4.** Player8 — 🪙 900');
        expect(embed.footer.text).to.equal("You're not ranked yet — check in or play a game to join the leaderboard");
    });

    it("shows the caller's rank even outside the top 10", async () => {
        const users = Array.from({ length: 14 }, (_, i) => u(`p${i}`, 1000 - i, 0, 0));
        users.push(u('me', 1, 0, 0));
        await writeDB(users);
        const interaction = createMockInteraction();
        await leaderboardSlash.execute(interaction);
        expect(lastEmbed(interaction).footer.text).to.equal("You're 15th of 15");
    });

    it('shows win rate and record on the Win/Loss board', async () => {
        await writeDB([u('me', 0, 12, 8), u('x', 0, 1, 0), u('y', 0, 2, 4)]);
        const interaction = createMockInteraction({ type: BOARD_WINRATE, memberNames: { y: 'Yara' } });
        await leaderboardSlash.execute(interaction);

        const embed = lastEmbed(interaction);
        expect(embed.title).to.include('Win/Loss');
        expect(embed.description.split('\n')).to.deep.equal([
            '🥇 Me — 60% (12 W / 8 L)',
            '🥈 Yara — 33% (2 W / 4 L)',
        ]);
        expect(embed.footer.text).to.equal("You're 1st of 2");
    });

    it('tells the caller how many more games they need for the Win/Loss board', async () => {
        await writeDB([u('me', 0, 1, 1), u('x', 0, 5, 0)]);
        const interaction = createMockInteraction({ type: BOARD_WINRATE });
        await leaderboardSlash.execute(interaction);
        expect(lastEmbed(interaction).footer.text).to.include('play 3 more games');
    });

    it('says so when nobody qualifies yet', async () => {
        await writeDB([u('me', 0, 1, 0)]);
        const winBoard = createMockInteraction({ type: BOARD_WINRATE });
        await leaderboardSlash.execute(winBoard);
        expect(lastEmbed(winBoard).description).to.include(`Nobody has played ${MIN_GAMES} games yet`);

        await fs.rm('./dataBase.json'); // a missing dataBase.json counts as empty
        const empty = createMockInteraction();
        await leaderboardSlash.execute(empty);
        expect(lastEmbed(empty).description).to.include('Nobody is on the board yet');
    });

    it('uses a fallback name for players who left the server', async () => {
        await writeDB([u('gone', 500, 0, 0), u('here', 100, 0, 0)]);
        const interaction = createMockInteraction({ memberNames: { here: 'Hera' } });
        await leaderboardSlash.execute(interaction);
        expect(lastEmbed(interaction).description.split('\n')).to.deep.equal([
            `🥇 ${FALLBACK_NAME} — 🪙 500`,
            '🥈 Hera — 🪙 100',
        ]);
    });

    it('still replies if the name lookup fails', async () => {
        await writeDB([u('a', 500, 0, 0)]);
        const interaction = createMockInteraction({ fetchFails: true });
        await leaderboardSlash.execute(interaction);
        expect(lastEmbed(interaction).description).to.equal(`🥇 ${FALLBACK_NAME} — 🪙 500`);
    });

    it('escapes markdown in names so they cannot break the layout', async () => {
        await writeDB([u('a', 1, 0, 0)]);
        const interaction = createMockInteraction({ memberNames: { a: '**bold**' } });
        await leaderboardSlash.execute(interaction);
        expect(lastEmbed(interaction).description).to.equal('🥇 \\*\\*bold\\*\\* — 🪙 1');
    });

    it('never changes the database', async () => {
        await writeDB([{ user_id: 'old', coins: 5 }, null, u('me', 1, 9, 9)]);
        const before = await readRaw();
        await leaderboardSlash.execute(createMockInteraction());
        await leaderboardSlash.execute(createMockInteraction({ type: BOARD_WINRATE }));
        expect(await readRaw()).to.equal(before);
    });
});
