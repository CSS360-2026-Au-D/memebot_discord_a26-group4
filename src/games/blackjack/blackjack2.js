import { Deck } from '../cards/Deck.js';
import { Player } from '../player.js';

const MIN_BET = 10;

/**
 * Represents a blackjack table.
 */
export class Table {
  /** @type {import('../player.js').Player[]} */
  players = [];

  /**
   * Checks whether there are no players at the table.
   * @returns {boolean} True if the players array is empty, false otherwise.
   */
  isEmpty() {
    return this.players.length === 0;
  }
}

export const table = new Table();

/**
 * Handles a Discord message for joining the blackjack table.
 * Checks whether the player has enough credits for the minimum bet (10),
 * but lets them join regardless until the hard check is wired up later.
 * @param {import('discord.js').Message} message
 * @returns {Promise<boolean>} True if the player joined, false otherwise.
 */
export async function handleJoin(message) {
  if (message.author.bot) return false;
  if (message.content.trim().toLowerCase() !== 'join') return false;

  const alreadyJoined = table.players.some(
    (p) => p.username === message.author.id || p.username === message.author.username
  );
  if (alreadyJoined) {
    await message.reply('You are already at the table.');
    return false;
  }

  const player = new Player(message.author.id);
  const hasEnoughCredits = player.tokens >= MIN_BET;

  // TODO: Wire up hard check and reject players below MIN_BET later.
  table.players.push(player);

  if (!hasEnoughCredits) {
    await message.reply(
      `${message.author.username} joined the table (warning: ${player.tokens} credits is below the minimum bet of ${MIN_BET}).`
    );
  } else {
    await message.reply(`${message.author.username} joined the table.`);
  }

  return true;
}

export const dealer = new Player('dealer');

export const shoe = new Deck(3);
shoe.shuffle();

/**
 * Calculates the blackjack score for a hand of Cards (aces count as 11 or 1).
 * @param {import('../cards/Card.js').Card[]} hand
 * @returns {number}
 */
export function calculateScore(hand) {
  let score = 0;
  let aces = 0;

  for (const card of hand) {
    if (card.rank === 14) {
      aces += 1;
      score += 11;
    } else if (card.rank >= 11) {
      score += 10;
    } else {
      score += card.rank;
    }
  }

  while (score > 21 && aces > 0) {
    score -= 10;
    aces -= 1;
  }

  return score;
}

/**
 * Prompts each player at the table to place a bet before cards are dealt.
 * @param {import('discord.js').TextBasedChannel} channel
 * @param {number} [timeoutMs=30000]
 */
export async function promptBets(channel, timeoutMs = 30000) {
  for (const player of table.players) {
    await channel.send(
      `${player.username}, place your bet (minimum ${MIN_BET}, you have ${player.tokens} credits):`
    );

    const collected = await channel.awaitMessages({
      filter: (m) =>
        !m.author.bot &&
        (m.author.id === player.username || m.author.username === player.username),
      max: 1,
      time: timeoutMs,
    });

    const reply = collected.first();
    const amount = reply ? Number.parseInt(reply.content.trim(), 10) : NaN;

    if (!Number.isInteger(amount) || amount < MIN_BET) {
      player.bet = MIN_BET;
      await channel.send(
        `Invalid or no bet received. Defaulting ${player.username}'s bet to ${MIN_BET}.`
      );
    } else {
      player.bet = amount;
      await channel.send(`${player.username} placed a bet of ${player.bet} credits.`);
    }
  }
}

/**
 * Prompts players for bets, then deals two passes of one card per player followed by the dealer.
 * Reveals every card except the dealer's second card.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function dealInitialCards(channel) {
  if (table.isEmpty()) {
    await channel.send('No players at the table to deal to.');
    return;
  }

  await promptBets(channel);

  const dealOne = async (target, hideCard = false) => {
    const [card] = shoe.draw(1);
    if (!card) {
      throw new Error('Shoe is out of cards.');
    }
    target.hand.push(card);
    target.score = calculateScore(target.hand);
    const label = hideCard ? '❓ (hidden)' : card.toString();
    await channel.send(`${target.username} was dealt ${label}`);
  };

  // Pass 1: each player one by one, then dealer (all revealed)
  for (const player of table.players) {
    await dealOne(player, false);
  }
  await dealOne(dealer, false);

  // Pass 2: each player one by one (revealed), then dealer (hidden)
  for (const player of table.players) {
    await dealOne(player, false);
  }
  await dealOne(dealer, true);
}

/**
 * Discord messageCreate handler for blackjack2.
 * Listens for "join" to add players and "start" to deal the initial cards.
 * @param {import('discord.js').Message} message
 */
export async function handleMessage(message) {
  if (message.author.bot) return;

  const content = message.content.trim().toLowerCase();
  if (content === 'join') {
    await handleJoin(message);
  } else if (content === 'start') {
    await dealInitialCards(message.channel);
  }
}
