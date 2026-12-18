import { EmbedBuilder, MessageFlags } from "discord.js";

const event = {
  name: "interactionCreate",
  async execute(interaction) {
    if (!interaction.isChatInputCommand()) return;
    if (interaction.commandName !== "help") return;

    const embed = new EmbedBuilder()
      .setColor("#a858f2")
      .setTitle("Badger Den Help")
      .setDescription("Everything you need to play. Only you can see this message.")
      .addFields(
        {
          name: "Using a private room",
          value:
            "1. Run `/badger-den` and click **Create Room**. You'll get a private channel and a 5-character password.\n" +
            "2. Share the password. Friends click **Join Room** and enter it (up to 8 players).\n" +
            "3. The host picks a game from the room panel. When the game ends, the panel comes back.",
        },
        {
          name: "How to play Blackjack",
          value:
            "**Goal:** get closer to 21 than the dealer without going over.\n" +
            "- Number cards are worth their number, J/Q/K are 10, and an Ace is 1 or 11.\n" +
            "- Place a bet first (minimum 10). No bet or an invalid one defaults to 10.\n" +
            "- On your turn, **hit** to draw a card, **stand** to stop, or **split** a pair into two hands (this costs an extra bet).\n" +
            "- Go over 21 and you bust and lose your bet.\n" +
            "- The dealer draws until reaching 17 or more.\n" +
            "- Beat the dealer to win, tie for a push. A natural 21 on your first two cards pays 3 to 2.\n" +
            "- You have 30 seconds per turn or you stand automatically.",
        },
        {
          name: "How to play Poker (Five-Card Draw)",
          value:
            "**Goal:** win the pot with the best hand, or make everyone else fold. 2 to 6 players. Alone in a room? You play against the house bot.\n" +
            "1. Everyone gets 5 cards. Two players post blinds (5 and 10).\n" +
            "2. **Betting round 1:** **Fold**, **Check/Call**, **Raise** (you enter the total), or go **All in**.\n" +
            "3. **Draw:** swap up to 3 cards, or keep your hand.\n" +
            "4. **Betting round 2**, then the best hand left wins the pot.\n" +
            "You have 60 seconds per turn. If time runs out you check when it's free, otherwise you fold. You need at least 1 coin to play.",
        },
        {
          name: "Poker hands (best to worst)",
          value:
            "Straight flush, four of a kind, full house, flush, straight, three of a kind, two pair, one pair, high card.",
        },
        {
          name: "Coins",
          value:
            "Everyone earns coins from the daily check-in. Wins and losses in games add or remove coins from your balance.",
        }
      )
      .setFooter({ text: "Badger Den • Help" });

    await interaction.reply({
      embeds: [embed],
      flags: MessageFlags.Ephemeral, // only the person who asked sees it
    });
  },
};

export default event;