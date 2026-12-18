import { EmbedBuilder, escapeMarkdown } from 'discord.js';
import { loadDB } from '../helpers/manDataBase.js';
import { formatWinRate } from './statsSlash.js';

export const MIN_GAMES = 5; // finished games needed to appear on the Win/Loss board
export const TOP_N = 10;
export const FALLBACK_NAME = 'Former player';
export const BOARD_COINS = 'coins';
export const BOARD_WINRATE = 'winrate';

const MAX_NAME_LENGTH = 32; // Discord display names are at most 32 characters
const MEMBER_FETCH_BATCH = 100; // the gateway accepts at most 100 user IDs per request
const MEMBER_FETCH_TIMEOUT_MS = 5000;

const toCount = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const toGames = (value) => Math.max(0, Math.floor(toCount(value)));

// Cleans raw dataBase.json entries: skips anything without a user_id (and duplicates),
// and treats missing or non-numeric coins / wins / losses as 0.
export function normalizeUsers(users) {
    if (!Array.isArray(users)) return [];
    const seen = new Set();
    const clean = [];
    for (const entry of users) {
        if (!entry || typeof entry !== 'object') continue;
        const id = entry.user_id;
        if (typeof id !== 'string' || id.trim() === '' || seen.has(id)) continue;
        seen.add(id);
        const wins = toGames(entry.wins);
        const losses = toGames(entry.losses);
        clean.push({
            user_id: id,
            name: typeof entry.name === 'string' ? entry.name : id,
            coins: toCount(entry.coins),
            wins,
            losses,
            games: wins + losses,
        });
    }
    return clean;
}

// Final tie-breakers shared by both boards: name (A→Z), then user_id so the order never changes.
function byName(a, b) {
    return a.name.localeCompare(b.name) || (a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0);
}

const withRanks = (list) => list.map((u, i) => ({ ...u, rank: i + 1 }));

// Everyone in the database, most coins first. Ties: more wins, then name.
export function rankByCoins(users) {
    const list = normalizeUsers(users);
    list.sort((a, b) => b.coins - a.coins || b.wins - a.wins || byName(a, b));
    return withRanks(list);
}

// Players with at least minGames finished games, best win rate first.
// Ties: more games played, then name.
export function rankByWinRate(users, minGames = MIN_GAMES) {
    const list = normalizeUsers(users).filter((u) => u.games > 0 && u.games >= minGames);
    // compare wins/games without floating point: a.wins/a.games vs b.wins/b.games
    list.sort((a, b) => b.wins * a.games - a.wins * b.games || b.games - a.games || byName(a, b));
    return withRanks(list);
}

export function ordinal(n) {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`;
}

// Footer text telling the caller where they stand, or why they aren't ranked.
export function callerFooter(board, ranked, callerRecord) {
    const mine = callerRecord && ranked.find((u) => u.user_id === callerRecord.user_id);
    if (mine) return `You're ${ordinal(mine.rank)} of ${ranked.length}`;

    if (!callerRecord) return "You're not ranked yet — check in or play a game to join the leaderboard";
    if (board === BOARD_WINRATE) {
        const needed = MIN_GAMES - callerRecord.games;
        return `You're not ranked yet — play ${needed} more game${needed === 1 ? '' : 's'} to join this board`;
    }
    return "You're not ranked yet";
}

function rowText(board, user) {
    const name = escapeMarkdown(user.name.slice(0, MAX_NAME_LENGTH));
    const medal = { 1: '🥇', 2: '🥈', 3: '🥉' }[user.rank] ?? `**${user.rank}.**`;
    if (board === BOARD_COINS) return `${medal} ${name} — 🪙 ${user.coins}`;
    return `${medal} ${name} — ${formatWinRate(user.wins, user.losses)} (${user.wins} W / ${user.losses} L)`;
}

export function buildLeaderboardEmbed(board, ranked, footer) {
    const isCoins = board === BOARD_COINS;
    const top = ranked.slice(0, TOP_N);
    const empty = isCoins
        ? 'Nobody is on the board yet — check in or play a game to get started!'
        : `Nobody has played ${MIN_GAMES} games yet — finish ${MIN_GAMES} games to make the board!`;

    return new EmbedBuilder()
        .setTitle(isCoins ? '🪙 Coins Leaderboard' : '🏆 Win/Loss Leaderboard')
        .setColor(0xf1c40f)
        .setDescription(top.length ? top.map((u) => rowText(board, u)).join('\n') : empty)
        .setFooter({ text: footer });
}

// Looks up server display names in batches. Anyone not found (left the server,
// lookup failed) gets FALLBACK_NAME instead of breaking the board.
export async function resolveNames(interaction, ids) {
    const names = new Map();
    const guild = interaction.guild;
    if (guild) {
        for (let i = 0; i < ids.length; i += MEMBER_FETCH_BATCH) {
            const batch = ids.slice(i, i + MEMBER_FETCH_BATCH);
            try {
                const members = await guild.members.fetch({ user: batch, time: MEMBER_FETCH_TIMEOUT_MS });
                for (const [id, member] of members) names.set(id, member.displayName);
            } catch (err) {
                console.error('Leaderboard name lookup failed:', err);
            }
        }
    }
    // the caller is always known, even if the member lookup failed
    const me = interaction.member?.displayName ?? interaction.user.globalName ?? interaction.user.username;
    if (me) names.set(interaction.user.id, me);
    return names;
}

export default {
    name: 'interactionCreate',
    async execute(interaction) {
        if (!interaction.isChatInputCommand() || interaction.commandName !== 'leaderboard') return;

        try {
            // name lookups can take a moment, so acknowledge within Discord's 3-second limit first
            await interaction.deferReply();

            const board = interaction.options.getString('type') === BOARD_WINRATE ? BOARD_WINRATE : BOARD_COINS;
            const database = await loadDB(); // read-only: this command never writes the database
            const users = normalizeUsers(database?.users);

            const names = await resolveNames(interaction, users.map((u) => u.user_id));
            const named = users.map((u) => ({ ...u, name: names.get(u.user_id) ?? FALLBACK_NAME }));

            const ranked = board === BOARD_COINS ? rankByCoins(named) : rankByWinRate(named, MIN_GAMES);
            const callerRecord = named.find((u) => u.user_id === interaction.user.id);
            const embed = buildLeaderboardEmbed(board, ranked, callerFooter(board, ranked, callerRecord));

            await interaction.editReply({ embeds: [embed], allowedMentions: { parse: [] } });
        } catch (err) {
            console.error(err);
            const msg = { content: 'Something went wrong while loading the leaderboard.', embeds: [] };
            if (interaction.deferred || interaction.replied) await interaction.editReply(msg).catch(() => {});
            else await interaction.reply(msg).catch(() => {});
        }
    },
};
