import { EmbedBuilder, MessageFlags } from 'discord.js';
import { loadDB } from '../helpers/manDataBase.js';

export const NO_STATS_MESSAGE = 'No stats yet — check in or play a game to get started';
export const BOT_MESSAGE = "Bots don't have stats.";

// wins ÷ (wins + losses) as a whole percent, or "—" if no game has finished yet
export function formatWinRate(wins, losses) {
    const total = wins + losses;
    if (total === 0) return '—';
    return `${Math.round((wins / total) * 100)}%`;
}

// Builds the player card. Older records may be missing wins/losses, so they default to 0.
export function buildStatsEmbed(user, record) {
    const coins = record.coins ?? 0;
    const wins = record.wins ?? 0;
    const losses = record.losses ?? 0;
    const name = user.globalName ?? user.username;

    return new EmbedBuilder()
        .setTitle(`${name}'s Player Card`)
        .setThumbnail(user.displayAvatarURL())
        .setColor(0xf1c40f)
        .addFields(
            { name: '🪙 Coins', value: `${coins}`, inline: true },
            { name: '🏆 Record', value: `${wins} W / ${losses} L · ${formatWinRate(wins, losses)}`, inline: true },
            { name: '📅 Daily check-in', value: record.dailyCheckin ? '✅ Checked in today' : '❌ Not checked in today' },
        );
}

export default {
    name: 'interactionCreate',
    async execute(interaction) {
        if (!interaction.isChatInputCommand() || interaction.commandName !== 'stats') return;

        const target = interaction.options.getUser('user') ?? interaction.user;

        try {
            if (target.bot) {
                await interaction.reply({ content: BOT_MESSAGE, flags: MessageFlags.Ephemeral });
                return;
            }

            // read fresh on every call so the card matches dataBase.json right now
            const database = await loadDB();
            const record = database.users.find((u) => u.user_id === target.id);

            if (!record) {
                const who = target.id === interaction.user.id ? '' : `${target.username}: `;
                await interaction.reply({ content: `${who}${NO_STATS_MESSAGE}`, flags: MessageFlags.Ephemeral });
                return;
            }

            await interaction.reply({ embeds: [buildStatsEmbed(target, record)] });
        } catch (err) {
            console.error(err);
            const msg = { content: 'Something went wrong while loading stats.', flags: MessageFlags.Ephemeral };
            if (interaction.replied || interaction.deferred) await interaction.followUp(msg).catch(() => {});
            else await interaction.reply(msg).catch(() => {});
        }
    },
};
