import { playPoker, MIN_PLAYERS, MAX_PLAYERS } from './poker.js';
import { loadDB, updateDB } from '../../helpers/manDataBase.js';
import { discordUI, formatResults } from './pokerUI.js';

// =====================================================================================
// POKER <-> DISCORD GLUE
//
// The game rules live in src/games/poker/poker.js 
// This file is the bridge: it turns Discord users into poker players, and gives the
// game four functions it uses to talk to Discord and the database.
// =====================================================================================

const SMALL_BLIND = 5;
const BIG_BLIND = 10;
// The house bot: a placeholder opponent with NO strategy, just enough to keep a hand moving
// so one person can play. It checks when that's free, otherwise calls, and never swaps cards.
// It's recognised by Discord's own `user.bot` flag, plays with BOT_STACK coins, and isn't in
// the database: what it wins or loses comes from / goes to "the house", not a real player.
export const BOT_STACK = 100000;
export const botAction = view => ({ type: view.canCheck ? 'check' : 'call' });

// Public line posted at the start of each turn so the table can see who is acting
// and how many coins they have left in front of them (their stack for this hand).
export function formatTurn(player, view) {
    const coins = `${view.chips} coin${view.chips === 1 ? '' : 's'}`;
    return `🎲 **${player.name}'s turn** · 🪙 ${coins}`;
}

/**
 * WHO CALLS THIS: the lobby (Badger Den) code, once it has gathered 2-6 players.
 * WHAT IT DOES:   plays ONE hand, settles coins, then resolves so the lobby can take everyone back.
 *
 * @param {object} ui             { getAction, getDiscards } that ask a human player; tests pass a fake
 * @param {TextChannel} channel   where public play-by-play goes
 * @param {User[]} users          discord.js User objects, in seat order (2 to 6 of them)
 * @param {number} dealer         seat index of the dealer; the lobby should add 1 each hand
 * @returns the result object from playPoker (see bottom of this file)
 *
 * Example call from the lobby:
 *   const result = await startPokerGame(interaction.channel, players, dealerIndex);
 */
export async function startPokerGame(channel, users, dealer = 0, ui = discordUI) {
    // -------------------------------------------------------------------------------
    // 1. FORMAT PLAYERS
    //
    // playPoker needs:  [{ id, name, chips }, ...]
    //   id    -> user.id (the Discord id string; this is also what delta() receives)
    //   name  -> user.username or the server nickname
    //   chips -> how many coins they bring to the table. Must be a positive integer and
    //            NOT more than they actually have, since losses are taken from their coins.
    //
    // Players with 0 coins can't play (playPoker throws). New users start with 0 coins,
    // so the lobby should stop broke players from joining.
    // -------------------------------------------------------------------------------
    // Each player brings all of their coins to the table.
    // Users who aren't in the database yet have 0 coins.
    if (users.length < MIN_PLAYERS || users.length > MAX_PLAYERS) {
        await channel.send(`Poker needs ${MIN_PLAYERS} to ${MAX_PLAYERS} players (this room has ${users.length}).`).catch(console.error);
        throw new RangeError(`poker needs ${MIN_PLAYERS}-${MAX_PLAYERS} players, got ${users.length}`);
    }
    const database = await loadDB();
    const bots = new Set(users.filter(user => user.bot).map(user => user.id));
    const players = users.map(user => ({
        id: user.id,
        name: user.username,
        chips: user.bot ? BOT_STACK : database.users.find(u => u.user_id === user.id)?.coins ?? 0,
    }));

    // Stop here with a clear message instead of letting playPoker throw a generic error
    const broke = players.filter(p => !(p.chips > 0));
    if (broke.length > 0) {
        const names = broke.map(p => p.name).join(', ');
        await channel.send(`Poker hand cancelled: ${names} need${broke.length === 1 ? 's' : ''} coins to play.`).catch(console.error);
        throw new Error(`players without coins: ${names}`);
    }

    // -------------------------------------------------------------------------------
    // 2. ANNOUNCE  
    //
    // announce(text) gets one ready-to-print string per game event, e.g.
    //   "Bob posts small blind 5", "Alice raises to 40", "Carl wins 120"
    // It should post it in `channel` so everyone sees it. Nothing in it is secret.
    //
    // The game does NOT await announce, so:
    //   - catch errors inside it: channel.send(text).catch(console.error)
    //   - make annouce collect lines and flush them all at once so discord doesnt through a rate limit
    // -------------------------------------------------------------------------------
    let lines = [];
    const announce = text => { lines.push(text); };
    async function flush() {
        if (lines.length === 0) return;
        const message = lines.join('\n');
        lines = [];
        await channel.send(message).catch(console.error);
    }

    // -------------------------------------------------------------------------------
    // 3. GET ACTION  
    //
    // Called every time it's someone's turn to bet. Must return an OBJECT (not a string
    // or a number):
    //     { type: 'fold' }
    //     { type: 'check' }
    //     { type: 'call' }
    //     { type: 'raise', amount: 40 }   // amount = total to raise up to this round, not "by"
    //     { type: 'allin' }
    //
    // player = { id, name } of whoever is acting
    // view   = what to show them:
    //     hand        their 5 cards; String(card) gives "A♠". SHOW THIS PRIVATELY (ephemeral)
    //     chips       their remaining stack
    //     pot         total in the pot
    //     toCall      chips needed to call
    //     canCheck    true -> show Check instead of Call
    //     canRaise    false -> hide/disable Raise and All in
    //     minRaiseTo / maxRaiseTo   allowed raise range (maxRaiseTo = all in)
    //     error       null, or a message if their last answer was illegal; show it
    //
    // Humans: post what happened since the last turn, then ask with buttons (pokerUI.js).
    // The bot: answer instantly with botAction and DON'T flush, so its moves are posted
    // together with the next human turn instead of as extra messages.
    //
    // Illegal answers are fine: the game re-asks (with view.error set) up to 3 times,
    // then checks or folds for them. Never throw on bad input; throwing ends the hand
    // with no coins moved.
    // -------------------------------------------------------------------------------
    async function getAction(player, view) {
        // only on a fresh turn, not when the game re-asks after an illegal answer
        if (!view.error) announce(formatTurn(player, view));
        if (bots.has(player.id)) return botAction(view);
        await flush();
        return ui.getAction(channel, player, view);
    }

        // -------------------------------------------------------------------------------
    // 4. GET DISCARDS
    //
    // Called once per player in the draw phase. Must RETURN AN ARRAY of card positions
    // (0-4) to throw away. [] keeps the hand. At most view.maxDiscard (3) cards.
    //     [1, 4]   -> swap the 2nd and 5th cards
    //
    // view = { hand, maxDiscard }   (show the hand privately again)
    // Humans pick from a select menu (pokerUI.js); the bot always keeps its hand.
    // -------------------------------------------------------------------------------
    async function getDiscards(player, view) {
        if (bots.has(player.id)) return [];
        await flush();
        return ui.getDiscards(channel, player, view);
    }

    // -------------------------------------------------------------------------------
    // 5. DELTA
    //
    // delta(id, amount) is called once per player at the end of the hand with their net
    // result: +60 if they won 60, -25 if they lost 25. Players who broke even are skipped.
    // It adds `amount` to that user's coins, counts the hand as a win or loss, and saves.
    // The game awaits each call one at a time, so a read -> change -> write on
    // dataBase.json is safe within one game.
    // If anything crashes mid-hand, delta is never called and nobody's coins change.
    // -------------------------------------------------------------------------------
    async function delta(id, amount) {
        if (bots.has(id)) return; // the house bot isn't in the database
        const db = await loadDB();
        const user = db.users.find(u => u.user_id === id);
        user.coins += amount;
        const field = amount > 0 ? 'wins' : 'losses';
        user[field] = (user[field] ?? 0) + 1; // older records may not have these fields yet
        await updateDB(db);
    }

    // -------------------------------------------------------------------------------
    // 6. PLAY + RESULTS
    //
    // playPoker throws if setup is invalid (wrong player count, 0 chips, duplicate ids)
    // or if one of the functions above throws. Either way, no coins move.
    // -------------------------------------------------------------------------------
    try {
        const result = await playPoker(players, {
            smallBlind: SMALL_BLIND,
            bigBlind: BIG_BLIND,
            dealer,
            announce, getAction, getDiscards, delta,
        });
        await flush();
        await channel.send(formatResults(result)).catch(console.error);
        return result;
    } catch (err) {
        console.error(err);
        await channel.send('Poker hand cancelled because of an error. No coins were moved.').catch(() => {});
        throw err; // let the lobby decide what to do
    }
}

// What startPokerGame resolves to (straight from playPoker):
// {
//   pots:    [{ amount: 300, winners: ['<discord id>'] }, ...],   // main pot first, then side pots
//   players: [{ id, name, chips, net, folded, hand, handName }, ...]
//            net      = coins won (+) or lost (-) this hand
//            hand     = cards shown at showdown, or null if they folded / no showdown
//            handName = e.g. "two pair", or null
// }
// After this, the lobby puts everyone back in the Badger Den.