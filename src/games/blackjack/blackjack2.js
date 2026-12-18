import { EmbedBuilder } from 'discord.js';
import { Deck } from '../cards/Deck.js';
import { Player } from '../player.js';
import { loadDB, updateDB, createUser, recordGameResult } from '../../helpers/manDataBase.js';
import {
  buildBetRows,
  buildTurnRows,
  awaitBetInput,
  awaitTurnAction,
} from './blackjackUI.js';
import {
  RIG_SCENARIOS,
  normalizeScenarioName,
  resolveScenario,
  listRigScenarios,
  buildRiggedDrawOrder,
  createRiggedDeck,
  createScenarioDeck,
  formatRigHelp,
} from './rigging.js';

export {
  RIG_SCENARIOS,
  listRigScenarios,
  buildRiggedDrawOrder,
  createRiggedDeck,
  createScenarioDeck,
};

const MIN_BET = 10;
const MAX_BET_ATTEMPTS = 3;
const MAX_EVENT_LOG = 10;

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
let gameMessage = null;
let eventLog = [];
let dealerHidden = true;
let currentTurnPlayer = null;
let lastEmbedTitle = '♠️♥️ Blackjack ♣️♦️';
let lastEmbedColor = 'Blurple';
let pendingRig = null;
let shoeWasRigged = false;

/**
 * Formats a player's display name, falling back to username/mention if displayName is unset.
 * @param {import('../player.js').Player} player
 * @returns {string}
 */
function formatPlayerName(player) {
  if (player.displayName) return player.displayName;
  return /^\d+$/.test(player.username) ? `<@${player.username}>` : player.username;
}

/**
 * Builds embed fields representing the dealer and all players at the table.
 * @returns {import('discord.js').APIEmbedField[]}
 */
function buildTableFields() {
  const fields = [];

  if (dealer.hand.length > 0) {
    const hideSecond = dealerHidden && dealer.hand.length >= 2;
    const cardsText = hideSecond
      ? `${dealer.hand[0].toString()}, ❓ (hidden)`
      : formatHand(dealer.hand);
    const scoreText = hideSecond
      ? `${calculateScore([dealer.hand[0]])}+`
      : `${dealer.score}${dealer.score > 21 ? ' - Bust' : ''}`;
    fields.push({
      name: `Dealer (Score: ${scoreText})`,
      value: `${cardsText}\n\u200B`,
      inline: true,
    });
  }

  for (const player of table.players) {
    const hands = player.splitHands ?? [
      { cards: player.hand, score: player.score, bet: player.bet },
    ];

    hands.forEach((hand, idx) => {
      const handLabel = hands.length > 1 ? ` (Hand ${idx + 1})` : '';
      const cardsText = hand.cards.length > 0 ? formatHand(hand.cards) : 'Waiting for deal...';
      const scorePart = hand.cards.length > 0 ? `Score: ${hand.score}` : `Credits: ${player.tokens}`;
      const betPart = hand.bet > 0 ? `Bet: ${hand.bet}` : 'Bet: pending';
      fields.push({
        name: `${formatPlayerName(player)}${handLabel}`,
        value: `${cardsText}\n\n${scorePart} | ${betPart}\n\u200B`,
        inline: true,
      });
    });
  }

  return fields;
}

/**
 * Builds the turn order section showing all players with a green dot underneath the active player.
 * @returns {string | null}
 */
function buildTurnSection() {
  if (!currentTurnPlayer || table.players.length === 0) return null;
  const lines = table.players.map((p) => {
    const name = formatPlayerName(p);
    return p === currentTurnPlayer ? `${name}\n\u2003🟢` : name;
  });
  return `**Current Turn**\n${lines.join('\n')}`;
}

/**
 * Sends or edits the active blackjack2 game embed with the latest event, table state, and components.
 * @param {import('discord.js').TextBasedChannel} channel
 * @param {object} [options]
 * @param {string} [options.title]
 * @param {import('discord.js').ColorResolvable} [options.color]
 * @param {string} [options.event]
 * @param {string} [options.prompt]
 * @param {string} [options.footer]
 * @param {import('discord.js').ActionRowBuilder[]} [options.components=[]]
 * @param {boolean} [options.resetLog=false]
 */
async function updateGameEmbed(
  channel,
  { title, color, event, prompt, footer, components = [], resetLog = false } = {}
) {
  if (resetLog) {
    eventLog = [];
  }
  if (title) lastEmbedTitle = title;
  if (color) lastEmbedColor = color;
  if (event) {
    const formattedLines = event
      .split('\n')
      .filter((line) => line.trim().length > 0)
      .map((line) => (line.startsWith('- ') ? line : `- ${line}`));
    eventLog.push(...formattedLines);
    if (eventLog.length > MAX_EVENT_LOG) {
      eventLog = eventLog.slice(-MAX_EVENT_LOG);
    }
  }

  const parts = [];
  if (eventLog.length > 0) {
    parts.push(`**Events**\n${eventLog.join('\n')}`);
  }
  const turnSection = buildTurnSection();
  if (turnSection) {
    parts.push(turnSection);
  }
  if (prompt) {
    parts.push(`**${prompt}**`);
  }

  const fields = buildTableFields();
  let description = parts.join('\n\n') || '**Events**\nWaiting for game events...';
  if (fields.length > 0) {
    description += '\n\n**Scores**';
  }

  const embed = new EmbedBuilder()
    .setTitle(lastEmbedTitle)
    .setColor(lastEmbedColor)
    .setDescription(description);

  if (fields.length > 0) {
    embed.addFields(fields);
  }
  if (footer) {
    embed.setFooter({ text: footer });
  }

  const payload = { embeds: [embed], components };

  if (!gameMessage) {
    gameMessage = await channel.send(payload);
  } else {
    try {
      await gameMessage.edit(payload);
    } catch {
      gameMessage = await channel.send(payload);
    }
  }
}

/**
 * Validates and adds a user to the blackjack table when eligible.
 * @param {{ id: string, username: string, displayName?: string, bot?: boolean }} user
 * @returns {{ ok: boolean, player?: import('../player.js').Player, message: string }}
 */
function addPlayerToTable({ id, username, displayName }) {
  if (roundInProgress) {
    return {
      ok: false,
      message: 'A round is already in progress. Please wait until it finishes to join.',
    };
  }

  const alreadyJoined = table.players.some(
    (p) => p.username === id || p.username === username
  );
  if (alreadyJoined) {
    return { ok: false, message: 'You are already at the table.' };
  }

  const player = new Player(id);
  player.displayName = displayName ?? username;

  if (!Number.isFinite(player.tokens) || player.tokens < MIN_BET) {
    return {
      ok: false,
      message: `${username} cannot join the table: you have ${player.tokens} credits, which is below the minimum bet of ${MIN_BET}.`,
    };
  }

  table.players.push(player);
  return { ok: true, player, message: `${username} joined the table.` };
}

/**
 * Handles a Discord message for joining the blackjack table.
 * Rejects players who do not have enough credits for the minimum bet (10).
 * @param {import('discord.js').Message} message
 * @returns {Promise<boolean>} True if the player joined, false otherwise.
 */
export async function handleJoin(message) {
  if (message.author.bot) return false;
  if (message.content.trim().toLowerCase() !== 'join') return false;

  const result = addPlayerToTable({
    id: message.author.id,
    username: message.author.username,
    displayName: message.member?.displayName ?? message.author.displayName ?? message.author.username,
  });
  await message.reply(result.message);
  return result.ok;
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
 * Clears any armed blackjack rig so the next game uses a normal shuffled shoe.
 */
export function clearBlackjackRig() {
  pendingRig = null;
}

/**
 * Returns a copy of the currently armed blackjack rig, or null if none is set.
 * @returns {{ scenario: string, description: string } | null}
 */
export function getBlackjackRig() {
  if (!pendingRig) return null;
  return {
    scenario: pendingRig.scenario,
    description: pendingRig.description,
  };
}

/**
 * Arms one of the 7 rigged scenarios for the next blackjack game (or clears the rig).
 * Rejects the rig if a game is already open or a round is in progress.
 * @param {string} scenarioInput
 * @returns {{ ok: boolean, scenario?: string, description?: string, cleared?: boolean, reason?: string, message?: string }}
 */
export function rigBlackjack(scenarioInput) {
  if (roundInProgress) {
    return {
      ok: false,
      reason: 'round-in-progress',
      message:
        'A blackjack round is already in progress. Rig commands must be run before a game is opened and started.',
    };
  }
  if (!table.isEmpty()) {
    return {
      ok: false,
      reason: 'game-open',
      message: `A blackjack game is already open (${table.players.length} player(s) at the table). Rig commands must be run before a game is opened and started.`,
    };
  }

  const normalized = normalizeScenarioName(scenarioInput);
  if (['clear', 'reset', 'off', 'none'].includes(normalized)) {
    pendingRig = null;
    return {
      ok: true,
      cleared: true,
      message: 'Cleared pending blackjack rig. Next game will use a normal shuffled shoe.',
    };
  }

  const scenario = resolveScenario(scenarioInput);
  if (!scenario) {
    return {
      ok: false,
      reason: 'invalid-scenario',
      message: `Unknown blackjack rig scenario: "${String(scenarioInput ?? '').trim()}". Type \`rig blackjack help\` to see available scenarios.`,
    };
  }

  pendingRig = {
    scenario,
    description: RIG_SCENARIOS[scenario].description,
  };
  return {
    ok: true,
    scenario: pendingRig.scenario,
    description: pendingRig.description,
  };
}

/**
 * Handles the Discord message command `rig blackjack <scenario>` before a game is opened and started.
 * @param {import('discord.js').Message} message
 * @returns {Promise<boolean>} True if the command was handled successfully, false otherwise.
 */
export async function handleRig(message) {
  if (message.author?.bot) return false;
  const match = message.content.trim().match(/^rig\s+blackjack(?:\s+(.*))?$/i);
  if (!match) return false;

  const rawArg = (match[1] ?? '').trim();
  const normalized = normalizeScenarioName(rawArg);

  if (!normalized || normalized === 'help' || normalized === 'list') {
    const statusLine = pendingRig
      ? `Currently armed: **${pendingRig.scenario}** — ${pendingRig.description}\n\n`
      : '';
    await message.reply(`${statusLine}${formatRigHelp()}`);
    return true;
  }

  if (normalized === 'status') {
    const statusMsg = pendingRig
      ? `Blackjack rig is armed for **${pendingRig.scenario}** — ${pendingRig.description}`
      : 'No blackjack rig is currently set.';
    await message.reply(statusMsg);
    return true;
  }

  const result = rigBlackjack(rawArg);
  if (!result.ok) {
    await message.reply(result.message);
    return false;
  }

  if (result.cleared) {
    await message.reply(result.message);
    return true;
  }

  await message.reply(
    `Blackjack rigged for the next game: **${result.scenario}** — ${result.description}\nClick **Start Blackjack** in a Badger Den room to play it.`
  );
  return true;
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
 * Parses a whole non-negative integer bet amount from user input.
 * @param {string} input
 * @returns {number}
 */
function parseBetAmount(input) {
  const trimmed = String(input ?? '').trim();
  if (!/^\d+$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

/**
 * Prompts each player at the table to place a bet before cards are dealt.
 * Rejects invalid bets, bets below MIN_BET, and bets exceeding the player's available credits.
 * Removes players who cannot meet MIN_BET or fail to place a valid bet.
 * @param {import('discord.js').TextBasedChannel} channel
 * @param {number} [timeoutMs=30000]
 */
export async function promptBets(channel, timeoutMs = 30000) {
  for (const player of [...table.players]) {
    await syncPlayerTokensFromDB(player);
    const name = formatPlayerName(player);

    if (!Number.isFinite(player.tokens) || player.tokens < MIN_BET) {
      table.players = table.players.filter((p) => p !== player);
      await updateGameEmbed(channel, {
        event: `${name} does not have enough credits (${player.tokens}) for the minimum bet of ${MIN_BET} and was removed from the table.`,
      });
      continue;
    }

    currentTurnPlayer = player;
    let placedBet = false;
    let timedOut = false;

    for (let attempt = 0; attempt < MAX_BET_ATTEMPTS; attempt++) {
      await updateGameEmbed(channel, {
        title: '♠️♥️ Blackjack — Betting ♣️♦️',
        color: 'Blurple',
        prompt: `${name}, place your bet (minimum ${MIN_BET}, you have ${player.tokens} credits):`,
        components: buildBetRows(player, MIN_BET),
      });

      const rawBet = await awaitBetInput(gameMessage, player, name, timeoutMs, MIN_BET);
      if (rawBet === null) {
        timedOut = true;
        await updateGameEmbed(channel, {
          event: `No bet received from ${name}. ${name} was removed from the round.`,
        });
        break;
      }

      const amount = parseBetAmount(rawBet);
      if (!Number.isInteger(amount) || amount < MIN_BET) {
        await updateGameEmbed(channel, {
          event: `Bet rejected for ${name}: bet must be a whole number of at least ${MIN_BET} credits.`,
        });
        continue;
      }

      if (amount > player.tokens) {
        await updateGameEmbed(channel, {
          event: `Bet rejected for ${name}: ${amount} credits exceeds your balance of ${player.tokens} credits.`,
        });
        continue;
      }

      player.bet = amount;
      await applyTokenDelta(player, -amount);
      placedBet = true;
      await updateGameEmbed(channel, {
        event: `${name} placed a bet of ${player.bet} credits.`,
      });
      break;
    }

    if (!placedBet) {
      table.players = table.players.filter((p) => p !== player);
      if (!timedOut) {
        await updateGameEmbed(channel, {
          event: `${name} failed to place a valid bet and was removed from the round.`,
        });
      }
    }
  }
  currentTurnPlayer = null;
}

/**
 * Prompts players for bets, then deals two passes of one card per player followed by the dealer.
 * Reveals every card except the dealer's second card.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function dealInitialCards(channel) {
  if (roundInProgress) {
    await channel.send({
      embeds: [
        new EmbedBuilder()
          .setColor('Yellow')
          .setDescription('A round is already in progress.'),
      ],
    });
    return;
  }

  if (table.isEmpty()) {
    await channel.send({
      embeds: [
        new EmbedBuilder()
          .setColor('Yellow')
          .setDescription('No players at the table to deal to.'),
      ],
    });
    return;
  }

  let riggedNotice;
  if (pendingRig) {
    const { scenario, deck } = createScenarioDeck(pendingRig.scenario, table.players.length);
    shoe = deck;
    shoeWasRigged = true;
    riggedNotice = `Rigged scenario active: ${scenario}`;
    pendingRig = null;
  }

  roundInProgress = true;
  gameMessage = null;
  dealerHidden = true;
  currentTurnPlayer = null;

  try {
    await updateGameEmbed(channel, {
      title: '♠️♥️ Blackjack — Betting ♣️♦️',
      color: 'Blurple',
      event: riggedNotice ? `New round started!\n${riggedNotice}` : 'New round started!',
      resetLog: true,
    });

    await promptBets(channel);

    if (table.isEmpty()) {
      await endGame(channel);
      return;
    }

    const dealOne = async (target, hideCard = false) => {
      const card = drawCardToHand(target.hand);
      target.score = calculateScore(target.hand);
      const label = hideCard ? '❓ (hidden)' : card.toString();
      const targetName = target === dealer ? 'Dealer' : formatPlayerName(target);
      await updateGameEmbed(channel, {
        title: '♠️♥️ Blackjack — Dealing ♣️♦️',
        event: `${targetName} was dealt ${label}`,
      });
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
    if (shoeWasRigged) {
      reshuffleShoe();
      shoeWasRigged = false;
    }
  }
}

function resetTableState() {
  table.players = [];
  dealer.hand = [];
  dealer.score = 0;
  roundInProgress = false;
  dealerHidden = true;
  currentTurnPlayer = null;
  gameMessage = null;
  eventLog = [];
}

/**
 * Ends the blackjack game after a round completes and resets the table and dealer.
 * Reshuffles the shoe if fewer than 25% of cards remain or if a rigged shoe was used.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function endGame(channel) {
  currentTurnPlayer = null;
  let reshuffledEvent;
  if (shoe.size < shoe.capacity * 0.25) {
    reshuffleShoe();
    reshuffledEvent = 'Shoe reshuffled.';
  } else if (shoeWasRigged) {
    reshuffleShoe();
  }
  shoeWasRigged = false;

  await updateGameEmbed(channel, {
    event: reshuffledEvent,
    footer: 'Game over! Use the room panel to play again.',
  });

  resetTableState();
}

/**
 * Starts a full Blackjack round in a Badger Den room for the provided users.
 * Seats eligible players (>= MIN_BET), notifies about ineligible ones, and runs the round.
 * @param {import('discord.js').TextBasedChannel} channel
 * @param {Array<{ id: string, username: string, displayName?: string, bot?: boolean }>} users
 * @returns {Promise<boolean>} True if a round ran, false if it could not start.
 */
export async function startBlackjackGame(channel, users) {
  if (roundInProgress || !table.isEmpty()) {
    await channel.send({
      embeds: [
        new EmbedBuilder()
          .setColor('Yellow')
          .setDescription('A blackjack game is already in progress.'),
      ],
    });
    return false;
  }

  const notices = [];
  for (const user of users) {
    if (user?.bot) continue;
    const result = addPlayerToTable({
      id: user.id,
      username: user.username,
      displayName: user.displayName ?? user.username,
    });
    if (!result.ok) {
      notices.push(result.message);
    }
  }

  if (notices.length > 0) {
    await channel.send({
      embeds: [new EmbedBuilder().setColor('Yellow').setDescription(notices.join('\n'))],
    });
  }

  if (table.isEmpty()) {
    if (notices.length === 0) {
      await channel.send({
        embeds: [
          new EmbedBuilder()
            .setColor('Yellow')
            .setDescription('No players at the table to deal to.'),
        ],
      });
    }
    return false;
  }

  try {
    await dealInitialCards(channel);
    return true;
  } catch (err) {
    resetTableState();
    throw err;
  }
}

/**
 * Finds a user record in the loaded database by user_id or username.
 * @param {{ users: Array<object> }} database
 * @param {string} userId
 * @returns {object | undefined}
 */
function findDBUser(database, userId) {
  return database.users.find((u) => u.user_id === userId || u.username === userId);
}

/**
 * Refreshes player.tokens from dataBase.json when a matching user record exists.
 * @param {import('../player.js').Player} player
 */
async function syncPlayerTokensFromDB(player) {
  const database = await loadDB();
  const user = findDBUser(database, player.username);
  if (user) {
    player.tokens = user.coins ?? user.tokens ?? 0;
  }
}

/**
 * Applies a signed coin delta to the user's coins in dataBase.json, clamping at 0.
 * @param {string} userId
 * @param {number} delta
 */
async function updateTokensInDB(userId, delta) {
  const database = await loadDB();
  let user = findDBUser(database, userId);
  if (!user) {
    user = createUser(userId);
    database.users.push(user);
  }
  user.coins = Math.max(0, (user.coins ?? 0) + delta);
  await updateDB(database);
}

/**
 * Updates both the in-memory player tokens and dataBase.json coins by the same delta.
 * @param {import('../player.js').Player} player
 * @param {number} delta
 */
async function applyTokenDelta(player, delta) {
  player.tokens = Math.max(0, player.tokens + delta);
  await updateTokensInDB(player.username, delta);
}

/**
 * Checks for natural 21 after the initial two-card deal.
 * - Dealer has 21 and no players do: dealer wins and each player loses.
 * - Dealer has 21 and a player does: push (bet refunded) for that player, other players lose.
 * - Dealer does not have 21: any player with 21 wins 2.5x bet and is removed from the table.
 * @param {import('discord.js').TextBasedChannel} channel
 * @returns {Promise<boolean>} True if the round ended immediately (dealer had 21 or no players remain).
 */
export async function checkNatural21(channel) {
  const isNatural21 = (p) => p.hand.length === 2 && p.score === 21;
  const dealerHas21 = isNatural21(dealer);

  if (dealerHas21) {
    dealerHidden = false;
    const dealerCards = dealer.hand.map((c) => c.toString()).join(', ');
    const outcomes = [`Dealer reveals natural 21 (${dealerCards})!`];

    const anyPlayerHas21 = table.players.some(isNatural21);
    if (!anyPlayerHas21) {
      for (const player of table.players) {
        await recordGameResult(player.username, 'loss');
      }
      outcomes.push('Dealer wins! All players lose.');
    } else {
      for (const player of table.players) {
        const name = formatPlayerName(player);
        if (isNatural21(player)) {
          await applyTokenDelta(player, player.bet);
          outcomes.push(`${name} also has natural 21 — push!`);
        } else {
          await recordGameResult(player.username, 'loss');
          outcomes.push(`${name} loses.`);
        }
      }
    }

    await updateGameEmbed(channel, {
      title: '♠️♥️ Blackjack — Natural 21 ♣️♦️',
      color: anyPlayerHas21 ? 'Yellow' : 'Red',
      event: outcomes.join('\n'),
    });

    table.players = [];
    return true;
  }

  const winners = table.players.filter(isNatural21);
  if (winners.length > 0) {
    const winEvents = [];
    for (const winner of winners) {
      const payout = Math.floor(winner.bet * 2.5);
      await applyTokenDelta(winner, payout);
      await recordGameResult(winner.username, 'win');
      winEvents.push(
        `${formatPlayerName(winner)} has natural 21 and wins ${payout} tokens! Removed from the table.`
      );
    }
    table.players = table.players.filter((p) => !isNatural21(p));
    await updateGameEmbed(channel, {
      title: '♠️♥️ Blackjack — Natural 21 ♣️♦️',
      color: table.isEmpty() ? 'Green' : 'Blurple',
      event: winEvents.join('\n'),
    });
  }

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
    currentTurnPlayer = player;
    const name = formatPlayerName(player);
    const hands = [player.hand];
    const handBets = [player.bet];

    const syncSplitHands = () => {
      player.splitHands = hands.map((cards, idx) => ({
        cards,
        score: calculateScore(cards),
        bet: handBets[idx],
      }));
    };

    for (let handIndex = 0; handIndex < hands.length; handIndex++) {
      const currentHand = hands[handIndex];
      let score = calculateScore(currentHand);
      player.hand = currentHand;
      player.score = score;
      syncSplitHands();

      while (score < 21) {
        const splittable = canSplitPair(currentHand);
        const additionalBet = handBets[handIndex] ?? player.bet;
        const canAffordSplit = player.tokens >= additionalBet;
        const canSplit = splittable && canAffordSplit;
        const handLabel = hands.length > 1 ? ` (Hand ${handIndex + 1})` : '';

        await updateGameEmbed(channel, {
          title: '♠️♥️ Blackjack — Player Turns ♣️♦️',
          color: 'Blurple',
          prompt: `${name}${handLabel}: ${formatHand(currentHand)} (Score: ${score}) — choose an action:`,
          components: buildTurnRows({ canSplit }),
        });

        const choice = await awaitTurnAction(gameMessage, player, name, timeoutMs);
        const action = choice ? choice.trim().toLowerCase() : 'stand';

        if (action === 'hit') {
          const card = drawCardToHand(currentHand);
          score = calculateScore(currentHand);
          player.score = score;
          syncSplitHands();

          if (score > 21) {
            await updateGameEmbed(channel, {
              event: `${name}${handLabel} hits, draws ${card}, and busts with ${score}!`,
            });
            break;
          }
          if (score === 21) {
            await updateGameEmbed(channel, {
              event: `${name}${handLabel} hits, draws ${card}, and reaches 21!`,
            });
            break;
          }
          await updateGameEmbed(channel, {
            event: `${name}${handLabel} hits and draws ${card} (Score: ${score}).`,
          });
        } else if (action === 'stand') {
          await updateGameEmbed(channel, {
            event: `${name}${handLabel} stands at ${score}.`,
          });
          break;
        } else if (action === 'split' && splittable) {
          if (!canAffordSplit) {
            await updateGameEmbed(channel, {
              event: `${name} does not have enough credits to split (needs ${additionalBet} credits, has ${player.tokens}).`,
            });
            continue;
          }

          await applyTokenDelta(player, -additionalBet);
          const secondCard = currentHand.pop();
          const newHand = [secondCard];
          drawCardToHand(currentHand);
          drawCardToHand(newHand);

          hands.splice(handIndex + 1, 0, newHand);
          handBets.splice(handIndex + 1, 0, additionalBet);

          score = calculateScore(currentHand);
          player.score = score;
          syncSplitHands();

          await updateGameEmbed(channel, {
            event: `${name} split (additional bet: ${additionalBet} credits)! Hand ${handIndex + 1}: ${formatHand(currentHand)} (Score: ${score}) | Hand ${handIndex + 2}: ${formatHand(newHand)} (Score: ${calculateScore(newHand)}). Playing Hand ${handIndex + 1} first.`,
          });
        } else {
          const splitOption = canSplit ? ', or Split' : '';
          await updateGameEmbed(channel, {
            event: `Invalid action from ${name}. Please choose Hit, Stand${splitOption}.`,
          });
        }
      }
    }

    syncSplitHands();
  }
  currentTurnPlayer = null;
}

/**
 * Reveals the dealer's second card and draws until the dealer busts or reaches 17+.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function playDealerTurn(channel) {
  dealerHidden = false;
  dealer.score = calculateScore(dealer.hand);
  await updateGameEmbed(channel, {
    title: "♠️♥️ Blackjack — Dealer's Turn ♣️♦️",
    color: 'Blurple',
    event: `Dealer reveals second card (${dealer.hand[1]}): ${formatHand(dealer.hand)} (Score: ${dealer.score})`,
  });

  while (dealer.score < 17) {
    const card = drawCardToHand(dealer.hand);
    dealer.score = calculateScore(dealer.hand);
    await updateGameEmbed(channel, {
      event: `Dealer draws ${card}: ${formatHand(dealer.hand)} (Score: ${dealer.score})`,
    });
  }

  if (dealer.score > 21) {
    await updateGameEmbed(channel, {
      event: `Dealer busts with ${dealer.score}!`,
    });
  } else {
    await updateGameEmbed(channel, {
      event: `Dealer stands at ${dealer.score}.`,
    });
  }
}

/**
 * Settles all remaining player hands against the dealer, awards 2x bet to winners,
 * and updates the game embed with the final results.
 * @param {import('discord.js').TextBasedChannel} channel
 */
export async function settleAndDisplayResults(channel) {
  dealerHidden = false;
  const lines = [];
  let wins = 0;
  let losses = 0;

  for (const player of table.players) {
    const name = formatPlayerName(player);
    const hands = player.splitHands ?? [
      { cards: player.hand, score: player.score, bet: player.bet },
    ];

    for (let i = 0; i < hands.length; i++) {
      const hand = hands[i];
      const handLabel = hands.length > 1 ? ` (Hand ${i + 1})` : '';

      if (hand.score > 21) {
        losses += 1;
        await recordGameResult(player.username, 'loss');
        lines.push(`${name}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Bust, loses.`);
      } else if (dealer.score > 21 || hand.score > dealer.score) {
        wins += 1;
        const payout = hand.bet * 2;
        await applyTokenDelta(player, payout);
        await recordGameResult(player.username, 'win');
        lines.push(
          `${name}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Wins ${payout} tokens!`
        );
      } else if (hand.score === dealer.score) {
        await applyTokenDelta(player, hand.bet);
        lines.push(`${name}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Push.`);
      } else {
        losses += 1;
        await recordGameResult(player.username, 'loss');
        lines.push(`${name}${handLabel}: ${formatHand(hand.cards)} (${hand.score}) — Loses.`);
      }
    }
  }

  let color = 'Yellow';
  if (wins > 0 && losses === 0) color = 'Green';
  else if (losses > 0 && wins === 0) color = 'Red';
  else if (wins > 0 && losses > 0) color = 'Gold';

  await updateGameEmbed(channel, {
    title: '♠️♥️ Blackjack — Final Results ♣️♦️',
    color,
    event: lines.join('\n'),
  });
}

/**
 * Discord messageCreate handler for blackjack2.
 * Listens only for "rig blackjack ..." so rigged scenarios can be armed before starting from Badger Den.
 * @param {import('discord.js').Message} message
 */
export async function handleMessage(message) {
  if (message.author.bot) return;

  const content = message.content.trim().toLowerCase();
  if (/^rig\s+blackjack(?:\s|$)/.test(content)) {
    await handleRig(message);
  }
}
