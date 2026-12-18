import { MessageFlags } from 'discord.js';
import { handleJoin } from '../games/blackjack/blackjack2.js';

export default {
    name: 'interactionCreate',
    async execute(interaction) {
        if (!interaction.isChatInputCommand() || interaction.commandName !== 'blackjack') return;

        const fakeMessage = {
            author: interaction.user,
            content: 'join',
            channel: interaction.channel,
            reply: async (options) => {
                await interaction.reply(options);
                return interaction.fetchReply();
            },
        };

        try {
            const joined = await handleJoin(fakeMessage);
            if (joined) {
                await interaction.followUp('Type `join` to add more players or `start` to deal the cards.');
            }
        } catch (err) {
            console.error(err);
            const msg = { content: 'Something went wrong.', flags: MessageFlags.Ephemeral };
            if (interaction.replied || interaction.deferred) await interaction.followUp(msg).catch(() => {});
            else await interaction.reply(msg).catch(() => {});
        }
    },
};