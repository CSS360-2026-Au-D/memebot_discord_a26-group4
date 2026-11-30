import { Deck } from '../cards/Deck.js';
import { Player } from '../player.js';
import { loadDB, updateDB, createUser } from '../../helpers/manDataBase.js';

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
let roundInProgress = false;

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

  if (roundInProgress) {
    await message.reply('A round is already in progress. Please wait until it finishes to join.');
    return false;
  }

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

export let shoe = new Deck(3);
shoe.shuffle();

/**
 * Replaces and shuffles the three-deck shoe.
 */
export function reshuffleShoe() {
  shoe = new Deck(3);
  shoe.shuffle();
}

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
  if (roundInProgress) {
    await channel.send('A round is already in progress.');
    return;
  }

  if (table.isEmpty()) {
    await channel.send('No players at the table to deal to.');
    return;
  }

  roundInProgress = true;
  try {
    await promptBets(channel);

    const dealOne = async (target, hideCard = false) => {
      const card = drawCardToHand(target.hand);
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

    const roundEnded = await checkNatural21(channel);
    if (roundEnded) {
      await endGame(channel);
      return;
    }

    await playPlayerTurns(channel);
    await playDealerTurn(channel);
    await settleAndDisplayResults(channel);
    await endGame(channel);
  } finally {
    roundInProgress = false;
  }
}

/**
 * Ends the blackjack game after a round completes and resets the table and dealer.
 * Reshuffles the shoe if fewer than 25% of cards remain.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function endGame(channel) {
  table.players = [];
  dealer.hand = [];
  dealer.score = 0;
  roundInProgress = false;
  if (shoe.size < shoe.capacity * 0.25) {
    reshuffleShoe();
    await channel.send('Shoe reshuffled.');
  }
  await channel.send('Game over! Type `join` to start a new game.');
}

/**
 * Adds won tokens to the player's coins in dataBase.json.
 * @param {string} userId
 * @param {number} amount
 */
async function awardTokensToDB(userId, amount) {
  const database = await loadDB();
  let user = database.users.find((u) => u.user_id === userId || u.username === userId);
  if (!user) {
    user = createUser(userId);
    database.users.push(user);
  }
  user.coins = (user.coins ?? 0) + amount;
  await updateDB(database);
}

/**
 * Checks for natural 21 after the initial two-card deal.
 * - Dealer has 21 and no players do: dealer wins and each player loses.
 * - Dealer has 21 and a player does: push for that player, other players lose.
 * - Dealer does not have 21: any player with 21 wins and is removed from the table.
 * @param {import('discord.js').TextBasedChannel} channel
 * @returns {Promise<boolean>} True if the round ended immediately (dealer had 21 or no players remain).
 */
export async function checkNatural21(channel) {
  const isNatural21 = (p) => p.hand.length === 2 && p.score === 21;
  const dealerHas21 = isNatural21(dealer);

  if (dealerHas21) {
    const dealerCards = dealer.hand.map((c) => c.toString()).join(', ');
    await channel.send(`Dealer reveals natural 21 (${dealerCards})!`);

    const anyPlayerHas21 = table.players.some(isNatural21);
    if (!anyPlayerHas21) {
      await channel.send('Dealer wins! All players lose.');
    } else {
      for (const player of table.players) {
        if (isNatural21(player)) {
          await channel.send(`${player.username} also has natural 21 — push!`);
        } else {
          await channel.send(`${player.username} loses.`);
        }
      }
    }

    table.players = [];
    return true;
  }

  const winners = table.players.filter(isNatural21);
  for (const winner of winners) {
    const payout = winner.bet * 2.5;
    winner.tokens += payout;
    await awardTokensToDB(winner.username, payout);
    await channel.send(
      `${winner.username} has natural 21 and wins ${payout} tokens! Removed from the table.`
    );
  }
  table.players = table.players.filter((p) => !isNatural21(p));

  return table.isEmpty();
}

/**
 * Formats a hand of cards for display.
 * @param {import('../cards/Card.js').Card[]} hand
 * @returns {string}
 */
function formatHand(hand) {
  return hand.map((c) => c.toString()).join(', ');
}

/**
 * Checks whether a two-card hand can be split (same rank or both 10-value cards).
 * @param {import('../cards/Card.js').Card[]} hand
 * @returns {boolean}
 */
export function canSplitPair(hand) {
  if (hand.length !== 2) return false;
  const blackjackValue = (c) => (c.rank >= 10 && c.rank <= 13 ? 10 : c.rank);
  return blackjackValue(hand[0]) === blackjackValue(hand[1]);
}

/**
 * Draws a single card from the shoe (reshuffling if empty) and pushes it onto the given hand.
 * @param {import('../cards/Card.js').Card[]} hand
 * @returns {import('../cards/Card.js').Card}
 */
function drawCardToHand(hand) {
  if (shoe.size === 0) {
    reshuffleShoe();
  }
  const [card] = shoe.draw(1);
  hand.push(card);
  return card;
}

/**
 * Prompts each remaining player at the table to hit, stand, or split (when applicable)
 * until they bust, reach 21, or stand. Plays out split hands sequentially.
 * @param {import('discord.js').TextBasedChannel} channel
 * @param {number} [timeoutMs=30000]
 */
export async function playPlayerTurns(channel, timeoutMs = 30000) {
  for (const player of table.players) {
    const hands = [player.hand];
    const handBets = [player.bet];

    for (let handIndex = 0; handIndex < hands.length; handIndex++) {
      const currentHand = hands[handIndex];
      let score = calculateScore(currentHand);
      player.hand = currentHand;
      player.score = score;

      while (score < 21) {
        const splittable = canSplitPair(currentHand);
        const handLabel = hands.length > 1 ? ` (Hand ${handIndex + 1})` : '';
        const splitOption = splittable ? ', or `split`' : '';

        await channel.send(
          `${player.username}${handLabel}: ${formatHand(currentHand)} (Score: ${score}) — type \`hit\`, \`stand\`${splitOption}:`
        );

        const collected = await channel.awaitMessages({
          filter: (m) =>
            !m.author.bot &&
            (m.author.id === player.username || m.author.username === player.username),
          max: 1,
          time: timeoutMs,
        });

        const reply = collected.first();
        const action = reply ? reply.content.trim().toLowerCase() : 'stand';

        if (action === 'hit') {
          const card = drawCardToHand(currentHand);
          score = calculateScore(currentHand);
          player.score = score;
          await channel.send(
            `${player.username}${handLabel} hits and draws ${card} (Score: ${score}).`
          );

          if (score > 21) {
            await channel.send(`${player.username}${handLabel} busted with ${score}!`);
            break;
          }
          if (score === 21) {
            await channel.send(`${player.username}${handLabel} reached 21!`);
            break;
          }
        } else if (action === 'stand') {
          await channel.send(`${player.username}${handLabel} stands at ${score}.`);
          break;
        } else if (action === 'split' && splittable) {
          const secondCard = currentHand.pop();
          const newHand = [secondCard];
          drawCardToHand(currentHand);
          drawCardToHand(newHand);

          hands.splice(handIndex + 1, 0, newHand);
          handBets.splice(handIndex + 1, 0, player.bet);

          score = calculateScore(currentHand);
          player.score = score;

          await channel.send(
            `${player.username} split! Hand ${handIndex + 1}: ${formatHand(currentHand)} (Score: ${score}) | Hand ${handIndex + 2}: ${formatHand(newHand)} (Score: ${calculateScore(newHand)}). Playing Hand ${handIndex + 1} first.`
          );
        } else {
          await channel.send(
            `Invalid action. Please type \`hit\`, \`stand\`${splitOption}.`
          );
        }
      }
    }

    player.splitHands = hands.map((cards, idx) => ({
      cards,
      score: calculateScore(cards),
      bet: handBets[idx],
    }));
  }
}

/**
 * Reveals the dealer's second card and draws until the dealer busts or reaches 17+.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function playDealerTurn(channel) {
  dealer.score = calculateScore(dealer.hand);
  await channel.send(
    `Dealer reveals second card (${dealer.hand[1]}): ${formatHand(dealer.hand)} (Score: ${dealer.score})`
  );

  while (dealer.score < 17) {
    const card = drawCardToHand(dealer.hand);
    dealer.score = calculateScore(dealer.hand);
    await channel.send(
      `Dealer draws ${card}: ${formatHand(dealer.hand)} (Score: ${dealer.score})`
    );
  }

  if (dealer.score > 21) {
    await channel.send(`Dealer busts with ${dealer.score}!`);
  } else {
    await channel.send(`Dealer stands at ${dealer.score}.`);
  }
}

/**
 * Settles all remaining player hands against the dealer, awards 2x bet to winners,
 * and updates a message in the channel with the final results.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function settleAndDisplayResults(channel) {
  const resultsMessage = await channel.send('Calculating final results...');
  const lines = [
    `**Final Results**`,
    `Dealer: ${formatHand(dealer.hand)} (Score: ${dealer.score}${dealer.score > 21 ? ' - Bust' : ''})`,
  ];

  for (const player of table.players) {
    const hands = player.splitHands ?? [
      { cards: player.hand, score: player.score, bet: player.bet },
    ];

    for (let i = 0; i < hands.length; i++) {
      const hand = hands[i];
      const handLabel = hands.length > 1 ? ` (Hand ${i + 1})` : '';

      if (hand.score > 21) {
        lines.push(
          `${player.username}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Bust, loses.`
        );
      } else if (dealer.score > 21 || hand.score > dealer.score) {
        const payout = hand.bet * 2;
        player.tokens += payout;
        await awardTokensToDB(player.username, payout);
        lines.push(
          `${player.username}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Wins ${payout} tokens!`
        );
      } else if (hand.score === dealer.score) {
        lines.push(
          `${player.username}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Push.`
        );
      } else {
        lines.push(
          `${player.username}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Loses.`
        );
      }
    }
  }

  await resultsMessage.edit(lines.join('\n'));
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
