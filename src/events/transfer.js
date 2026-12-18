import {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ComponentType,
  MessageFlags, userMention,
} from "discord.js";
import { transferCoins, loadDB } from "../helpers/manDataBase.js";
import { rooms } from "../games/rooms/roomDataBase.js";
import { table } from "../games/blackjack/blackjack2.js";

const REQUEST_TIMEOUT_MS = 60_000; // how long the recipient has to answer

const isInGame = (userId) =>
  [...rooms.values()].some(r => r.busy && r.members.has(userId)) ||
  table.players.some(p => p.username === userId);

const fail = (interaction, content) =>
  interaction.reply({ content, flags: MessageFlags.Ephemeral });

const buttons = () => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId("transfer:accept").setLabel("Accept").setStyle(ButtonStyle.Success),
  new ButtonBuilder().setCustomId("transfer:decline").setLabel("Decline").setStyle(ButtonStyle.Danger),
);

const event = {
  name: "interactionCreate",
  async execute(interaction) {
    if (!interaction.isChatInputCommand() || interaction.commandName !== "transfer") return;

    const sender = interaction.user;
    const target = interaction.options.getUser("user");
    const amount = interaction.options.getInteger("amount");

    // ---- checks before asking the other person ----
    if (target.bot) return fail(interaction, "You can't send coins to a bot.");
    if (target.id === sender.id) return fail(interaction, "You can't send coins to yourself.");
    if (isInGame(sender.id)) return fail(interaction, "You can't transfer coins while you're in a game.");

    const database = await loadDB();
    const balance = database.users.find(u => u.user_id === sender.id)?.coins ?? 0;
    if (balance < amount) return fail(interaction, `You only have ${balance} coins.`);

    // ---- ask the recipient ----
    await interaction.reply({
      content:
        `${userMention(target.id)}, ${userMention(sender.id)} wants to send you **${amount}** coins. ` +
        `Do you accept? (expires in ${REQUEST_TIMEOUT_MS / 1000} seconds)`,
      components: [buttons()],
    });
    const message = await interaction.fetchReply();

    const collector = message.createMessageComponentCollector({
      componentType: ComponentType.Button,
      time: REQUEST_TIMEOUT_MS,
    });

    collector.on("collect", async (i) => {
      try {
        // only the person being sent coins can answer
        if (i.user.id !== target.id) {
          return await i.reply({
            content: `Only ${userMention(target.id)} can answer this request.`,
            flags: MessageFlags.Ephemeral,
          });
        }
        collector.stop("answered");

        if (i.customId === "transfer:decline") {
          return await i.update({
            content: `${userMention(target.id)} declined the **${amount}** coins from ${userMention(sender.id)}.`,
            components: [],
          });
        }

        // accepted: check again, since things may have changed while they decided
        if (isInGame(sender.id)) {
          return await i.update({
            content: `Transfer cancelled: ${userMention(sender.id)} is in a game right now.`,
            components: [],
          });
        }

        const result = await transferCoins(sender.id, target.id, amount);
        if (!result.ok) {
          return await i.update({
            content: `Transfer failed: ${userMention(sender.id)} no longer has ${amount} coins.`,
            components: [],
          });
        }
        return await i.update({
          content:
            `${userMention(target.id)} accepted! ${userMention(sender.id)} sent **${amount}** coins.\n` +
            `Balances: ${userMention(sender.id)} **${result.fromBalance}**, ${userMention(target.id)} **${result.toBalance}**.`,
          components: [],
        });
      } catch (err) {
        console.error("[transfer]", err);
      }
    });

    collector.on("end", (_collected, reason) => {
      if (reason !== "time") return;
      interaction.editReply({
        content: `The request to send **${amount}** coins to ${userMention(target.id)} expired.`,
        components: [],
      }).catch(console.error);
    });
  },
};

export default event;