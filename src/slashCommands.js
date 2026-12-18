require("dotenv").config();
const { SlashCommandBuilder, REST, Routes } = require("discord.js");
const commands = [
    new SlashCommandBuilder()
    .setName("badger-den")
    .setDescription("Open the Badger Den")
    .toJSON(),
     new SlashCommandBuilder()
    .setName("blackjack")
    .setDescription("Play a game of blackjack against the bot")
    .toJSON(),
    new SlashCommandBuilder()
    .setName("poker")
    .setDescription("Play a game of poker against the bot")
    .toJSON(),
    new SlashCommandBuilder()
    .setName("stats")
    .setDescription("Show a player card with coins, wins, losses and check-in status")
    .addUserOption((option) =>
        option
        .setName("user")
        .setDescription("The player to look up (defaults to you)")
        .setRequired(false))
    .toJSON(),
    new SlashCommandBuilder()
    .setName("leaderboard")
    .setDescription("Show the top 10 players by coins or by win/loss ratio")
    .addStringOption((option) =>
        option
        .setName("type")
        .setDescription("Which leaderboard to show")
        .setRequired(true)
        .addChoices(
            { name: "Coins", value: "coins" },
            { name: "Win/Loss", value: "winrate" },
        ))
    .toJSON(),
    new SlashCommandBuilder()
    .setName("help")
    .setDescription("See what how the bot works and how to play the games")
    .toJSON(),
    new SlashCommandBuilder()
    .setName("transfer")
    .setDescription("Send coins to another user")
    .addUserOption((o) => o.setName("user").setDescription("Who to send coins to").setRequired(true))
    .addIntegerOption((o) => o.setName("amount").setDescription("How many coins").setRequired(true).setMinValue(1))
    .toJSON()
];
const rest = new REST({version:"10"}).setToken(process.env.TOKEN);
(async () =>{
    try{
        await rest.put(
            Routes.applicationGuildCommands(process.env.CLIENT_ID, process.env.GUILD_ID),{body: commands }
        );
        console.log("Command registered");
        } catch(error){
                console.error(error);
            }
        
})();